/**
 * 待確認遊戲清單與已過審公開卡的遊戲確認頁（任務 2026-12-16-game-definition-and-intake，ui.md §4–§5）。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, type App, type Component } from "vue";
import { createPinia } from "pinia";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { i18n, applyLocale, loadGamesMessages } from "../src/lib/i18n";
import { loadGameTags } from "../src/lib/game-tags";

vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "review", setSurface: () => {} }));
vi.mock("@stage-site", async (original) => ({ ...(await original<Record<string, unknown>>()), stageAvailable: true }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ accessToken: async () => "t" }) }));
vi.mock("../src/lib/review", () => ({ useReviewer: () => ({ refresh: async () => true }) }));
const api = vi.hoisted(() => ({
  fetchGameReviewQueue: vi.fn(),
  fetchReviewQueue: vi.fn(),
  claimReview: vi.fn(),
  fetchGameReview: vi.fn(),
  decideGameReview: vi.fn(),
  fetchCard: vi.fn(),
}));
vi.mock("../src/lib/api", async (original) => ({ ...(await original<typeof import("../src/lib/api")>()), ...api }));
import { ApiError } from "../src/lib/api";
import ReviewGamesPage from "../src/pages/ReviewGamesPage.vue";
import ReviewGameDetailPage from "../src/pages/ReviewGameDetailPage.vue";

let app: App | null = null, el: HTMLElement | null = null, router: Router;
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; document.body.innerHTML = ""; });
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount(comp: Component, path: string, pattern: string) {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: pattern, component: comp }, { path: "/:p(.*)*", component: { template: "<div />" } }] });
  await router.push(path); await router.isReady();
  el = document.createElement("div"); document.body.append(el);
  app = createApp({ template: "<RouterView />" }).use(createPinia()).use(router).use(i18n);
  app.mount(el); await flush();
  return el;
}
beforeAll(async () => { await applyLocale("zh-Hant"); await loadGamesMessages("zh-Hant"); await loadGameTags(); });

const row = (over: Record<string, unknown>) => ({ cardId: "100001", versionId: "v1", reviewId: "s1", engine: "none", status: "pending", generation: "g1", createdAt: Date.now() - 60_000,
  name: "迷宮", cover: null, coverSensitive: false, zone: "female", gameTags: [], cardState: "inReview", claim: "none", ...over });

describe("pending games list", () => {
  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset());
    api.fetchReviewQueue.mockResolvedValue({ items: [], claimTtlMs: 1, counts: { new: 2, updates: 0, dropped: 0, games: 130 } });
  });

  it("gives each card state its own action and shows the full games count on the tab", async () => {
    api.fetchGameReviewQueue.mockResolvedValue([
      row({ cardId: "1", versionId: "a", reviewId: "s1", claim: "none" }),
      row({ cardId: "2", versionId: "b", reviewId: "s2", claim: "other" }),
      row({ cardId: "3", versionId: "c", reviewId: "s3", claim: "mine" }),
      row({ cardId: "4", versionId: "d", reviewId: "s4", cardState: "public" }),
      row({ cardId: "5", versionId: "e", reviewId: "s5", cardState: "notPublic" }),
    ]);
    const root = await mount(ReviewGamesPage, "/review/games", "/review/games");
    const act = (id: string) => root.querySelector(`[data-game-review-row="${id}"] .row__main`) as HTMLElement;
    expect(act("1").textContent).toContain("領取");
    expect((act("2") as HTMLButtonElement).disabled).toBe(true);
    expect(act("3").getAttribute("href")).toBe("/review/s3");
    expect(act("4").getAttribute("href")).toBe("/review/games/4");
    expect((act("5") as HTMLButtonElement).disabled).toBe(true);
    expect(root.querySelector('[data-review-tab="games"]')?.textContent).toContain("130");
    expect(root.textContent).not.toContain("none");
  });

  it("claims the original submission before opening the review", async () => {
    api.fetchGameReviewQueue.mockResolvedValue([row({})]);
    api.claimReview.mockResolvedValue({});
    const root = await mount(ReviewGamesPage, "/review/games", "/review/games");
    (root.querySelector('[data-game-review-row="100001"] .row__main') as HTMLButtonElement).click();
    await flush();
    expect(api.claimReview).toHaveBeenCalledWith("s1", "t");
    expect(router.currentRoute.value.path).toBe("/review/s1");
  });

  it("says the list could not load instead of saying it is empty", async () => {
    api.fetchGameReviewQueue.mockRejectedValue(new ApiError(500, "x"));
    const root = await mount(ReviewGamesPage, "/review/games", "/review/games");
    expect(root.querySelector("[data-games-queue-error]")).not.toBeNull();
    expect(root.querySelector(".empty")).toBeNull();
  });
});

describe("game confirmation for an approved public card", () => {
  const record = { cardId: "100001", versionId: "v1", reviewId: "s1", engine: "none", status: "pending", generation: "g1", createdAt: 1,
    readable: true, gameTags: [19], promoImages: [] };
  beforeEach(() => {
    Object.values(api).forEach((f) => f.mockReset());
    api.fetchCard.mockResolvedValue({ id: "100001", name: "迷宮", avatarUrl: null });
  });

  it("confirms with the record's version and generation, without loading the card's review details", async () => {
    api.fetchGameReview.mockResolvedValue([record]);
    api.decideGameReview.mockResolvedValue({ status: "confirmed", generation: "g2" });
    const root = await mount(ReviewGameDetailPage, "/review/games/100001", "/review/games/:cardId");
    expect(root.querySelector("h1")?.textContent).toBe("迷宮");
    expect(root.querySelectorAll("[data-game-review-genres] li").length).toBe(1);
    expect(root.textContent).not.toContain("試玩步驟");
    (root.querySelector("[data-game-review-confirm]") as HTMLButtonElement).click();
    await flush();
    expect(api.decideGameReview).toHaveBeenCalledWith("100001", { action: "confirm", versionId: "v1", generation: "g1", reason: "" }, "t");
    expect(root.querySelector("[data-game-review-confirm]")).toBeNull();
  });

  it("locks the decision and offers a reload when the card changed under it", async () => {
    api.fetchGameReview.mockResolvedValue([record]);
    api.decideGameReview.mockRejectedValue(new ApiError(409, "x", "game_review_generation_changed"));
    const root = await mount(ReviewGameDetailPage, "/review/games/100001", "/review/games/:cardId");
    (root.querySelector("[data-game-review-confirm]") as HTMLButtonElement).click();
    await flush();
    expect(root.textContent).toContain("重新整理");
    expect((root.querySelector("[data-game-review-confirm]") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says the decision was not sent after a network failure and lets the reviewer send it again", async () => {
    api.fetchGameReview.mockResolvedValue([record]);
    api.decideGameReview.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ status: "confirmed", generation: "g2" });
    const root = await mount(ReviewGameDetailPage, "/review/games/100001", "/review/games/:cardId");
    (root.querySelector("[data-game-review-confirm]") as HTMLButtonElement).click();
    await flush();
    expect(root.querySelector("[data-game-review] [role=\"alert\"]")?.textContent).toBe("這次沒有送出，請再試一次。");
    const confirm = root.querySelector("[data-game-review-confirm]") as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await flush();
    expect(api.decideGameReview).toHaveBeenCalledTimes(2);
    expect(root.querySelector("[data-game-review-confirm]")).toBeNull();
  });

  it("shows not found when no version is readable", async () => {
    api.fetchGameReview.mockResolvedValue([{ ...record, readable: false, gameTags: undefined }]);
    const root = await mount(ReviewGameDetailPage, "/review/games/100001", "/review/games/:cardId");
    expect(root.querySelector("[data-game-review-confirm]")).toBeNull();
    expect(root.querySelector(".notice--error")).not.toBeNull();
  });
});
