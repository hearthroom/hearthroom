/**
 * 桌寵穿哪一套（設定集「模式」：時段 × 18+ 兩軸）：深色主題是睡衣，18+ 打開換成小惡魔。
 * 聖誕裝是聖誕通行證的獎勵（標準排 Lv2，高級含標準排也拿得到；owner 2026-12-10）：
 * 聖誕季裡（XMAS2026 開著、收起之前）領到了，不論白天、深色或開著 18+ 都優先穿聖誕裝（owner 2026-12-20）；
 * 季後、沒擁有或退款收回就換回白天／睡衣／小惡魔。
 */
export const PET_XMAS = "pet_xmas_suki";

/** owns 照裝扮擁有清單判斷（預覽模式下的內部帳號全部算擁有） */
export const wearsXmas = (festive: boolean, owns: (key: string) => boolean): boolean => festive && owns(PET_XMAS);

export function petOutfit(o: { dark: boolean; imp: boolean; xmas: boolean }): string {
  if (o.xmas) return "xmas";
  if (o.imp) return o.dark ? "night-imp" : "imp";
  return o.dark ? "night" : "day";
}
