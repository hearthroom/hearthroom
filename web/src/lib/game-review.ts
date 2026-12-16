import { ApiError } from "./api";

/**
 * 遊戲確認送出失敗的分類（站台 /v1/review/games/:cardId）：
 * stale＝作者送了新版本，這筆裁決綁的世代號已經換了（409 game_review_generation_changed）；
 * age＝這張卡要先通過年齡驗證才能審；其他一律「這次沒有送出」。
 */
export function gameReviewError(err: unknown): "stale" | "age" | "other" {
  if (err instanceof ApiError && err.status === 409 && err.code === "game_review_generation_changed") return "stale";
  if (err instanceof ApiError && err.code === "age_verification_required") return "age";
  return "other";
}
