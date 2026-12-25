import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import { i18n, loadLocale } from "../src/lib/i18n";
import { useSession } from "../src/lib/session";
import { setProvider } from "../src/lib/provider";
import ResourcesPage from "../src/pages/ResourcesPage.vue";
import { ApiError } from "../src/lib/api";
import { confirmState, settleConfirm } from "../src/lib/confirm";

// 我的資源頁：資料夾以路徑名歸類成樹，進夾看相對檔名，整批複製網址。
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  folders: vi.fn(),
  folder: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  token: vi.fn(),
}));
vi.mock("../src/lib/connections", () => ({ accountToken: mocks.token, connectAccount: vi.fn() }));
vi.mock("../src/lib/resource-client", () => ({
  resourceClient: () => ({
    list: mocks.list,
    folders: mocks.folders,
    folder: mocks.folder,
    upload: mocks.upload,
    remove: mocks.remove,
  }),
}));

const capabilities: Record<string, unknown> = {
  kinds: ["image", "font"],
  formats: ["image/png", "image/webp"],
  maxFileBytes: 104857600,
  search: true,
  sorts: ["newest", "oldest", "name", "size"],
  overwrite: true,
  relativePaths: true,
};
const file = (id: string, fileName: string) => ({
  id,
  fileName,
  imageUrl: `https://assets.example.test/u/u1/${fileName}`,
  kind: "image",
  mimeType: "image/webp",
  byteSize: 1024,
});
// 真實資料的形狀：card/art 與 card/art/blur 各有自己的夾，card 本身沒有。
const folders = [
  { folderId: "f-art", name: "card/art", imageCount: 2 },
  { folderId: "f-blur", name: "card/art/blur", imageCount: 1 },
  { folderId: "f-misc", name: "misc", imageCount: 1 },
];
const pages: Record<string, ReturnType<typeof file>[]> = {
  unfiled: [file("loose", "loose.png")],
  all: [file("loose", "loose.png"), file("a1", "card/art/a.webp"), file("a2", "card/art/b.webp"), file("b1", "card/art/blur/a.webp"), file("m1", "misc/m.png")],
  "f-art": [file("a1", "card/art/a.webp"), file("a2", "card/art/b.webp")],
  "f-blur": [file("b1", "card/art/blur/a.webp")],
  "f-misc": [file("m1", "misc/m.png")],
};

let app: ReturnType<typeof createApp>;
let root: HTMLElement;
afterEach(() => {
  app?.unmount();
  root?.remove();
  vi.clearAllMocks();
});
const settle = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
  await nextTick();
};
async function mount(path = "/resources") {
  setProvider("arkolink");
  await loadLocale("en");
  i18n.global.locale.value = "en";
  mocks.token.mockResolvedValue("token-harbor");
  mocks.folders.mockResolvedValue(folders);
  mocks.list.mockImplementation(async (q: { scope: string; folderId?: string; q?: string }) => {
    let items = q.scope === "all" ? pages.all! : q.scope === "unfiled" ? pages.unfiled! : (pages[q.folderId!] ?? []);
    if (q.q) items = items.filter((r) => r.fileName.includes(q.q!));
    return { items, total: items.length, usedBytes: 10, byteQuota: 100, libraryPrefix: "https://assets.example.test/u/u1/", capabilities };
  });
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSession();
  session.me = { accountNumId: 7, nickName: "Fixture", avatar: "" };
  session.profile = { identities: [{ provider: "arkolink", externalId: 7 }] } as never;
  session.ensureProfile = async () => {};
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/resources", component: ResourcesPage }] });
  await router.push(path);
  root = document.createElement("div");
  document.body.append(root);
  app = createApp(ResourcesPage).use(pinia).use(router).use(i18n);
  app.mount(root);
  await settle();
  return router;
}
const texts = (sel: string) => [...root.querySelectorAll(sel)].map((e) => e.textContent?.trim());
const click = (sel: string, text: string) => {
  const el = [...root.querySelectorAll<HTMLButtonElement>(sel)].find((b) => b.textContent?.trim() === text);
  expect(el, `${sel} "${text}"`).toBeTruthy();
  el!.click();
};

const rows = () =>
  [...root.querySelectorAll(".resource-table tbody tr")].map(
    (r) => (r.classList.contains("row-folder") ? "d:" : "f:") + r.querySelector(".row-name")?.textContent?.trim(),
  );
const openRow = (label: string) => click(".resource-table .row-name", label);

it("lands on a file-manager view: folders first, loose files below, no thumbnails", async () => {
  await mount();
  expect(mocks.list.mock.lastCall?.[0]).toMatchObject({ scope: "unfiled" });
  expect(rows()).toEqual(["d:card", "d:misc", "f:loose.png"]);
  expect(root.querySelector(".resource-table img")).toBeNull();
  expect(root.querySelector(".resource-sidebar")).toBeNull();
});

