// @vitest-environment happy-dom
import { createApp } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import { dateOnly } from "../src/lib/format";
import { applyLocale, i18n } from "../src/lib/i18n";
import { FUNDING_TERMS } from "../src/lib/room-funding";
import RoomCreditsPage from "../src/pages/RoomCreditsPage.vue";

afterEach(() => { document.body.innerHTML = ""; });

// 房間面板連過來的說明：不登入也打得開，日期就是伺服器核對的那一版，提到的按鈕用面板上的字
it.each(["zh-Hant", "zh-Hans", "en", "ja", "ko"])("%s：五段、沒有漏填的字、標出版本日期", async (code) => {
  await applyLocale(code);
  const host = document.createElement("div"); document.body.append(host);
  const app = createApp(RoomCreditsPage).use(i18n); app.mount(host);
  await vi.waitFor(() => expect(host.querySelector("h1")).not.toBeNull());
  expect(host.querySelectorAll("section")).toHaveLength(5);
  // 本人提問尚未公開。保留翻譯，訪客看到的條款仍是第三班的版本。
  expect(i18n.global.te("rooms.credits.who.p3", code)).toBe(true);
  expect(host.textContent).not.toContain(i18n.global.t("rooms.credits.who.p3"));
  expect(host.querySelectorAll("section p")).toHaveLength(12);
  // 房間結束 24 小時後，自己付的改到積分記錄查
  expect(host.querySelector("section:last-child p:last-child")!.textContent).toContain("24");
  expect(host.textContent).not.toMatch(/[{}]|rooms\./);
  for (const key of ["rooms.pay.title", "rooms.pay.stop", "rooms.pay.method", "rooms.spending.title", "wallet.records"]) expect(host.textContent).toContain(i18n.global.t(key));
  const termsDate = FUNDING_TERMS.slice(0, 10);
  expect(host.querySelector("time")!.getAttribute("datetime")).toBe(termsDate);
  expect(host.querySelector("time")!.textContent).toContain(dateOnly(Date.parse(`${termsDate}T12:00:00`) / 1000));
  app.unmount();
});
