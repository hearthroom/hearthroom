import type { GameReviewStatus, OwnGameReview } from "./api";

/**
 * 編輯頁「投稿為遊戲」的規則（2026-12-16 game-definition-and-intake ui.md §3）。
 *
 * 試玩步驟的格式跟上游一致（Provider gameasset Declaration.valid）：最多 3 行、不得有空白行。
 * 網頁投稿的引擎一律是 none：引擎只給審核員參考，不是收錄條件。
 */
export const HOW_TO_PLAY_MAX_LINES = 3;
export const WEB_GAME_ENGINE = "none";

const splitLines = (text: string) => text.replace(/\r\n?/g, "\n").split("\n");

/** 畫面上的行數（含空白行；空字串是 0 行） */
export function howToPlayLines(text: string): number {
  return text === "" ? 0 : splitLines(text).length;
}

/**
 * 輸入當下的限制：超過三行時先拿掉空白行，仍超過就把多的行用空格併進第三行。
 * 貼上一大段時不丟字，作者自己改。
 */
export function fitHowToPlay(text: string): string {
  let lines = splitLines(text);
  if (lines.length <= HOW_TO_PLAY_MAX_LINES) return lines.join("\n");
  lines = lines.filter((line) => line.trim() !== "");
  if (lines.length <= HOW_TO_PLAY_MAX_LINES) return lines.join("\n");
  const head = lines.slice(0, HOW_TO_PLAY_MAX_LINES - 1);
  return [...head, lines.slice(HOW_TO_PLAY_MAX_LINES - 1).join(" ")].join("\n");
}

/** 存檔前：去掉空白行與行尾空白（不另外報錯）。全空回空字串，由呼叫端擋下「請填寫」 */
export function normalizeHowToPlay(text: string): string {
  return splitLines(fitHowToPlay(text)).map((line) => line.trimEnd()).filter((line) => line.trim() !== "").join("\n");
}

/**
 * 作者看到的狀態（ui.md §3.2）：
 * - 沒有宣告：一律「未投稿」。撤回後公開版的標記要等下一版同步才撤，但作者的動作已經完成；
 * - 有宣告但站台沒有這一版的確認紀錄（草稿、私密、還沒送出的版本）：「尚未送出」；
 * - 其餘照站台回的狀態。
 */
export type GameSubmitState = "none" | "queued" | Exclude<GameReviewStatus, "none">;
export function gameSubmitState(declared: boolean, review: OwnGameReview | null): GameSubmitState {
  if (!declared) return "none";
  const status = review?.status ?? "none";
  return status === "none" ? "queued" : status;
}

/**
 * 存遊戲宣告時宣傳圖怎麼送（Provider 契約：省略＝保留現有的或沿用撤回前那組；null＝清掉；陣列＝照這個順序）。
 * 已宣告的卡：空的不送。撤回後再投稿（resubmit，且站台保留了 draft）：跟保留的那組一樣就不送，
 * 站台自己沿用原圖與順序；全刪了送 null；改了順序或刪了幾張送陣列。
 */
export function promoImagesWrite(images: string[], draft: string[], resubmit: boolean): { promoImages?: string[] | null } {
  if (resubmit && draft.length) {
    if (images.join("\n") === draft.join("\n")) return {};
    return { promoImages: images.length ? [...images] : null };
  }
  return images.length ? { promoImages: [...images] } : {};
}
