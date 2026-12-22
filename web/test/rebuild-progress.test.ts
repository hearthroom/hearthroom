import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import CardImportPage from "../src/pages/CardImportPage.vue";
import ConversationRows from "../src/components/ConversationRows.vue";
import type { ConversationSummary } from "../src/lib/library";
import type { ImportJob } from "../src/lib/conv-import";

const api = vi.hoisted(() => ({ read: vi.fn(), retry: vi.fn(), token: vi.fn() }));
vi.mock("../src/lib/conv-import", async (original) => ({
  ...(await original<typeof import("../src/lib/conv-import")>()),
  getImportJob: api.read,
  retryImportJob: api.retry,
}));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ accessToken: api.token }) }));
vi.mock("../src/lib/play-authorization", () => ({ ensurePlayAuthorization: async () => true }));
vi.mock("../src/lib/play-card", () => ({ resolvePlayCard: async () => ({ number: "1", roleId: "card" }) }));
vi.mock("../src/lib/use-locale", () => ({ useLocalePath: () => ({ locale: ref("zh-Hant"), lp: (s: string) => s }) }));

const job = (status: ImportJob["status"], done: number, total: number, errorCode?: string) => ({
  importId: "job", status, memoryCompletedSegments: done, memoryTotalSegments: total,
  memoryActualCredits: 7, memoryEstimatedCredits: 32, errorCode,
});
const root = document.createElement("div");
let app: ReturnType<typeof createApp>;
afterEach(() => {
  if (root.hasChildNodes()) app.unmount();
  vi.useRealTimers();
  vi.resetAllMocks();
});

async function mountPage(initial: Partial<ImportJob>) {
  api.token.mockResolvedValue("test");
  api.read.mockResolvedValueOnce(initial);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/cards/:id/import", component: CardImportPage }, { path: "/:pathMatch(.*)*", component: {} }],
  });
  await router.push("/cards/1/import?job=job");
  app = createApp(CardImportPage).use(i18n).use(router);
  app.mount(root);
  await vi.waitFor(() => expect(root.querySelector(".ci__panel")).not.toBeNull());
  return router;
}

it("keeps checking a queued job if the session briefly has no token", async () => {
  vi.useFakeTimers();
  await mountPage(job("memory_pending", 16, 17));
  api.token.mockResolvedValueOnce(null);
  api.read.mockResolvedValueOnce(job("memory_running", 20, 25));
  await vi.advanceTimersByTimeAsync(6000);
  expect(api.read).toHaveBeenCalledTimes(1);
  expect(root.textContent).toContain("輪到時會自動開始");
  await vi.advanceTimersByTimeAsync(6000);
  expect(root.textContent).toContain("已完成 20 段");
  expect(api.retry).not.toHaveBeenCalled();
});

it("aborts a stuck progress read, retries once on the next interval and ignores a late reply", async () => {
  vi.useFakeTimers();
  await mountPage(job("memory_pending", 16, 17));
  let finish!: (value: unknown) => void;
  api.read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(job("ready", 25, 25));
  await vi.advanceTimersByTimeAsync(6000);
  const signal = api.read.mock.calls[1][2] as AbortSignal;
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(signal.aborted).toBe(true);
  expect(api.read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(6000);
  finish(job("memory_pending", 16, 17));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(root.textContent).toContain("記憶重建完成");
  expect(api.read).toHaveBeenCalledTimes(3);
  expect(api.retry).not.toHaveBeenCalled();
});

it("cancels the prior job on navigation and stops reading on unmount", async () => {
  vi.useFakeTimers();
  const router = await mountPage(job("memory_pending", 16, 17));
  const next = { ...job("memory_running", 20, 25), importId: "next" };
  api.read.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(next)
    .mockReturnValueOnce(new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(6000);
  await router.push("/cards/1/import?job=next");
  await vi.advanceTimersByTimeAsync(6000);
  expect(api.read.mock.calls[1][2].aborted).toBe(true);
  expect(root.textContent).toContain("已完成 20 段");
  expect(api.read.mock.calls[3][1]).toBe("next");
  app.unmount();
  expect(api.read.mock.calls[3][2].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(api.read).toHaveBeenCalledTimes(4);
});

it("resumes the same job at 16 saved sections when the estimate grows from 17 to 25", async () => {
  await mountPage(job("memory_failed", 16, 17, "no_capacity_gain"));
  expect(root.textContent).toContain("摘要太長");
  expect(root.textContent).toContain("16 段");
  expect(root.querySelector("[role=progressbar]")).toBeNull();
  api.retry.mockResolvedValueOnce(job("memory_pending", 16, 17));
  root.querySelector<HTMLButtonElement>(".ci__actions button.btn--primary")!.click();
  await vi.waitFor(() => expect(root.textContent).toContain("等待開始記憶重建"));
  expect(api.retry).toHaveBeenCalledExactlyOnceWith("test", "job");
  expect(root.textContent).toContain("已完成 16 段");
  for (const [done, total] of [[16, 25], [20, 25], [25, 25]]) {
    api.read.mockResolvedValueOnce(job("memory_running", done, total));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect(root.querySelector(".ci__section-title")?.textContent).toBe("記憶重建中");
      expect(root.querySelector(".ci__chip--accent")?.textContent).toBe("已完成 " + done + " 段");
    });
    expect(root.textContent).not.toMatch(/%|剩餘|／25/);
    const bar = root.querySelector("[role=progressbar]")!;
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(bar.getAttribute("aria-label")).toBeTruthy();
  }
  api.read.mockResolvedValueOnce(job("ready", 25, 25));
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(root.querySelector(".ci__section-title")?.textContent).toContain("記憶重建完成"));
  expect(root.querySelector("[role=progressbar]")).toBeNull();
});

