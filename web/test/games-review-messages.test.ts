/**
 * 審核員不受測試分組限制（owner 12/14）：遊戲文案平常只對分組成員載入。遊戲投稿併進卡片審核後（12/16），
 * 審核清單上的遊戲標示用主文案，不在分組裡的審核員也不能看到 key。這個檔案刻意不先載遊戲文案。
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { i18n, applyLocale } from "../src/lib/i18n";

vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
import ReviewGameChip from "../src/components/ReviewGameChip.vue";

let app: App | null = null, el: HTMLElement | null = null;
afterEach(() => { app?.unmount(); el?.remove(); });
beforeAll(async () => { await applyLocale("zh-Hant"); });

it("names the game mark for a reviewer who is not in the games test group", async () => {
  expect(i18n.global.te("games.review.genres")).toBe(false);
  el = document.createElement("div"); document.body.append(el);
  app = createApp(ReviewGameChip).use(i18n);
  app.mount(el);
  await nextTick();
  expect(el.querySelector("[data-game-chip]")?.textContent?.trim()).toBe("遊戲");
  expect(el.textContent).not.toMatch(/review\.game|games\./);
});
