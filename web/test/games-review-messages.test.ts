/**
 * 審核員不受測試分組限制（owner 12/14）：遊戲文案平常只對分組成員載入，審核端的遊戲頁籤要自己載，
 * 不能露出 nav.games 這種 key。這個檔案刻意不先載遊戲文案。
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n, applyLocale } from "../src/lib/i18n";

vi.mock("../src/lib/oauth", () => ({ restorePersisted: () => null, refresh: async () => null, persist: () => {}, revokeSession: async () => {}, beginLogin: async () => {} }));
import ReviewListTabs from "../src/components/ReviewListTabs.vue";

let app: App | null = null, el: HTMLElement | null = null;
afterEach(() => { app?.unmount(); el?.remove(); });
beforeAll(async () => { await applyLocale("zh-Hant"); });

it("names the games tab for a reviewer who is not in the games test group", async () => {
  expect(i18n.global.te("nav.games")).toBe(false);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
  el = document.createElement("div"); document.body.append(el);
  app = createApp(ReviewListTabs, { active: "new", counts: { games: 4 } }).use(router).use(i18n);
  app.mount(el);
  await vi.waitFor(async () => { await nextTick(); expect(el!.querySelector('[data-review-tab="games"]')?.textContent?.trim()).toBe("遊戲 4"); });
  expect(el.textContent).not.toMatch(/nav\.games|games\.review/);
});
