/**
 * 遊玩頁與聯機房間（PlayPage.vue、lib/play-room）：
 *   - 平常的遊玩頁照舊，不讀房間、也不等房間開關的答案；
 *   - 從房間連結進來：只向房間要那一版，不撿上次的存檔；不在房裡或沒登入就回邀請頁；
 *   - 開房與房間結束只換網址，舞台不重掛。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter, RouterView, type Router } from "vue-router";
import { setRoomsForTest } from "../src/lib/features";
import { i18n } from "../src/lib/i18n";
import { setProvider } from "../src/lib/provider";
import { useSession } from "../src/lib/session";

const mocks = vi.hoisted(() => ({ stage: vi.fn(), resolve: vi.fn(), room: vi.fn(), owned: vi.fn(), fetchCard: vi.fn() }));
vi.mock("../src/lib/stage-host", () => ({ ensureStage: mocks.stage, preloadStage: async () => {}, remergeStageMessages: vi.fn(), stageToasts: { list: [] }, stageNotices: { list: [] } }));
vi.mock("../src/lib/play-card", async (original) => ({ ...await original<typeof import("../src/lib/play-card")>(), resolvePlayCard: mocks.resolve }));
vi.mock("../src/lib/play-room", async (original) => ({ ...await original<typeof import("../src/lib/play-room")>(), fetchRoomCard: mocks.room }));
vi.mock("../src/lib/play-authorization", () => ({ ensurePlayAuthorization: async () => true }));
vi.mock("../src/lib/owned-history", () => ({ fetchOwnedHistory: mocks.owned }));
vi.mock("../src/lib/api", async (original) => ({ ...await original<typeof import("../src/lib/api")>(), fetchCard: mocks.fetchCard }));

import { ApiError } from "../src/lib/api";
import { playRoom } from "../src/lib/play-room";
import PlayPage from "../src/pages/PlayPage.vue";

const CODE = "K7WM2QHX4T";
let app: ReturnType<typeof createApp> | undefined, root: HTMLElement, router: Router;
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount(path: string, signedIn = true) {
  const pinia = createPinia(); setActivePinia(pinia); setProvider("arkolink");
  const session = useSession();
  session.ready = true;
  if (signedIn) {
    session.token = { accessToken: "tok", refreshToken: "r", expiresAt: Date.now() + 3_600_000 } as never;
    session.me = { accountNumId: 1, nickName: "測試", avatar: "" } as never;
    session.profile = { handle: "abcdefgh", identities: [], ageVerified: true, adultConsent: true } as never;
  }
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/play/:roleId", component: PlayPage }, { path: "/:any(.*)*", component: { template: "<div />" } }] });
  await router.push(path);
  root = document.body.appendChild(document.createElement("div"));
  app = createApp(RouterView).use(pinia).use(i18n).use(router);
  app.mount(root);
  await settle();
}
/** 舞台真的去要一條線；回傳連線那一層拿到的東西。 */
const line = (readdress?: (change: () => void | Promise<void>) => Promise<void>) => {
  let deps: any;
  const port = playRoom.connect((given) => { deps = given; return { ...given, hidden() {}, stop() {}, post() {}, close() {}, stalled() {}, ask: async () => {}, next: async () => ({ code: "" }),
    async open(request: any, sink: any, admitted: any) { await deps.enter(request); await admitted(); tell = sink.frame; } } as any; }, "role-now", () => ({ workshopHash: "h", assetVersion: 1 }), readdress);
  return port;
};
let tell: (frame: any) => void = () => {};

beforeEach(() => {
  setRoomsForTest(true);
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.stage.mockResolvedValue({ template: "<div>stage</div>" });
  mocks.resolve.mockResolvedValue({ card: { id: "7", num: 7, name: "狼人殺", status: "approved" }, number: "7", roleId: "role-now" });
  mocks.room.mockResolvedValue({ cardNumber: "7", roleId: "role-now", version: "v1", name: "狼人殺" });
  mocks.fetchCard.mockResolvedValue({ id: "7", num: 7, name: "狼人殺", status: "approved" });
});
afterEach(() => { app?.unmount(); root?.remove(); app = undefined; vi.unstubAllGlobals(); });

it.each([true, false, null])("平常的遊玩頁照舊，不讀房間也不等開關（開關：%s）", async (open) => {
  setRoomsForTest(open);
  await mount("/play/7");
  expect([mocks.stage.mock.calls.length, mocks.resolve.mock.calls.length, mocks.room.mock.calls.length]).toEqual([1, 1, 0]);
  expect([playRoom.contentBase(), playRoom.inRoom(), line() === null]).toEqual([null, false, open === false]);
  // 還沒問到答案也不跟卡片說能開房
  if (open !== false) expect(line()!.offered!()).toBe(open === true);
});

