import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { tourState } from "../src/lib/coach-tour";
import { useSession } from "../src/lib/session";
import type { CommunityCard } from "../src/lib/types";
import * as api from "../src/lib/api";
import BoardPage from "../src/pages/BoardPage.vue";

vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "board", setSurface: () => {} }));
vi.mock("../src/components/BoardCarousel.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/DownloadBanner.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/components/UpdateStrip.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/lib/api", async original => ({ ...await original<typeof api>(),
  fetchBoard: vi.fn(), fetchCard: vi.fn(), fetchTagCounts: vi.fn(async () => ({ counts: {}, ratings: {} })),
}));
const card = (num: number) => ({ id: String(num), num, name: `Card ${num}`, summary: "", tags: [], zone: "zh", avatarUrl: null, author: { handle: null, name: "Author", avatar: "" }, talkNum: 0, trending: 0 } as CommunityCard);
const deferred = () => { let resolve!: (card: CommunityCard) => void; const promise = new Promise<CommunityCard>(r => { resolve = r; }); return { promise, resolve }; };
let app: ReturnType<typeof createApp>;
let pinia: ReturnType<typeof createPinia>;
let root: HTMLElement;
const flush = async () => { for (let i = 0; i < 8; i++) { await Promise.resolve(); await nextTick(); } };
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  pinia = createPinia(); setActivePinia(pinia); useSession().ready = true;
  useSession().token = { accessToken: "fixture", refreshToken: "r", expiresAt: Date.now() + 3_600_000 } as never;
  tourState.step = "card"; tourState.card = 0;
  vi.mocked(api.fetchBoard).mockResolvedValue({ items: [card(1), card(2)], total: 2, hasNext: false, offset: 0, limit: 24, sort: "hot" });
  vi.mocked(api.fetchCard).mockImplementation(async id => card(Number(id)));
  i18n.global.locale.value = "zh-Hant";
});
afterEach(() => { app?.unmount(); root?.remove(); tourState.step = null; vi.clearAllMocks(); });
async function mount() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: BoardPage }, { path: "/:pathMatch(.*)*", component: { template: "<div />" } }] });
  await router.push("/");
  root = document.createElement("div"); document.body.append(root);
  app = createApp({ template: "<RouterView />" }).use(pinia).use(router).use(i18n);
  app.mount(root); await flush();
}
const starterLink = () => root.querySelector('[data-tour="starter"] .card__link')?.getAttribute("href");
it("injects the selected starter into the actual board grid only during the tour", async () => {
  useSession().me = { accountNumId: 7 } as never;
  useSession().profile = { showNsfw: false, ageVerified: true, adultConsent: true, hiddenTags: [] } as never;
  await mount();
  expect(starterLink()).toBe("/cards/100216");
  expect(root.querySelector('[data-tour="starter"]')?.parentElement?.classList.contains("grid")).toBe(true);
  tourState.step = "choose"; await flush();
  useSession().profile!.showNsfw = true; await flush();
  expect(starterLink()).toBe("/cards/100076");
  // 引導結束（走完或略過）會記下這台走完了，再把步驟清掉（CoachTour finish）
  localStorage.setItem("hr-tour-done", "1");
  tourState.step = null; await flush();
  expect(starterLink()).toBeUndefined();
  expect(root.querySelector(".ghost--slot")).toBeNull();
});
it("ignores a late general response after the viewer enables adult content", async () => {
  const general = deferred();
  vi.mocked(api.fetchCard).mockImplementation(async id => id === "100216" ? general.promise : card(Number(id)));
  useSession().me = { accountNumId: 7 } as never;
  useSession().profile = { showNsfw: false, ageVerified: true, adultConsent: true, hiddenTags: [] } as never;
  await mount();
  useSession().profile!.showNsfw = true; await flush();
  expect(starterLink()).toBe("/cards/100076");
  general.resolve(card(100216)); await flush();
  expect(starterLink()).toBe("/cards/100076");
});

it("requires every locked tag on a starter, even when its tour card has already loaded", async () => {
  const session = useSession();
  session.me = { accountNumId: 7 } as never;
  session.profile = { showNsfw: true, ageVerified: true, adultConsent: true, hiddenTags: [], unlockedTags: ["r18g"] } as never;
  vi.mocked(api.fetchCard).mockResolvedValue({ ...card(100076), tags: ["R18G", "重口味"] });
  await mount();
  expect(starterLink()).toBeUndefined();
  session.profile!.unlockedTags = ["r18g", "hardcore"]; await flush();
  expect(starterLink()).toBe("/cards/100076");
  session.profile!.unlockedTags = ["hardcore"]; await flush();
  expect(starterLink()).toBeUndefined();
});

