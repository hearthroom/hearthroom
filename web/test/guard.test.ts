/**
 * 路由守衛：沒登入的人進需要登入的頁，會被送到本站的登入頁，而且要記得他原本要去哪。
 * 物件位置的 query 得分開給——塞在 path 裡的查詢字串 vue-router 會丟掉，登入後就只會回首頁。
 */
import { describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ ready: true, me: null as null | { accountNumId: number }, restore: async () => undefined }));
vi.mock("../src/lib/session", () => ({ useSession: () => session }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "", setSurface: () => {} }));
// 路由守衛測試保留真正的路由與導航；遊玩頁和舞台資源有獨立用例。
vi.mock("../src/pages/PlayPage.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/lib/stage-preload", () => ({ preloadStage: async () => undefined }));

import { router } from "../src/router";

describe("需要登入的頁", () => {
  it("沒登入：轉到 /login 並帶上 returnTo", async () => {
    session.me = null;
    // 第一次導航會照瀏覽器語言轉一次前綴（測試環境是 en），所以先踩一次首頁把它消耗掉
    await router.push("/");
    await router.isReady();
    await router.push("/mine");
    expect(router.currentRoute.value.path).toBe("/login");
    expect(router.currentRoute.value.query.returnTo).toBe("/mine");
  });

  it("帶語言前綴與查詢字串也一樣", async () => {
    session.me = null;
    await router.push("/en/mine?x=1");
    expect(router.currentRoute.value.path).toBe("/en/login");
    expect(router.currentRoute.value.query.returnTo).toBe("/en/mine?x=1");
  });

  it("對話頁遊客也進得來（owner 2026-10-10：送出時才請他登入，見 PlayPage）", async () => {
    session.me = null;
    await router.push("/en/play/r1?x=1");
    expect(router.currentRoute.value.path).toBe("/en/play/r1");
    expect(router.currentRoute.value.params.roleId).toBe("r1");
  });

  it("登入了就放行", async () => {
    session.me = { accountNumId: 7 };
    await router.push("/mine");
    expect(router.currentRoute.value.path).toBe("/mine");
  });
});

// 分享連結的 ?ref=：沒登入的訪客記下來、網址上拿掉（他再轉發就不會帶著原分享者的碼）；登入中的人不記。
describe("分享連結的推薦碼", () => {
  it("訪客：記下並從網址拿掉，其他查詢參數留著", async () => {
    localStorage.clear();
    await router.push("/en/cards/12?ref=k7m2q9xa&x=1");
    expect(router.currentRoute.value.fullPath).toBe("/en/cards/12?x=1");
    expect(JSON.parse(localStorage.getItem("hearthroom.shareRef") ?? "{}").code).toBe("K7M2Q9XA");
  });

  it("這個瀏覽器登入中：一樣拿掉，但不記", async () => {
    localStorage.clear();
    localStorage.setItem("hearthroom.signedIn", "7");
    await router.push("/en/cards/13?ref=K7M2Q9XA");
    expect(router.currentRoute.value.fullPath).toBe("/en/cards/13");
    expect(localStorage.getItem("hearthroom.shareRef")).toBeNull();
    localStorage.clear();
  });

  it("邀請連結進站：網址上的碼拿掉了，介紹頁仍知道這次是被邀請來的（顯示邀請小標）", async () => {
    localStorage.clear();
    const { arrivedWithShareRef } = await import("../src/lib/share-ref");
    await router.push("/en?ref=K7M2Q9XA");
    expect(router.currentRoute.value.fullPath).toBe("/en");
    expect(arrivedWithShareRef()).toBe(true);
    localStorage.clear();
  });

  it("卡內分享的情境碼（?share=）留在網址上：拿掉推薦碼後，卡片頁與遊玩頁還讀得到", async () => {
    localStorage.clear();
    await router.push("/en/cards/14?ref=K7M2Q9XA&share=p1-4.b");
    expect(router.currentRoute.value.fullPath).toBe("/en/cards/14?share=p1-4.b");
    localStorage.clear();
  });
});
