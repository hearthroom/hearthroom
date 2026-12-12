import { computed, ref } from "vue";
import { XMAS_2026, xmas2026Mode, type Xmas2026Mode } from "../../../shared/xmas-2026";
import { cosmetic } from "../../../shared/cosmetics";

/**
 * 外觀：深淺模式與主題。
 *
 * 狀態就是 <html> 上的兩個屬性——data-mode 是實際生效的深或淺，data-theme 是主題。
 * index.html 的 inline script 在第一次繪製前用同樣的鍵讀 localStorage 先寫好屬性，
 * 這裡接手之後負責：跟著系統切換、把選擇存回去、同步瀏覽器的 theme-color。
 *
 * 偏好存本機而不是進網址：外觀是「我的螢幕」的事，分享連結給別人時不該把我的
 * 深色模式一起塞給他（語言則相反，見 router.ts）。
 */

export type Mode = "system" | "light" | "dark";

export const MODES: Mode[] = ["system", "light", "dark"];

/** 主題清單。名字是翻譯鍵的一部分；swatch 是選單上那個色點，跟 themes.css 的 --accent 一致。 */
export const THEMES: { id: string; swatch: string; swatchDark: string }[] = [
  { id: "coral", swatch: "#ef4f6f", swatchDark: "#ef4f6f" },
  { id: "amber", swatch: "#b9711a", swatchDark: "#d48a2a" },
  { id: "violet", swatch: "#7048e8", swatchDark: "#8b6cf0" },
  { id: "ocean", swatch: "#147f96", swatchDark: "#2aa5c0" },
  { id: "forest", swatch: "#23875f", swatchDark: "#35a878" },
  { id: "sepia", swatch: "#b0512c", swatchDark: "#cf6a42" },
  { id: "ink", swatch: "#17171c", swatchDark: "#f2f2f5" },
];
export const DEFAULT_THEME = "coral";

/**
 * 聖誕主題（data-skin）：擁有 theme_xmas_<id> 才能套，擁有 theme_xmas_<id>_a 才有落雪與彩燈。
 * 配色在 styles/skins.css；套上時固定深色。擁有永久有效，不看 XMAS2026 開關。
 * level 是解鎖它的通行證排與等級（給鎖住時的標籤）。
 */
export type Skin = "red" | "night" | "warm";
export const THEMES_XMAS: { id: Skin; key: string; source: { row?: string; level?: number } }[] = (["red", "night", "warm"] as const)
  .map((id) => ({ id, key: `theme_xmas_${id}`, source: cosmetic(`theme_xmas_${id}`)!.source }));

const MODE_KEY = "hearthroom.mode";
const THEME_KEY = "hearthroom.theme";
const SKIN_KEY = "hearthroom.skin";
const FX_KEY = "hearthroom.fx";
/** 線上驗收用：內部帳號（預覽模式下讀得到通行證）設了這個鍵，三套主題都能試 */
const PREVIEW_KEY = "hearthroom.skin.preview";
const FESTIVE_END = Date.parse(XMAS_2026.festiveEnd);

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null) => {
  try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* 無痕模式：這次不記 */ }
};

const isMode = (v: unknown): v is Mode => v === "system" || v === "light" || v === "dark";
const isTheme = (v: unknown): v is string => THEMES.some((t) => t.id === v);
const isSkin = (v: unknown): v is Skin => THEMES_XMAS.some((t) => t.id === v);

