import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import ResourcesPage from "../src/pages/ResourcesPage.vue";
import { confirmState, settleConfirm } from "../src/lib/confirm";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  folders: vi.fn(async () => []),
  remove: vi.fn(async () => {}),
  folder: vi.fn(),
  upload: vi.fn(),
  token: vi.fn(async () => "token"),
  drop: vi.fn(),
  uploadToken: vi.fn(),
  credentials: vi.fn(),
}));
// The picker also probes image generation on mount. Keep that unrelated request local.
vi.mock("../src/lib/media-generation", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/media-generation")>(),
  generationClient: () => ({ models: async () => [] }),
}));
vi.mock("../src/lib/managed-auth", () => ({ dropManagedToken: mocks.drop }));
vi.mock("../src/lib/connections", () => ({
  accountToken: mocks.token,
  connectAccount: vi.fn(),
}));
vi.mock("../src/lib/resource-client", () => ({
  resourceClient: (provider: string, token: string | ((rejected?: string) => Promise<string | null>)) => {
    mocks.credentials(token);
    return {
      list: (q: unknown) => mocks.list(provider, q),
      folders: mocks.folders,
      remove: mocks.remove,
      folder: mocks.folder,
      upload: async (...args: unknown[]) => {
        const value = typeof token === "function" ? await token() : token;
        if (!value) throw new Error("no credentials");
        mocks.uploadToken(value);
        return mocks.upload(...args);
      },
    };
  },
}));
const state = reactive({
  profile: { identities: [{ provider: "arkolink", externalId: 2 }] },
  ensureProfile: async () => {},
});
vi.mock("../src/lib/session", () => ({ useSession: () => state }));
let app: App;
let root: HTMLElement;
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};
const page = (name = "a.png", total = 60) => ({
  items: [
    {
      id: name,
      imageUrl: "https://test/" + name,
      fileName: name,
      kind: "image",
      byteSize: 12,
    },
  ],
  total,
  usedBytes: 12,
  byteQuota: 1024,
  libraryPrefix: "",
  capabilities: {
    kinds: ["image"],
    formats: ["image/png"],
    maxFileBytes: 1024,
    search: true,
    sorts: ["newest", "name"],
    overwrite: false,
  },
});
async function mount(path = "/resources") {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/resources", component: ResourcesPage }],
  });
  await router.push(path);
  root = document.createElement("div");
  document.body.append(root);
  app = createApp({ template: "<RouterView />" }).use(router).use(i18n);
  app.mount(root);
  await flush();
  return router;
}
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  state.profile.identities = [{ provider: "arkolink", externalId: 2 }];
  mocks.list.mockImplementation(async () => page());
  mocks.token.mockResolvedValue("token");
});
afterEach(() => {
  app?.unmount();
  root?.remove();
});
describe("provider resource library", () => {
  it.each([false, true])("preserves the list URLs across 48 + 7 page copies (clipboard denied: %s)", async (denied) => {
    const prefix = "https://assets.example.test/u/u0123456789abcdef0123456789abcdef/";
    const expected = Array.from({ length: 55 }, (_, n) => `${prefix}%E6%B8%AC%E8%A9%A6/avatar-${n + 1}.webp`);
    mocks.list.mockImplementation(async (_provider: string, query: { page: number }) => ({
      ...page(), total: 55,
      libraryPrefix: "https://assets.example.test/u/unrelated-prefix/",
      items: expected.slice((query.page - 1) * 48, query.page * 48).map((imageUrl) => ({
        id: imageUrl, imageUrl, kind: "image", byteSize: 12,
      })),
    }));
    const writeText = denied ? vi.fn().mockRejectedValue(new Error("denied")) : vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await mount();
    const clickButton = async (selector: string, label: string) => {
      const button = [...root.querySelectorAll<HTMLButtonElement>(selector)].find((b) => b.textContent?.trim() === i18n.global.t(label));
      expect(button).toBeDefined();
      button!.click();
      await flush();
    };
    await clickButton(".resource-toolbar button", "res.manage");
    for (const [index, count] of [[0, 48], [1, 7]] as const) {
      expect(root.querySelectorAll("[data-preview]")).toHaveLength(count);
      root.querySelector<HTMLButtonElement>("[data-preview]")!.click();
      await flush();
      expect(document.querySelector<HTMLAnchorElement>('[role="dialog"] a[target="_blank"]')?.getAttribute("href")).toBe(expected[index * 48]);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await flush();
      root.querySelector<HTMLInputElement>(".resource-batch input[type=checkbox]")!.click();
      await flush();
      await clickButton(".resource-batch button", "resource.copySelected");
      const text = expected.slice(index * 48, index * 48 + count).join("\n");
      expect(writeText).toHaveBeenLastCalledWith(text);
      if (denied) expect(root.querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value).toBe(text);
      if (index === 0) {
        root.querySelector<HTMLButtonElement>("[data-next]")!.click();
        await flush();
        expect(root.querySelector<HTMLInputElement>(".resource-batch input[type=checkbox]")!.checked).toBe(false);
      }
    }
  });
  it("keeps the prefix and upload limits folded away until requested", async () => {
    mocks.list.mockResolvedValue({ ...page(), libraryPrefix: "https://assets.example/u/author/" });
    await mount();
    const toggle = root.querySelector<HTMLButtonElement>('[aria-controls="resource-details"]');
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(root.querySelector("#resource-details")).toBeNull();
    expect(root.querySelector(".resource-prefix")).toBeNull();
    toggle!.click();
    await flush();
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(root.querySelector("#resource-details")?.textContent).toContain("PNG");
    expect(root.querySelector(".resource-prefix code")?.textContent).toContain("/u/author/");
    expect(root.querySelector(".resource-prefix button")).not.toBeNull();
    toggle!.click();
    await flush();
    expect(root.querySelector("#resource-details")).toBeNull();
  });
  it("shows each provider's prefix in the details and copies exactly the displayed prefix", async () => {
    state.profile.identities.push({ provider: "retired", externalId: 3 });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    mocks.list.mockImplementation(async (provider: string) => ({
      ...page(), libraryPrefix: `https://assets.example/${provider}/u/test${provider === "arkolink" ? "/" : ""}`,
    }));
    await mount();
    root.querySelector<HTMLButtonElement>('[aria-controls="resource-details"]')!.click();
    await flush();
    const prefix = () => root.querySelector<HTMLElement>(".resource-prefix")!;
    expect(prefix().querySelector("code")?.textContent).toBe("https://assets.example/arkolink/u/test/");
    prefix().querySelector<HTMLButtonElement>("button")!.click();
    await flush();
    expect(writeText).toHaveBeenLastCalledWith("https://assets.example/arkolink/u/test/");
    expect(root.querySelector('[data-provider="retired"]')).toBeNull();
  });
  it("restores a linked sort before capabilities have loaded", async () => {
    await mount("/resources?provider=harbor&sort=name&page=2");
    expect(mocks.list.mock.calls[0][1]).toMatchObject({
      sort: "name",
      page: 2,
    });
  });
  it("auto-selects the only linked provider and exposes inline preview", async () => {
    await mount();
    expect(root.textContent).toContain("Arkolink");
    expect(root.querySelector("[data-provider]")).toBeNull();
    expect(mocks.list.mock.calls[0][0]).toBe("arkolink");
    root.querySelector<HTMLButtonElement>("[data-preview]")!.click();
    await flush();
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
  });
  it("ignores a retired provider URL", async () => {
    state.profile.identities.push({ provider: "retired", externalId: 3 });
    await mount("/resources?provider=retired");
    expect(mocks.list.mock.calls[0][0]).toBe("arkolink");
  });
  it("keeps the current page on failure and retries without skipping", async () => {
    const router = await mount();
    mocks.list.mockRejectedValueOnce(new Error("offline"));
    root.querySelector<HTMLButtonElement>("[data-next]")!.click();
    await flush();
    expect(router.currentRoute.value.query.page ?? "1").toBe("1");
    root.querySelector<HTMLButtonElement>("[data-next]")!.click();
    await flush();
    expect(mocks.list.mock.calls.at(-1)?.[1].page).toBe(2);
    expect(router.currentRoute.value.query.page).toBe("2");
  });
});

