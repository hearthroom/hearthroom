/**
 * 賽事預覽的導航與門：一次 /me/features 同時決定遊戲與賽事，賽事成員的頁首與手機頁籤換成
 * 榜單、賽事、（遊戲）、對話與收藏、生圖；其他人的導航一格都不變，/events 對他們就是找不到頁。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App as VueApp } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";

const gate = vi.hoisted(() => ({ games: true, eventsPage: 0 }));
vi.mock("../src/lib/session", async () => {
  const { reactive: r } = await import("vue");
  const s = r({ ready: false, restoreError: false, me: null as null | { accountNumId: number }, profile: null, wallet: null, displayName: "月光", avatarUrl: "", restore: async () => {}, accessToken: async () => "tok", retryRestore: () => {} });
  return { useSession: () => s };
});
vi.mock("../src/lib/provider", async (original) => {
  const real = await original<typeof import("../src/lib/provider")>();
  return { ...real, can: (feature: string) => feature === "games" ? gate.games : real.can(feature as never) };
});
vi.mock("../src/lib/track", () => ({ track: () => {}, trackNow: () => {}, currentSurface: () => "board", setSurface: () => {} }));
vi.mock("../src/lib/notifications", () => ({ useNotifications: () => ({ refresh: async () => {} }) }));
vi.mock("../src/lib/review", () => ({ useReviewer: () => ({ refresh: async () => {} }) }));
vi.mock("../src/lib/appearance", async (original) => ({ ...(await original<object>()), useAppearance: () => ({ init: () => {}, skin: null, fx: false }), setOwned: () => {}, setXmasMode: () => {}, festiveOn: () => false }));
vi.mock("../src/lib/updates", () => ({ useUpdates: () => ({ load: async () => {}, visited: () => {} }) }));
vi.mock("../src/lib/ga4", () => ({ refreshGa4Account: async () => {}, ga4PageView: () => {} }));
vi.mock("../src/components/NewMark.vue", () => ({ default: { template: "<span />" } }));
vi.mock("../src/components/SearchSuggest.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/AppearanceMenu.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/LocaleSwitch.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/NotificationBell.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/InstallToast.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/SukiPet.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/CheckinHint.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/CoachTour.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/NewcomerTour.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/pages/EventsPage.vue", () => { gate.eventsPage++; return { __esModule: true, __v_isVNode: false, default: { template: `<p class="events">events</p>` } }; });

import { applyLocale, i18n, loadGamesMessages } from "../src/lib/i18n";
import { useSession } from "../src/lib/session";
import { eventsDecided, eventsOpen, eventsPending, gamesOpen, gamesPending, setEventsForTest, setGamesForTest, watchFeatures } from "../src/lib/features";
import App from "../src/App.vue";
import { router as siteRouter, surfaceOf } from "../src/router";

const session = reactive(useSession()) as unknown as { ready: boolean; me: { accountNumId: number } | null };
let app: VueApp | null = null, root: HTMLElement | null = null;
const flush = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };

beforeAll(async () => { await applyLocale("zh-Hant"); Element.prototype.scrollIntoView = () => {}; });
beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404, headers: { "content-type": "application/json" } }))); });
afterEach(() => { app?.unmount(); root?.remove(); app = root = null; document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("one answer decides both features", () => {
  const answer = { body: {} as Record<string, unknown>, status: 200 };
  let asked = 0;
  async function as(account: number, body: Record<string, unknown>, status = 200) {
    Object.assign(answer, { body, status });
    asked = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).endsWith("/me/features")) asked++;
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
    }));
    session.me = { accountNumId: account };
    session.ready = true;
    watchFeatures();
    await nextTick();
    const open = await eventsDecided();
    await vi.waitFor(() => expect(gamesPending.value).toBe(false));
    return open;
  }

  it("an events member without games opens events only, and never downloads the games messages", async () => {
    expect(eventsPending.value).toBe(true);
    expect(await as(1, { events: true })).toBe(true);
    expect([eventsOpen.value, gamesOpen.value, asked]).toEqual([true, false, 1]);
    expect(i18n.global.getLocaleMessage("zh-Hant")).not.toHaveProperty("nav.games");
  });

  it("a site built without games still opens events", async () => {
    gate.games = false;
    expect(await as(2, { games: true, events: true })).toBe(true);
    expect([gamesOpen.value, asked]).toEqual([false, 1]);
    gate.games = true;
  });

  it("one request opens both, and a failed one closes both", async () => {
    expect(await as(3, { games: true, events: true })).toBe(true);
    expect([gamesOpen.value, asked]).toEqual([true, 1]);
    expect(await as(4, { games: true, events: true }, 503)).toBe(false);
    expect([gamesOpen.value, asked]).toEqual([false, 1]);
  });

  it("an ordinary member opens neither", async () => {
    expect(await as(5, {})).toBe(false);
    expect(gamesOpen.value).toBe(false);
  });
});

describe("navigation", () => {
  const T = (key: string) => i18n.global.t(key);
  async function mount(path: string, state: { events: boolean | null; games: boolean | null }) {
    session.me = { accountNumId: 9 }; session.ready = true;
    const page = { template: "<div />" };
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:locale(zh-Hans|en|ja|ko)?", children: [{ path: "", component: page, meta: { board: true } }, { path: "discover", component: page, meta: { board: true } }, { path: ":rest(.*)*", component: page }] }] });
    await router.push(path);
    root = document.createElement("div"); document.body.append(root);
    app = createApp(App).use(createPinia()).use(router).use(i18n);
    app.mount(root);
    await flush();
    setGamesForTest(state.games); setEventsForTest(state.events);
    await nextTick();
    return root;
  }
  const texts = (sel: string) => [...root!.querySelectorAll(sel)].map((a) => a.textContent!.trim());
  const ordinary = () => [T("nav.board"), T("library.title"), T("nav.mine"), T("nav.studio")];

  it.each([
    ["an ordinary member", { events: false, games: false }, () => ordinary()],
    ["an events member", { events: true, games: false }, () => [T("nav.board"), T("nav.events"), T("library.title"), T("nav.studio")]],
    ["a member of events and games", { events: true, games: true }, () => [T("nav.board"), T("nav.events"), T("nav.games"), T("library.title"), T("nav.studio")]],
    ["a games member without events", { events: false, games: true }, () => [T("nav.board"), T("nav.games"), T("library.title"), T("nav.mine"), T("nav.studio")]],
    // 還沒問完：照普通的樣子，不先露出也不先拿掉
    ["a member whose features are still unknown", { events: null, games: null }, () => ordinary()],
  ])("%s sees the same items in the header and the phone tabs", async (_who, state, expected) => {
    await mount("/library", state);
    expect(texts(".nav > a")).toEqual(expected());
    expect(texts(".mobile-library-nav > a")).toEqual(expected());
    expect(root!.innerHTML.includes("/events")).toBe(state.events === true);
  });

  it("uses the short tab labels only when there are five tabs", async () => {
    await applyLocale("ja");
    await loadGamesMessages("ja");
    await mount("/ja/library", { events: true, games: false });
    expect(texts(".mobile-library-nav > a")).toContain("マイライブラリ");
    setGamesForTest(true); await nextTick();
    expect(texts(".mobile-library-nav > a")).toHaveLength(5);
    expect(texts(".mobile-library-nav > a")).toContain("ライブラリ");
    await applyLocale("zh-Hant");
  });

  it("marks the events page as current, with or without a language prefix", async () => {
    await mount("/zh-Hans/events", { events: true, games: false });
    expect(texts(".nav__item--on")).toEqual([T("nav.events")]);
    expect(texts(".mobile-library-nav > a[aria-current=page]")).toEqual([T("nav.events")]);
  });

  it("the phone tabs leave My cards for events members only, and the account menu keeps it", async () => {
    await mount("/mine", { events: true, games: false });
    expect(root!.querySelector(".mobile-library-nav")).toBeNull();
    root!.querySelector<HTMLButtonElement>(".acct__btn")!.click(); await nextTick();
    expect(root!.querySelector('[role="menu"] a[href="/mine"]')).not.toBeNull();
    setEventsForTest(false); await nextTick();
    expect(root!.querySelector(".mobile-library-nav")).not.toBeNull();
  });
});

describe("/events on the real router", () => {
  async function open(state: boolean | null) {
    setEventsForTest(state); setGamesForTest(false);
    session.me = null; session.ready = true;
    await siteRouter.push("/about"); // 第一次進站可能照瀏覽器語言轉一次
    await siteRouter.push("/events");
    root = document.createElement("div"); document.body.append(root);
    app = createApp({ components: { RouterView }, template: "<RouterView />" }).use(createPinia()).use(siteRouter).use(i18n);
    app.mount(root);
    await flush();
  }

  it("is the ordinary not-found page for everyone else: same address, same title, no page code", async () => {
    await open(false);
    await vi.waitFor(() => expect(root!.querySelector("h1")?.textContent).toBe(i18n.global.t("notFound.title")));
    expect(siteRouter.currentRoute.value.path).toBe("/events");
    const html = root!.innerHTML, title = document.title;
    expect(gate.eventsPage).toBe(0);
    app!.unmount(); app = null; root!.remove();
    await siteRouter.push("/no-such-page");
    root = document.createElement("div"); document.body.append(root);
    app = createApp({ components: { RouterView }, template: "<RouterView />" }).use(createPinia()).use(siteRouter).use(i18n);
    app.mount(root);
    await vi.waitFor(() => expect(root!.querySelector("h1")).not.toBeNull());
    expect([root!.innerHTML, document.title]).toEqual([html, title]);
  });

  it("draws nothing while the server has not answered", async () => {
    await open(null);
    expect(root!.textContent).toBe("");
    expect(gate.eventsPage).toBe(0);
  });

  it("opens for members, keeps the scroll position on filter changes, and counts as a campaign page", async () => {
    await open(true);
    await vi.waitFor(() => expect(root!.querySelector(".events")).not.toBeNull());
    expect(siteRouter.currentRoute.value.meta).toMatchObject({ feature: "events", keepScrollOnQuery: true });
    expect([surfaceOf("/events"), surfaceOf("/en/events")]).toEqual(["campaign", "campaign"]);
  });
});
