/**
 * 根網址分流的開關（任務 2026-12-11-landing-page）。
 *
 * 打開後：沒登入的人開 `/` 看到介紹頁，榜單改在 `/discover`；已登入、App 與主畫面版、
 * 帶篩選（?sort=、?tag=、?mode=）的 `/` 照舊是榜單；深連結不變。
 * 關著時 `/` 與今天完全一樣，`/discover` 也不存在。
 *
 * 用常數不用遠端設定：翻開一次部署就好（PM 12/11），也省得首屏多等一次設定讀取。
 * owner 12/11 放行上線（任務書「owner 放行上線」），與介紹頁同一次部署打開。
 */
export const LANDING_AT_ROOT = true;

/** 帶著這些參數的 `/` 是在看榜單（排序、類型、分頁、搜尋⋯⋯），分流打開後照樣直達榜單 */
export const BOARD_QUERY_KEYS = ["sort", "tag", "mode", "offset", "cursor", "zone", "rating", "q", "period"] as const;
