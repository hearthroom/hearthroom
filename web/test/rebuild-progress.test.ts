import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
const messages = (done: number, total = 1200) => ({ memoryCompletedMessages: done, memoryTotalMessages: total });
const root = document.createElement("div");
let app: ReturnType<typeof createApp>;
beforeEach(() => { api.token.mockResolvedValue("test"); });
afterEach(() => {
  if (root.hasChildNodes()) app.unmount();
  vi.useRealTimers();
  vi.resetAllMocks();
});

async function mountPage(initial: Partial<ImportJob>) {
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

it("resumes the same job at 16 saved sections when the estimate grows from 17 to 25", async () => {
  await mountPage({ ...job("memory_failed", 16, 17, "no_capacity_gain"), memoryResumable: true });
  expect(root.textContent).toContain("對話紀錄已保存");
  expect(root.querySelector("[role=progressbar]")).toBeNull();
  api.retry.mockResolvedValueOnce(job("memory_pending", 16, 17));
  root.querySelector<HTMLButtonElement>(".ci__actions button.btn--primary")!.click();
  await vi.waitFor(() => expect(root.textContent).toContain("記憶整理排隊中"));
  expect(api.retry).toHaveBeenCalledExactlyOnceWith("test", "job");
  for (const [done, total] of [[16, 25], [20, 25], [25, 25]]) {
    // A server without message counts: status only. The section estimate grows, so it is never shown as progress.
    api.read.mockResolvedValueOnce(job("memory_running", done, total));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(root.querySelector(".ci__section-title")?.textContent).toBe("記憶整理中"));
    expect(root.querySelector(".ci__chip--accent")).toBeNull();
    expect(root.textContent).not.toMatch(/%|剩餘|25/);
    const bar = root.querySelector("[role=progressbar]")!;
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(bar.getAttribute("aria-label")).toBeTruthy();
  }
  api.read.mockResolvedValueOnce(job("ready", 25, 25));
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(root.querySelector(".ci__section-title")?.textContent).toContain("記憶整理完成"));
  expect(root.querySelector("[role=progressbar]")).toBeNull();
});

it("says it is late, or that the team is on it, without stopping or asking for anything", async () => {
  const running = { ...job("memory_running", 16, 25), ...messages(480), memoryStage: "merging" };
  await mountPage({ ...running, memoryDelayed: true });
  expect(root.textContent).toContain("整理時間比預估久");
  expect(root.textContent).toContain("已整理 480／共 1,200 則");
  expect(root.textContent).not.toMatch(/數字會暫時不動|團隊正在處理/);
  api.read.mockResolvedValueOnce({ ...running, memoryDelayed: true, memoryStalled: true });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(root.textContent).toContain("團隊正在處理"));
  expect(root.textContent).not.toContain("整理時間比預估久");
  expect([...root.querySelectorAll("button")].map(b => b.textContent!.trim())).not.toContain("繼續");
});

it("shows the existing hold while a confirmed import waits for capacity", async () => {
  await mountPage({ ...job("memory_pending", 0, 25), memoryWaitReason: "capacity", memoryMaxCredits: 64, memoryActualCredits: 0, memoryHeldCredits: 64 });
  expect(root.textContent).toContain("預扣中 64 積分");
  expect(root.textContent).not.toContain("開始時會預扣");
});

it("keeps the credit hold next to durable progress and shows the refund only on completion", async () => {
  const credits = { memoryMaxCredits: 64, memoryActualCredits: 7 };
  await mountPage({ ...job("memory_running", 16, 25), ...messages(480), ...credits, memoryHeldCredits: 57 });
  expect(root.querySelector(".ci__chip--accent")?.textContent?.trim()).toBe("已整理 480／共 1,200 則");
  expect(root.querySelector('[data-hold="held"]')?.textContent).toContain("7 積分");
  expect(root.textContent).toContain("預扣中 57 積分");
  expect(root.querySelector("[data-settlement]")).toBeNull();
  api.read.mockResolvedValueOnce({
    ...job("ready", 25, 25), ...credits, memoryActualCredits: 38, memoryRefundedCredits: 26,
  });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(root.querySelector('[data-settlement="refund"]')?.textContent).toContain("26 積分"));
  expect(root.querySelector("[data-hold]")).toBeNull();
});

