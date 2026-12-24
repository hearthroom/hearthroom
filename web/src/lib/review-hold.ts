import { ApiError } from "./api";

/** 理由長度上限，跟伺服器的審核說明同一個。 */
export const HOLD_REASON_MAX = 2000;

/** 解凍沒成功時對審核員說的話（語系鍵）。 */
export function unholdErrorKey(error: unknown): string {
  const code = error instanceof ApiError ? error.code : null;
  return code === "review_hold_changed" ? "review.hold.changed"
    : code === "review_not_held" ? "review.hold.alreadyReleased"
    : code === "review_own_card" ? "review.hold.ownHeld"
    : "review.hold.unholdFailed";
}
