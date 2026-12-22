import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { ApiError } from "../src/lib/api";
import { i18n } from "../src/lib/i18n";
import { siteLinksKey } from "../src/lib/site-links";
import CardImportPage from "../src/pages/CardImportPage.vue";
import type { ConfirmOptions } from "../src/lib/confirm";

const api = vi.hoisted(() => ({ read: vi.fn(), retry: vi.fn(), commit: vi.fn(), confirm: vi.fn() }));
vi.mock("../src/lib/conv-import", async (original) => ({
  ...(await original<typeof import("../src/lib/conv-import")>()),
  getImportJob: api.read, retryImportJob: api.retry, commitImportJob: api.commit,
}));
vi.mock("../src/lib/confirm", async (original) => ({ ...(await original<typeof import("../src/lib/confirm")>()), confirmDialog: api.confirm }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ accessToken: async () => "t" }) }));
vi.mock("../src/lib/play-authorization", () => ({ ensurePlayAuthorization: async () => true }));
vi.mock("../src/lib/play-card", () => ({ resolvePlayCard: async () => ({ number: "1", roleId: "card" }) }));
vi.mock("../src/lib/use-locale", () => ({ useLocalePath: () => ({ locale: ref("zh-Hant"), lp: (s: string) => s }) }));

const previewJob = (preview = {}, over = {}) => ({
  importId: "job", status: "ready_for_preview", filename: "a.txt",
  preview: { messageCount: 200, estimatedChapters: 8, estimatedCredits: 300, maxCredits: 600, estimatedSeconds: 600, availableCredits: 9000, sufficientBalance: true, totalDiagnostics: 0, memoryModel: "official-deepseek-v4.1-flash", ...preview },
  ...over,
});
const stopped = (over = {}) => ({
  importId: "job", status: "memory_failed", errorCode: "memory_full", conversationId: "c", memoryCompletedSegments: 9,
  memoryActualCredits: 40, memoryRefundedCredits: 300, ...over,
});

const root = document.body.appendChild(document.createElement("div"));
let app: ReturnType<typeof createApp>;
beforeEach(() => { api.confirm.mockImplementation(async (o: ConfirmOptions) => { await o.onConfirm?.(); return true; }); });
afterEach(() => { if (root.hasChildNodes()) app.unmount(); vi.resetAllMocks(); });

async function mountPage(initial: unknown, discordInvite: string | null = "https://discord.gg/x") {
  api.read.mockResolvedValueOnce(initial);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/cards/:id/import", component: CardImportPage }, { path: "/:pathMatch(.*)*", component: {} }],
  });
  await router.push("/cards/1/import?job=job");
  app = createApp(CardImportPage).use(i18n).use(router).provide(siteLinksKey, ref({ discordInvite }) as never);
  app.mount(root);
  await vi.waitFor(() => expect(root.querySelector(".ci__panel")).not.toBeNull());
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

  it.each([{}, { memoryWaived: true }])("送出畫面上的上限，不送容量", async over => {
    await mountPage(previewJob({}, over));
    api.commit.mockResolvedValueOnce({ importId: "job", status: "importing" });
    primary()!.click();
    await vi.waitFor(() => expect(api.commit).toHaveBeenCalledWith("t", "job", { title: expect.any(String), branchPolicy: "last_complete", rebuildMemory: true, maxCredits: 600 }));
    const dialog = api.confirm.mock.calls[0][0];
    expect(dialog.title).toBe("開始匯入？");
    expect(dialog.hint).toBeUndefined();
    expect(dialog.message).not.toMatch(/DeepSeek|章|匯出檔/);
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
  it("只要還能續跑就給繼續，不解釋容量", async () => {
    await mountPage(stopped());
    expect(text()).not.toMatch(/容量|線路|模型|9 段/);
    api.retry.mockResolvedValueOnce({ importId: "job", status: "memory_pending" });
    primary()!.click();
    await vi.waitFor(() => expect(api.retry).toHaveBeenCalledWith("t", "job"));
  });

  it("續跑也沒用時不給繼續，改請玩家聯絡團隊，仍可先看紀錄", async () => {
    await mountPage(stopped({ memoryResumable: false }));
    expect(text()).not.toMatch(/容量/);
    expect(primary()).toBeNull();
    expect(root.querySelector<HTMLAnchorElement>('.ci__actions a[href="https://discord.gg/x"]')?.textContent).toContain("聯絡團隊");
    expect(text()).toContain(i18n.global.t("importChat.rebuild.readHistory"));
    app.unmount();
    await mountPage(stopped({ memoryResumable: false }), null);
    expect(root.querySelector('a[href*="discord"]')).toBeNull();
    expect(text()).toContain("Discord");
  });

  it("繼續時餘額不夠，留在原頁並給儲值", async () => {
    await mountPage(stopped());
    api.retry.mockRejectedValueOnce(new ApiError(402, "", "insufficient_credits"));
    primary()!.click();
    await vi.waitFor(() => expect(root.querySelector('.ci__actions a[href="/wallet"]')).not.toBeNull());
    expect(primary()).not.toBeNull();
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
