export const BOARD_TAB_CLICK = "board_tab_click";
export const BOARD_CONTROL_CLICK = "board_control_click";

export const BOARD_PERIODS = ["day", "week", "month"] as const;
export const BOARD_TABS = ["hot", "new", "following", "updated", "random"] as const;
export type BoardTab = typeof BOARD_PERIODS[number] | typeof BOARD_TABS[number];

export const BOARD_CONTROLS = [
  "open_tags", "close_tags", "filter_tag", "locked_tag", "clear_tags", "filter_rating", "hidden_tags",
  "clear_filters", "retry", "back_to_top", "browse_today", "following_login", "manage_following", "card_preview",
] as const;

/** Only the page, its responsive layout and the action are retained. */
export function boardClick(event: typeof BOARD_TAB_CLICK | typeof BOARD_CONTROL_CLICK, item: { subject?: unknown; detail?: unknown }) {
  const [from, viewport, extra] = typeof item.subject === "string" ? item.subject.split("_") : [];
  if (extra !== undefined || (from !== "home" && from !== "board") || (viewport !== "narrow" && viewport !== "wide")) return null;
  const actions = event === BOARD_TAB_CLICK ? [...BOARD_PERIODS, ...BOARD_TABS] : BOARD_CONTROLS;
  const detail = actions.find(action => action === item.detail);
  return detail ? { from, subject: viewport, detail } : null;
}