it("shows a waived rebuild without suggesting a hold or an ETA", async () => {
  await mountPage({ ...job("memory_running", 16, 25), ...messages(480), memoryActualCredits: 0, memoryHeldCredits: 0, memoryWaived: true });
  expect(root.querySelector('[data-hold="waived"]')?.textContent).toContain("免收積分");
  expect(root.textContent).toContain("已整理 480／共 1,200 則");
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
  await vi.waitFor(() => expect(root.textContent).toContain("這段對話無法繼續整理"));
  finish(job("memory_running", 16, 25));
  await first;
  await nextTick();
  expect(root.textContent).toContain("這段對話無法繼續整理");
  expect(root.textContent).not.toContain("記憶整理中");
});

it("shows organised messages as the only progress and never reaches 100% before the rebuild ends", async () => {
  await mountPage({ ...job("memory_running", 36, 36), ...messages(600), memoryStage: "reading" });
  const bar = () => root.querySelector<HTMLElement>("[role=progressbar]")!;
  expect(root.querySelector(".ci__chip--accent")?.textContent?.trim()).toBe("已整理 600／共 1,200 則");
  expect(bar().getAttribute("aria-valuenow")).toBe("50");
  expect(bar().querySelector("i")!.style.getPropertyValue("--v")).toBe("0.5");
  expect(root.textContent).not.toMatch(/%|36|數字會暫時不動/);

  const next = async (data: object, ready: () => void) => {
    api.read.mockResolvedValueOnce({ ...job("memory_running", 36, 36), ...data });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(ready);
  };
  await next({ ...messages(600), memoryStage: "merging" }, () => expect(root.textContent).toContain("正在整合前面的記憶，數字會暫時不動"));
  expect(bar().classList).toContain("meter--busy");
  expect(bar().getAttribute("aria-valuenow")).toBe("50");
  // A stage this page does not know yet falls back to the ordinary rebuilding copy.
  await next({ ...messages(1200), memoryStage: "later" }, () => expect(bar().getAttribute("aria-valuenow")).toBe("99"));
  expect(root.textContent).not.toContain("正在整合前面的記憶");
  // Zero is a real count, but an empty bar would look stuck.
  await next(messages(0), () => expect(root.querySelector(".ci__chip--accent")?.textContent?.trim()).toBe("已整理 0／共 1,200 則"));
  expect(bar().hasAttribute("aria-valuenow")).toBe(false);
  expect(bar().classList).toContain("meter--indet");
});

const QUEUED = "記憶整理排隊中", STARTING = "準備開始記憶整理";
it.each([
  ["full site", { ...messages(0), memoryWaitReason: "capacity", memoryQueueAhead: 3 }, QUEUED, "前面還有 3 筆"],
  ["full site, next in line", { ...messages(0), memoryWaitReason: "capacity", memoryQueueAhead: 0 }, QUEUED, "下一筆就是這段對話"],
  ["own other import", { ...messages(0), memoryWaitReason: "own_import" }, QUEUED, "另一筆匯入完成後就會開始"],
  ["starts right away", messages(0), STARTING, "通常幾秒內就會開始"],
  ["a reason added later", { ...messages(0), memoryWaitReason: "later" }, QUEUED, "正在排隊等待記憶整理"],
  ["a server without message counts", {}, QUEUED, "正在排隊等待記憶整理"],
])("tells a queued import why it waits: %s", async (_, state, title, copy) => {
  await mountPage({ ...job("memory_pending", 0, 25), ...state });
  expect(root.querySelector(".ci__section-title")?.textContent).toBe(title);
  expect(root.textContent).toContain(copy);
  expect(root.textContent).not.toMatch(/即將開始|還有 0 筆|已整理/);
});

