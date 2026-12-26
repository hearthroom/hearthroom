import { createI18n } from "vue-i18n";
import zhHant from "../locales/zh-Hant.json";
import { PRIMARY_HOST } from "../../../shared/site-hosts";
import { siteLockup, siteName, sitePageTitle } from "../../../shared/site-name";
import type { Zone } from "./types";

/**
 * 多語系。
 *
 * 翻譯放在 src/locales/*.json，一個語言一個檔——翻譯者不是開發者，要求他改 .ts、
 * 看懂型別錯誤才能貢獻，會篩掉絕大多數本來願意幫忙的人。JSON 是 Weblate／Crowdin
 * 這類翻譯平台原生支援的格式，可以直接接上去。
 *
 * **不完整的翻譯照樣上線。** 缺的 key 沿回退鏈找，永遠不會露出 raw key。
 * 完成度是 scripts/i18n-coverage.mjs 報出來的數字，不是合併的門檻——把它做成門檻
 * 等於要求貢獻者一次翻完一百多條，否則什麼都交不了。
 *
 * 新增一個語言 = 丟一個 json 進 locales/ 並在 LOCALES 加一行，不必動其他程式碼。
 */

export const SOURCE_LOCALE = "zh-Hant";

export interface LocaleDef {
  /** BCP 47 標籤，也是網址前綴與 <html lang>。 */
  code: string;
  /** 這個語言自己的名字，給語言選單用——不翻譯，各語言的使用者都認得自己的。 */
  label: string;
  dir?: "ltr" | "rtl";
}

