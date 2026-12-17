/**
 * 賽事頁（/events）：橫幅在上、篩選居中、卡片在下。篩選全寫在網址裡，網址跟畫面隨時一致；
 * 不認得的值退回預設，晚到的舊回應不蓋掉新的選擇。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";

const mocks = vi.hoisted(() => ({ fetchEvents: vi.fn(), fetchEventCards: vi.fn() }));
vi.mock("../src/lib/session", async () => {
  const { reactive } = await import("vue");
  const s = reactive({ ready: true, restoreError: false, me: { accountNumId: 1 }, profile: { showNsfw: false } as { showNsfw: boolean } | null, accessToken: async () => "tok" });
  return { useSession: () => s };
});
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "campaign", setSurface: () => {} }));
vi.mock("../src/lib/card-events", async (original) => ({ ...(await original<object>()), ...mocks }));

import { applyLocale, i18n, pageTitle } from "../src/lib/i18n";
import { monthDayTime } from "../src/lib/format";
import { useSession } from "../src/lib/session";
import { setLoginViewer, setNsfwViewer } from "../src/lib/api";
import EventsPage from "../src/pages/EventsPage.vue";

const DAY = 86_400_000, NOW = Date.now();
const T = (key: string, named: Record<string, unknown> = {}, n?: number) => n === undefined ? i18n.global.t(key, named) : i18n.global.t(key, named, n);
const event = (id: string, o: Record<string, unknown> = {}) => ({
  id, kind: "contest", entryMode: "signup", phase: "ended", title: id, intro: "", bannerUrl: null, signupUntil: null, contentUntil: null,
  groups: [], entered: 0, publicCards: 0, scoreDays: 28, rehearsal: false, ...o,
});
const groups = (...days: number[]) => days.map((d, i) => ({ no: i + 1, releaseAt: NOW + d * DAY }));
const xmas = event("xmas", { title: "聖誕活動", kind: "activity", entryMode: "window", phase: "running", publicCards: 30, entered: 30 });
const signup = event("cup-3", { title: "第三屆", phase: "signup", signupUntil: NOW + 6 * DAY, entered: 86, groups: groups(20, 27) });
const past = event("cup-2", { title: "第二屆", phase: "ended", publicCards: 2, entered: 2, groups: groups(-60, -53) });
const oldest = event("cup-1", { title: "第一屆", phase: "ended", publicCards: 2, entered: 2, groups: groups(-160, -153) });
const card = (id: number, name = `卡${id}`) => ({
  id: String(id), roleId: `r${id}`, num: id, zone: "zh", name, summary: "", names: { zh: name, en: "", ja: "", ko: "" }, summaries: { zh: "", en: "", ja: "", ko: "" },
  avatarUrl: null, backgroundUrl: null, slug: null, tags: [], author: { handle: null, accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 0, followNum: 0, trending: 0, registeredAt: 0, syncedAt: 0, provider: "arkolink", rating: null,
});
const cards = (ids: number[], o: Record<string, unknown> = {}) => ({ items: ids.map((id) => ({ card: card(id), group: null, rank: null })), total: ids.length, tags: ["校園", "日常"], ranked: false, ...o });
const ranked = (ids: number[]) => cards([], { items: ids.map((id, i) => ({ card: card(id), group: null, rank: i + 1 })), total: ids.length, ranked: true });

let app: App | null = null, el: HTMLElement, router: Router;
const session = useSession() as unknown as { profile: { showNsfw: boolean } | null };
beforeAll(async () => { await applyLocale("zh-Hant"); });
beforeEach(() => {
  vi.stubGlobal("fetch", async () => new Response("{}")); // 頁面周邊的小請求不要真的連出去
  session.profile = { showNsfw: false };
  mocks.fetchEvents.mockReset().mockResolvedValue({ items: [signup, past, oldest, xmas], current: "cup-2" });
  mocks.fetchEventCards.mockReset().mockImplementation(async (id: string) => cards(id === "xmas" ? [901] : [201, 202]));
});
afterEach(() => { app?.unmount(); app = null; el?.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

async function mount(path: string) {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/events", component: EventsPage }, { path: "/:rest(.*)*", component: { template: "<div />" } }] });
  await router.push(path);
  el = document.createElement("div"); document.body.append(el);
  app = createApp({ template: "<RouterView />" }).use(createPinia()).use(router).use(i18n);
  app.mount(el);
  await settled();
}
const settled = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const row = (name: string) => el.querySelector<HTMLElement>(`[data-filter="${name}"]`);
const chips = (name: string) => [...(row(name)?.querySelectorAll("button") ?? [])];
const labels = (name: string) => chips(name).map((b) => b.textContent!.trim());
const on = (name: string) => chips(name).filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent!.trim());
const pick = async (name: string, label: string) => { chips(name).find((b) => b.textContent!.trim() === label)!.click(); await settled(); };
const shown = () => [...el.querySelectorAll(".card__name")].map((h) => h.textContent!.trim());
const query = () => router.currentRoute.value.query;
const banner = () => el.querySelector<HTMLElement>("[data-event-banner]")!;
const lastAsk = () => mocks.fetchEventCards.mock.calls.at(-1)!;

describe("filters", () => {
  it("changing the type narrows the editions", async () => {
    await mount("/events");
    expect(labels("edition")).toEqual(["第三屆", "第二屆", "第一屆", "聖誕活動"]);
    expect(on("edition")).toEqual(["第二屆"]);
    await pick("type", T("events.type.contest"));
    expect(labels("edition")).toEqual(["第三屆", "第二屆", "第一屆"]);
    expect([on("edition"), query()]).toEqual([["第二屆"], { type: "contest" }]);
    // 這一屆不是活動：跳到活動裡的預設那一屆
    await pick("type", T("events.type.activity"));
    expect([labels("edition"), on("edition"), shown()]).toEqual([["聖誕活動"], ["聖誕活動"], ["卡901"]]);
    // 伺服器建議的那一屆不合這個類型，用這個類型最新的一屆；是預設，網址不必寫
    expect(query()).toEqual({ type: "activity" });
  });

  it("keeps a chosen edition that still fits the new type, and drops one that does not", async () => {
    await mount("/events?edition=cup-1&group=2&tag=校園");
    await pick("type", T("events.type.contest"));
    expect([on("edition"), query()]).toEqual([["第一屆"], { type: "contest", edition: "cup-1" }]);
    await pick("type", T("events.type.activity"));
    expect(query()).toEqual({ type: "activity" });
  });

  it("ungrouped editions have no group filter", async () => {
    await mount("/events?edition=xmas");
    expect(row("group")).toBeNull();
    await pick("edition", "第二屆");
    expect(labels("group")).toEqual([T("events.all"), T("events.group", { n: 1 }), T("events.group", { n: 2 })]);
  });

  it("filters live in the URL and survive reload", async () => {
    await mount("/events");
    expect(query()).toEqual({});
    await pick("edition", "第一屆");
    await pick("sort", T("card.stat.follow"));
    await pick("group", T("events.group", { n: 2 }));
    await pick("tag", "校園");
    expect(query()).toEqual({ edition: "cup-1", sort: "favorites", group: "2", tag: "校園" });
    expect(lastAsk()).toEqual(["cup-1", { sort: "favorites", group: 2, tag: "校園" }]);
    const path = router.currentRoute.value.fullPath;
    app!.unmount(); el.remove(); mocks.fetchEventCards.mockClear();
    await mount(path);
    expect([on("edition"), on("sort"), on("group"), on("tag")]).toEqual([["第一屆"], [T("card.stat.follow")], [T("events.group", { n: 2 })], ["校園"]]);
    expect(mocks.fetchEventCards.mock.calls).toEqual([["cup-1", { sort: "favorites", group: 2, tag: "校園" }]]);
    // 選回預設就從網址拿掉；換屆次會清掉組別與標籤
    await pick("tag", "校園");
    expect(query().tag).toBeUndefined();
    await pick("sort", T("card.stat.heat"));
    expect(query().sort).toBeUndefined();
    await pick("edition", "第二屆");
    expect(query()).toEqual({});
  });

  it("back and forward restore the earlier selection", async () => {
    await mount("/events");
    await pick("edition", "聖誕活動");
    expect(shown()).toEqual(["卡901"]);
    router.back(); await settled();
    expect([on("edition"), shown()]).toEqual([["第二屆"], ["卡201", "卡202"]]);
    router.forward(); await settled();
    expect([on("edition"), shown()]).toEqual([["聖誕活動"], ["卡901"]]);
  });

  it("unknown values fall back to the default once, and the URL says what the page shows", async () => {
    await mount("/events?type=zzz&edition=nope&sort=new&group=9&tag=沒有這個&utm_source=x");
    const spy = vi.spyOn(router, "replace");
    await settled();
    expect([on("type"), on("edition"), on("sort"), on("group"), on("tag")]).toEqual([[T("events.all")], ["第二屆"], [T("card.stat.heat")], [T("events.all")], [T("events.all")]]);
    expect(query()).toEqual({ utm_source: "x" });
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(shown()).toEqual(["卡201", "卡202"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("a group without the chosen tag clears the tag only", async () => {
    mocks.fetchEventCards.mockImplementation(async (_id: string, q: { group?: number; tag?: string }) => q.group === 2
      ? cards(q.tag === "校園" ? [] : [202], { tags: ["日常"] }) : cards([201, 202]));
    await mount("/events?tag=校園");
    await pick("group", T("events.group", { n: 2 }));
    expect([query(), labels("tag"), shown()]).toEqual([{ group: "2" }, [T("events.all"), "日常"], ["卡202"]]);
  });

  it("offers the final ranking only when there is one, and names it as the default", async () => {
    await mount("/events");
    expect(labels("sort")).toEqual([T("card.stat.heat"), T("card.stat.follow"), T("card.stat.talk")]);
    expect(on("sort")).toEqual([T("card.stat.heat")]);
    mocks.fetchEventCards.mockImplementation(async () => ranked([11, 12, 13, 14]));
    await pick("edition", "第一屆");
    expect(on("sort")).toEqual([T("events.sort.rank")]);
    expect(query()).toEqual({ edition: "cup-1" });
    await pick("sort", T("card.stat.heat"));
    expect([query().sort, on("sort")]).toEqual(["heat", [T("card.stat.heat")]]);
    // 名次是存檔的名次，不是這一頁的順序
    expect([...el.querySelectorAll(".card__rank")].map((m) => m.textContent)).toEqual(["1", "2", "3", "4"]);
  });

  it("leaves another page's query alone", async () => {
    await mount("/events?edition=cup-1");
    document.title = "搜尋"; // 網址變的同時這一頁就卸下，不會再整理篩選或改頁名
    await router.push("/search?sort=new&tag=x&type=y"); await settled();
    expect([query(), document.title]).toEqual([{ sort: "new", tag: "x", type: "y" }, "搜尋"]);
  });
});

describe("banner", () => {
  it("signup banner sits above the previous edition", async () => {
    await mount("/events");
    const text = banner().textContent!;
    expect(text).toContain("第三屆");
    expect(text).toContain(T("events.phase.signup"));
    expect(text).toContain(T("events.banner.signup", { n: "86", time: monthDayTime(signup.signupUntil as number) }, 86));
    expect(banner().querySelector("button, a")).toBeNull(); // 「選卡參賽」由下一個任務接上，現在不放按不動的鈕
    expect(shown()).toEqual(["卡201", "卡202"]);
    expect(el.textContent).toContain(T("events.showing", { title: "第二屆" }));
    expect(banner().compareDocumentPosition(row("type")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row("sort")!.compareDocumentPosition(el.querySelector(".card")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 選到橫幅那一屆時不必再說是哪一屆
    mocks.fetchEventCards.mockResolvedValue(cards([], { tags: [] }));
    await pick("edition", "第三屆");
    expect(el.querySelector("[data-showing]")).toBeNull();
  });

  it.each([
    ["before the start", { phase: "closed", entered: 104, groups: groups(2, 9, 16, 23) }, () => T("events.banner.closedGroups", { n: "104", groups: 4, time: monthDayTime(NOW + 2 * DAY) }, 104)],
    ["locked before the start", { phase: "locked", entered: 8, groups: groups(2) }, () => T("events.banner.closed", { n: "8", time: monthDayTime(NOW + 2 * DAY) }, 8)],
    ["before sign-up opens", { phase: "upcoming", groups: groups(30, 37) }, () => T("events.release.first", { time: monthDayTime(NOW + 30 * DAY) })],
    ["while groups are coming out", { phase: "running", publicCards: 52, groups: groups(-9, -2, 5, 12) }, () => T("events.banner.groupsOut", { groups: 4, out: 2, n: "52", next: 3, time: monthDayTime(NOW + 5 * DAY) }, 52)],
    ["once every group is out", { phase: "running", publicCards: 104, groups: groups(-9, -2) }, () => T("events.banner.groupsAllOut", { groups: 2, n: "104" }, 104)],
  ])("%s it says what is known, never names", async (_when, state, line) => {
    const live = event("cup-9", { title: "第九屆", ...state });
    mocks.fetchEvents.mockResolvedValue({ items: [live, past], current: "cup-2" });
    await mount("/events");
    expect(banner().textContent).toContain(line());
    expect(banner().querySelector("a")).toBeNull();
  });

  it("with nothing under way, an ended edition shows its top three", async () => {
    mocks.fetchEvents.mockResolvedValue({ items: [past, oldest], current: "cup-2" });
    mocks.fetchEventCards.mockResolvedValue(ranked([11, 12, 13, 14]));
    await mount("/events?sort=heat");
    expect(banner().textContent).toContain(T("events.phase.ended"));
    expect([...banner().querySelectorAll("a")].map((a) => [a.textContent!.trim(), a.getAttribute("href")])).toEqual([["卡11", "/cards/11"], ["卡12", "/cards/12"], ["卡13", "/cards/13"]]);
    expect([...banner().querySelectorAll(".medal")].map((m) => m.textContent!.trim())).toEqual(["1", "2", "3"]);
  });

  it("a trial edition says its cards are not published", async () => {
    const trial = event("cup-t", { title: "試辦", phase: "running", rehearsal: true, entered: 3, groups: groups(-2, 5) });
    mocks.fetchEvents.mockResolvedValue({ items: [trial], current: "cup-t" });
    mocks.fetchEventCards.mockResolvedValue(cards([], { tags: [] }));
    await mount("/events");
    expect(banner().textContent).toContain(T("events.trial"));
    expect(el.querySelector(".empty")!.textContent).toContain(T("events.trial"));
  });
});

describe("loading", () => {
  it("failure and empty states differ", async () => {
    mocks.fetchEvents.mockRejectedValueOnce(new Error("down"));
    await mount("/events");
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(T("home.firstError"));
    expect(el.querySelector(".empty")).toBeNull();
    mocks.fetchEventCards.mockRejectedValueOnce(new Error("down"));
    el.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(); await settled();
    // 屆次回來了、卡片沒有：篩選照樣能用，只有卡片那一塊要重試
    expect(labels("edition")).toHaveLength(4);
    expect(el.querySelectorAll('[role="alert"]')).toHaveLength(1);
    mocks.fetchEventCards.mockResolvedValue(cards([], { tags: [] }));
    el.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(); await settled();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector(".empty")!.textContent).toContain(T("events.empty.cards.title"));
  });

  it("a group that is not out yet says when it will be", async () => {
    const live = event("cup-9", { phase: "running", publicCards: 1, groups: groups(-2, 5) });
    mocks.fetchEvents.mockResolvedValue({ items: [live], current: "cup-9" });
    mocks.fetchEventCards.mockImplementation(async (_id: string, q: { group?: number }) => cards(q.group === 2 ? [] : [201], { tags: [] }));
    await mount("/events?group=2");
    expect(el.querySelector(".empty")!.textContent).toContain(T("events.release.group", { n: 2, time: monthDayTime(NOW + 5 * DAY) }));
  });

  it("no editions at all is its own empty state", async () => {
    mocks.fetchEvents.mockResolvedValue({ items: [], current: null });
    await mount("/events");
    expect(el.querySelector(".empty")!.textContent).toContain(T("events.empty.none.title"));
    expect(mocks.fetchEventCards).not.toHaveBeenCalled();
  });

  it("a late answer does not replace the newer filter", async () => {
    await mount("/events");
    const waiting: Record<string, (v: unknown) => void> = {};
    mocks.fetchEventCards.mockImplementation((_id: string, q: { tag?: string }) => new Promise((resolve) => { waiting[q.tag ?? ""] = resolve; }));
    await pick("tag", "校園");
    await pick("tag", "日常");
    waiting["日常"]!(cards([302])); await settled();
    expect(shown()).toEqual(["卡302"]);
    waiting["校園"]!(cards([301])); await settled();
    expect([shown(), on("tag")]).toEqual([["卡302"], ["日常"]]);
  });

  it("loads more by page size, and a late page never joins a newer list", async () => {
    const many = Array.from({ length: 23 }, (_, i) => 400 + i); // 一頁 24 張裡有一張剛下架
    mocks.fetchEventCards.mockResolvedValue(cards(many, { total: 30 }));
    await mount("/events");
    let finish: (v: unknown) => void = () => {};
    mocks.fetchEventCards.mockImplementation((_id: string, q: { offset?: number }) => q.offset ? new Promise((r) => { finish = r; }) : Promise.resolve(cards([501], { total: 30 })));
    const more = () => el.querySelector<HTMLButtonElement>("[data-more]")!;
    more().click(); await settled();
    expect(lastAsk()[1]).toMatchObject({ offset: 24 });
    expect(more().disabled).toBe(true);
    finish(cards([422, 600], { total: 30 })); await settled();
    expect(shown()).toHaveLength(24); // 422 已經在上一頁，不重複
    expect(el.querySelector("[data-more]")).toBeNull();

    await pick("sort", T("card.stat.talk"));
    expect(shown()).toEqual(["卡501"]);
    more().click(); await settled();
    const late = finish;
    await pick("sort", T("card.stat.follow"));
    late(cards([999], { total: 30 })); await settled();
    expect(shown()).toEqual(["卡501"]);
    expect(more().disabled).toBe(false);
  });

  it("reads again when the adult switch changes", async () => {
    await mount("/events");
    expect([mocks.fetchEvents.mock.calls.length, mocks.fetchEventCards.mock.calls.length]).toEqual([1, 1]);
    session.profile!.showNsfw = true; await settled();
    expect([mocks.fetchEvents.mock.calls.length, mocks.fetchEventCards.mock.calls.length]).toEqual([2, 2]);
  });
});

describe("page identity and requests", () => {
  it("names the tab on every filter change and keeps the page out of search engines", async () => {
    await mount("/events");
    document.title = "x"; // 每次導航路由守衛都會先放回站名
    await pick("edition", "聖誕活動");
    expect(document.title).toBe(pageTitle(T("nav.events")));
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex");
    app!.unmount(); app = null;
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });

  it("asks as the signed-in member, in the page language", async () => {
    const real = await vi.importActual<typeof import("../src/lib/card-events")>("../src/lib/card-events");
    const asked: [string, string | null][] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      asked.push([String(url).replace(/^.*\/v1/, ""), (init.headers as Record<string, string>).Authorization ?? null]);
      return new Response(JSON.stringify({ items: [], current: null, total: 0, tags: [], ranked: false }), { headers: { "content-type": "application/json" } });
    }));
    setNsfwViewer(null); setLoginViewer(async () => "member-token");
    await real.fetchEvents();
    await real.fetchEventCards("cup-1", { sort: "talks", group: 2, tag: "校園&", offset: 24 });
    setNsfwViewer(async () => "adult-token");
    await real.fetchEventCards("cup-1", {});
    setNsfwViewer(null); setLoginViewer(null);
    expect(asked).toEqual([
      ["/card-events?lang=zh-Hant", "Bearer member-token"],
      [`/card-events/cup-1/cards?${new URLSearchParams({ sort: "talks", group: "2", tag: "校園&", offset: "24", lang: "zh-Hant" })}`, "Bearer member-token"],
      ["/card-events/cup-1/cards?lang=zh-Hant&nsfw=1", "Bearer adult-token"],
    ]);
  });
});