it.each(["upstream_refused", "refusal"])("preserves the refusal reason and saved count for %s", async code => {
  await mountPage(job("memory_failed", 20, 25, code));
  expect(root.textContent).toContain("內容限制");
  expect(root.textContent).toContain("20 段");
  expect(root.textContent).not.toContain("摘要太長");
});

it("keeps the credit hold next to durable progress and shows the refund only on completion", async () => {
  const credits = { memoryMaxCredits: 64, memoryActualCredits: 7 };
  await mountPage({ ...job("memory_running", 16, 25), ...credits, memoryHeldCredits: 57 });
  expect(root.querySelector(".ci__chip--accent")?.textContent).toBe("已完成 16 段");
  expect(root.querySelector('[data-hold="held"]')?.textContent).toContain("57 積分");
  expect(root.querySelector("[data-settlement]")).toBeNull();
  api.read.mockResolvedValueOnce({
    ...job("ready", 25, 25), ...credits, memoryActualCredits: 38, memoryRefundedCredits: 26,
  });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(root.querySelector('[data-settlement="refund"]')?.textContent).toContain("26 積分"));
  expect(root.querySelector("[data-hold]")).toBeNull();
});

it("shows a waived rebuild without suggesting a hold or an ETA", async () => {
  await mountPage({ ...job("memory_running", 16, 25), memoryActualCredits: 0, memoryHeldCredits: 0, memoryWaived: true });
  expect(root.querySelector('[data-hold="waived"]')?.textContent).toContain("免收積分");
  expect(root.textContent).toContain("已完成 16 段");
  expect(root.textContent).not.toMatch(/預扣中|%|剩餘|／25/);
});

it("ignores an earlier running poll arriving after a pause for the same job", async () => {
  await mountPage(job("memory_running", 16, 25));
  let finish!: (value: unknown) => void;
  const first = new Promise(resolve => { finish = resolve; });
  api.read.mockReturnValueOnce(first).mockResolvedValueOnce(job("memory_failed", 20, 25, "credit_cap_exceeded"));
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(root.textContent).toContain("已達單次重建費用上限"));
  finish(job("memory_running", 16, 25));
  await first;
  await nextTick();
  expect(root.textContent).toContain("已達單次重建費用上限");
  expect(root.textContent).not.toContain("繼續重建");
});

it("uses saved counts in recent chats even without a total or ETA", () => {
  const chat: ConversationSummary = {
    conversationId: "c", conversationRoleId: "r", conversationTitle: "Chat",
    roleName: "Card", roleAvatar: "", provider: "arkolink", memoryCompletedSegments: 16,
  };
  app = createApp(ConversationRows, { chats: [
    { ...chat, memoryRebuildStatus: "pending" },
    { ...chat, conversationId: "r", memoryRebuildStatus: "running", memoryTotalSegments: 25, memoryHeldCredits: 57 },
    { ...chat, conversationId: "f", memoryRebuildStatus: "failed", memoryTotalSegments: 17 },
  ] }).use(i18n);
  app.mount(root);
  const rows = root.querySelectorAll(".conversation");
  expect(rows).toHaveLength(3);
  expect(root.querySelectorAll(".conversation__hold")).toHaveLength(1);
  expect(rows[1].querySelector(".conversation__hold")?.textContent).toContain("預扣中 57 積分");
  for (const row of rows) {
    expect(row.textContent).toContain("16 段");
    expect(row.textContent).not.toMatch(/%|剩餘|／17|／25/);
  }
  expect(root.querySelector("[aria-valuenow]")).toBeNull();
});