it("uses server search across the collection and keeps capability controls while loading", async () => {
  await mount();
  const field = root.querySelector<HTMLInputElement>(".resource-search input")!;
  field.value = "forest";
  field.dispatchEvent(new Event("input"));
  field
    .closest("form")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await flush();
  expect(mocks.list.mock.calls.at(-1)?.[1]).toMatchObject({
    q: "forest",
    page: 1,
    sort: "newest",
  });
  expect(root.querySelector(".resource-search")).not.toBeNull();
});
it("clears selections when changing pages", async () => {
  await mount();
  [...root.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent?.trim() === "管理")!
    .click();
  await flush();
  root.querySelector<HTMLInputElement>(".resource-check")!.click();
  await flush();
  expect(root.textContent).toContain("已選 1");
  root.querySelector<HTMLButtonElement>("[data-next]")!.click();
  await flush();
  expect(root.querySelector<HTMLInputElement>(".resource-check")?.checked).toBe(
    false,
  );
});
it("does not show an empty library or zero capacity when authorization expires", async () => {
  mocks.token.mockResolvedValueOnce(null as any);
  await mount();
  expect(root.textContent).toContain("重新連結");
  expect(root.textContent).toContain("尚未取得");
  expect(mocks.list).not.toHaveBeenCalled();
  expect(root.querySelector(".resource-content .empty")).toBeNull();
});
it("retries only failed upload entries", async () => {
  await mount();
  mocks.upload
    .mockResolvedValueOnce("ok")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce("ok");
  const input = root.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", {
    value: [
      new File(["a"], "a.png", { type: "image/png" }),
      new File(["b"], "b.png", { type: "image/png" }),
    ],
  });
  input.dispatchEvent(new Event("change"));
  await flush();
  expect(mocks.upload).toHaveBeenCalledTimes(2);
  [...root.querySelectorAll<HTMLButtonElement>("button")]
    .find((b) => b.textContent?.trim() === "重試失敗檔案")!
    .click();
  await flush();
  expect(mocks.upload).toHaveBeenCalledTimes(3);
  expect(mocks.upload.mock.calls[2][0].name).toBe("b.png");
});

