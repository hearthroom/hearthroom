// @vitest-environment happy-dom
import { createApp, nextTick } from "vue";
import { afterEach, expect, it } from "vitest";
import { i18n } from "../src/lib/i18n";
import { setRoomsForTest } from "../src/lib/features";
import PrivacyPage from "../src/pages/PrivacyPage.vue";

afterEach(() => { setRoomsForTest(null); document.body.innerHTML = ""; });

// 開房與邀請不再念聊天保留多久，隱私頁就是唯一查得到的地方
it("tells how long room chat is kept, once rooms are open to the reader", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const app = createApp(PrivacyPage).use(i18n); app.mount(host);
  expect(host.querySelector("[data-testid=privacy-rooms]")).toBeNull();
  setRoomsForTest(true); await nextTick();
  expect(host.querySelector("[data-testid=privacy-rooms]")!.textContent).toMatch(/24/);
  // 沒有共同 AI 的站不提 AI 的內容留多久
  expect(host.querySelector("[data-testid=privacy-room-ai]")).toBeNull();
  setRoomsForTest(true, true); await nextTick();
  expect(host.querySelector("[data-testid=privacy-room-ai]")!.textContent).toMatch(/10/);
  app.unmount();
});
