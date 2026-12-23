import type { ResourcePage, ResourceQuery } from "./resource-client";
import { flattenTree, type FolderNode } from "./resource-tree";

// 列表一頁最多給這麼多筆。
const PAGE = 100;
// 讀到一半資料夾有變動，最多重讀這麼多次。
const TRIES = 3;

/**
 * 一個資料夾連同子夾的所有檔案網址：先這個夾，再照名稱往下走，各夾內照目前的排序。
 * 給出來的一定是完整的：任何一頁失敗，或某個夾一直在變、讀不出完整的一份，就整批失敗。
 */
export async function collectFolderUrls(
  folder: FolderNode,
  list: (query: ResourceQuery) => Promise<ResourcePage>,
  options: { kind: string; sort?: string; signal?: AbortSignal; progress?: (files: number) => void },
): Promise<string[]> {
  const { kind, sort, signal, progress } = options;
  const urls: string[] = [];
  /** 分頁是照位置切的：中途少一個檔，後面的會往前擠，下一頁就漏掉一個。總數變了或湊不齊就回 null。 */
  async function read(folderId: string) {
    const found = new Map<unknown, string>();
    for (let page = 1, total = 0; page === 1 || (page - 1) * PAGE < total; page++) {
      signal?.throwIfAborted();
      const data = await list({ scope: "folder", folderId, kind, sort, page, pageSize: PAGE });
      if (page > 1 && data.total !== total) return null;
      total = data.total;
      for (const file of data.items) found.set(file.id, file.imageUrl);
      progress?.(urls.length + found.size);
      if (page * PAGE >= total && found.size !== total) return null;
    }
    return [...found.values()];
  }
  for (const { folderId } of [folder, ...flattenTree(folder).map((row) => row.node)]) {
    // 只有路徑、沒有自己檔案的夾
    if (!folderId) continue;
    let files: string[] | null = null;
    for (let i = 0; i < TRIES && !files; i++) files = await read(folderId);
    if (!files) throw new Error("the folder kept changing while it was read");
    urls.push(...files);
  }
  signal?.throwIfAborted();
  return urls;
}

/**
 * 把還在準備的文字寫進剪貼簿。瀏覽器只在點擊後短短幾秒內准許寫入，所以點下去就先把 promise 交給它；
 * 不支援或被拒才等文字好了再寫。文字沒準備成功時不動剪貼簿。回傳有沒有寫進去。
 */
export async function writeClipboardLater(text: Promise<string>): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
      // 寫入先被拒時沒有人會再等它
      blob.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    }
  } catch { /* 改走下面的寫法 */ }
  try {
    const value = await text;
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
