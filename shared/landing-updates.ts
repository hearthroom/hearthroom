/**
 * 介紹頁「更新日誌」橫滑列的設定（任務 2026-12-11-landing-page，PM 12/11）。
 *
 * 介紹頁是全年齡頁：一則更新只要**任何一種語言**的標題或說明含下列字眼，整則就不放（五種語言看到同一批）。
 * 比對不分大小寫、取子字串。寧可多排除：寫新的更新時用了清單外的說法（例如另一種講年齡確認的方式），
 * 把那個詞加進來即可，測試會檢查介紹頁回傳的每一則都不含這些字。
 *
 * 刻意不收的詞：「成年」（會誤中「累計成年度積分」）、韓文「등급」（也指徽章等級）。
 */
export const LANDING_UPDATE_TERMS: readonly string[] = [
  "R18",
  "NSFW",
  "成人",
  "限制級",
  "限制级",
  "分級",
  "分级",
  "年齡",
  "年龄",
  "年齢",
  "18 歲",
  "18歲",
  "18 岁",
  "18岁",
  "18歳",
  "18세",
  "성인",
  "청소년",
  "adult",
  "age-verified",
  "age verification",
  "verify your age",
  "rating",
  "レーティング",
];

/** 只放對所有人、看得到的新功能（不放修正），最多這麼多則，最新在前 */
export const LANDING_UPDATE_TIERS = ["highlight", "feature"] as const;
export const LANDING_UPDATE_LIMIT = 20;
