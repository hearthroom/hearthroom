/**
 * 分級選單（2026-10-11）：放在「N 張」那一行的右邊，不多佔一行。語義是「最高到這一級」——
 * 想看安全內容的人要的是「不超過 X」。數字是累計的；沒標分級的舊卡只算進「輔15級以下」。
 * 限制級不在選單裡（由頁首的成人內容開關管）。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n } from "../src/lib/i18n";
import BoardPage from "../src/pages/BoardPage.vue";
import * as api from "../src/lib/api";
import { useSession } from "../src/lib/session";
import { track } from "../src/lib/track";

vi.mock("../src/lib/api", async (original) => ({ ...await original<typeof api>(),
  fetchBoard: vi.fn(async () => ({ items: [], total: 0, hasNext: false, limit: 24, offset: 0, sort: "hot" })),
  fetchTagCounts: vi.fn(async () => ({ counts: {}, ratings: { G: 0, P: 0, PG12: 2, PG15: 1, R: 5, none: 3 } })),
}));
vi.mock("../src/lib/track", () => ({ track: vi.fn(), currentSurface: () => "board", setSurface: () => {} }));
vi.mock("moonstage/stage", () => ({}));
vi.mock("moonstage/stage.css", () => ({}));

let app: App | undefined; let root: HTMLElement; let router: Router;
const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
async function mount(path: string, signedIn = false) {
  router = createRouter({ history: createMemoryHistory(), routes: [
    { path: "/", component: BoardPage }, { path: "/:locale/discover", component: BoardPage },
    { path: "/:pathMatch(.*)*", component: { template: "<div />" } },
  ] });
  await router.push(path); await router.isReady();
  root = document.createElement("div"); document.body.appendChild(root);
  const pinia = createPinia();
  setActivePinia(pinia);
  if (signedIn) {
    const session = useSession(pinia);
    session.me = { accountNumId: 7, nickName: "Fixture", avatar: "" };
    session.ready = true;
    vi.spyOn(session, "accessToken").mockResolvedValue(null);
  }
  app = createApp({ template: "<router-view />" }).use(pinia).use(i18n).use(router);
  app.mount(root); await settle();
}
const select = () => root.querySelector<HTMLSelectElement>(".rating-filter select")!;
const option = (value: string) => [...select().options].find((o) => o.value === value)!;

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }));
});
afterEach(() => { app?.unmount(); root?.remove(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("選項是「最高到這一級」，數字累計；輔15級以下含沒標分級的；沒有限制級；0 張的選不了", async () => {
  await mount("/");
  expect([...select().options].map((o) => o.value)).toEqual(["", "G", "P", "PG12", "PG15"]);
  expect(select().value).toBe("");
  expect(option("PG12").textContent).toContain("(2)");
  expect(option("PG15").textContent).toContain("(6)");
  expect(option("G").disabled).toBe(true);
  expect(option("PG12").disabled).toBe(false);
});

it("選了就進網址，榜單與數量都照這一級讀", async () => {
  await mount("/");
  select().value = "PG12";
  select().dispatchEvent(new Event("change"));
  await settle();
  expect(router.currentRoute.value.query.rating).toBe("PG12");
  expect(vi.mocked(api.fetchBoard)).toHaveBeenLastCalledWith(expect.objectContaining({ rating: "PG12" }));
  expect(vi.mocked(api.fetchTagCounts)).toHaveBeenLastCalledWith(expect.objectContaining({ rating: "PG12" }));
  expect(select().value).toBe("PG12");
  expect(boardEvents()).toEqual([["board_control_click", { detail: "filter_rating", subject: "home_wide" }]]);
});

const boardEvents = () => vi.mocked(track).mock.calls.filter(([name]) => name.startsWith("board_"));
const clickTab = async (group: string, position: number) => {
  root.querySelectorAll<HTMLButtonElement>(`${group} button`)[position]!.click();
  await settle();
};

it("counts each successful switch once, skips the current tab and browser history, and leaves automatic loads uncounted", async () => {
  await mount("/");
  expect(api.fetchBoard).toHaveBeenCalled();
  expect(boardEvents()).toEqual([]);

  await clickTab(".sorts__periods", 0);
  expect(boardEvents()).toEqual([]);
  await clickTab(".sorts__periods", 1);
  await clickTab(".sorts__periods", 2);
  for (const index of [1, 2, 3, 4, 5, 0]) await clickTab(".sorts__tabs", index);
  expect(boardEvents()).toEqual(["week", "month", "hot", "new", "following", "updated", "random", "day"]
    .map(detail => ["board_tab_click", { detail, subject: "home_wide" }]));

  await clickTab(".sorts__tabs", 0);
  router.back();
  await settle();
  expect(router.currentRoute.value.query.sort).toBe("random");
  expect(boardEvents()).toHaveLength(8);
});

it("does not count a load or reload with a selected period and keeps localized board page and narrow layout distinct", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 640px)", addEventListener: () => {}, removeEventListener: () => {} }));
  await mount("/en/discover?sort=month");
  expect(boardEvents()).toEqual([]);
  root.querySelector<HTMLButtonElement>(".discovery-tags__button")!.click();
  await clickTab(".sorts__periods", 1);
  expect(boardEvents()).toEqual([
    ["board_control_click", { detail: "open_tags", subject: "board_narrow" }],
    ["board_tab_click", { detail: "week", subject: "board_narrow" }],
  ]);

  app?.unmount(); root.remove(); vi.mocked(track).mockClear();
  await mount("/en/discover?sort=week");
  expect(boardEvents()).toEqual([]);
});

it("counts the member panel's two day-board links as controls, once per click", async () => {
  await mount("/?sort=hot", true);
  root.querySelector<HTMLButtonElement>('[data-tour="home-discover"]')!.click();
  await settle();
  expect(router.currentRoute.value.query.sort).toBe("day");
  expect(boardEvents()).toEqual([["board_control_click", { detail: "browse_today", subject: "home_wide" }]]);

  root.querySelector<HTMLButtonElement>(".home__actions button")!.click();
  expect(boardEvents()).toEqual(Array.from({ length: 2 }, () => ["board_control_click", { detail: "browse_today", subject: "home_wide" }]));
});