const mode = ref<Mode>(isMode(read(MODE_KEY)) ? (read(MODE_KEY) as Mode) : "system");
const theme = ref<string>(isTheme(read(THEME_KEY)) ? (read(THEME_KEY) as string) : DEFAULT_THEME);
/** index.html 已經照本機鍵先套上；擁有清單讀到後沒擁有就退回原本的主題 */
const skin = ref<Skin | null>(isSkin(read(SKIN_KEY)) ? (read(SKIN_KEY) as Skin) : null);
const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
/** 沒選過就照系統：要求減少動態的人預設關 */
const fxPref = ref(read(FX_KEY) === null ? !reducedMotion : read(FX_KEY) === "1");
/** 這個帳號擁有的裝扮鍵；null＝還不知道（沒登入、還沒讀到），這時不動已套的主題 */
const owned = ref<readonly string[] | null>(null);
/** null＝站台設定還沒讀到，這時不動已套的主題 */
const xmasMode = ref<Xmas2026Mode | null>(null);
/** 伺服器說這個帳號看得到預覽（預覽模式下的管理員與內部測試帳號），跟擁有清單同一份回應到 */
const passPreview = ref(false);
/** 到了收起時間就跳一下，開著的分頁也會收掉節日元素 */
const festiveTick = ref(0);

const previewAll = () => xmasMode.value === "preview" && passPreview.value && read(PREVIEW_KEY) === "1";
/** 擁有這件裝扮（主題、桌寵聖誕裝…）；預覽模式下的內部帳號全部算擁有 */
export const ownsCosmetic = (key: string): boolean => previewAll() || !!owned.value?.includes(key);
export const ownsTheme = ownsCosmetic;
const ownsSkin = (id: Skin) => ownsTheme(`theme_xmas_${id}`) || ownsTheme(`theme_xmas_${id}_a`);
/** 動效：選了主題、擁有它的動態版、而且沒關掉 */
export const fxActive = computed(() => !!skin.value && fxPref.value && ownsTheme(`theme_xmas_${skin.value}_a`));

/**
 * 所有人都看得到的節日元素（首頁活動橫幅、聖誕蘇綺、簽到禮盒）：XMAS2026 開著（預覽時只有內部帳號），
 * 而且還沒到收起的時間（until，預設是節日元素收起的時刻；聖誕精選的展示另有自己的結束時刻）。跟擁有無關。
 */
export function festiveOn(now = Date.now(), until = FESTIVE_END): boolean {
  void festiveTick.value;
  return (xmasMode.value === "on" || (xmasMode.value === "preview" && passPreview.value)) && now < until;
}
let festiveTimer = false;
function armFestiveEnd(): void {
  const left = FESTIVE_END - Date.now();
  if (left <= 0) { festiveTimer = false; return; }
  festiveTimer = true;
  // setTimeout 最多約 24.8 天，超過就分段等
  setTimeout(() => { festiveTick.value++; armFestiveEnd(); }, Math.min(left, 2 ** 31 - 1));
}

const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
const systemDark = ref(media?.matches ?? false);
media?.addEventListener("change", (e) => { systemDark.value = e.matches; apply(); });

/**
 * 介紹頁固定晴空淺色（ui.md v8 §2：素材是白天的插畫，深色頁底會把畫面框成黑洞）。
 * 在頁上的期間暫時蓋掉使用者的深淺與聖誕主題，離開就還原；使用者的選擇本身不動。
 */
const lightPage = ref(false);
export function holdLightPage(on: boolean): void {
  lightPage.value = on;
  apply();
}

/** 實際生效的深或淺。聖誕主題固定深色；介紹頁期間固定淺色。 */
export const resolvedMode = computed<"light" | "dark">(() =>
  lightPage.value ? "light" : skin.value ? "dark" : mode.value === "system" ? (systemDark.value ? "dark" : "light") : mode.value,
);

/** 擁有清單或站台設定變了：套著的主題沒擁有就拿掉（退款之後下次載入就回到原本的主題）。兩樣有一樣還不知道就先不動 */
function revalidate(): void {
  if (owned.value !== null && xmasMode.value !== null && skin.value && !ownsSkin(skin.value)) {
    skin.value = null;
    write(SKIN_KEY, null);
  }
  apply();
}
/** 擁有清單與預覽資格一起設（同一份本人外觀回應），不會先拿到一半就把預覽主題退掉 */
/** yearPreview：在 Harbor 預覽名單上、年報還沒開（首頁放年報入口）；跟 owned、預覽資格同一次到。 */
const yearPreview = ref(false);
export const yearPreviewOn = (): boolean => yearPreview.value;
export function setOwned(list: readonly string[], preview = false, year = false): void { owned.value = [...list]; passPreview.value = preview; yearPreview.value = year; revalidate(); }
/** 通行證同步後的最新擁有清單（剛升級拿到的主題不用重新整理就能套）；預覽資格不變 */
export function refreshOwned(list: readonly string[]): void { owned.value = [...list]; revalidate(); }
export function setXmasMode(raw: unknown): void {
  xmasMode.value = xmas2026Mode(raw);
  if (!festiveTimer) armFestiveEnd();
  revalidate();
}

