/**
 * 桌寵穿哪一套（設定集「模式」：時段 × 18+ 兩軸）：深色主題是睡衣，18+ 打開換成小惡魔。
 * 聖誕季（XMAS2026 開著、收起之前，跟首頁聖誕蘇綺同一個 festiveOn）白天與睡衣都換成聖誕裝；
 * 小惡魔兩套照舊，聖誕裝沒有小惡魔版（owner 2026-12-10 預設方案）。
 */
export function petOutfit(o: { dark: boolean; imp: boolean; festive: boolean }): string {
  if (o.imp) return o.dark ? "night-imp" : "imp";
  if (o.festive) return "xmas";
  return o.dark ? "night" : "day";
}