it("opens a folder with a breadcrumb, child folders first and names relative to that folder", async () => {
  await mount();
  openRow("card");
  await settle();
  // card exists only as a path: it lists its subfolders, and nothing else
  expect(rows()).toEqual(["d:art"]);
  expect(root.querySelector(".resource-pager")).toBeNull();
  openRow("art");
  await settle();
  expect(mocks.list.mock.lastCall?.[0]).toMatchObject({ scope: "folder", folderId: "f-art" });
  expect(texts(".resource-crumbs .crumb")).toEqual(["All files", "card", "art"]);
  expect(rows()).toEqual(["d:blur", "f:a.webp", "f:b.webp"]);
  openRow("blur");
  await settle();
  expect(mocks.list.mock.lastCall?.[0]).toMatchObject({ scope: "folder", folderId: "f-blur" });
  expect(rows()).toEqual(["f:a.webp"]);
  expect(texts(".resource-path-actions button")).toContain("Rename");
  click(".resource-crumbs .crumb", "All files");
  await settle();
  expect(mocks.list.mock.lastCall?.[0]).toMatchObject({ scope: "unfiled" });
});

it("searches across every file with full paths, and copies the selected URLs in one go", async () => {
  await mount();
  const input = root.querySelector(".resource-search input") as HTMLInputElement;
  input.value = "a.webp";
  input.dispatchEvent(new Event("input"));
  click(".resource-search button", "Search");
  await settle();
  expect(mocks.list.mock.lastCall?.[0]).toMatchObject({ scope: "all", q: "a.webp" });
  expect(rows()).toEqual(["f:card/art/a.webp", "f:card/art/blur/a.webp"]);
  expect(root.textContent).toContain("Results from all files");
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  click(".resource-toolbar button", "Manage");
  await settle();
  (root.querySelector(".resource-batch input[type=checkbox]") as HTMLInputElement).click();
  await settle();
  click(".resource-batch button", "Copy selected URLs");
  await settle();
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText.mock.calls[0]![0].split("\n")).toHaveLength(2);
  expect(root.textContent).toContain("Copied 2 URLs");
});

// 這個資源庫裡改名會連網址一起改：先試算，講清楚哪些卡片會壞掉，作者同意才真的搬。
it("previews a rename that moves URLs and names the cards that still use the old ones", async () => {
  capabilities.moves = true;
  try {
    mocks.folder.mockImplementation(async (action: string, body: Record<string, unknown>) =>
      action === "rename" && body.dryRun ? { moved: 3, usedBy: [{ name: "Faces", published: true }], usedByExtensions: [{ workshopId: "w1", name: "Night shift", published: true, reason: "public" }] } : { moved: 3 },
    );
    await mount();
    openRow("card");
    await settle();
    // card exists only as a path, yet it can still be renamed
    click(".resource-path-actions button", "Rename");
    await settle();
    const input = root.querySelector(".folder-form input") as HTMLInputElement;
    expect(input.value).toBe("card");
    input.value = "story";
    input.dispatchEvent(new Event("input"));
    (root.querySelector(".folder-form") as HTMLFormElement).dispatchEvent(new Event("submit"));
    await settle();
    expect(mocks.folder).toHaveBeenCalledTimes(1);
    expect(mocks.folder.mock.calls[0]).toEqual(["rename", { path: "card", name: "story", dryRun: true }]);
    expect(confirmState.current?.title).toContain("story");
    expect(confirmState.current?.message).toContain("3 files");
    expect(confirmState.current?.items).toEqual([{ name: "Faces", note: "Public" }, { name: "Night shift", note: "Extension on another author’s card: Public" }]);
    expect(confirmState.current?.hint).toContain("right away");
    expect(confirmState.current?.danger).toBe(true);
    settleConfirm(true);
    await settle();
    expect(mocks.folder.mock.calls[1]).toEqual(["rename", { path: "card", name: "story", confirm: true }]);
  } finally {
    delete capabilities.moves;
  }
});

// 整個資料夾的網址一次複製：含子夾、跟著類型分頁。
const copyAll = () => root.querySelector<HTMLButtonElement>(".copy-folder");
const clipboard = (writeText = vi.fn().mockResolvedValue(undefined)) => {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
};
const url = (name: string) => `https://assets.example.test/u/u1/${name}`;

it("offers to copy a whole folder only inside one, also where it exists only as a path", async () => {
  await mount();
  expect(copyAll()).toBeNull();
  openRow("card");
  await settle();
  expect(texts(".resource-path-actions button")).toEqual(["Copy all URLs"]);
  const writeText = clipboard();
  copyAll()!.click();
  await settle();
  expect(writeText).toHaveBeenCalledWith([url("card/art/a.webp"), url("card/art/b.webp"), url("card/art/blur/a.webp")].join("\n"));
  expect(root.textContent).toContain("Copied 3 URLs");
  const input = root.querySelector(".resource-search input") as HTMLInputElement;
  input.value = "a.webp";
  input.dispatchEvent(new Event("input"));
  click(".resource-search button", "Search");
  await settle();
  expect(copyAll()).toBeNull();
});

