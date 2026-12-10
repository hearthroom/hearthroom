/**
 * 桌寵穿哪一套（設定集「模式」：時段 × 18+ 兩軸）：深色主題是睡衣，18+ 打開換成小惡魔。
 * 聖誕裝是聖誕通行證的獎勵（標準排 Lv2，高級含標準排也拿得到；owner 2026-12-10）：
 * 聖誕季裡（XMAS2026 開著、收起之前）領到了，白天與睡衣都換成聖誕裝；退款收回就換回來。
 * 小惡魔兩套照舊，聖誕裝沒有小惡魔版。
 */
export const PET_XMAS = "pet_xmas_suki";

/** owns 照裝扮擁有清單判斷（預覽模式下的內部帳號全部算擁有） */
export const wearsXmas = (festive: boolean, owns: (key: string) => boolean): boolean => festive && owns(PET_XMAS);

export function petOutfit(o: { dark: boolean; imp: boolean; xmas: boolean }): string {
  if (o.imp) return o.dark ? "night-imp" : "imp";
  if (o.xmas) return "xmas";
  return o.dark ? "night" : "day";
}
