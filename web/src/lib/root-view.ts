import type { LocationQuery } from "vue-router";
import { BOARD_QUERY_KEYS } from "../../../shared/landing-switch";

export type RootView = "board" | "landing";

/**
 * 根網址 `/` 這次畫榜單還是介紹頁（ui.md §0、§5）。
 *
 * 只有分流打開、看起來沒登入、不在 App 或主畫面版、也沒帶榜單參數時才是介紹頁。
 * 「看起來沒登入」包括身分還沒確認但這個瀏覽器記過登入：先畫榜單，確認是訪客才換，
 * 會員不會先看到一閃而過的介紹頁。
 */
export function rootView(input: { on: boolean; member: boolean; app: boolean; query: LocationQuery }): RootView {
  if (!input.on || input.member || input.app) return "board";
  if (BOARD_QUERY_KEYS.some((key) => input.query[key] !== undefined)) return "board";
  return "landing";
}
