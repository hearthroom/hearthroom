/**
 * 榜單的固定類型目錄（照魅魔島的清單，去掉「類NTR」；owner 2026-09-07）。
 *
 * 為什麼是固定清單而不是從資料裡數：作者手打的標籤五花八門，數出來的前 N 名每天在變，
 * 使用者記不住位置；固定的一排才是「類型」。卡片自帶的標籤是作者用卡片語言寫的，所以每個類型
 * 帶五種語言的名字，過濾時任一命中都算——繁體卡標「調教&強迫」、簡體卡標「调教&强迫」，同一個籤。
 *
 * key 進網址（/?tag=training），跨語言分享同一個連結看到同一個籤。Worker 與前端共用這一份。
 */
export type TagLocale = "zh-Hans" | "zh-Hant" | "en" | "ja" | "ko";

export interface TagEntry {
  key: string;
  names: Record<TagLocale, string>;
  discovery: "normal" | "hidden" | "locked";
}

const t = (key: string, zhHans: string, zhHant: string, en: string, ja: string, ko: string, discovery: TagEntry["discovery"] = "normal"): TagEntry => ({
  key, discovery,
  names: { "zh-Hans": zhHans, "zh-Hant": zhHant, en, ja, ko },
});

export const TAG_CATALOG: TagEntry[] = [
  t("roleplay", "角色扮演", "角色扮演", "Roleplay", "ロールプレイ", "롤플레이"),
  t("world-sim", "世界模拟器", "世界模擬器", "World simulator", "世界シミュレーター", "세계 시뮬레이터"),
  t("gameplay-sim", "玩法模拟器", "玩法模擬器", "Gameplay simulator", "ゲームシミュレーター", "게임 시뮬레이터"),
  t("loli", "萝莉", "蘿莉", "Loli", "ロリ", "로리", "hidden"),
  t("hypnosis", "催眠", "催眠", "Hypnosis", "催眠", "최면"),
  t("female-pov", "女生视角", "女生視角", "Female POV", "女性視点", "여성 시점"),
  t("taboo", "伦理", "倫理", "Taboo", "背徳", "금기"),
  t("training", "调教&强迫", "調教&強迫", "Training & coercion", "調教&強制", "조교&강제"),
  t("ntl", "NTL", "NTL", "NTL", "NTL", "NTL"),
  t("ntr", "NTR", "NTR", "NTR", "NTR", "NTR"),
  t("story", "剧情", "劇情", "Story", "ストーリー", "스토리"),
  t("motherly", "母系", "母系", "Motherly", "母系", "모성"),
  t("mature", "熟女", "熟女", "Mature women", "熟女", "숙녀"),
  t("submissive", "顺从", "順從", "Submissive", "従順", "순종"),
  t("wuxia", "武侠", "武俠", "Wuxia", "武侠", "무협"),
  t("western-fantasy", "西幻", "西幻", "Western fantasy", "西洋ファンタジー", "서양 판타지"),
  t("womens-fiction", "女频（bl/4i/abo/np）", "女頻（bl/4i/abo/np）", "Women’s fiction (BL/ABO/NP)", "女性向け（BL/ABO/NP）", "여성향(BL/ABO/NP)"),
  t("xianxia", "修仙", "修仙", "Xianxia", "仙侠", "선협"),
  t("mystery", "悬疑", "懸疑", "Mystery", "ミステリー", "미스터리"),
  t("onee-san", "御姐", "御姐", "Onee-san", "お姉さん", "누님"),
  t("redemption", "救赎", "救贖", "Redemption", "救済", "구원"),
  t("fantasy-scifi", "玄幻&科幻", "玄幻&科幻", "Fantasy & sci-fi", "ファンタジー&SF", "판타지&SF"),
  t("aesthetic", "唯美", "唯美", "Aesthetic", "耽美", "유미"),
  t("management-sim", "模拟经营", "模擬經營", "Management sim", "経営シミュレーション", "경영 시뮬레이션"),
  t("r18g", "R18G", "R18G", "R18G", "R18G", "R18G", "locked"),
  t("bestiality", "人兽", "人獸", "Bestiality", "獣姦", "수간"),
  t("gender-swap", "性转", "性轉", "Gender swap", "性転換", "성전환"),
  t("furry", "福瑞", "福瑞", "Furry", "ケモノ", "퍼리"),
  t("shota", "正太", "正太", "Shota", "ショタ", "쇼타"),
  t("school", "校园", "校園", "School", "学園", "학원"),
  t("blacked", "媚黑", "媚黑", "Blacked", "媚黒", "미흑"),
  t("sfw", "SFW", "SFW", "SFW", "SFW", "SFW"),
  t("ancient", "古风", "古風", "Ancient China", "古風", "고풍"),
  t("hardcore", "重口味", "重口味", "Hardcore", "ハード", "하드코어", "locked"),
  t("romance", "恋爱&攻略", "戀愛&攻略", "Romance & dating", "恋愛&攻略", "연애&공략"),
  t("femboy", "男娘", "男娘", "Femboy", "男の娘", "여장남자"),
  t("fanwork", "同人", "同人", "Fan work", "二次創作", "팬픽"),
  t("tomboy", "假小子", "假小子", "Tomboy", "ボーイッシュ", "톰보이"),
  t("futanari", "扶她", "扶她", "Futanari", "ふたなり", "후타나리"),
  t("beastfolk", "兽人", "獸人", "Beastfolk", "獣人", "수인"),
  t("harem", "后宫", "後宮", "Harem", "ハーレム", "하렘"),
  t("foot", "恋足", "戀足", "Foot fetish", "足フェチ", "발 페티시"),
  t("tool", "工具", "工具", "Tool", "ツール", "도구"),
  t("game", "游戏", "遊戲", "Game", "ゲーム", "게임"),
  t("absurd", "抽象", "抽象", "Absurd", "シュール", "병맛"),
  t("system", "系统", "系統", "System", "システム", "시스템"),
  t("secret", "隐奸", "隱姦", "Secret sex", "こっそり", "몰래"),
  t("exhibition", "露出", "露出", "Exhibitionism", "露出", "노출"),
  t("gap", "反差", "反差", "Gap", "ギャップ", "갭"),
  t("yuri", "百合", "百合", "Yuri", "百合", "백합"),
  t("erotic", "情欲肉爱", "情慾肉愛", "Erotic", "エロ", "에로"),
  t("humiliation", "羞辱", "羞辱", "Humiliation", "羞辱", "굴욕"),
];