it("obtains current credentials for failed-only retry while preserving the original file and folder", async () => {
  mocks.folders.mockResolvedValueOnce([{ folderId: "f1", name: "1014", imageCount: 0 }] as any);
  await mount("/resources?folder=f1");
  const files = [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.png", { type: "image/png" })];
  mocks.upload.mockResolvedValueOnce("ok").mockRejectedValueOnce(new Error("expired")).mockResolvedValueOnce("ok");
  const input = root.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { value: files });
  input.dispatchEvent(new Event("change"));
  await flush();
  mocks.token.mockClear().mockResolvedValue("renewed");
  [...root.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === "重試失敗檔案")!.click();
  await flush();
  expect(mocks.token).toHaveBeenCalledWith("arkolink", 2, { verifyManaged: true });
  expect(mocks.upload).toHaveBeenCalledTimes(3);
  expect(mocks.uploadToken).toHaveBeenLastCalledWith("renewed");
  expect(mocks.upload.mock.calls[2][0]).toBe(mocks.upload.mock.calls[1][0]);
  expect(mocks.upload.mock.calls[2][1]).toEqual(["f1"]);
});

it("does not resume an upload under a different linked account", async () => {
  await mount();
  let finish!: () => void;
  mocks.upload.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const input = root.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { value: [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.png", { type: "image/png" })] });
  input.dispatchEvent(new Event("change"));
  await flush();
  state.profile.identities = [{ provider: "arkolink", externalId: 99 }];
  finish();
  await flush();
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(root.querySelector(".upload-list")?.textContent).toContain("登入已失效");
});

it("invalidates only the rejected credential before requesting the same account again", async () => {
  await mount();
  const credentials = mocks.credentials.mock.calls.at(-1)![0];
  mocks.token.mockResolvedValueOnce("renewed");
  await expect(credentials("expired")).resolves.toBe("renewed");
  expect(mocks.drop).toHaveBeenCalledWith("arkolink", "expired");
  expect(mocks.token).toHaveBeenLastCalledWith("arkolink", 2, { verifyManaged: true });
});

it("discards credentials when the account changes during renewal", async () => {
  await mount();
  const credentials = mocks.credentials.mock.calls.at(-1)![0];
  let finish!: (value: string) => void;
  mocks.token.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = credentials();
  state.profile.identities = [{ provider: "arkolink", externalId: 99 }];
  finish("other-account-token");
  await expect(pending).rejects.toMatchObject({ status: 401 });
});

it("uploads a thousand directory files with authored paths after one overwrite confirmation", async () => {
  mocks.list.mockImplementation(async () => ({ ...page(), libraryPrefix:"https://assets.test/u/author", capabilities:{...page().capabilities,overwrite:true,relativePaths:true} }));
  mocks.upload.mockResolvedValue("ok");
  await mount();
  const input=root.querySelector<HTMLInputElement>("input[webkitdirectory]")!;
  expect(input).not.toBeNull();
  const files=Array.from({length:1000},(_,i)=>{
    const file=new File(["x"],`image-${i%100}.png`,{type:"image/png"});
    Object.defineProperty(file,"webkitRelativePath",{value:`my-card/scene-${Math.floor(i/100)}/${file.name}`});
    return file;
  });
  Object.defineProperty(input,"files",{value:files});
  input.dispatchEvent(new Event("change"));
  await flush();
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(confirmState.current?.danger).toBe(true);
  settleConfirm(true);
  await flush();
  expect(mocks.upload).toHaveBeenCalledTimes(1000);
  expect(mocks.upload.mock.calls[999][0].webkitRelativePath).toBe("my-card/scene-9/image-99.png");
  expect(root.textContent).toContain("my-card/scene-9/image-99.png");
  expect(root.querySelectorAll(".upload-list li").length).toBeGreaterThan(0);
  expect(root.querySelectorAll(".upload-list li").length).toBeLessThanOrEqual(24);
}, 30_000);

it("takes code, data and SVG files and turns a QuickTime video away before uploading", async () => {
  const formats = ["image/png", "image/svg+xml", "video/mp4", "text/javascript", "application/wasm", "application/json"];
  mocks.list.mockImplementation(async () => ({
    ...page(),
    capabilities: { ...page().capabilities, kinds: ["image", "video", "code", "data"], formats, maxFileBytes: 1 << 20 },
  }));
  mocks.upload.mockResolvedValue("ok");
  await mount();
  const tabs = [...root.querySelectorAll<HTMLButtonElement>("[role=tab]")].map((b) => b.textContent?.trim());
  expect(tabs).toContain(i18n.global.t("res.kind.code"));
  expect(tabs).toContain(i18n.global.t("res.kind.data"));
  expect(tabs.some((label) => label?.startsWith("res.kind"))).toBe(false);
  root.querySelector<HTMLButtonElement>('[aria-controls="resource-details"]')!.click();
  await flush();
  const rules = root.querySelector("#resource-details")!.textContent!;
  for (const label of ["SVG", "JS", "WASM", "JSON"]) expect(rules).toContain(label);
  expect(rules).not.toContain("JAVASCRIPT");
  const input = root.querySelector<HTMLInputElement>("input[type=file]:not([webkitdirectory])")!;
  for (const ext of [".js", ".mjs", ".wasm", ".json", ".svg"]) expect(input.accept.split(",")).toContain(ext);
  Object.defineProperty(input, "files", {
    value: [
      new File(["export {}"], "engine.mjs"),
      new File(["{}"], "save.json", { type: "application/json" }),
      new File(["x"], "build.data"), new File(["x"], "build.data.br"),
      new File(["x"], "clip.mov", { type: "video/quicktime" }),
    ],
  });
  input.dispatchEvent(new Event("change"));
  await flush();
  expect(mocks.upload.mock.calls.map((c) => c[0].name)).toEqual(["engine.mjs", "save.json"]);
  expect(root.textContent).toContain(i18n.global.t("res.error.mov"));
  expect(root.textContent).toContain(i18n.global.t("res.error.unityDisabled"));
  expect(root.textContent).toContain("Compression Format");
  root.querySelector<HTMLButtonElement>(".upload-list header .btn:not(.btn--ghost)")?.click();
  await flush();
  expect(mocks.upload.mock.calls.map((c) => c[0].name)).not.toContain("build.data.br");
  expect(root.textContent).toContain("Compression Format");
});

it.each([undefined, false, "true", true])("checks the actual write flag on both picker and drop (%s)", async flag => {
  mocks.list.mockResolvedValue({ ...page(), capabilities: { ...page().capabilities, formats: ["image/png","image/vnd.radiance"], engineAssetWrites: flag === undefined ? undefined : { hdr: flag } } });
  await mount();
  const input = root.querySelector<HTMLInputElement>("input[type=file]")!;
  expect(input.accept.includes(".hdr")).toBe(flag === true);
  const files = [new File(["#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\nABCD"], "sun.HDR")];
  for (const drop of [true,false]) {
    if (drop) root.querySelector(".resources")!.dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { files } }));
    else {
      Object.defineProperty(input, "files", { value: files });
      input.dispatchEvent(new Event("change"));
    }
    await flush();
    if (flag === true) {
      expect(confirmState.current?.message).toContain(i18n.global.t("res.engine.rights"));
      settleConfirm(true);
      await flush();
    } else {
      expect(root.querySelector(".upload-list")?.textContent).toContain(i18n.global.t("res.error.engineDisabled"));
      expect(root.querySelector(".upload-list button.btn--primary")).toBeNull();
    }
  }
  expect(mocks.upload).toHaveBeenCalledTimes(flag === true ? 2 : 0);
});

