/**
 * PWA：可安裝，加上一張「裝到主畫面」的提示卡。
 *
 * 不做資源快取。service worker（public/sw.js）只攔導覽請求給離線頁，其餘原樣放行；
 * 部署後舊分頁的處理交給 chunk-reload，兩者不重疊。
 *
 * 提示卡什麼時候出現：
 * - 不在已安裝的視窗裡（display-mode: standalone）；
 * - 按過「以後再說」的先歇一天再問；再按就越歇越久（1、3、7、14、30 天），不是一次就推滿三十天。
 *   第一次來的人多半不裝，但之後用熟了可能想裝；問太少會讓想裝的人找不到入口（owner 2026-09-15）。
 * - 首屏畫完幾秒後就問（owner 2026-09-15：原本要第二天再問，結果三個平台都看不到提示）。
 * - Chromium 系：等瀏覽器發 beforeinstallprompt 才有得裝，按下去走原生的安裝框。
 * - iOS Safari：沒有事件也沒有 API，只能提示「分享 → 加入主畫面」。
 *
 * 提示卡之外還有常駐入口：關掉提示卡的人之後想裝，不必等三十天。頁尾 App 那一組只放一個入口
 *（lib/footer-nav.ts）：能下載 Android App 的裝置放「下載 App」，那頁有一鍵安裝的按鈕；
 * iOS 這類裝不了 APK 的才在頁尾直接放「安裝 App」。
 *
 * beforeinstallprompt 在頁面載入很早就發，比 Vue 掛上去還早；監聽器放在模組頂層，
 * main.ts 在任何 await 之前就 import 這個檔。
 *
 * 安裝的對象有兩種：站台本身（主站），或卡片 App 網域上的那張卡（lib/site.ts 的 isPlayHost；
 * lib/card-manifest.ts 在對話頁換 manifest）。卡片為什麼要另一個網域，見 lib/site.ts。
 * 卡片 App 網域上從一開始就是 "card"，站台的提示卡在那裡永遠不會跳。
 * 帶 ?install=1 進來（卡片頁按了「加到主畫面」）：等瀏覽器說能裝就把提示卡拿出來，按「安裝」才開原生框
 *（原生框一定要在使用者的點擊裡開）；等不到事件又不是 iOS，就給「從瀏覽器選單安裝」的步驟。
 * 提示卡只替站台自動跳；卡片的安裝入口在卡片頁自己的按鈕上。換了對象就丟掉手上的安裝事件——
 * 它屬於前一份 manifest，瀏覽器會為新的那份再發一次。
 */
import { reactive } from "vue";
import { isDeviceHost, isPlayHost, isPlayOnlyHost } from "./site";

const DISMISS_KEY = "hearthroom.pwa.dismissedAt";
const DISMISS_COUNT_KEY = "hearthroom.pwa.dismissCount";
const DAYS_KEY = "hearthroom.pwa.days";
const DAY_MS = 24 * 60 * 60 * 1000;
/** 第 n 次按「以後再說」之後要歇幾天；超過表長就一直用最後一個。 */
const DISMISS_BACKOFF_DAYS = [1, 3, 7, 14, 30];
export function dismissWaitMs(count: number): number {
  const i = Math.min(Math.max(1, Math.floor(count)), DISMISS_BACKOFF_DAYS.length) - 1;
  return DISMISS_BACKOFF_DAYS[i] * DAY_MS;
}
const MIN_DAYS = 1;
const KEEP_DAYS = 8;

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

const safeStorage = (): Storage | null => { try { return localStorage; } catch { return null; } };

/** 記下今天來過；回傳最近幾天內有幾個不同日期。存不了（隱私模式）就當第一天。 */
export function recordVisit(store: Storage | null, now = Date.now()): number {
  if (!store) return 1;
  const today = new Date(now).toISOString().slice(0, 10);
  let days: string[] = [];
  try { days = JSON.parse(store.getItem(DAYS_KEY) || "[]"); } catch { days = []; }
  if (!Array.isArray(days)) days = [];
  if (!days.includes(today)) days.push(today);
  days = days.filter((d) => typeof d === "string").slice(-KEEP_DAYS);
  try { store.setItem(DAYS_KEY, JSON.stringify(days)); } catch { /* 存不了就下次再算 */ }
  return days.length;
}

