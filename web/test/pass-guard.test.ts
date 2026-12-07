/**
 * 通行證頁的路由守衛：開關關著（或預覽模式下這個瀏覽器沒登入過）直接回首頁，不先送去登入頁；
 * 開著時照一般需要登入的頁走。開關讀站台設定，每次開站只讀一次。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ ready: true, me: null as null | { accountNumId: number }, restore: async () => undefined }));
vi.mock("../src/lib/session", () => ({ useSession: () => session }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "", setSurface: () => {} }));
vi.mock("../src/pages/PlayPage.vue", () => ({ default: { template: "<div />" } }));
vi.mock("../src/lib/stage-preload", () => ({ preloadStage: async () => undefined }));

let mode = "off";
let configHangs = false;
const configReads: string[] = [];
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  document.getElementById("board-inline")?.remove();
  session.me = null;
  configHangs = false;
  configReads.length = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/community/config") && configHangs) {
      configReads.push(url);
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    }
    if (url.endsWith("/community/config")) { configReads.push(url); return new Response(JSON.stringify({ invite: null, xmas2026: mode }), { headers: { "Content-Type": "application/json" } }); }
    return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function go(path: string) {
  const { router } = await import("../src/router");
  await router.push("/");
  await router.isReady();
  await router.push(path);
  return router.currentRoute.value;
}

it("開關關著：沒登入也直接回首頁，不先要人登入", async () => {
  mode = "off";
  expect((await go("/en/pass")).path).toBe("/en");
});

it("預覽模式：這個瀏覽器沒登入過就回首頁；登入過的照一般頁面走", async () => {
  mode = "preview";
  expect((await go("/en/pass")).path).toBe("/en");
  vi.resetModules();
  localStorage.setItem("hearthroom.signedIn", "7");
  session.me = { accountNumId: 7 };
  expect((await go("/en/pass")).path).toBe("/en/pass");
});

it("開著：沒登入送去登入頁，帶上 returnTo；開關只讀一次", async () => {
  mode = "on";
  const route = await go("/en/pass");
  expect(route.path).toBe("/en/login");
  expect(route.query.returnTo).toBe("/en/pass");
  expect(configReads).toHaveLength(1);
});

it("預覽模式：新裝置第一次開站（本機沒記錄，但首頁說帶著登入 cookie）不被擋回首頁", async () => {
  mode = "preview";
  const inline = document.createElement("script");
  inline.id = "board-inline"; inline.type = "application/json"; inline.textContent = JSON.stringify({ session: true });
  document.body.append(inline);
  // 身分還沒確認（session.me 還是空的），只靠首頁說帶著登入 cookie：不回首頁，照一般需要登入的頁走
  session.me = null;
  expect((await go("/en/pass")).path).toBe("/en/login");
});

it("讀開關逾時就放行（照一般需要登入的頁走），不卡住導航", async () => {
  configHangs = true;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { router } = await import("../src/router");
  const { SWITCH_TIMEOUT } = await import("../src/lib/pass");
  const nav = router.push("/en/pass");
  await vi.waitFor(() => expect(configReads).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(SWITCH_TIMEOUT);
  await nav;
  expect(router.currentRoute.value.path).toBe("/en/login");
});

it("年報頁（/2026）跟通行證同一個開關：關著或預覽時沒登入回首頁；開著要登入", async () => {
  mode = "off";
  expect((await go("/en/2026")).path).toBe("/en");
  vi.resetModules();
  mode = "preview";
  expect((await go("/en/2026")).path).toBe("/en");
  vi.resetModules();
  mode = "on";
  expect((await go("/en/2026")).path).toBe("/en/login");
});