export const LOCALES: LocaleDef[] = [
  { code: "zh-Hant", label: "繁體中文" },
  { code: "zh-Hans", label: "简体中文" },
  { code: "en", label: "English" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
];

export const LOCALE_CODES = LOCALES.map((l) => l.code);

/**
 * 回退鏈按語言親緣度排，不是一律退回英文：
 * 簡體缺字先看繁體（幾乎都看得懂），比丟一句英文好得多。
 */
const FALLBACK: Record<string, string[]> = {
  "zh-Hans": ["zh-Hant", "en"],
  "zh-Hant": ["en"],
  ja: ["en", "zh-Hant"],
  ko: ["en", "zh-Hant"],
  default: ["en", "zh-Hant"],
};

/** 翻譯裡的 {site} 在載入時換成這個語言的站名：站名只有 shared/site-name.ts 一個出處，翻譯者不用知道它叫什麼。 */
function withSiteName(messages: Record<string, string>, locale: string): Record<string, string> {
  const name = siteName(locale);
  return Object.fromEntries(Object.entries(messages).map(([key, text]) => [key, text.replaceAll("{site}", name)]));
}

// Keep the fallback locale synchronous, but do not preload the other four.
const moderationSource = import.meta.glob<Record<string, string>>("../locales/moderation-v2/zh-Hant.json", { eager: true, import: "default" });
const moderationLocales = import.meta.glob<Record<string, string>>(
  ["../locales/moderation-v2/*.json", "!../locales/moderation-v2/zh-Hant.json"], { import: "default" },
);
function localizedMessages(base: Record<string, string>, code: string, moderation: Record<string, string> = {}) {
  const additions = Object.fromEntries(Object.entries(moderation).map(([key, value]) => [`moderationV2.${key}`, value]));
  return withSiteName({ ...base, ...additions }, code);
}

export const i18n = createI18n({
  legacy: false,
  locale: SOURCE_LOCALE,
  fallbackLocale: FALLBACK,
  // 缺 key 在開發時要吵，正式環境安靜地走回退鏈就好。
  missingWarn: import.meta.env.DEV,
  fallbackWarn: import.meta.env.DEV,
  messages: { [SOURCE_LOCALE]: localizedMessages(zhHant, SOURCE_LOCALE, moderationSource["../locales/moderation-v2/zh-Hant.json"]) },
});

const loaded = new Set([SOURCE_LOCALE]);

/** 按需載入。加二十個語言也不會撐大首屏 bundle。 */
export async function loadLocale(code: string): Promise<void> {
  if (loaded.has(code) || !LOCALE_CODES.includes(code)) return;
  const [messages, moderation] = await Promise.all([
    import(`../locales/${code}.json`),
    moderationLocales[`../locales/moderation-v2/${code}.json`]?.(),
  ]);
  i18n.global.setLocaleMessage(code, localizedMessages(messages.default, code, moderation));
  loaded.add(code);
}

/** 目前語言加上回退鏈：另外放的文案包要跟主文案檔載到同樣的範圍，缺字才退得回去 */
const packCodes = (code: string) => [code, ...(FALLBACK[code] ?? FALLBACK.default)].filter((c) => LOCALE_CODES.includes(c) || c === SOURCE_LOCALE);

const componentsLoaded = new Set<string>();
/** 組件庫的文案另放在 locales/components/：所有人都能看，但只有組件庫各頁與卡片頁「使用的組件」用得到，進去才載。 */
export async function loadComponentsMessages(code: string): Promise<void> {
  await Promise.all(packCodes(code).filter((c) => !componentsLoaded.has(c)).map(async (c) => {
    await loadLocale(c);
    const messages = (await import(`../locales/components/${c}.json`)).default as Record<string, string>;
    i18n.global.mergeLocaleMessage(c, withSiteName(messages, c));
    componentsLoaded.add(c);
  }));
}

const gamesLoaded = new Set<string>();
/**
 * 遊戲專區的文案另放在 locales/games/：只有專區開著的人（測試分組成員）與審核員才載入，
 * 其他人的主文案檔裡沒有這些字（test-group-design.md）。主文案檔載入時會整份取代，所以先確保它在、再併進去。
 */
export async function loadGamesMessages(code: string): Promise<void> {
  // 遊戲專區也用組件的字（引擎名稱等）
  await Promise.all([loadComponentsMessages(code), ...packCodes(code).filter((c) => !gamesLoaded.has(c)).map(async (c) => {
    await loadLocale(c);
    const messages = (await import(`../locales/games/${c}.json`)).default as Record<string, string>;
    i18n.global.mergeLocaleMessage(c, withSiteName(messages, c));
    gamesLoaded.add(c);
  })]);
}

const roomsLoaded = new Set<string>();
/** 聯機房間的文案另放在 locales/rooms/：功能開著的人才載入，其他人的主文案檔裡沒有這些字。 */
export async function loadRoomsMessages(code: string): Promise<void> {
  await Promise.all(packCodes(code).filter((c) => !roomsLoaded.has(c)).map(async (c) => {
    await loadLocale(c);
    const messages = (await import(`../locales/rooms/${c}.json`)).default as Record<string, string>;
    i18n.global.mergeLocaleMessage(c, withSiteName(messages, c));
    roomsLoaded.add(c);
  }));
}

const roomModerationLoaded = new Set<string>();
/** 審核員處理房間檢舉的文案（locales/room-moderation/）：只有工作台需要，玩家的房間文案裡不帶；檢舉原因沿用房間那一份。 */
export async function loadRoomModerationMessages(code: string): Promise<void> {
  await Promise.all([loadRoomsMessages(code), ...packCodes(code).filter((c) => !roomModerationLoaded.has(c)).map(async (c) => {
    await loadLocale(c);
    const messages = (await import(`../locales/room-moderation/${c}.json`)).default as Record<string, string>;
    i18n.global.mergeLocaleMessage(c, withSiteName(messages, c));
    roomModerationLoaded.add(c);
  })]);
}

/** 切語言時把回退鏈上的語言也載進來，否則缺 key 會退到一份還沒下載的訊息。 */
export async function applyLocale(code: string): Promise<void> {
  // 只等這個語言本身；回退鏈在背景載。每種語言都要求 100% 覆蓋（scripts/i18n-check），回退幾乎用不到，
  // 卻讓每次冷開都多等一個語言包、頁面程式碼才開始下載（2026-09-26 實測首頁多 0.2 s 以上）。
  await loadLocale(code);
  activateLocale(code);
}

/** 導航確認後同步套用已載入的語言，避免較早的導航稍後才改掉目前的畫面。 */
export function activateLocale(code: string): void {
  // 回退鏈只預載到已經在手上的那一份為止：簡體退到繁體（原文、打在主程式裡）一定找得到，
  // 後面的英文包永遠用不到，冷開卻每次多下載 57 KB、跟卡片資料搶頻寬（2026-10-22 實測）。
  for (const fallback of FALLBACK[code] ?? FALLBACK.default) {
    if (loaded.has(fallback)) break;
    void loadLocale(fallback).catch(() => {});
  }
  i18n.global.locale.value = code as never;

  const def = LOCALES.find((l) => l.code === code);
  document.documentElement.lang = code;
  document.documentElement.dir = def?.dir ?? "ltr";
}

/**
 * hreflang：告訴搜尋引擎同一頁有哪些語言版本。
 *
 * 少了它，各語言的網址會被當成互相重複的內容而只收錄一個——語言進網址的意義
 * 有一半在這裡。x-default 指向不帶前綴的預設語言。
 */
export function updateHreflang(barePath: string, initial = false): void {
  const head = document.head;
  // The document already carries the Worker's canonical identity, including resolved card aliases.
  if (initial && head.querySelector('link[rel="canonical"], meta[name="robots"][content*="noindex"]')) return;
  // A client navigation has no new document response. Drop URLs that belonged to the previous page.
  if (!initial) {
    head.querySelectorAll('link[rel="canonical"], meta[property="og:url"], meta[data-card-not-found]').forEach((el) => el.remove());
  }
  head.querySelectorAll("link[hreflang]").forEach((el) => el.remove());
  const path = barePath.replace(/\/$/, "") || "/";
  // Article alternates use published translations; conversation URLs are excluded from indexing.
  if (/^\/blog\/(?!g\/)[^/]+\/[^/]+$/.test(path) || /^\/play(?:\/|$)/.test(path)) return;
  const add = (hreflang: string, path: string) => {
    const link = document.createElement("link");
    link.rel = "alternate";
    link.hreflang = hreflang;
    link.href = new URL(path, `https://${PRIMARY_HOST}`).toString();
    link.dataset.hreflang = "1";
    head.appendChild(link);
  };
  for (const l of LOCALES) {
    add(l.code, l.code === SOURCE_LOCALE ? path : `/${l.code}${path === "/" ? "" : path}`);
  }
  add("x-default", path);
}

export const LOCALE_STORAGE_KEY = "hearthroom.locale";

/** 使用者主動選過的語言；沒有、存不了或不是有效語言代碼時回 null。 */
export function savedLocale(): string | null {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    return saved && LOCALE_CODES.includes(saved) ? saved : null;
  } catch {
    return null;
  }
}

