import { afterEach, expect, it, vi } from "vitest";
import { createApp, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import CardImportPage from "../src/pages/CardImportPage.vue";
import ConversationRows from "../src/components/ConversationRows.vue";
import { confirmState, settleConfirm } from "../src/lib/confirm";
import type { ConversationSummary } from "../src/lib/library";

const api = vi.hoisted(() => ({ read: vi.fn(), list: vi.fn(), create: vi.fn(), commit: vi.fn(), retry: vi.fn(), upload: vi.fn() }));
vi.mock("../src/lib/conv-import", async (original) => ({
  ...(await original<typeof import("../src/lib/conv-import")>()),
  getImportJob: api.read, listImportJobs: api.list, createImportJob: api.create, commitImportJob: api.commit,
  retryImportJob: api.retry, uploadFileResumable: api.upload,
}));
vi.mock("../src/lib/import-closed", () => ({ IMPORTS_CLOSED: true }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ accessToken: async () => "test" }) }));
vi.mock("../src/lib/play-authorization", () => ({ ensurePlayAuthorization: async () => true }));
vi.mock("../src/lib/play-card", () => ({ resolvePlayCard: async () => ({ number: "1", roleId: "card" }) }));
vi.mock("../src/lib/use-locale", () => ({ useLocalePath: () => ({ locale: ref("zh-Hant"), lp: (s: string) => s }) }));

const NOTICE = "匯入功能正在改善", STOPPED = "不用重新匯入";
const root = document.createElement("div");
let app: ReturnType<typeof createApp>;
afterEach(() => { app.unmount(); vi.resetAllMocks(); });

async function open(job?: Record<string, unknown>) {
  api.list.mockResolvedValue([]);
  if (job) api.read.mockResolvedValue({ importId: "job", filename: "a.txt", expectedParts: 1, uploadedParts: [], memoryActualCredits: 7, ...job });
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/cards/:id/import", component: CardImportPage }, { path: "/:pathMatch(.*)*", component: {} }] });
  await router.push("/cards/1/import" + (job ? "?job=job" : ""));
  app = createApp(CardImportPage).use(i18n).use(router);
  app.mount(root);
  await vi.waitFor(() => expect(root.querySelector(".ci__panel")).not.toBeNull());
}
const labels = () => [...root.querySelectorAll<HTMLButtonElement>(".ci__panel button")].filter(b => !b.disabled).map(b => b.textContent!.trim());
const untouched = () => { for (const call of [api.create, api.commit, api.retry, api.upload]) expect(call).not.toHaveBeenCalled(); };

it("replaces the file picker with the closed notice", async () => {
  await open();
  expect(root.textContent).toContain(NOTICE);
  expect(root.querySelector("input[type=file]")).toBeNull();
});

it("keeps the preview but cannot start the import", async () => {
  await open({ status: "ready_for_preview", preview: { messageCount: 1200, userCount: 600, assistantCount: 600, stateSnapshotCount: 0, estimatedChapters: 36, estimatedSeconds: 60, estimatedCredits: 9, maxCredits: 18, availableCredits: 1, sufficientBalance: false, memoryModel: "m", totalDiagnostics: 0 } });
  expect(root.textContent).toContain(NOTICE);
  expect(root.textContent).toContain("1,200");
  const start = root.querySelector<HTMLButtonElement>(".ci__actions--primary .btn--primary")!;
  expect(start.disabled).toBe(true);
  start.click();
  expect(root.querySelector(".ci__shortfall")).toBeNull();
  expect(labels()).toEqual(["取消匯入"]);
  untouched();
});

it("does not suggest a shorter file when the preview is too long", async () => {
  await open({ status: "ready_for_preview", preview: { messageCount: 90000, userCount: 45000, assistantCount: 45000, stateSnapshotCount: 0, totalDiagnostics: 0, tooLong: true } });
  expect(root.textContent).toContain(NOTICE);
  expect(root.textContent).not.toContain("較短");
  expect(labels()).toEqual(["取消匯入"]);
});

it("does not continue an unfinished upload or a failed import, and still allows cancelling", async () => {
  await open({ status: "uploading" });
  expect(root.textContent).toContain(NOTICE);
  expect(labels()).toEqual(["取消匯入"]);
  app.unmount();
  await open({ status: "failed", errorCode: "storage_read_failed" });
  expect(root.textContent).toContain(NOTICE);
  expect(root.textContent).not.toContain("重新選取檔案");
  expect(labels()).toEqual(["取消匯入"]);
  untouched();
});

it.each([["failed", "conversation_limit_reached"], ["failed", "import_unavailable"], ["expired", undefined], ["cancelled", undefined]])("never asks for a new file or a deleted save when the import is %s (%s)", async (status, errorCode) => {
  await open({ status, errorCode });
  expect(root.textContent).toContain(NOTICE);
  expect(root.textContent).not.toMatch(/重新選取檔案|舊存檔|重試/);
  expect(labels().filter(l => l !== "取消匯入")).toEqual([]);
});

it.each(["memory_failed", "memory_pending"])("does not promise a new import when a %s chat is about to be deleted", async status => {
  await open({ status, conversationId: "c" });
  [...root.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent!.includes("刪除此對話"))!.click();
  await vi.waitFor(() => expect(confirmState.current).toBeTruthy());
  expect(confirmState.current!.message).toContain("無法復原");
  expect(confirmState.current!.message).not.toContain("重新匯入");
  settleConfirm(false);
});

it.each(["insufficient_balance", "credit_cap_exceeded", "refusal", "model_unavailable"])("explains a rebuild stopped by %s without asking the player to act", async errorCode => {
  await open({ status: "memory_failed", errorCode, conversationId: "c", memoryCompletedSegments: 3 });
  expect(root.textContent).toContain(STOPPED);
  expect(root.textContent).not.toMatch(/繼續重建|前往儲值|積分不足/);
  expect(labels()).toHaveLength(2); // 讀紀錄、刪除
  untouched();
});

it("leaves a running rebuild as it was", async () => {
  await open({ status: "memory_running", memoryCompletedMessages: 160, memoryTotalMessages: 250, memoryEstimatedCredits: 32 });
  expect(root.textContent).toContain("已整理 160／共 250 則");
  expect(root.textContent).not.toMatch(new RegExp(`${NOTICE}|${STOPPED}`));
});

it("says the same in recent chats", () => {
  const chat = (memoryRebuildStatus: string, id: string) => ({ conversationId: id, provider: "arkolink", cardNumber: "1", roleName: "卡", memoryRebuildStatus, memoryErrorCode: "insufficient_balance", memoryCompletedSegments: 2 }) as unknown as ConversationSummary;
  app = createApp(ConversationRows, { chats: [chat("failed", "a"), chat("running", "b")] }).use(i18n);
  app.mount(root);
  const [failed, running] = [...root.querySelectorAll(".conversation")].map(e => e.textContent!);
  expect(failed).toContain(STOPPED);
  expect(failed).toContain("翻閱紀錄");
  expect(failed).not.toContain("繼續重建");
  expect(running).not.toContain(STOPPED);
});
