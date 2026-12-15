/**
 * 遊戲類型標籤（spec 2026-12-14-game-mode-design §4「兩種標籤」）。
 *
 * 清單是 Steam 商店公開的標籤目錄，整份照用、不增不刪不改名，五語名稱也是 Steam 自己的（不是我們翻的）。
 * `game-tags.json` 逐字取自共用契約 hearthroom/components@50f3005a16a4f51ade6130755fdbeb04cd4140c6
 * 的 contracts/game-tags.json；更新時重抄同一份檔、改這行的 pin，CLI、Provider、站台釘同一版。
 * 標籤編號與五語名稱來自 Valve 維護的 Steam 商店公開標籤目錄（契約倉 NOTICE）。
 *
 * 只放純函式：資料檔 4,700 行，網頁端由 web/src/lib/game-tags.ts 延後載入，不進主包。
 */

export type GameTagLocale = "en" | "zh-Hant" | "zh-Hans" | "ja" | "ko";

export interface GameTag {
  id: number;
  names: Record<GameTagLocale, string>;
  /** 成人向（Sexual Content、Nudity、Hentai）：沒開成人內容的人看不到、選不到、投不了、不能篩 */
  adult: boolean;
}

export interface GameTagCatalog {
  retrievedAt: string;
  /** 選單還沒輸入時先列的熱門數（清單照 Steam 熱門度排序，取前 N 個） */
  defaultPopularLimit: number;
  tags: GameTag[];
}

/** 作者最多選幾個（spec §4，契約 card.schema.json 的 game.tags maxItems） */
export const GAME_TAGS_AUTHOR_MAX = 20;
/** 每個帳號對一張卡最多投幾個 */
export const GAME_TAGS_VOTE_MAX = 5;
/** 搜尋最多列幾個（ui.md §3） */
export const GAME_TAGS_SEARCH_MAX = 80;

const LOCALES: readonly GameTagLocale[] = ["zh-Hant", "zh-Hans", "en", "ja", "ko"];

function localeOf(raw: string): GameTagLocale {
  return (LOCALES as readonly string[]).includes(raw) ? (raw as GameTagLocale) : "en";
}

export function gameTagName(tag: GameTag, locale: string): string {
  return tag.names[localeOf(locale)] || tag.names.en;
}

/** 依成人設定可見的標籤，保留清單順序 */
export function visibleGameTags(catalog: GameTagCatalog, adult: boolean): GameTag[] {
  return adult ? catalog.tags : catalog.tags.filter((t) => !t.adult);
}

/** 選單沒輸入時的熱門標籤：前 defaultPopularLimit 個中可見的 */
export function popularGameTags(catalog: GameTagCatalog, adult: boolean): GameTag[] {
  return visibleGameTags({ ...catalog, tags: catalog.tags.slice(0, catalog.defaultPopularLimit) }, adult);
}

const fold = (s: string) => s.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, "");

/** 任一語言的名稱都比對得到；名稱開頭命中的排前面，其次照清單順序 */
export function searchGameTags(catalog: GameTagCatalog, query: string, adult: boolean, max = GAME_TAGS_SEARCH_MAX): GameTag[] {
  const q = fold(query);
  if (!q) return popularGameTags(catalog, adult);
  const prefix: GameTag[] = [];
  const inner: GameTag[] = [];
  for (const tag of visibleGameTags(catalog, adult)) {
    const names = Object.values(tag.names).map(fold);
    if (names.some((n) => n.startsWith(q))) prefix.push(tag);
    else if (names.some((n) => n.includes(q))) inner.push(tag);
  }
  return [...prefix, ...inner].slice(0, max);
}

export function gameTagIndex(catalog: GameTagCatalog): Map<number, GameTag> {
  return new Map(catalog.tags.map((t) => [t.id, t]));
}
