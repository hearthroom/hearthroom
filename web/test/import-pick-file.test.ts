import { afterEach, expect, it, vi } from "vitest";
import { createApp, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import CardImportPage from "../src/pages/CardImportPage.vue";

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), upload: vi.fn() }));
vi.mock("../src/lib/conv-import", async (original) => ({
  ...(await original<typeof import("../src/lib/conv-import")>()),
  listImportJobs: api.list, createImportJob: api.create, uploadFileResumable: api.upload,
}));
vi.mock("../src/lib/import-closed", () => ({ IMPORTS_CLOSED: false }));
vi.mock("../src/lib/session", () => ({ useSession: () => ({ accessToken: async () => "test" }) }));
vi.mock("../src/lib/play-authorization", () => ({ ensurePlayAuthorization: async () => true }));
vi.mock("../src/lib/play-card", () => ({ resolvePlayCard: async () => ({ number: "1", roleId: "card" }) }));
vi.mock("../src/lib/use-locale", () => ({ useLocalePath: () => ({ locale: ref("zh-Hant"), lp: (s: string) => s }) }));

const root = document.createElement("div");
let app: ReturnType<typeof createApp>;
afterEach(() => { app.unmount(); vi.resetAllMocks(); });

async function open() {
  api.list.mockResolvedValue([]);
  api.create.mockRejectedValue(new Error("stop here"));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/cards/:id/import", component: CardImportPage }, { path: "/:pathMatch(.*)*", component: {} }] });
  await router.push("/cards/1/import");
  app = createApp(CardImportPage).use(i18n).use(router);
  app.mount(root);
  await vi.waitFor(() => expect(root.querySelector("input[type=file]")).not.toBeNull());
}
function pick(file: File) {
  const input = root.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
}
function drop(file: File) {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files: [file] } });
  root.querySelector(".ci__drop")!.dispatchEvent(event);
}
const alert = () => root.querySelector("[role=alert]")?.textContent ?? "";

it("says before picking that this site's own chat files cannot be imported", async () => {
  await open();
  expect(root.querySelector(".ci__drop")!.textContent).toContain("綺夢社匯出的對話檔不能匯入");
});

it.each([
  ["picked", pick, new File(["# 卡"], "卡.md")],
  ["dropped", drop, new File(["# 卡"], "卡.MD ")],
  ["named without an extension", pick, new File(["# 卡"], "卡", { type: "text/markdown" })],
])("refuses a Markdown file %s without uploading it", async (_, give, file) => {
  await open();
  give(file);
  await vi.waitFor(() => expect(alert()).toContain("請改選 MMD 的 .txt 檔"));
  expect(alert()).toContain("綺夢社匯出的對話檔不能匯入");
  await new Promise(done => setTimeout(done));
  expect(api.create).not.toHaveBeenCalled();
});

it("still uploads a text file", async () => {
  await open();
  pick(new File(["[我]: 早安"], "卡.md.txt", { type: "text/plain" }));
  await vi.waitFor(() => expect(api.create).toHaveBeenCalledOnce());
});
