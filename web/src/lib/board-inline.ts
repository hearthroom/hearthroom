import type { CardPage } from "./types";

/**
 * 首頁 HTML 裡預先放好的第一屏榜單（Worker 的 landingPage），沒登入的人還多一份類型張數。各只用一次：
 * 拿了就從頁面上拿掉，之後在站內繞回首頁不會拿到舊的那份。問的條件（語區、語言、第一頁、沒篩選）對不上就不用。
 */
export interface InlineCounts { counts: Record<string, number>; ratings: Record<string, number>; adult: boolean }
interface Inline {
  query: { zone: string; lang: string; sort: string; offset: number };
  page: CardPage;
  counts?: InlineCounts;
  /** 這次開頁的請求帶著登入 cookie（伺服器只看有沒有，身分仍以確認結果為準） */
  session?: true;
}

let data: Inline | null | undefined;
let boardTaken = false;
let countsTaken = false;

function read(): Inline | null {
  if (data !== undefined) return data;
  data = null;
  if (typeof document === "undefined") return null;
  const node = document.getElementById("board-inline");
  if (!node) return null;
  node.remove();
  try { data = JSON.parse(node.textContent ?? "") as Inline; } catch { data = null; }
  return data;
}

export function takeInlineBoard(query: { zone: string; lang: string; sort: string; offset: number; tag: readonly string[] }): CardPage | null {
  if (boardTaken) return null;
  boardTaken = true;
  const inline = read();
  if (!inline) return null;
  const q = inline.query;
  if (query.tag.length || q.zone !== query.zone || q.lang !== query.lang || q.sort !== query.sort || q.offset !== query.offset) return null;
  return inline.page;
}

/** 類型張數只跟語區有關（沒選類型、沒選分級、沒有隱藏類型時才是這一份）。 */
export function takeInlineCounts(zone: string): InlineCounts | null {
  if (countsTaken) return null;
  countsTaken = true;
  const inline = read();
  return inline?.counts && inline.query.zone === zone ? inline.counts : null;
}

/** 首頁 HTML 說這次開頁帶著登入 cookie；可以讀很多次（不是取走） */
export function inlineSession(): boolean {
  // 讀榜超時時伺服器回純殼、沒有 board-inline，登入 cookie 的記號改寫在 <html data-session>（src/index.ts）
  return read()?.session === true || (typeof document !== "undefined" && document.documentElement.dataset.session === "1");
}

/** 測試用：模擬新開一頁 */
export function resetInlineBoardForTest(): void {
  data = undefined;
  boardTaken = false;
  countsTaken = false;
}