/** 是不是在已安裝的 App 視窗裡（standalone；卡片 App 是 fullscreen）。 */
export function isStandalone(): boolean {
  // Presentation only; the native marker never grants authentication or permissions.
  if (/\bHearthroomApp\/[\d.]+\b/.test(navigator.userAgent)) return true;
  try {
    if (matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches) return true;
  } catch { /* 沒有 matchMedia 的環境 */ }
  return (navigator as { standalone?: boolean }).standalone === true;
}

export function isIosSafari(ua = navigator.userAgent): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1);
  if (!ios) return false;
  // Safari 以外的 iOS 瀏覽器（Chrome／Firefox／Edge 的 iOS 版）也能加到主畫面，但入口不在同一個位置；只對 Safari 給步驟。
  return !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
}

/** 純判斷：現在該不該把提示卡拿出來。dismissCount 是按過幾次「以後再說」，決定要歇多久。 */
export function shouldOffer(opts: { standalone: boolean; dismissedAt: number | null; dismissCount?: number; visitDays: number; now?: number }): boolean {
  const now = opts.now ?? Date.now();
  if (opts.standalone) return false;
  if (opts.dismissedAt && now - opts.dismissedAt < dismissWaitMs(opts.dismissCount ?? 1)) return false;
  return opts.visitDays >= MIN_DAYS;
}

