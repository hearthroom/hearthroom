/**
 * 介紹頁「文章」區的置頂清單（ui.md §8，PM 12/11）：最多 3 篇，照這裡的順序；清單空整區不出。
 * 不自動取最新——站上最新的文章不一定適合全年齡的介紹頁，所以由人挑、跟部署一起改。
 *
 * 填部落格文章 id（同一篇的任何語言版本都可以；介紹頁只顯示介面語言有的譯本，沒有就不顯示、不退回原文）。
 * 放進來之前確認標題、摘要、封面都適合全年齡（PM 12/11：PG12／PG15 的卡可以介紹，成人分級不行）。
 */
export const LANDING_POST_IDS: readonly string[] = [
  "6a17d0e8-ea79-4d7a-b998-2c3e08b4e633", // 凡人修仙傳：人界篇（card-picks，繁簡）
  "78674597-8c3a-47ad-a292-d3a97afe3b5c", // Fate 同人（card-picks，繁簡）
  "8e9cca39-9585-4582-8a7f-a84b1ede657a", // D&D 單人冒險（card-picks，繁簡）
];
export const LANDING_POST_LIMIT = 3;
