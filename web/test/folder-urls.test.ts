import { expect, it, vi } from "vitest";
import { collectFolderUrls, writeClipboardLater } from "../src/lib/folder-urls";
import { buildFolderTree, findNode } from "../src/lib/resource-tree";
import type { ResourceQuery } from "../src/lib/resource-client";

const tree = buildFolderTree([
  { folderId: "blur", name: "card/art/blur", imageCount: 1 },
  { folderId: "art", name: "card/art", imageCount: 130 },
  { folderId: "voice", name: "card/voice", imageCount: 1 },
  { folderId: "other", name: "other", imageCount: 1 },
]);
type File = { id: string; imageUrl: string };
const url = (id: string) => `https://assets.example.test/${id}`;
const file = (id: string): File => ({ id, imageUrl: url(id) });
const library: Record<string, File[]> = {
  art: Array.from({ length: 130 }, (_, i) => file(`a${i}`)),
  blur: [file("b0")],
  voice: [file("v0")],
  other: [file("o0")],
};
function server(files = library) {
  return vi.fn(async (q: ResourceQuery) => {
    const all = files[q.folderId!] ?? [];
    return { items: all.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), total: all.length } as never;
  });
}
const options = { kind: "all", sort: "newest" };

it("walks the folder, then its subfolders by name, through every page", async () => {
  const list = server();
  const seen: number[] = [];
  const out = await collectFolderUrls(findNode(tree, "card/art")!, list, { ...options, kind: "image", progress: (n) => seen.push(n) });
  expect(out).toEqual([...library.art!, ...library.blur!].map((f) => f.imageUrl));
  expect(list.mock.calls.map(([q]) => [q.scope, q.folderId, q.page, q.pageSize, q.kind, q.sort])).toEqual([
    ["folder", "art", 1, 100, "image", "newest"],
    ["folder", "art", 2, 100, "image", "newest"],
    ["folder", "blur", 1, 100, "image", "newest"],
  ]);
  expect(seen).toEqual([100, 130, 131]);
});

it("copies the subfolders of a folder that exists only as a path", async () => {
  const out = await collectFolderUrls(findNode(tree, "card")!, server(), options);
  expect(out).toHaveLength(132);
  expect(out.at(-1)).toBe(url("v0"));
  expect(out).not.toContain(url("o0"));
});

it("reads a folder again when files left it between two pages, so none is missed", async () => {
  const files = { ...library };
  const list = server(files);
  const out = await collectFolderUrls(findNode(tree, "card/art")!, list, {
    ...options,
    progress: (n) => n === 100 && files.art!.length === 130 && (files.art = files.art!.slice(5)),
  });
  expect(out).toEqual([...library.art!.slice(5), ...library.blur!].map((f) => f.imageUrl));
});

it("fails instead of handing over part of a folder that keeps changing", async () => {
  const files = { ...library };
  const list = server(files);
  const run = collectFolderUrls(findNode(tree, "card/art")!, list, { ...options, progress: () => (files.art = files.art!.slice(1)) });
  await expect(run).rejects.toThrow();
  expect(list).toHaveBeenCalledTimes(6);
});

it("stops asking once the copy is cancelled, and gives nothing back", async () => {
  const stop = new AbortController();
  const list = server();
  const run = collectFolderUrls(findNode(tree, "card")!, list, { ...options, signal: stop.signal, progress: () => stop.abort() });
  await expect(run).rejects.toThrow();
  expect(list).toHaveBeenCalledTimes(1);
});

it("hands the clipboard a promise at the click, so a long read does not outlive the permission", async () => {
  const given: Record<string, Promise<Blob>>[] = [];
  vi.stubGlobal("ClipboardItem", class { constructor(data: Record<string, Promise<Blob>>) { given.push(data); } });
  const write = vi.fn(async () => { await given[0]!["text/plain"]; });
  const writeText = vi.fn();
  Object.defineProperty(navigator, "clipboard", { value: { write, writeText }, configurable: true });
  let ready!: (text: string) => void;
  try {
    const done = writeClipboardLater(new Promise((r) => (ready = r)));
    expect(write).toHaveBeenCalledTimes(1);
    ready("one\ntwo");
    expect(await done).toBe(true);
    expect(await (await given[0]!["text/plain"]!).text()).toBe("one\ntwo");
    expect(writeText).not.toHaveBeenCalled();
    write.mockRejectedValueOnce(new Error("denied"));
    writeText.mockResolvedValueOnce(undefined);
    expect(await writeClipboardLater(Promise.resolve("three"))).toBe(true);
    expect(writeText).toHaveBeenCalledWith("three");
    write.mockRejectedValueOnce(new Error("denied"));
    writeText.mockRejectedValueOnce(new Error("denied"));
    expect(await writeClipboardLater(Promise.resolve("four"))).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("writes nothing when there is nothing to write", async () => {
  vi.stubGlobal("ClipboardItem", undefined);
  const writeText = vi.fn();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  try {
    expect(await writeClipboardLater(Promise.reject(new Error("failed")))).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
    // 沒有剪貼簿的瀏覽器：讀取失敗也要有人接住，vitest 會抓沒接住的 rejection
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    let fail!: (e: Error) => void;
    const done = writeClipboardLater(new Promise((_, no) => (fail = no)));
    await Promise.resolve();
    fail(new Error("failed"));
    expect(await done).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
