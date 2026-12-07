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
const configReads: string[] = [];
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  session.me = null;
  configReads.length = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/community/config")) { configReads.push(url); return new Response(JSON.stringify({ invite: null, xmas2026: mode }), { headers: { "Content-Type": "application/json" } }); }
    return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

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