/** 記住使用者主動切換的語言（自動偵測結果不記）。 */
export function rememberLocale(code: string): void {
  if (!LOCALE_CODES.includes(code)) return;
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, code);
  } catch {
    /* 無痕模式：這次不記，退回瀏覽器語言判斷 */
  }
}

/** 先看使用者主動選過的語言，沒有才從瀏覽器偏好挑一個支援的語言（先比完整標籤，再比主語言）。 */
export function detectLocale(): string {
  const saved = savedLocale();
  if (saved) return saved;
  for (const pref of navigator.languages ?? []) {
    const exact = LOCALE_CODES.find((c) => c.toLowerCase() === pref.toLowerCase());
    if (exact) return exact;
    // zh-TW / zh-HK → zh-Hant；zh-CN / zh-SG → zh-Hans
    const lower = pref.toLowerCase();
    if (lower.startsWith("zh")) return /(tw|hk|mo|hant)/.test(lower) ? "zh-Hant" : "zh-Hans";
    const base = LOCALE_CODES.find((c) => c.split("-")[0] === lower.split("-")[0]);
    if (base) return base;
  }
  return SOURCE_LOCALE;
}

/**
 * 語區：榜單按卡片的語言分開列，跟著介面語言走，沒有獨立的開關。
 * 名字用該語言自己寫（作者主頁這種跨語區的清單會標在卡片上），跟 LOCALES 一樣不翻譯。
 * 簡繁體併成一區——同一批讀者兩種都看得懂，拆開只會讓每區都更空。
 */
export const ZONES: { code: Zone; label: string }[] = [
  { code: "zh", label: "中文" },
  { code: "en", label: "English" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
];

/** 介面語言對應的預設語區：看日文介面的人，先看到日文卡。 */
export const defaultZone = (uiLocale: string): Zone => contentLang(uiLocale) as Zone;

/** 語區的顯示名。不分語言的卡沒有自己的語言名，那個才需要翻譯。 */
export function zoneLabel(zone: string): string {
  return ZONES.find((z) => z.code === zone)?.label ?? i18n.global.t("zone.all");
}

/**
 * 卡片內容只有四個語言槽（上游的繁簡是程式轉換的，沒有各自的資料），
 * 所以 UI 的五種語言映射到內容的四種。這個不對齊會讓人困惑，寫在這裡。
 */
export function contentLang(uiLocale: string): string {
  return uiLocale.startsWith("zh") ? "zh" : uiLocale;
}

/**
 * 瀏覽器分頁標題。站名照語言取（shared/site-name.ts）：中文介面是綺夢社，首頁連副標寫成「綺夢社・寢物語」，
 * 其他頁是「頁名 · 綺夢社」；其他語言是 SukiSuki 接標語。
 */
export function pageTitle(part?: string): string {
  const locale = String(i18n.global.locale.value);
  if (part) return sitePageTitle(locale, part);
  return siteLockup(locale) ?? `${siteName(locale)} · ${i18n.global.t("site.tagline")}`;
}
