/**
 * 桌寵穿哪一套（設定集「模式」：時段 × 18+ 兩軸）：深色主題是睡衣，18+ 打開換成小惡魔。
 * 聖誕裝是聖誕通行證的獎勵（標準排 Lv2，高級含標準排也拿得到；owner 2026-12-10）：
 * 聖誕季裡（XMAS2026 開著、收起之前）領到了，不論白天、深色或開著 18+ 都優先穿聖誕裝（owner 2026-12-20）；
 * 季後預設換回平常服裝，擁有者可在本機設定繼續穿。未持有或退款收回時無法穿戴。
 */
import { computed, reactive } from "vue";

export const PET_XMAS = "pet_xmas_suki";

// 與「顯示蘇綺」一樣只記在此裝置，依帳號分開。儲存失敗時本次選擇仍有效。
const preferences = reactive(new Map<number, boolean>());
export function useKeepXmasOutfit(account: () => number | undefined) {
  return computed({
    get() {
      const id = account();
      if (!id) return false;
      const selected = preferences.get(id);
      if (selected !== undefined) return selected;
      try { return localStorage.getItem(`suki.pet.xmas.${id}`) === "1"; } catch { return false; }
    },
    set(on: boolean) {
      const id = account();
      if (!id) return;
      preferences.set(id, on);
      try {
        if (on) localStorage.setItem(`suki.pet.xmas.${id}`, "1");
        else localStorage.removeItem(`suki.pet.xmas.${id}`);
      } catch { /* 此次有效 */ }
    },
  });
}

/** owns 照裝扮擁有清單判斷（預覽模式下的內部帳號全部算擁有） */
export const wearsXmas = (festive: boolean, owns: (key: string) => boolean, keep = false): boolean => (festive || keep) && owns(PET_XMAS);

export function petOutfit(o: { dark: boolean; imp: boolean; xmas: boolean }): string {
  if (o.xmas) return "xmas";
  if (o.imp) return o.dark ? "night-imp" : "imp";
  return o.dark ? "night" : "day";
}