/** 對話頁把系統狀態列塗成卡片頂欄色的期間，站台的深淺切換不能把它蓋回紙色。 */
let chromeOverride: string | null = null;

function apply(): void {
  const d = document.documentElement;
  d.dataset.mode = resolvedMode.value;
  if (skin.value && !lightPage.value) d.dataset.skin = skin.value;
  else delete d.dataset.skin;
  // 聖誕主題蓋掉一般主題：兩組變數不疊
  if (theme.value === DEFAULT_THEME || (skin.value && !lightPage.value)) delete d.dataset.theme;
  else d.dataset.theme = theme.value;
  d.classList.toggle("fx-on", fxActive.value && !lightPage.value);
  // 瀏覽器的視窗外框（手機的網址列）跟著紙的顏色走，不然深色頁面頂著一條白；對話頁上跟卡片頂欄走。
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const color = chromeOverride || getComputedStyle(d).getPropertyValue("--hr-page-bg").trim() || meta?.content || "";
  if (color) replaceThemeColor(color);
  // 對話頁期間 body 也塗成同色：iOS 狀態列的半透明、下拉回彈、畫布沒蓋滿的邊緣都會透出 body。
  if (chromeOverride) document.body.style.backgroundColor = chromeOverride;
  else document.body.style.removeProperty("background-color");
}

/**
 * 換掉整個 <meta name="theme-color">，不改它的 content：iOS Safari 對既有標籤改屬性不保證重新染色，
 * 開頁之後就不再變（2026-09-26 owner iPhone 實測：改 content 無效）。
 */
function replaceThemeColor(color: string): void {
  const old = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (old?.content === color) return;
  old?.remove();
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = color;
  document.head.appendChild(meta);
}

export function useAppearance() {
  return {
    mode: computed(() => mode.value),
    theme: computed(() => theme.value),
    resolvedMode,
    setMode(m: Mode) {
      mode.value = m;
      write(MODE_KEY, m === "system" ? null : m);
      apply();
    },
    setTheme(t: string) {
      if (!isTheme(t)) return;
      theme.value = t;
      write(THEME_KEY, t === DEFAULT_THEME ? null : t);
      // 選一般主題＝離開聖誕主題
      skin.value = null;
      write(SKIN_KEY, null);
      apply();
    },
    skin: computed(() => skin.value),
    /** 站台設定讀到了，而且活動開著（預覽也算）；讀不到或還沒讀到是 false */
    xmasOpen: computed(() => xmasMode.value === "on" || xmasMode.value === "preview"),
    fx: fxActive,
    /** 沒擁有的不套；null＝回到一般主題 */
    setSkin(s: Skin | null) {
      if (s !== null && !(isSkin(s) && ownsSkin(s))) return;
      skin.value = s;
      write(SKIN_KEY, s);
      apply();
    },
    setFx(on: boolean) {
      fxPref.value = on;
      write(FX_KEY, on ? "1" : "0");
      apply();
    },
    /** 掛載時呼叫一次：inline script 已經寫過屬性，這裡補 theme-color 與系統監聽。 */
    init: apply,
    /** 對話頁的頂欄色（null＝離開對話頁，回到站台紙色）。系統切換深淺時也保持這個顏色。 */
    setChromeColor(color: string | null) {
      if (color === chromeOverride) return;
      chromeOverride = color;
      apply();
    },
  };
}