it("keeps the organised count while a resumed import waits in the queue", async () => {
  await mountPage({ ...job("memory_pending", 16, 25), ...messages(480), memoryWaitReason: "capacity", memoryQueueAhead: 2 });
  expect(root.textContent).toContain("前面還有 2 筆");
  expect(root.querySelector(".ci__chip--accent")?.textContent?.trim()).toBe("已整理 480／共 1,200 則");
});

it("gives each recent chat one line: queue place, organised messages, or merging", () => {
  const chat: ConversationSummary = {
    conversationId: "c", conversationRoleId: "r", conversationTitle: "Chat",
    roleName: "Card", roleAvatar: "", provider: "arkolink", memoryRebuildStatus: "pending", ...messages(480),
  };
  app = createApp(ConversationRows, { chats: [
    { ...chat, conversationId: "1", memoryWaitReason: "capacity", memoryQueueAhead: 3 },
    { ...chat, conversationId: "2", memoryWaitReason: "capacity", memoryQueueAhead: 0 },
    { ...chat, conversationId: "3", memoryRebuildStatus: "running", memoryStage: "reading" },
    { ...chat, conversationId: "4", memoryRebuildStatus: "running", memoryStage: "merging" },
    { ...chat, conversationId: "5", memoryRebuildStatus: "running", memoryCompletedMessages: undefined, memoryCompletedSegments: 36, memoryTotalSegments: 36 },
    { ...chat, conversationId: "6", memoryWaitReason: "own_import" },
    { ...chat, conversationId: "7" },
  ] }).use(i18n);
  app.mount(root);
  expect([...root.querySelectorAll(".conversation__preview")].map(p => p.textContent)).toEqual([
    "排隊中，前面還有 3 筆", "排隊中，下一筆就是這段對話", "已整理 480／共 1,200 則", "正在整合前面的記憶", "正在整理對話記憶",
    "等待中，另一筆匯入完成後開始", "準備開始記憶整理",
  ]);
  const bars = [...root.querySelectorAll("[role=progressbar]")];
  expect(bars.map(b => b.getAttribute("aria-valuenow"))).toEqual([null, null, "40", "40", null, null, null]);
  expect(bars[3].classList).toContain("meter--busy");
});

const never = () => new Promise<never>(() => {});
it.each([
  ["the token is briefly unavailable", () => api.token.mockResolvedValueOnce(null)],
  ["the token never arrives", () => api.token.mockImplementationOnce(never)],
  ["a progress request never answers", () => api.read.mockImplementationOnce(never)],
])("keeps polling in the foreground when %s, without restarting the rebuild", async (_case, stall) => {
  await mountPage({ ...job("memory_running", 16, 25), ...messages(480) });
  vi.useFakeTimers();
  // Start a fresh round under fake timers, then let the next one stall.
  api.read.mockResolvedValueOnce({ ...job("memory_running", 16, 25), ...messages(500) });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
  expect(root.textContent).toContain("已整理 500／共 1,200 則");
  stall();
  api.read.mockResolvedValue({ ...job("memory_running", 20, 25), ...messages(900) });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(root.textContent).toContain("已整理 900／共 1,200 則");
  expect(api.retry).not.toHaveBeenCalled();
});