it.each([true, false, undefined])("presents native VRM terms on GLB without loading the license (%s)", async allowed => {
  mocks.list.mockResolvedValue({ ...page(), capabilities: { ...page().capabilities, overwrite:true, formats: ["model/gltf-binary"], engineAssetWrites: {glb:true} } });
  await mount();
  const meta = {authors:["Example"], licenseUrl:"https://license.test/", contactInformation:"private", avatarPermission:"everyone", commercialUsage:"personalNonProfit", modification:"allowModificationRedistribution", allowRedistribution:allowed};
  const legacy = {author:"Everyone", texture:-1, allowedUserName:"OnlyAuthor", commercialUssageName:"Allow", licenseName:"CC_BY"};
  const json = new TextEncoder().encode(JSON.stringify({asset:{version:"2.0"},extensions:{
    VRM:{specVersion:"0.0",meta:legacy}, VRMC_vrm:{specVersion:"1.0",meta},
  }}));
  const bytes = new Uint8Array(20 + Math.ceil(json.length/4)*4).fill(32);
  const view = new DataView(bytes.buffer);
  [0x46546c67,2,bytes.length,bytes.length-20,0x4e4f534a].forEach((n,i)=>view.setUint32(i*4,n,true));
  bytes.set(json,20);
  const files = [new File([bytes],"avatar.glb")];
  root.querySelector(".resources")!.dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { files } }));
  await flush();
  const text = allowed === false ? root.querySelector(".upload-list")?.textContent : confirmState.current?.message;
  expect(text).toContain("Example");
  expect(text).toContain("https://license.test/");
  expect(text).not.toContain("private");
  expect(text).not.toContain("personalNonProfit");
  expect(text).not.toContain("OnlyAuthor");
  expect(text).not.toContain("-1");
  expect(text).toContain("CC_BY");
  expect(text).toContain(i18n.global.t("res.engine.author") + " · Everyone");
  expect(text).toContain(i18n.global.t("res.engine.user.onlyAuthor"));
  expect(text).toContain(i18n.global.t("res.engine.commercialUssageName") + " · " + i18n.global.t("res.engine.allowed"));
  expect(text).toContain(i18n.global.t("res.engine.user.everyone"));
  expect(text).toContain(i18n.global.t("res.engine.commercial.nonProfit"));
  expect(text).toContain(i18n.global.t("res.engine.mod.redistribute"));
  if (allowed === false) expect(text).toContain(i18n.global.t("res.error.engineRights"));
  else {
    if(allowed === undefined) expect(text).toContain(i18n.global.t("res.engine.missing"));
    settleConfirm(allowed === true);
    await flush();
  }
  expect(mocks.upload).toHaveBeenCalledTimes(allowed === true ? 1 : 0);
});

it.each(["avatar.vrm", "avatar.glb"])("blocks VRM 0.x Redistribution_Prohibited on %s and shows the localized license term", async filename => {
  mocks.list.mockResolvedValue({
    ...page(),
    capabilities: {
      ...page().capabilities,
      overwrite: true,
      formats: ["model/gltf-binary", "application/x-vrm"],
      engineAssetWrites: { glb: true, vrm: true },
    },
  });
  await mount();
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0" },
    extensions: { VRM: { specVersion: "0.0", meta: { author: "Creator", licenseName: "Redistribution_Prohibited" } } },
  }));
  const bytes = new Uint8Array(20 + Math.ceil(json.length / 4) * 4).fill(32);
  const view = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.length, bytes.length - 20, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  bytes.set(json, 20);
  const files = [new File([bytes], filename)];
  root.querySelector(".resources")!.dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { files } }));
  await flush();
  const text = root.querySelector(".upload-list")?.textContent ?? "";
  expect(text).toContain(i18n.global.t("res.error.engineRights"));
  expect(text).toContain(i18n.global.t("res.engine.license.noRedistribute"));
  expect(mocks.upload).not.toHaveBeenCalled();
});