it("copies the type the author is looking at, and leaves the clipboard alone when none matches", async () => {
  await mount("/resources?folder=f-art&kind=image");
  const answer = mocks.list.getMockImplementation()!;
  const writeText = clipboard();
  copyAll()!.click();
  await settle();
  expect(mocks.list.mock.lastCall?.[0]).toMatchObject({ kind: "image", folderId: "f-blur" });
  expect(writeText).toHaveBeenCalledTimes(1);
  mocks.list.mockImplementation(async (q) => ({ ...(await answer(q)), items: [], total: 0 }));
  copyAll()!.click();
  await settle();
  expect(root.querySelector(".notice")?.textContent).toBe(i18n.global.t("res.empty"));
  expect(writeText).toHaveBeenCalledTimes(1);
  // 換到別的類型，上一次的「沒有檔案」不能留在滿滿的清單上面
  mocks.list.mockImplementation(answer);
  root.querySelector<HTMLButtonElement>(".resource-toolbar .seg__item")!.click();
  await settle();
  expect(root.querySelector(".notice")).toBeNull();
});

it("claims the clipboard at the click, before the files have been read", async () => {
  await mount("/resources?folder=f-art");
  const write = vi.fn(async (items: { data: Record<string, Promise<Blob>> }[]) => { await items[0]!.data["text/plain"]; });
  vi.stubGlobal("ClipboardItem", class { constructor(public data: Record<string, Promise<Blob>>) {} });
  Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });
  try {
    copyAll()!.click();
    expect(write).toHaveBeenCalledTimes(1);
    await settle();
    expect(root.textContent).toContain("Copied 3 URLs");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("asks for a new sign-in when the session has expired", async () => {
  await mount("/resources?folder=f-art");
  const writeText = clipboard();
  mocks.list.mockRejectedValue(new ApiError(401, "expired"));
  copyAll()!.click();
  await settle();
  expect(texts(".notice--error button")).toEqual([i18n.global.t("resource.reconnect")]);
  expect(writeText).not.toHaveBeenCalled();
});

it("keeps the reload button of a folder that failed to load", async () => {
  await mount();
  mocks.list.mockRejectedValue(new Error("offline"));
  openRow("misc");
  await settle();
  copyAll()!.click();
  await settle();
  expect(root.textContent).toContain("offline");
  expect(root.textContent).toContain(i18n.global.t("resource.copyFailed"));
});

it("copies nothing after a failed page, and Retry copies the folder again", async () => {
  await mount("/resources?folder=f-art");
  const writeText = clipboard();
  const answer = mocks.list.getMockImplementation()!;
  mocks.list.mockImplementation(async (q) => {
    if (q.folderId === "f-blur") throw new Error("offline");
    return answer(q);
  });
  copyAll()!.click();
  await settle();
  expect(writeText).not.toHaveBeenCalled();
  expect(root.querySelector(".notice--error")?.textContent).toContain(i18n.global.t("resource.copyFailed"));
  mocks.list.mockImplementation(answer);
  click(".notice--error button", "Retry");
  await settle();
  expect(writeText.mock.calls[0]![0].split("\n")).toHaveLength(3);
  expect(root.querySelector(".notice--error")).toBeNull();
});

it.each([
  ["opens another folder", () => openRow("blur")],
  ["switches the type", () => click(".resource-toolbar .seg__item", "Images")],
  ["leaves the page", () => app.unmount()],
  ["deletes files", async () => {
    click(".resource-toolbar button", "Manage");
    await settle();
    (root.querySelector(".resource-batch input[type=checkbox]") as HTMLInputElement).click();
    await settle();
    root.querySelector<HTMLButtonElement>(".resource-batch .btn--danger")!.click();
  }],
])("drops a copy when the author %s", async (_, leave) => {
  await mount("/resources?folder=f-art");
  const writeText = clipboard();
  const answer = mocks.list.getMockImplementation()!;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  mocks.list.mockImplementation(async (q) => {
    if (q.pageSize === 100) await gate;
    return answer(q);
  });
  copyAll()!.click();
  await settle();
  const [copy, rename, remove] = [...root.querySelectorAll<HTMLButtonElement>(".resource-path-actions button")];
  expect([copy!.disabled, rename!.disabled, remove!.disabled]).toEqual([true, true, true]);
  await leave();
  release();
  await settle();
  expect(writeText).not.toHaveBeenCalled();
  expect(root.textContent).not.toContain("Copied");
});

it("shows the URLs already selected, under the path, when the browser refuses the clipboard", async () => {
  await mount("/resources?folder=f-art");
  clipboard(vi.fn().mockRejectedValue(new Error("denied")));
  copyAll()!.click();
  await settle();
  const box = root.querySelector<HTMLTextAreaElement>(".resource-path textarea")!;
  expect(box.value.split("\n")).toHaveLength(3);
  expect(document.activeElement).toBe(box);
  expect([box.selectionStart, box.selectionEnd]).toEqual([0, box.value.length]);
  expect(root.querySelector(".resource-path")!.textContent).toContain(i18n.global.t("resource.copyManualMany"));
  expect(root.querySelectorAll("textarea")).toHaveLength(1);
  openRow("blur");
  await settle();
  expect(root.querySelector("textarea")).toBeNull();
});
