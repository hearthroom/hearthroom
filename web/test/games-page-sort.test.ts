/**
 * 遊戲專區的榜單退階與空態（owner 12/16 bug）：
 * 跟首頁同一套：日榜空了往下接週榜、月榜、最熱，直到有卡的榜；排序列與類型列任何情況都留著，
 * 整個專區都沒有遊戲時，空態只取代榜單那一塊。
 */
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n, applyLocale, loadGamesMessages } from "../src/lib/i18n";

const mocks = vi.hoisted(() => ({ fetchBoard: vi.fn() }));
vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "card", setSurface: () => {} }));
vi.mock("../src/lib/api", async (original) => ({ ...(await original<object>()), fetchBoard: mocks.fetchBoard }));
vi.mock("../src/lib/games", async (original) => ({ ...(await original<object>()), fetchGameTagCounts: async () => ({}), guideDocUrl: () => null }));

import GamesPage from "../src/pages/GamesPage.vue";

const card = {
  id: "100194", roleId: "role-100194", num: 0, zone: "zh", name: "遊戲卡", summary: "", names: { zh: "遊戲卡", en: "", ja: "", ko: "" }, summaries: { zh: "", en: "", ja: "", ko: "" },
  avatarUrl: null, backgroundUrl: null, slug: null, tags: [], author: { handle: null, accountNumId: 7, name: "月光", avatar: "" },
  talkNum: 0, followNum: 0, trending: 0, registeredAt: 0, syncedAt: 0, provider: "arkolink", rating: null, isGame: true, gameTags: [],
};
const page = (items: unknown[]) => ({ items, offset: 0, limit: 24, hasNext: false, total: items.length });
let app: App | null = null, el: HTMLElement | null = null, router: Router;
beforeAll(async () => { await applyLocale("zh-Hant"); await loadGamesMessages("zh-Hant"); });
beforeEach(() => { mocks.fetchBoard.mockReset(); });
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; document.body.innerHTML = ""; });
async function mount(path: string) {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/games", component: GamesPage }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
  await router.push(path);
  el = document.createElement("div"); document.body.append(el);
  setActivePinia(createPinia());
  app = createApp({ template: "<RouterView />" }).use(router).use(i18n);
  app.mount(el); await nextTick();
  return el;
}
const sorts = () => [...el!.querySelectorAll<HTMLButtonElement>(".sorts__item")];
const genreRow = () => el!.querySelector(".genrerow");

it("an empty daily board falls through week and month to the first board with cards, like the home board", async () => {
  mocks.fetchBoard.mockImplementation(async (q: { sort: string }) => page(q.sort === "hot" ? [card] : []));
  await mount("/games");
  await vi.waitFor(() => expect(el!.querySelector('[data-board-segment="hot"] [data-board-list]')).not.toBeNull());
  expect(mocks.fetchBoard.mock.calls.slice(0, 4).map((c) => c[0].sort)).toEqual(["day", "week", "month", "hot"]);
  expect(mocks.fetchBoard.mock.calls[0]![0]).toMatchObject({ game: 1 });
  // 空掉的週榜、月榜不畫：只說日榜沒有卡，下面直接是最熱
  expect([...el!.querySelectorAll("[data-board-segment]")].map((s) => s.getAttribute("data-board-segment"))).toEqual(["hot"]);
  expect([...el!.querySelectorAll("[data-board-end]")].map((p) => p.textContent)).toEqual([i18n.global.t("home.dailyNone")]);
  expect(el!.querySelector("[data-games-zone-empty]")).toBeNull();
  expect(sorts()).toHaveLength(5);
  expect(genreRow()).not.toBeNull();
});

it("a chosen week board with no cards says so once and continues with the hot board", async () => {
  mocks.fetchBoard.mockImplementation(async (q: { sort: string }) => page(q.sort === "hot" ? [card] : []));
  await mount("/games?sort=week");
  await vi.waitFor(() => expect(el!.querySelector('[data-board-segment="hot"] [data-board-list]')).not.toBeNull());
  expect(mocks.fetchBoard.mock.calls.slice(0, 2).map((c) => c[0].sort)).toEqual(["week", "hot"]);
  expect(el!.querySelector("[data-board-end]")?.textContent).toBe(i18n.global.t("home.weekNone"));
});

it("a filtered daily board falls through to the hot board, as the home board does", async () => {
  mocks.fetchBoard.mockImplementation(async (q: { sort: string }) => page(q.sort === "hot" ? [card] : []));
  await mount("/games?rating=G");
  await vi.waitFor(() => expect(el!.querySelector('[data-board-segment="hot"] [data-board-list]')).not.toBeNull());
  expect(mocks.fetchBoard.mock.calls.slice(0, 2).map((c) => c[0].sort)).toEqual(["day", "hot"]);
});

it("with no game cards at all the sorts and genre row stay, and the empty state replaces only the list", async () => {
  mocks.fetchBoard.mockResolvedValue(page([]));
  await mount("/games");
  await vi.waitFor(() => expect(el!.querySelector("[data-games-zone-empty]")).not.toBeNull());
  expect(el!.textContent).toContain(i18n.global.t("games.home.empty.first.title"));
  expect(sorts()).toHaveLength(5);
  expect(genreRow()).not.toBeNull();
  sorts().find((b) => b.textContent?.trim() === i18n.global.t("board.sort.week"))!.click();
  await vi.waitFor(() => expect(router.currentRoute.value.query.sort).toBe("week"));
  await vi.waitFor(() => expect(el!.querySelector("[data-games-zone-empty]")).not.toBeNull());
  expect(sorts()).toHaveLength(5);
  expect(genreRow()).not.toBeNull();
});

it("an empty filtered board keeps the sorts and offers to clear the filters", async () => {
  mocks.fetchBoard.mockResolvedValue(page([]));
  await mount("/games?rating=G");
  await vi.waitFor(() => expect(el!.querySelector("[data-games-board-empty] button")).not.toBeNull());
  expect(el!.querySelector("[data-games-zone-empty]")).toBeNull();
  expect(sorts()).toHaveLength(5);
});