it.each([true, false])("房間關著時，帶著房間的網址照常開卡；網址留著，之後重新整理還回得去（登入：%s）", async (signedIn) => {
  setRoomsForTest(false);
  await mount(`/play/7?room=${CODE}`, signedIn);
  expect([mocks.room.mock.calls.length, mocks.resolve.mock.calls.length, mocks.stage.mock.calls.length]).toEqual([0, 1, 1]);
  expect([playRoom.contentBase(), playRoom.inRoom(), router.currentRoute.value.fullPath]).toEqual([null, false, `/play/7?room=${CODE}`]);
});

it("從房間連結進來：載房間那一版，不查上次的存檔；重新整理會說是回來", async () => {
  await mount(`/play/7?room=${CODE}`);
  expect([mocks.room.mock.calls, mocks.resolve.mock.calls.length, mocks.owned.mock.calls.length, mocks.stage.mock.calls.length]).toEqual([[[CODE, "tok"]], 0, 0, 1]);
  expect(playRoom.contentBase()).toContain(`/rooms/${CODE}`);
  expect(line()!.pending()).toBe("rejoin");
});

it("卡片後來改成私人：讀不到公開的那一份，房裡照樣載得到", async () => {
  mocks.fetchCard.mockRejectedValue(new ApiError(404, "not_found"));
  await mount(`/play/7?room=${CODE}`);
  expect(mocks.stage).toHaveBeenCalledOnce();
});

it("不在房裡、或還沒登入：回邀請頁，不掛舞台", async () => {
  mocks.room.mockRejectedValue(new ApiError(404, "not_found"));
  await mount(`/play/7?room=${CODE}`);
  expect([router.currentRoute.value.path, mocks.stage.mock.calls.length]).toEqual([`/r/${CODE}`, 0]);
  app!.unmount(); root.remove();
  mocks.room.mockClear();
  await mount(`/play/7?room=${CODE}`, false);
  expect([router.currentRoute.value.path, mocks.room.mock.calls.length, mocks.stage.mock.calls.length]).toEqual([`/r/${CODE}`, 0, 0]);
});

it("格式不對的碼當沒有；房間以外的模式不理它", async () => {
  await mount("/play/7?room=nope");
  expect([mocks.room.mock.calls.length, mocks.resolve.mock.calls.length]).toEqual([0, 1]);
});

it("開房後網址記著房間，房間結束就拿掉；兩次舞台都不重掛", async () => {
  await mount("/play/7");
  vi.stubGlobal("fetch", async (input: any) => new Response(JSON.stringify(String(input).includes("/extensions") ? { extensions: [] } : { code: CODE, url: "wss://x", ticket: "t", page: 1, version: "v1", card: "7" }), { headers: { "Content-Type": "application/json" } }));
  playRoom.setPanels({ open: () => true, showRestricted() {}, showWithdrawn() {} });
  await line()!.open({ create: {} }, { frame() {}, connection() {} } as any, async () => {});
  await settle();
  expect(router.currentRoute.value.fullPath).toBe(`/play/7?room=${CODE}`);
  tell({ t: "end", reason: "ended" });
  await settle();
  expect(router.currentRoute.value.fullPath).toBe("/play/7");
  expect([mocks.stage.mock.calls.length, mocks.resolve.mock.calls.length, mocks.room.mock.calls.length]).toEqual([1, 1, 0]);
});

it("改網址時已經退回底下那一格紀錄，後來選的存檔照樣跟著走", async () => {
  await mount("/play/7");
  vi.stubGlobal("fetch", async (input: any) => new Response(JSON.stringify(String(input).includes("/extensions") ? { extensions: [] } : { code: CODE, url: "wss://x", ticket: "t", page: 1, version: "v1", card: "7" }), { headers: { "Content-Type": "application/json" } }));
  playRoom.setPanels({ open: () => true, showRestricted() {}, showWithdrawn() {} });
  const archive = { player: 1, provider: "arkolink", path: "/play/7", conversationId: "picked" };
  window.history.replaceState({ playArchive: archive }, "");
  const replace = vi.spyOn(router, "replace");
  await line(async (change) => { window.history.replaceState({}, ""); await change(); })!.open({ create: {} }, { frame() {}, connection() {} } as any, async () => {});
  await settle();
  expect(replace.mock.calls.map(([to]) => (to as any).state)).toEqual([{ playArchive: { ...archive, path: `/play/7?room=${CODE}` }, roomInvite: null }]);
});
