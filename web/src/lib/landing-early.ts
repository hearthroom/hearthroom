/**
 * 程式載完前點了伺服器畫的介紹頁首屏按鈕（src/landing-ssr.ts 的純連結）：當下沒有程式能記，
 * index.html 的開機腳本在這個分頁的 sessionStorage 記一筆，這裡在程式啟動時補送成一般的 landing 事件，
 * 漏斗（介紹頁 → 榜單 → 登入）才不會漏掉網路慢時最早按下去的那些人。伺服器畫的首屏只給根網址的訪客看，所以 subject 固定是 root。
 */
import { track } from "./track";

const KEY = "hearthroom.landing.early";
const DETAILS = new Set(["start", "make"]);

export function flushEarlyLandingTap(send: typeof track = track): void {
  let detail: string | null;
  try {
    detail = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch {
    return;
  }
  if (detail && DETAILS.has(detail)) send("landing", { detail, subject: "root" });
}