it("keeps checking a queued job if the session briefly has no token", async () => {
  vi.useFakeTimers();
  await mountPage(job("memory_pending", 16, 17));
  api.token.mockResolvedValueOnce(null);
  api.read.mockResolvedValueOnce({ ...job("memory_running", 20, 25), ...messages(900) });
  await vi.advanceTimersByTimeAsync(6000);
  expect(api.read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(6000);
  expect(root.textContent).toContain("已整理 900／共 1,200 則");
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
  await vi.advanceTimersByTimeAsync(15_000);
  expect(signal.aborted).toBe(true);
  expect(api.read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(6000);
  finish(job("memory_pending", 16, 17));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(root.textContent).toContain("記憶整理完成");
  expect(api.read).toHaveBeenCalledTimes(3);
  expect(api.retry).not.toHaveBeenCalled();
});

it("cancels the prior job on navigation and stops reading on unmount", async () => {
  vi.useFakeTimers();
  const router = await mountPage(job("memory_pending", 16, 17));
  const next = { ...job("memory_running", 20, 25), ...messages(900), importId: "next" };
  api.read.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce(next)
    .mockReturnValueOnce(new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(6000);
  await router.push("/cards/1/import?job=next");
  await vi.advanceTimersByTimeAsync(6000);
  expect(api.read.mock.calls[1][2].aborted).toBe(true);
  expect(root.textContent).toContain("已整理 900／共 1,200 則");
  expect(api.read.mock.calls[3][1]).toBe("next");
  app.unmount();
  expect(api.read.mock.calls[3][2].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(api.read).toHaveBeenCalledTimes(4);
});

it("counts messages on a paused chat and never shows sections", () => {
  const chat: ConversationSummary = {
    conversationId: "c", conversationRoleId: "r", conversationTitle: "Chat",
    roleName: "Card", roleAvatar: "", provider: "arkolink", memoryCompletedSegments: 16,
  };
  app = createApp(ConversationRows, { chats: [
    { ...chat, memoryRebuildStatus: "pending", memoryHeldCredits: 64 },
    { ...chat, conversationId: "r", memoryRebuildStatus: "running", memoryTotalSegments: 25, memoryHeldCredits: 57 },
    { ...chat, conversationId: "f", memoryRebuildStatus: "failed", memoryTotalSegments: 17 },
    { ...chat, conversationId: "m", memoryRebuildStatus: "failed", ...messages(480) },
  ] }).use(i18n);
  app.mount(root);
  const rows = root.querySelectorAll(".conversation");
  expect(rows).toHaveLength(4);
  expect(root.querySelectorAll(".conversation__hold")).toHaveLength(2);
  expect(rows[0].querySelector(".conversation__hold")?.textContent).toContain("預扣中 64 積分");
  expect(rows[1].querySelector(".conversation__hold")?.textContent).toContain("預扣中 57 積分");
  expect(rows[2].textContent).toContain("整理中斷 · 對話紀錄已保存");
  expect(rows[3].textContent).toContain("整理中斷 · 已整理 480／共 1,200 則");
  for (const row of rows) {
    expect(row.textContent).not.toMatch(/%|剩餘|／17|／25|段/);
  }
  expect(root.querySelector("[aria-valuenow]")).toBeNull();
});

it.each([["job", "/cards/7/import?job=job"], [undefined, "/play/7?resume=c"]])("opens a stopped chat on its import page when there is one (%s)", (importJobId, href) => {
  app = createApp(ConversationRows, { chats: [{ provider: "arkolink", conversationId: "c", conversationRoleId: "r", cardNumber: "7", roleName: "Card", roleAvatar: "", memoryRebuildStatus: "failed", memoryErrorCode: "conversation_missing", importJobId }] }).use(i18n);
  app.mount(root);
  expect(root.querySelector(".conversation__link")?.getAttribute("href")).toContain(href);
  expect(root.querySelector(".conversation__continue")?.textContent).not.toContain("繼續");
});

it("adds one line to a slow chat in the list, and stalled wins over delayed", () => {
  const chat = { provider: "arkolink", conversationRoleId: "r", roleName: "Card", roleAvatar: "", memoryRebuildStatus: "running", ...messages(480) };
  app = createApp(ConversationRows, { chats: [{ ...chat, conversationId: "a", memoryDelayed: true }, { ...chat, conversationId: "b", memoryDelayed: true, memoryStalled: true }, { ...chat, conversationId: "c" }] }).use(i18n);
  app.mount(root);
  expect([...root.querySelectorAll(".conversation")].map(r => [...r.querySelectorAll(".conversation__hold")].map(p => p.textContent))).toEqual([["整理時間比預估久，目前仍在進行中。"], ["整理遇到問題，團隊正在處理。"], []]);
  expect(root.textContent).toContain("已整理 480／共 1,200 則");
});
