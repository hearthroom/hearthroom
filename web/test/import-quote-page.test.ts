import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { ApiError } from "../src/lib/api";
import { i18n } from "../src/lib/i18n";
import CardImportPage from "../src/pages/CardImportPage.vue";
import type { ConfirmOptions } from "../src/lib/confirm";

vi.mock("../src/lib/import-closed", () => ({ IMPORTS_CLOSED: false }));
const api = vi.hoisted(() => ({ list: vi.fn(), read: vi.fn(), retry: vi.fn(), commit: vi.fn(), cancel: vi.fn(), confirm: vi.fn(), token: vi.fn() }));
vi.mock("../src/lib/conv-import", async (original) => ({
  ...(await original<typeof import("../src/lib/conv-import")>()),
  listImportJobs: api.list, getImportJob: api.read, retryImportJob: api.retry, commitImportJob: api.commit, cancelImportJob: api.cancel,
}));
vi.mock("../src/lib/confirm", async (original) => ({ ...(await original<typeof import("../src/lib/confirm")>()), confirmDialog: api.confirm }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ accessToken: api.token }) }));
vi.mock("../src/lib/library", () => ({ recordConversation: vi.fn() }));
vi.mock("../src/lib/play-authorization", () => ({ ensurePlayAuthorization: async () => true }));
vi.mock("../src/lib/play-card", () => ({ resolvePlayCard: async () => ({ number: "1", roleId: "card" }) }));
vi.mock("../src/lib/use-locale", () => ({ useLocalePath: () => ({ locale: ref("zh-Hant"), lp: (s: string) => s }) }));

const previewJob = (preview = {}, over = {}) => ({
  importId: "job", status: "ready_for_preview", filename: "a.txt",
  preview: { messageCount: 200, estimatedChapters: 8, estimatedCredits: 300, maxCredits: 600, estimatedSeconds: 600, availableCredits: 9000, sufficientBalance: true, totalDiagnostics: 0, memoryModel: "official-deepseek-v4.1-flash", ...preview },
  ...over,
});
const stopped = (over = {}) => ({
  importId: "job", status: "memory_failed", errorCode: "memory_full", memoryResumable: true, conversationId: "c", memoryCompletedSegments: 9,
  memoryActualCredits: 40, memoryRefundedCredits: 300, ...over,
});

const root = document.body.appendChild(document.createElement("div"));
let app: ReturnType<typeof createApp>;
beforeEach(() => { api.token.mockResolvedValue("t"); api.confirm.mockImplementation(async (o: ConfirmOptions) => { await o.onConfirm?.(); return true; }); });
afterEach(() => { if (root.hasChildNodes()) app.unmount(); vi.resetAllMocks(); });

async function mountPage(initial?: unknown) {
  if (initial) api.read.mockResolvedValueOnce(initial);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/cards/:id/import", component: CardImportPage }, { path: "/:pathMatch(.*)*", component: {} }],
  });
  await router.push(initial ? "/cards/1/import?job=job" : "/cards/1/import");
  app = createApp(CardImportPage).use(i18n).use(router);
  app.mount(root);
  await vi.waitFor(() => expect(root.querySelector(".ci__panel")).not.toBeNull());
  return router;
}
const text = () => root.textContent!.replace(/\s+/g, " ");
const primary = () => root.querySelector<HTMLButtonElement>(".ci__actions--primary button.btn--primary");
const quoteRows = () => [...root.querySelectorAll(".ci__quote dt")].map(e => e.textContent);