/**
 * 分組（2026-10-11）：52 顆平鋪佔掉半屏，找不到想要的。榜單預設只攤開前兩組（玩法、題材），
 * 角色與偏好收進「更多類型」。偏好那組幾乎全是成人向：沒開成人內容的人整組看不到（見下方 ADULT_TAG_KEYS）。
 */
export type TagGroup = "play" | "setting" | "character" | "kink";
export const TAG_GROUPS: TagGroup[] = ["play", "setting", "character", "kink"];
const GROUP_KEYS: Record<TagGroup, string[]> = {
  play: ["roleplay", "world-sim", "gameplay-sim", "management-sim", "game", "system", "tool", "story", "romance", "absurd", "sfw"],
  setting: ["wuxia", "xianxia", "western-fantasy", "fantasy-scifi", "ancient", "school", "mystery", "fanwork", "aesthetic", "redemption", "womens-fiction", "female-pov"],
  character: ["loli", "shota", "onee-san", "mature", "motherly", "femboy", "tomboy", "futanari", "gender-swap", "beastfolk", "furry", "yuri", "harem", "submissive", "gap"],
  kink: ["hypnosis", "taboo", "training", "ntl", "ntr", "r18g", "bestiality", "blacked", "hardcore", "foot", "secret", "exhibition", "erotic", "humiliation"],
};
const GROUP_OF = new Map(TAG_GROUPS.flatMap((g) => GROUP_KEYS[g].map((k) => [k, g] as const)));
export function tagGroupOf(key: string): TagGroup | null {
  return GROUP_OF.get(key) ?? null;
}

/**
 * 沒開成人內容的人（含沒登入的訪客與搜尋引擎）看不到的類型：「偏好」整組，加上角色組的蘿莉、正太、扶她
 * （寧嚴勿漏；任務 2026-12-06-seo-baidu-snippet-r18-tags）。類型列、篩選、卡片上的標籤都照這份藏；
 * 開關打開才出現。作者自己寫的標籤只認目錄的五語名字，目錄外的字照常顯示。
 */