it("removes a hidden starter and its slot when preferences change, without rereading the card", async () => {
  const session = useSession();
  session.me = { accountNumId: 7 } as never;
  session.profile = { hiddenTags: [], showNsfw: false } as never;
  vi.mocked(api.fetchCard).mockResolvedValue({ ...card(100216), tags: ["ストーリー"] });
  await mount();
  expect(starterLink()).toBe("/cards/100216");

  session.profile!.hiddenTags = ["story"];
  await flush();
  expect(starterLink()).toBeUndefined();
  expect(root.querySelector(".ghost--slot")).toBeNull();
  expect(root.querySelector("[data-board-list] .card__link")?.getAttribute("href")).toBe("/cards/1");

  session.profile!.hiddenTags = [];
  await flush();
  expect(starterLink()).toBe("/cards/100216");
  expect(api.fetchCard).toHaveBeenCalledTimes(1);
});

/**
 * 首頁跳動（2026-12-02）：引導要等身分確認、訪客成人開關讀回才開始，入門卡再晚一步才插進第一格，
 * 整排卡往後擠一格（正式站手機 CLS 0.21）。首繪就照引導開始的條件留好第一格、先讀卡。
 */
describe("引導開始前就留好第一格", () => {
  const firstTile = () => root.querySelector("[data-board-list]")?.firstElementChild;
  const links = () => [...root.querySelectorAll("[data-board-list] .card__link")].map(a => a.getAttribute("href"));
  beforeEach(() => { tourState.step = null; useSession().ready = false; });

  it("身分還在確認、這台沒走完引導：首繪就有佔位；確認是訪客才讀入門卡，卡到了換上，後面的卡不移位", async () => {
    const starter = deferred();
    vi.mocked(api.fetchCard).mockImplementation(() => starter.promise);
    await mount();
    expect(firstTile()?.classList.contains("ghost--slot")).toBe(true);
    expect(links()).toEqual(["/cards/1", "/cards/2"]);
    expect(api.fetchCard).not.toHaveBeenCalled();
    useSession().ready = true; await flush();
    expect(api.fetchCard).toHaveBeenCalledWith("100216", expect.anything(), { quiet: true });
    expect(firstTile()?.classList.contains("ghost--slot")).toBe(true);
    starter.resolve(card(100216)); await flush();
    expect(firstTile()?.matches('[data-tour="starter"]')).toBe(true);
    // 引導真的開始（進到卡片步驟）：同一張卡，不重讀
    tourState.step = "card"; await flush();
    expect(api.fetchCard).toHaveBeenCalledTimes(1);
    expect(links()).toEqual(["/cards/100216", "/cards/1", "/cards/2"]);
  });

  it("訪客身分確定後只載入一般入門卡", async () => {
    await mount();
    expect(api.fetchCard).not.toHaveBeenCalled();
    expect(root.querySelector(".ghost--slot")).not.toBeNull();
    useSession().ready = true; await flush();
    expect(vi.mocked(api.fetchCard).mock.calls.map(c => c[0])).toEqual(["100216"]);
    expect(firstTile()?.matches('[data-tour="starter"]')).toBe(true);
  });

  it("讀入門卡失敗：佔位收起，照原本的榜單", async () => {
    vi.mocked(api.fetchCard).mockRejectedValue(new Error("offline"));
    await mount();
    expect(root.querySelector(".ghost--slot")).not.toBeNull();
    useSession().ready = true; await flush();
    expect(root.querySelector(".ghost--slot")).toBeNull();
    expect(links()).toEqual(["/cards/1", "/cards/2"]);
  });

  it("這台上次是登入的、或已走完引導、或身分確認是老成員：不留位也不先讀", async () => {
    localStorage.setItem("hearthroom.signedIn", "7");
    await mount();
    expect(root.querySelector(".ghost--slot")).toBeNull();
    app.unmount(); root.remove();
    localStorage.clear(); localStorage.setItem("hr-tour-done", "1");
    await mount();
    expect(root.querySelector(".ghost--slot")).toBeNull();
    app.unmount(); root.remove();
    localStorage.clear();
    const session = useSession();
    session.ready = true;
    session.me = { accountNumId: 7, nickName: "月光", avatar: "" } as never;
    session.profile = { memberSince: 0, showNsfw: false, ageVerified: false, adultConsent: false, hiddenTags: [] } as never;
    session.token = { accessToken: "tok", refreshToken: "r", expiresAt: Date.now() + 3_600_000 } as never;
    await mount();
    expect(root.querySelector(".ghost--slot")).toBeNull();
    expect(api.fetchCard).not.toHaveBeenCalled();
  });
});
