/**
 * 介紹頁的埋點 detail（ui.md §9）。Worker 的 beacon 白名單與網頁的 GA4 對應共用這一份，
 * 新增一顆按鈕只改這裡，兩邊不會一邊記得一邊忘了。
 */
/** 行動鈕：首屏開始玩／逛卡片／已登入回首頁、首屏創作鈕、封面牆主按鈕與磚塊、頁首登入、創作場景「玩這張」、
 * CLI 按鈕、GitHub、安裝指令複製、收尾主按鈕、手機固定動作列。subject 是 about 或 root */
export const LANDING_CTA = ["start", "browse", "home", "make", "wall", "tile", "login", "make_play", "cli", "github", "copy", "closing", "dock"] as const;
/** 閱讀訊號：FAQ 展開與文章點擊（subject 是第幾個，1 起算）、兩段場景看到終態、更新紀錄列被捲動或按了 ‹ › */
export const LANDING_SIGNALS = ["faq", "post", "seen_play", "seen_make", "updates_scroll", "updates_arrow"] as const;
export type LandingDetail = (typeof LANDING_CTA)[number] | (typeof LANDING_SIGNALS)[number];