export const ADULT_TAG_KEYS: ReadonlySet<string> = new Set([...GROUP_KEYS.kink, "loli", "shota", "futanari"]);
const ADULT_TAG_NAMES = new Set(
  TAG_CATALOG.filter((e) => ADULT_TAG_KEYS.has(e.key)).flatMap((e) => Object.values(e.names).map((name) => name.toLowerCase())),
);
/** 卡片上的一個標籤（作者寫的字）是不是成人類型的名字；大小寫不分。 */
export function isAdultTagName(name: string): boolean {
  return ADULT_TAG_NAMES.has(name.trim().toLowerCase());
}
/** 網址或篩選裡的一個類型（目錄鍵或任一語言的名字）是不是成人類型。 */
export function isAdultTag(tag: string): boolean {
  return ADULT_TAG_KEYS.has(tag.trim()) || isAdultTagName(tag);
}

/** 卡片上要畫的標籤：看的人沒開成人內容就拿掉成人類型的名字（adult＝開了）。 */
export function visibleCardTags(tags: readonly string[], adult: boolean): string[] {
  return adult ? [...tags] : tags.filter((tag) => !isAdultTagName(tag));
}

const BY_KEY = new Map(TAG_CATALOG.map((e) => [e.key, e]));
const BY_TAG = new Map(TAG_CATALOG.flatMap(entry =>
  [entry.key, ...Object.values(entry.names)].map(name => [name.toLowerCase(), entry] as const)));

export function catalogTag(tag: string): TagEntry | undefined {
  return BY_TAG.get(tag.trim().toLowerCase());
}

export const LOCKABLE_TAGS = TAG_CATALOG.filter(entry => entry.discovery === "locked");

/**
 * cards.discovery_locks 的位元，一個上鎖類型一個位元。資料庫觸發器（migrations/0230）照這份名單在寫入 tags 時算好，
 * 讀取只比位元，不必逐卡展開標籤。新增上鎖類型、改它的名字或位元，都要另開 migration 重建觸發器並重算既有卡。
 */
export const DISCOVERY_LOCK_BITS: Readonly<Record<string, number>> = { r18g: 1, hardcore: 2 };

export function lockedDiscoveryKeys(unlocked: readonly string[] = []): string[] {
  return LOCKABLE_TAGS.filter(entry => !unlocked.includes(entry.key)).map(entry => entry.key);
}

export function hasLockedDiscoveryTag(tags: readonly string[], unlocked: readonly string[] = []): boolean {
  return tags.some(tag => {
    const entry = catalogTag(tag);
    return entry?.discovery === "locked" && !unlocked.includes(entry.key);
  });
}

/** 一個類型鍵對應的所有名字（五語去重）；不是目錄裡的鍵就回 null，呼叫端照字面當標籤用。 */
export function tagNamesFor(key: string): string[] | null {
  const entry = BY_KEY.get(key);
  return entry ? [...new Set(Object.values(entry.names))] : null;
}

/** 目錄裡的顯示名：沒有那個語言就退回簡體（清單的原文）。 */
export function tagLabel(entry: TagEntry, locale: string): string {
  return entry.names[locale as TagLocale] ?? entry.names["zh-Hans"];
}

/** 伺服器投影卡片標籤時的儲存上限（與 projectRole / normalizeTags 一致）。 */
export const STORED_TAGS_MAX = 20;

export interface PresetTagCatalogItem extends TagEntry {
  group: TagGroup;
}

export const PRESET_TAG_CATALOG: PresetTagCatalogItem[] = TAG_CATALOG.map((entry) => ({
  ...entry,
  group: tagGroupOf(entry.key)!,
}));

function candidateStoredTags(tags: readonly string[]): Set<string> {
  const out = new Set<string>();
  let seen = 0;
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    out.add(trimmed);
    if (++seen >= STORED_TAGS_MAX) break;
  }
  return out;
}

/** 儲存標籤（前 20 個非空白字串）裡命中了幾個平台預設分類（五語顯示名任一命中即算）。 */
export function countPresetTags(tags: readonly string[]): number {
  const candidates = candidateStoredTags(tags);
  if (candidates.size === 0) return 0;
  return TAG_CATALOG.filter((entry) => Object.values(entry.names).some((name) => candidates.has(name))).length;
}

/** 是否至少勾選了一個平台預設分類／玩法標籤。 */
export function hasPresetTag(tags: readonly string[]): boolean {
  return countPresetTags(tags) > 0;
}

const COVER_CONTROL_TAGS = new Set(
  ['r18g', 'hardcore'].flatMap((key) => tagNamesFor(key) ?? []).map((name) => name.toLowerCase()),
);

export function allowsCoverControls(tags: readonly string[]): boolean {
  return [...candidateStoredTags(tags)].some((name) => COVER_CONTROL_TAGS.has(name.toLowerCase()));
}
