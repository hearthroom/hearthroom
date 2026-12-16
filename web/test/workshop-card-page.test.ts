/**
 * 卡片頁的「工坊」分頁：要不要出現只看伺服器的 tabVisible；讀不到工坊時卡片頁跟原本一樣（介紹、開始對話都不受影響）。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { useSession } from "../src/lib/session";
import { forgetCardWorkshops } from "../src/lib/card-workshop";
import type { SelectionItem } from "../src/lib/workshop";

vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "card", setSurface: () => {} }));
vi.mock("../src/lib/share-ref", async (original) => ({ ...(await original<object>()), currentReferralCode: async () => null }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));
vi.mock("../src/pages/BoardPage.vue", () => ({ default: { template: "<div />" } }));
import CardPage from "../src/pages/CardPage.vue";

const CARD = {
  id: "abc", roleId: "role-abc", num: 100021, zone: "zh", name: "夜行偵探", summary: "民國背景推理",
  avatarUrl: null, backgroundUrl: null, slug: null, tags: [], author: { handle: "abcdefgh", accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 12, followNum: 3, trending: 0, registeredAt: 1, syncedAt: 1, provider: "arkolink", rating: null, status: "approved",
};
const EXT = { id: "w1", cardId: "abc", name: "雪夜篇", summary: "", coverUrl: "", author: { handle: null, name: "霧港" }, joinCount: 12, version: 2, updatedAt: 1763000000000, kinds: ["lore"], kind: "lorebook", loreCount: 12, rating: "G", adult: false };
const DLC = { ...EXT, id: "d1", name: "雨夜篇", author: { handle: null, name: "月光" }, kinds: ["lore", "display", "opening"], kind: "dlc", loreCount: 4 };
let workshop: () => Promise<Response>;
let selection: SelectionItem[];
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
function fakeFetch(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.includes("/workshop?")) return workshop();
  if (url.includes("/workshop/selection?")) return json({ revision: 0, items: selection });
  if (url.endsWith("/workshop/install")) {
    selection = [{ workshopId: EXT.id, name: EXT.name, coverUrl: "", enabled: true, kinds: ["lore"], residentChars: 0, availability: "open" }];
    return json({ revision: 1, items: selection });
  }
  if (url.includes("/platforms")) return json({ platforms: [{ provider: "arkolink", roleId: "role-abc", playable: true }] });
  if (url.includes("/comments")) return json({ total: 0, comments: [], isRoleCreator: false });
  if (url.includes("/versions?")) return json({ items: [], page: 1, hasMore: false });
  if (/\/v1\/cards\/abc(\?|$)/.test(url)) return json(CARD);
  if (url.includes("/v1/cards?")) return json({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "hot" });
  return json({ error: "not_found" }, 404);
}

let app: App | null = null;
let el: HTMLElement | null = null;
let router: Router;
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount(path: string, signedIn = false) {
  el = document.createElement("div"); document.body.appendChild(el);
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/cards/:id", component: CardPage }, { path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  const pinia = createPinia(); setActivePinia(pinia);
  if (signedIn) {
    const session = useSession();
    session.me = { accountNumId: 31, nickName: "測試玩家", avatar: "" };
    session.token = { accessToken: "test-token", expiresAt: Date.now() + 60_000 };
    session.ready = true;
  }
  await router.push(path); await router.isReady();
  app = createApp({ template: "<RouterView />" }).use(pinia).use(router).use(i18n);
  app.mount(el);
  await flush();
  return el;
}
beforeEach(() => { selection = []; i18n.global.locale.value = "zh-Hant"; vi.stubGlobal("fetch", fakeFetch); });
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; forgetCardWorkshops(); vi.unstubAllGlobals(); });

const page = (over: object = {}) => json({ tabVisible: true, allowNew: true, viewerIsOwner: false, total: 1, page: 1, hasMore: false, items: [EXT], ...over });

it("self-host hides Start Chat and the full build keeps it", async () => {
  workshop = () => page({ tabVisible: false });
  const root = await mount("/cards/abc");
  expect(root.querySelector("h1")?.textContent).toContain(CARD.name);
  const play = root.querySelector<HTMLButtonElement>('[data-tour="card-play"]');
  if (import.meta.env.MODE === "public-site") expect(play).toBeNull();
  else expect(play?.disabled).toBe(false);
});

it("no tab when the server says the workshop tab is not visible; the intro stays as it was", async () => {
  workshop = () => page({ tabVisible: false, allowNew: false, total: 0, items: [] });
  const root = await mount("/cards/abc");
  expect(root.querySelector("[role=tablist]")).toBeNull();
  expect(root.querySelector(".role__body")).not.toBeNull();
});

it("no tab and no error when the workshop cannot be read", async () => {
  workshop = () => json({ error: "internal" }, 500);
  const root = await mount("/cards/abc");
  expect(root.querySelector("[role=tablist]")).toBeNull();
  expect(root.querySelector(".role__body")).not.toBeNull();
  expect(root.textContent).not.toContain("工坊載入失敗");
});

it("shows 介紹｜工坊 with the count; the tab is in the URL and the intro is the default", async () => {
  workshop = () => page();
  const root = await mount("/cards/abc");
  const tabs = [...root.querySelectorAll("[role=tab]")].map((t) => t.textContent?.replace(/\s+/g, ""));
  expect(tabs).toEqual(["介紹", "工坊1"]);
  expect(root.querySelector(".role__body")).not.toBeNull();
  root.querySelector<HTMLButtonElement>("#card-tab-workshop")!.click();
  await flush();
  expect(router.currentRoute.value.query.tab).toBe("workshop");
  expect(root.querySelector(".role__body")).toBeNull();
  expect(root.textContent).toContain("雪夜篇");
});

it("players see author DLC above player extensions; DLC lists its content kinds, extensions only the lore count", async () => {
  workshop = () => page({ total: 2, items: [EXT, DLC] });
  const root = await mount("/cards/abc?tab=workshop");
  const sections = [...root.querySelectorAll<HTMLElement>("[data-ws-sect]")].map((el) => el.dataset.wsSect);
  expect(sections).toEqual(["dlc", "ext"]);
  const dlc = root.querySelector("[data-ws-sect=dlc]")!;
  expect(dlc.textContent).toContain("作者 DLC");
  expect(dlc.textContent).toContain("雨夜篇");
  expect(dlc.textContent).toContain("正則");
  expect(dlc.textContent).toContain("開場");
  const ext = root.querySelector("[data-ws-sect=ext]")!;
  expect(ext.textContent).toContain("玩家擴充");
  expect(ext.textContent).toContain("世界書 12 條");
  expect(ext.textContent).toContain("建立擴充");
  expect(ext.textContent).not.toContain("隱藏");
  // 審核、暫停、通知我的殘留都不在
  expect(root.textContent).not.toMatch(/暫停新的擴充|通知我|管理擴充/);
});

it("no DLC yet: players see only the player extensions section, with an empty state inviting the first one", async () => {
  workshop = () => page({ total: 0, items: [] });
  const root = await mount("/cards/abc?tab=workshop");
  expect(root.querySelector("[data-ws-sect=dlc]")).toBeNull();
  expect(root.querySelector("[data-ws-empty=ext]")?.textContent).toContain("作者還沒有挑選展示的玩家擴充。");
  expect(root.textContent).toContain("建立第一個擴充");
});

it("the card author sees the DLC section with the only create entry, and no create button for player extensions", async () => {
  workshop = () => page({ viewerIsOwner: true, total: 1, items: [EXT] });
  const root = await mount("/cards/abc?tab=workshop");
  expect(root.querySelector("[data-ws-empty=dlc]")?.textContent).toContain("建立第一個 DLC");
  expect(root.querySelector("[data-ws-sect=ext]")?.textContent).not.toContain("建立擴充");
  expect(root.querySelector("[data-ext-hide]")).toBeNull();
  expect(root.querySelector('a[href*="tab=workshop-management"]')?.textContent).toContain("到工坊管理");
});

it("arriving on ?tab=workshop when the workshop cannot be read keeps the tab with an error and a retry that recovers", async () => {
  workshop = () => json({ error: "internal" }, 500);
  const root = await mount("/cards/abc?tab=workshop");
  expect(root.querySelector("[role=tablist]")).not.toBeNull();
  expect(root.textContent).toContain("工坊載入失敗");
  // 讀不到不等於作者暫停：不說暫停、不給登記通知
  expect(root.textContent).not.toContain("作者已暫停");
  workshop = () => page();
  [...root.querySelectorAll("button")].find((b) => b.textContent?.includes("重試"))!.click();
  await flush();
  expect(root.textContent).not.toContain("工坊載入失敗");
  expect(root.textContent).toContain("雪夜篇");
});


it.each(["hot", "new"])("refreshes a displayed extension's join count from the %s filter", async (filter) => {
  workshop = () => page({ items: [{ ...EXT, joinCount: selection.length }] });
  const root = await mount(`/cards/abc?tab=workshop&ws=${filter}`, true);
  expect(root.querySelector(".ext-tile__meta")?.textContent).toContain("0 人加入");
  root.querySelector<HTMLButtonElement>(".ext-tile__join")!.click();
  await flush();
  expect(root.querySelector(".ext-tile__joined")?.textContent).toContain("已加入");
  expect(root.querySelector(".ext-tile__meta")?.textContent).toContain("1 人加入");
  root.querySelector<HTMLButtonElement>("#card-tab-intro")!.click();
  await flush();
  root.querySelector<HTMLButtonElement>("#card-tab-workshop")!.click();
  await flush();
  expect(root.querySelector(".ext-tile__meta")?.textContent).toContain("1 人加入");
});

it("discards the previous viewer's workshop entries while the next viewer's request is pending or fails", async () => {
  const ownerOnlyName = "原作者限定的擴充";
  workshop = () => page({ viewerIsOwner: true, items: [{ ...DLC, name: ownerOnlyName }] });
  const root = await mount("/cards/abc?tab=workshop", true);
  expect(root.textContent).toContain(ownerOnlyName);

  let finish: () => void = () => {};
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  workshop = async () => {
    await pending;
    return json({ error: "internal" }, 500);
  };
  const session = useSession();
  session.token = { accessToken: "next-test-token", expiresAt: Date.now() + 60_000 };
  session.me = { accountNumId: 32, nickName: "另一位玩家", avatar: "" };
  await flush();
  const shownWhilePending = root.textContent;
  finish();
  await flush();

  expect(shownWhilePending).not.toContain(ownerOnlyName);
  expect(root.textContent).not.toContain(ownerOnlyName);
  expect(root.textContent).toContain("工坊載入失敗");
});

it("explains the higher rating before reconfirming a workshop join from the card tab", async () => {
  workshop = () => page({ items: [{ ...EXT, rating: "R", adult: true }] });
  const root = await mount("/cards/abc?tab=workshop", true);
  useSession().profile = {
    handle: "player", memberSince: 0, reviewer: false, identities: [], hiddenTags: [], countryRegion: "TW",
    ageVerified: true, adultConsent: false, showNsfw: false,
  };
  root.querySelector<HTMLButtonElement>(".ext-tile__join")!.click();
  await flush();
  const messages = document.querySelectorAll('form[aria-labelledby="adult-consent-title"] p.dlg__msg');
  expect([...messages].map(p => p.textContent)).toEqual(["這個擴充含成人內容，分級高於這張卡。", i18n.global.t("adultConsent.reconfirm")]);
  expect(document.querySelector('[autocomplete="bday-year"]')).toBeNull();
  expect(selection).toEqual([]);
});

it.each([200, 403])("passes reconfirmed adult consent to the DLC install and settles after Provider %s", async (status) => {
  workshop = () => page({ items: [DLC] });
  const root = await mount("/cards/abc?tab=workshop", true);
  const session = useSession();
  session.profile = {
    handle: "player", memberSince: 0, reviewer: false, identities: [], hiddenTags: [], countryRegion: "TW",
    ageVerified: true, adultConsent: false, showNsfw: false,
  };
  const requests: { path: string; body: Record<string, unknown>; status: number }[] = [];
  // The visible release can have an older rating than the sealed DLC at the Provider.
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/v1/me/settings")) {
      requests.push({ path: "settings", body: JSON.parse(String(init?.body)), status: 200 });
      return json({ ageVerified: true, adultConsent: true, showNsfw: true, hiddenTags: [], countryRegion: "TW" });
    }
    if (url.endsWith("/workshop/install")) {
      const body = JSON.parse(String(init?.body));
      const response = body.adultConfirmed === true ? status : 403;
      requests.push({ path: "install", body, status: response });
      if (response === 403) return json({ error: "adult_content" }, 403);
      selection = [{ workshopId: DLC.id, name: DLC.name, coverUrl: "", enabled: true, kinds: ["lore"], residentChars: 0, availability: "open" }];
      return json({ revision: 1, items: selection });
    }
    return fakeFetch(input);
  });

  root.querySelector<HTMLButtonElement>(".ext-tile__join")!.click();
  await flush();
  expect(requests).toEqual([{ path: "install", body: { roleId: CARD.roleId, workshopId: DLC.id }, status: 403 }]);
  const dialog = document.querySelector("#adult-consent-title")?.closest("form");
  expect(dialog?.textContent).toContain(i18n.global.t("adultConsent.reconfirm"));
  expect(dialog?.querySelector('[autocomplete="bday-year"]')).toBeNull();
  dialog!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  await nextTick();
  dialog!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
  await flush();

  expect(session.profile).toMatchObject({ ageVerified: true, adultConsent: true, showNsfw: true });
  expect(requests).toEqual([
    { path: "install", body: { roleId: CARD.roleId, workshopId: DLC.id }, status: 403 },
    { path: "settings", body: { showNsfw: true, consentVersion: expect.any(Number) }, status: 200 },
    { path: "install", body: { roleId: CARD.roleId, workshopId: DLC.id, adultConfirmed: true }, status },
  ]);
  expect(document.querySelector("#adult-consent-title")).toBeNull();
  if (status === 200) {
    expect(root.querySelector(".ext-tile__joined")?.textContent).toContain("已加入");
  } else {
    expect(root.querySelector(".ext-tile__joined")).toBeNull();
    expect(document.body.textContent).toContain(i18n.global.t("card.gate.title"));
  }
});

it("keeps management reachable after disabling the last retained extension", async () => {
  workshop = () => page({ total: 0, items: [] });
  selection = [{ workshopId: EXT.id, name: EXT.name, coverUrl: "", enabled: false, kinds: ["lore"], residentChars: 0, availability: "open", creatorDeleted: true }];
  const root = await mount("/cards/abc", true);
  expect(root.querySelector(".role__ws-manage")).toBeTruthy();
  root.querySelector<HTMLButtonElement>(".role__ws-manage")!.click();
  await flush();
  expect(document.querySelector("[data-ws-leave]")).toBeTruthy();
});
