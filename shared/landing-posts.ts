/**
 * 介紹頁「文章」區的置頂清單（ui.md §8，PM 12/11）：最多 3 篇，照這裡的順序；清單空整區不出。
 * 不自動取最新——站上最新的文章不一定適合全年齡的介紹頁，所以由人挑、跟部署一起改。
 *
 * 填部落格文章 id（同一篇的任何語言版本都可以；介紹頁照介面語言挑譯本，沒有就退回原文）。
 */
export const LANDING_POST_IDS: readonly string[] = [];
export const LANDING_POST_LIMIT = 3;