export function readDismissedAt(store: Storage | null): number | null {
  const v = Number(store?.getItem(DISMISS_KEY));
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function readDismissCount(store: Storage | null): number {
  const v = Number(store?.getItem(DISMISS_COUNT_KEY));
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

export const installPrompt = reactive({
  /** 提示卡要不要畫出來。 */
  visible: false,
  /** 提示卡此刻真的畫在畫面上（visible 之外還要過延後、導覽、桌寵說話）。由 InstallToast 回報，同樣貼底的升級提示看它讓位。 */
  onScreen: false,
  /** 人在聯機房間裡，或房間剛結束、那句話還在畫面上：提示卡先收起，離開後照舊出現。由 RoomPanels 回報。 */
  inRoom: false,
  /** "native"＝有原生安裝框可以按；"ios"／"menu"＝只能給步驟（Safari 的分享／瀏覽器選單）。 */
  kind: "native" as "native" | "ios" | "menu",
  /** 安裝入口要不要顯示：有原生安裝框、或是 iOS Safari，且不在已安裝的視窗裡。指的是目前的 target。 */
  available: false,
  /** 原生安裝提示的支援度。等待事件、用掉事件或按「以後再說」都不會失去這項能力。 */
  nativeSupported: typeof window !== "undefined" && ("onbeforeinstallprompt" in window || "BeforeInstallPromptEvent" in window),
  /** 現在安裝下去的是站台，還是那張卡。 */
  target: (isPlayHost() ? "card" : "site") as "site" | "card",
  /** target 是卡的時候，卡的名字與頭像（提示卡的標題與圖示用）。 */
  name: "",
  icon: "",
});

let deferred: BeforeInstallPromptEvent | null = null;
let visitDays = 0;

function refreshAvailable(): void {
  installPrompt.available = !isStandalone() && (!!deferred || isIosSafari());
}

/** 這個瀏覽器有沒有辦法把網頁裝到主畫面／桌面（Chromium 系或 iOS Safari）。卡片頁的按鈕看它。 */
export function canInstall(ua = navigator.userAgent): boolean {
  if (/\bHearthroomApp\/[\d.]+\b/.test(ua)) return false;
  return isIosSafari(ua) || (/Chrome\//.test(ua) && !/Firefox|OPR\//.test(ua));
}

/** 首頁要在安裝事件送達前就選好提示。Android WebView 也可能帶 Chrome 字樣。 */
export function supportsInstallPrompt(ua: string): boolean {
  return installPrompt.nativeSupported || (!/\bwv\b/i.test(ua) && canInstall(ua));
}

let toastWanted = false;
/** 卡片 App 網域帶 ?install=1 進來：瀏覽器一說能裝就把提示卡拿出來；等不到就給步驟。 */
export function requestInstallToast(): void {
  if (isStandalone()) return;
  toastWanted = true;
  offerIfWanted();
  setTimeout(() => {
    // manifest 還沒換成這張卡的（讀不到卡片資料）就沒得裝，不拿出來
    if (!toastWanted || installPrompt.visible || !installPrompt.name) return;
    toastWanted = false;
    installPrompt.kind = "menu";
    installPrompt.visible = true;
  }, 4000);
}
function offerIfWanted(): void {
  // manifest 還沒換成這張卡的（name 還空著）就不拿出來：那時手上的事件屬於別份 manifest
  if (!toastWanted || !installPrompt.name) return;
  if (deferred) { toastWanted = false; installPrompt.kind = "native"; installPrompt.visible = true; return; }
  if (isIosSafari()) { toastWanted = false; installPrompt.kind = "ios"; installPrompt.visible = true; }
}

function consider(): void {
  refreshAvailable();
  if (installPrompt.visible) return;
  // 卡片頁：不自動跳「裝 Hearthroom」——裝下去的會是那張卡。入口在頁上的按鈕。
  if (installPrompt.target !== "site") return;
  const store = safeStorage();
  const ok = shouldOffer({ standalone: isStandalone(), dismissedAt: readDismissedAt(store), dismissCount: readDismissCount(store), visitDays });
  if (!ok) return;
  if (deferred) { installPrompt.kind = "native"; installPrompt.visible = true; return; }
  if (isIosSafari()) { installPrompt.kind = "ios"; installPrompt.visible = true; }
}

/** manifest 換了（進出卡片頁）：手上的安裝事件作廢，等瀏覽器為新的 manifest 再發一次。 */
export function setInstallTarget(target: "site" | "card", name = "", icon = ""): void {
  if (installPrompt.target === target && installPrompt.name === name && installPrompt.icon === icon) return;
  deferred = null;
  installPrompt.target = target;
  installPrompt.name = name;
  installPrompt.icon = icon;
  installPrompt.visible = false;
  refreshAvailable();
  offerIfWanted();
}

/** 頁尾「安裝 App」與卡片頁「加到主畫面」：有原生安裝框就直接開；iOS 把步驟卡拿出來（不管有沒有按過以後再說）。 */
export function openInstall(): void {
  if (deferred) { void acceptInstall(); return; }
  if (isIosSafari()) { installPrompt.kind = "ios"; installPrompt.visible = true; return; }
  installPrompt.kind = "menu"; installPrompt.visible = true;
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt.nativeSupported = true;
    deferred = e as BeforeInstallPromptEvent;
    consider();
    offerIfWanted();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installPrompt.visible = false;
    installPrompt.available = false;
    // 裝的是站台才清「以後再說」的計數；裝了一張卡不代表想再被問要不要裝站台
    if (installPrompt.target !== "site") return;
    try { safeStorage()?.removeItem(DISMISS_KEY); safeStorage()?.removeItem(DISMISS_COUNT_KEY); } catch { /* 無妨 */ }
  });
}

/** 頁面掛上之後叫一次：記今天來過，然後看要不要提示。 */
export function startInstallPrompt(): void {
  visitDays = recordVisit(safeStorage());
  refreshAvailable();
  // 等首屏畫完再出現，別跟內容搶第一眼
  setTimeout(consider, 3000);
}

export async function acceptInstall(): Promise<void> {
  const ev = deferred;
  if (!ev) { installPrompt.visible = false; return; }
  deferred = null;
  installPrompt.visible = false;
  installPrompt.available = false;
  try {
    await ev.prompt();
    const { outcome } = await ev.userChoice;
    // 卡片的安裝框被關掉不算「以後再說」：那是站台提示卡的計數
    if (outcome === "dismissed" && installPrompt.target === "site") dismissInstall();
  } catch { if (installPrompt.target === "site") dismissInstall(); }
}

export function dismissInstall(): void {
  installPrompt.visible = false;
  // 卡片的提示卡是使用者自己按「加到主畫面」叫出來的，關掉不算「以後再說」：下次按還是要跳
  if (installPrompt.target !== "site") return;
  try {
    const store = safeStorage();
    store?.setItem(DISMISS_KEY, String(Date.now()));
    store?.setItem(DISMISS_COUNT_KEY, String(readDismissCount(store) + 1));
  } catch { /* 存不了就下次再問 */ }
}

/** 只在正式建置、且在主站網域上註冊：子網域（沙箱殼、卡片 App）跑的是同一個 Worker，不該讓站台的 SW 掛到那裡。 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  // device. 只跑伺服器當下給的檔案。這個網域以前若開過一般站台，留下的 SW 要拿掉，免得舊頁面從快取出來。
  if (isDeviceHost()) { void navigator.serviceWorker.getRegistrations().then(all => all.forEach(one => one.unregister())).catch(() => {}); return; }
  if (/^c[0-9a-f-]+\./i.test(location.hostname) || isPlayOnlyHost()) return;
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => { /* 註冊失敗不影響站台 */ }); });
}
