import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import CardImportPage from "../src/pages/CardImportPage.vue";
import ConversationRows from "../src/components/ConversationRows.vue";
import type { ConversationSummary } from "../src/lib/library";

const api = vi.hoisted(() => ({ read: vi.fn(), retry: vi.fn() }));
vi.mock("../src/lib/conv-import", async (original) => ({
  ...(await original<typeof import("../src/lib/conv-import")>()),
  getImportJob: api.read,
  retryImportJob: api.retry,
}));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ accessToken: async () => "test" }) }));
vi.mock("../src/lib/play-authorization", () => ({ ensurePlayAuthorization: async () => true }));
vi.mock("../src/lib/play-card", () => ({ resolvePlayCard: async () => ({ number: "1", roleId: "card" }) }));
vi.mock("../src/lib/use-locale", () => ({ useLocalePath: () => ({ locale: ref("zh-Hant"), lp: (s: string) => s }) }));

const job = (status: string, done: number, total: number, errorCode?: string) => ({
  importId: "job", status, memoryCompletedSegments: done, memoryTotalSegments: total,
  memoryActualCredits: 7, memoryEstimatedCredits: 32, errorCode,
});
const root = document.createElement("div");
let app: ReturnType<typeof createApp>;
afterEach(() => {
  app.unmount();
  vi.resetAllMocks();
});

async function mountPage(initial: ReturnType<typeof job>) {
  api.read.mockResolvedValueOnce(initial);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/cards/:id/import", component: CardImportPage }, { path: "/:pathMatch(.*)*", component: {} }],
  });
  await router.push("/cards/1/import?job=job");
  app = createApp(CardImportPage).use(i18n).use(router);
  app.mount(root);
  await vi.waitFor(() => expect(root.querySelector(".ci__panel")).not.toBeNull());
}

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

it("ignores an earlier running poll arriving after a pause for the same job", async () => {
  await mountPage(job("memory_running", 16, 25));
  let finish!: (value: unknown) => void;
  const first = new Promise(resolve => { finish = resolve; });
  api.read.mockReturnValueOnce(first).mockResolvedValueOnce(job("memory_failed", 20, 25, "credit_cap_exceeded"));
  document.dispatchEvent(new Event("visibilitychange"));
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
    { ...chat, conversationId: "r", memoryRebuildStatus: "running", memoryTotalSegments: 25 },
    { ...chat, conversationId: "f", memoryRebuildStatus: "failed", memoryTotalSegments: 17 },
  ] }).use(i18n);
  app.mount(root);
  const rows = root.querySelectorAll(".conversation");
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row.textContent).toContain("16 段");
    expect(row.textContent).not.toMatch(/%|剩餘|／17|／25/);
  }
  expect(root.querySelector("[aria-valuenow]")).toBeNull();
});
