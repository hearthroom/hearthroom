import type { GameReviewStatus, OwnGameReview } from "./api";

/**
 * 編輯頁「投稿為遊戲」的規則（2026-12-16 game-definition-and-intake ui.md §3）。
 *
 * 網頁投稿的引擎一律是 none：引擎只給審核員參考，不是收錄條件。試玩步驟依 owner 12/16 裁定拿掉。
 */
export const WEB_GAME_ENGINE = "none";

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
