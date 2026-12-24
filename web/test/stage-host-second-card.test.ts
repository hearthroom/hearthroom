/**
 * 舞台的宿主一份文件只裝一次；新手導覽與匯入對話用站內路由進遊玩頁，同一份文件裡會有第二張卡。
 * 這時「擴充」、最近聊過與遊客的登入框都要認現在這一頁，不是第一次進來的那一頁。
 */
import { beforeEach, expect, it, vi } from "vitest";
import { createApp } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { useSession } from "../src/lib/session";

const listeners: Record<string, (event: unknown) => void> = {};
const installMoonStage = vi.fn(async (..._: unknown[]) => {});
const browserHost = vi.fn((o: Record<string, unknown>) => ({ storage: {}, clipboard: {}, events: { on: (name: string, run: (event: unknown) => void) => { listeners[name] = run; }, emit: vi.fn() }, scrollTo() {}, ...o }));
vi.mock("moonstage/stage", () => ({ installMoonStage, mergeStageMessages: vi.fn(), browserHost, MoonStage: { template: "<div />" } }));
vi.mock("moonstage/stage.css", () => ({}));
const { openPlayModWindow, recordConversation } = vi.hoisted(() => ({ openPlayModWindow: vi.fn(), recordConversation: vi.fn(async (..._: unknown[]) => null) }));
vi.mock("../src/lib/play-mod-window", async (load) => ({ ...(await load<object>()), openPlayModWindow }));
vi.mock("../src/lib/library", async (load) => ({ ...(await load<object>()), recordConversation }));

beforeEach(() => { vi.resetModules(); installMoonStage.mockClear(); browserHost.mockClear(); openPlayModWindow.mockClear(); recordConversation.mockClear(); });

async function visit(guest = false) {
  const { ensureStage } = await import("../src/lib/stage-host");
  const pinia = createPinia(); setActivePinia(pinia);
  const session = useSession();
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { template: "<div />" } }] });
  const app = createApp({}).use(pinia).use(router).use(i18n);
  return async (role: string) => {
    const onSignInRequired = vi.fn();
    await ensureStage({ app, router, session, provider: "arkolink", accessToken: async () => "token", player: null,
      currentPath: () => `/play/${role}`, currentRoleId: () => role, lp: (p) => p,
      ...(guest ? { guest: true, onSignInRequired } : { workshopAllowed: (id: string) => id === role }) });
    return onSignInRequired;
  };
}

it("站內換到第二張卡：「擴充」打得開，第一張的不再算數", async () => {
  const play = await visit();
  await play("role-1");
  await play("role-2");
  expect(browserHost).toHaveBeenCalledTimes(1);
  listeners.workshopWindowOpen({ roleId: "role-1", conversationId: "old" });
  expect(openPlayModWindow).not.toHaveBeenCalled();
  listeners.workshopWindowOpen({ roleId: "role-2", conversationId: "now" });
  expect(openPlayModWindow.mock.calls.map((c) => c[0])).toEqual(["now"]);
  const { workshopWindow } = browserHost.mock.calls[0][0] as { workshopWindow: { allowed(id: string): boolean } };
  expect([workshopWindow.allowed("role-1"), workshopWindow.allowed("role-2")]).toEqual([false, true]);
});

it("第二張卡的對話照樣記進最近聊過", async () => {
  const play = await visit();
  await play("role-1");
  await play("role-2");
  listeners.conversationActivity({ roleId: "role-2", conversationId: "now" });
  await vi.waitFor(() => expect(recordConversation.mock.calls.map((c) => c.slice(2))).toEqual([["role-2", "now"]]));
});

it("遊客站內換到第二張卡：送出時叫的是現在這一頁的登入框", async () => {
  const play = await visit(true);
  const first = await play("role-1");
  const second = await play("role-2");
  const { auth } = installMoonStage.mock.calls[0][1] as { auth: { onSignInRequired(): void } };
  auth.onSignInRequired();
  expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
});
