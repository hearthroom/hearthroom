import { shallowRef } from "vue";
import type { GameTagCatalog } from "../../../shared/game-tags";

/**
 * 遊戲類型標籤目錄（429 個 × 五語）延後載入：只有遊戲榜、遊戲卡的卡片頁與編輯頁用得到，不進主包。
 * 載一次全站共用；載入前 catalog 是 null，畫面先不畫標籤（不閃數字編號）。
 */
const catalog = shallowRef<GameTagCatalog | null>(null);
let pending: Promise<GameTagCatalog> | null = null;

export function loadGameTags(): Promise<GameTagCatalog> {
  if (catalog.value) return Promise.resolve(catalog.value);
  pending ??= import("../../../shared/game-tags.json").then((m) => {
    catalog.value = (m.default ?? m) as GameTagCatalog;
    return catalog.value;
  }).catch((e) => { pending = null; throw e; });
  return pending;
}

export function useGameTags() {
  void loadGameTags().catch(() => {});
  return catalog;
}