describe("確認頁", () => {
  it("只列預估時間、預估消耗與上限，不提模型、章節與容量", async () => {
    await mountPage(previewJob());
    expect(quoteRows()).toEqual(["importChat.quote.timeLabel", "importChat.quote.creditsLabel", "importChat.quote.capLabel"].map(k => i18n.global.t(k)));
    expect(text()).not.toMatch(/DeepSeek|模型|章|容量|線路/);
  });

  it("餘額不夠時才說差多少，並給儲值", async () => {
    await mountPage(previewJob({ availableCredits: 100, sufficientBalance: false }));
    expect(root.querySelector(".ci__shortfall")?.textContent).toContain("500");
    expect(root.querySelector('.ci__shortfall a[href="/wallet"]')).not.toBeNull();
    expect(primary()!.disabled).toBe(true);
  });

  it.each([false, true])("依確認時的上限送出，免扣時不授權任何費用，免扣=%s", async memoryWaived => {
    const over = { memoryWaived };
    await mountPage(previewJob({}, over));
    api.commit.mockResolvedValueOnce({ importId: "job", status: "importing" });
    primary()!.click();
    await vi.waitFor(() => expect(api.commit).toHaveBeenCalledWith("t", "job", { title: expect.any(String), branchPolicy: "last_complete", rebuildMemory: true, maxCredits: memoryWaived ? 0 : 600 }));
    const dialog = api.confirm.mock.calls[0][0];
    expect(dialog.title).toBe("開始匯入？");
    expect(dialog.hint).toBeUndefined();
    expect(dialog.message).not.toMatch(/DeepSeek|章|匯出檔/);
  });

  it("換到另一筆預覽後不再提交舊確認框", async () => {
    const router = await mountPage(previewJob());
    api.confirm.mockResolvedValueOnce(false);
    primary()!.click();
    const dialog = api.confirm.mock.calls[0][0] as ConfirmOptions;
    api.read.mockResolvedValueOnce(previewJob({maxCredits: 800}, {importId: "next"}));
    await router.push("/cards/1/import?job=next");
    await vi.waitFor(() => expect(text()).toContain("800 積分"));
    await dialog.onConfirm?.();
    expect(api.commit).not.toHaveBeenCalled();
  });

  it("從匯入首頁找回正在整理的進度，排除歷史完成和已取消項目", async () => {
    const states = ["memory_pending", "memory_running", "memory_failed", "cancelled", "ready"];
    api.list.mockResolvedValueOnce(states.map(status => ({importId: status, filename: status, status})));
    await mountPage();
    expect([...root.querySelectorAll(".ci__job-row strong")].map(e=>e.textContent)).toEqual(states.slice(0,3));
  });

  it.each([null, { maxCredits: 600 }])("點清單預覽時重新讀取報價，不沿用缺漏或過期的清單資料（%j）", async listed => {
    api.list.mockResolvedValueOnce([previewJob({}, { preview: listed })]);
    const router = await mountPage();
    api.read.mockResolvedValueOnce(previewJob({ maxCredits: 777 }));
    root.querySelector<HTMLButtonElement>(".ci__job-row button")!.click();
    await vi.waitFor(() => expect(router.currentRoute.value.query.job).toBe("job"));
    expect(api.read).toHaveBeenCalledTimes(1);
    expect(api.read).toHaveBeenCalledWith("t", "job");
    expect(root.querySelector(".ci__quote")?.textContent).toContain("777 積分");
    expect(api.commit).not.toHaveBeenCalled();
  });

  it("詳情缺報價或讀取暫時失敗時可重讀同一筆，不重傳或送出", async () => {
    await mountPage(previewJob({}, { preview: null }));
    api.read.mockRejectedValueOnce(new ApiError(503, "", "import_unavailable")).mockResolvedValueOnce(previewJob());
    for (const calls of [2, 3]) {
      expect(text()).not.toContain(i18n.global.t("importChat.error.reselectFile"));
      expect(primary()).toBeNull();
      const retry = root.querySelector<HTMLButtonElement>('[role="alert"] button');
      expect(retry?.textContent).toContain(i18n.global.t("state.refresh"));
      retry!.click();
      await vi.waitFor(() => expect(api.read).toHaveBeenCalledTimes(calls));
    }
    expect(api.read.mock.calls.map(([, id]) => id)).toEqual(["job", "job", "job"]);
    expect(root.querySelector(".ci__quote")?.textContent).toContain("600 積分");
    expect(api.commit).not.toHaveBeenCalled();
    expect(api.retry).not.toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it("暫時讀不到單筆詳情仍能返回清單查看其他匯入", async () => {
    api.list.mockResolvedValue([previewJob({}, { preview: null }), { importId: "other", status: "parsing", filename: "b.txt" }]);
    const router = await mountPage();
    api.read.mockRejectedValueOnce(new TypeError("offline"));
    root.querySelector<HTMLButtonElement>(".ci__job-row button")!.click();
    await vi.waitFor(() => expect(root.querySelector('[role="alert"] a[href="/cards/1/import"]')).not.toBeNull());
    root.querySelector<HTMLAnchorElement>('[role="alert"] a[href="/cards/1/import"]')!.click();
    await vi.waitFor(() => expect(root.querySelectorAll(".ci__job-row")).toHaveLength(2));
    root.querySelectorAll<HTMLButtonElement>(".ci__job-row button")[1].click();
    await vi.waitFor(() => expect(router.currentRoute.value.query.job).toBe("other"));
    expect(text()).toContain(i18n.global.t("importChat.parse.title"));
    expect(api.read).toHaveBeenCalledTimes(1);
    expect(api.commit).not.toHaveBeenCalled();
  });

  it("上限變高：重新讀取、留在原頁、講明沒扣點，不自動重送", async () => {
    await mountPage(previewJob());
    api.commit.mockRejectedValueOnce(new ApiError(409, "", "quote_changed"));
    api.read.mockResolvedValueOnce(previewJob({ maxCredits: 777 }));
    primary()!.click();
    // 跟新數字放在一起：玩家按的開始鍵在頁面下方，放頁首他看不到。
    await vi.waitFor(() => expect(root.querySelector('.ci__quote [role="alert"]')?.textContent).toContain("沒有扣積分"));
    expect(root.querySelector(".ci__quote")!.textContent).toContain("777 積分");
    expect(api.commit).toHaveBeenCalledTimes(1);
  });

  it("太長就在開始前擋下，沒有開始按鈕與報價", async () => {
    await mountPage(previewJob({ tooLong: true }));
    expect(root.querySelector("[role=alert]")?.textContent).toContain("沒有扣積分");
    expect(text()).toContain("太長");
    expect(primary()).toBeNull();
    expect(quoteRows()).toEqual([]);
    expect(text()).toContain(i18n.global.t("importChat.error.reselectFile"));
    expect(text()).not.toMatch(/容量|線路|模型/);
  });
});

describe("停住頁", () => {
  it.each(["memory_pending", "memory_running", "memory_failed"])("清單 %s 的續建資格以單筆詳情為準，查看時不自動續建", async status => {
    api.list.mockResolvedValueOnce([stopped({ status, memoryResumable: false })]);
    await mountPage();
    api.read.mockResolvedValueOnce(stopped());
    root.querySelector<HTMLButtonElement>(".ci__job-row button")!.click();
    await vi.waitFor(() => expect(api.read).toHaveBeenCalledWith("t", "job"));
    expect(api.read).toHaveBeenCalledTimes(1);
    expect(primary()).not.toBeNull();
    expect(api.retry).not.toHaveBeenCalled();
    expect(api.commit).not.toHaveBeenCalled();
  });

  it("只要還能續跑就給繼續，不解釋容量", async () => {
    await mountPage(stopped());
    expect(text()).not.toMatch(/容量|線路|模型|9 段/);
    api.retry.mockResolvedValueOnce({ importId: "job", status: "memory_pending" });
    primary()!.click();
    await vi.waitFor(() => expect(api.retry).toHaveBeenCalledWith("t", "job"));
  });

  it.each([{ memoryResumable: false }, { memoryResumable: undefined }])("不能續跑時只說無法繼續並給返回，不給繼續、儲值與原因", async over => {
    await mountPage(stopped({ errorCode: "conversation_missing", ...over }));
    expect(root.querySelector("[role=alert]")?.textContent).toBe("這段對話無法繼續整理。");
    expect([...root.querySelectorAll(".ci__panel a, .ci__panel button")].map(e => e.textContent!.trim())).toEqual(["前往最近對話"]);
  });

  it("繼續時餘額不夠，留在原頁並給儲值", async () => {
    await mountPage(stopped());
    api.retry.mockRejectedValueOnce(new ApiError(402, "", "insufficient_credits"));
    primary()!.click();
    await vi.waitFor(() => expect(root.querySelector('.ci__actions a[href="/wallet"]')).not.toBeNull());
    expect(primary()).not.toBeNull();
  });
});

describe("失敗的匯入", () => {
  it.each(["unsupported_format", "role_unavailable", "conversation_limit_reached", "import_parse_failed", "max_attempts_exceeded"])("都能取消，才不會一直留在未完成清單（%s）", async errorCode => {
    await mountPage({ importId: "job", status: "failed", errorCode, filename: "a.txt", canonicalDeleted: true });
    const cancel = [...root.querySelectorAll<HTMLButtonElement>("button")].filter(b => b.textContent!.trim() === "取消匯入");
    expect(cancel).toHaveLength(1);
    api.cancel.mockResolvedValueOnce({ importId: "job", status: "cancelled" });
    cancel[0].click();
    await vi.waitFor(() => expect(text()).toContain("這筆匯入已取消"));
    expect(api.cancel).toHaveBeenCalledWith("t", "job");
  });

  it("沒有送出取消時講明，不安靜地停在原畫面", async () => {
    await mountPage({ importId: "job", status: "failed", errorCode: "unsupported_format", filename: "a.txt" });
    api.token.mockResolvedValueOnce("");
    [...root.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent!.trim() === "取消匯入")!.click();
    await vi.waitFor(() => expect(root.querySelector(".ci__alert")?.textContent).toBeTruthy());
    expect(api.cancel).not.toHaveBeenCalled();
  });
});

it("整理中與完成頁不提模型與段數", async () => {
  const done = { importId: "job", conversationId: "c", memoryModel: "official-deepseek-v4.1-flash", memoryCompletedSegments: 9, memoryTotalSegments: 9, memoryEstimatedCredits: 300, memoryActualCredits: 40, totalMessages: 200 };
  await mountPage({ ...done, status: "memory_running", memoryHeldCredits: 260, memoryMaxCredits: 600 });
  expect(text()).not.toMatch(/DeepSeek|模型|段記憶|\d 段/);
  // 每個數字只出現一次：已消耗、預估各一列，預扣只在下面那句。
  expect([...root.querySelectorAll(".ci__kv dt")].map(e => e.textContent)).toEqual(["已消耗", "預估消耗"]);
  expect(text().match(/260/g)).toHaveLength(1);
  app.unmount();
  await mountPage({ ...done, status: "ready" });
  expect(text()).not.toMatch(/DeepSeek|模型|段/);
});

it("有一小段沒整理進記憶時，完成頁講明；沒有就不提", async () => {
  const done = { importId: "job", status: "ready", conversationId: "c", memoryTotalSegments: 9, memoryActualCredits: 40, totalMessages: 200 };
  const line = i18n.global.t("importChat.done.partSkipped");
  expect(line).not.toBe("importChat.done.partSkipped");
  await mountPage(done);
  expect(text()).not.toContain(line);
  app.unmount();
  await mountPage({ ...done, memoryPartSkipped: true });
  expect(text()).toContain(line);
});
