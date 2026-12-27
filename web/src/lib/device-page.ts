/**
 * 會用到麥克風的卡在 device.<站台> 玩（伺服器那一半在 src/device-host.ts）。舞台在掛上卡片之前問 move()。
 *
 * 去：主站發現這張卡有宣告、這個人開著這項功能、瀏覽器支援，就帶著登入過去（pages/DeviceHandoffPage）。
 * 回：到了那裡發現卡片沒有宣告、功能關著，或登入帶不過去，就回主站照玩；網址帶 STAY，這個分頁不再自動過去。
 * 玩到一半不換網址，也不在有 AI 呼叫進行中的時候換。
 */
import { microphoneAnswer } from "@/lib/features";
import { authRequest } from "@/lib/managed-auth";
import { inAndroidApp } from "@/lib/route-lines";
import { isStandalone } from "@/lib/pwa";
import { pushToMain } from "@/lib/device-sync";
import { SOURCE_LOCALE } from "@/lib/i18n";
import { communityHost, isDeviceHost } from "@/lib/site";
import { useSession } from "@/lib/session";
import { DEVICE_USED as USED_KEY, FORGET_PATH } from "../../../shared/device-bridge";
import { SITE_HOSTS } from "../../../shared/site-hosts";
import { i18n } from "./i18n";
import { track } from "./track";

/** 要換手單最多等多久；過了就留在主站。拿到之後的跳轉由瀏覽器走，不算在內。 */
const HANDOFF_MS = 3000;
const STAY = "#stay";
const STAY_KEY = "hearthroom.device.stay";
const GOING_KEY = "hearthroom.device.going";
const CALLS = ["lt:activeStream:", "lt:pendingStop:", "lt:pendingBackward:"];
const CALL_MAX_MS = 30 * 60_000;
const SITE_PLAY = /^(?:\/(zh-Hant|zh-Hans|en|ja|ko))?\/play\/([1-9]\d{0,11})\/?$/;
const DEVICE_PLAY = /^\/([1-9]\d{0,11})\/?$/;

type Address = Pick<Location, "pathname" | "search" | "hash">;
const onDevice = isDeviceHost();
const embedded = window.top !== window;
const onMain = !embedded && (SITE_HOSTS as readonly string[]).includes(location.hostname);
export const deviceOrigin = (): string => `https://device.${communityHost()}`;

/** 主站的遊玩網址換成 device. 的；不是遊玩頁就是 null。 */
export function devicePath(at: Address, extra: [string, string][] = []): string | null {
  const [, locale, number] = SITE_PLAY.exec(at.pathname) ?? [];
  if (!number) return null;
  const query = new URLSearchParams(at.search);
  query.set("lang", locale ?? SOURCE_LOCALE);
  for (const [key, value] of extra) query.set(key, value);
  return `/${number}/?${query}${at.hash}`;
}
/** 反過來。這個分頁之後留在主站。 */
export function mainPath(at: Address, extra: [string, string][] = []): string {
  const number = DEVICE_PLAY.exec(at.pathname)?.[1];
  const query = new URLSearchParams(at.search);
  const lang = query.get("lang") ?? String(i18n.global.locale.value);
  query.delete("lang");
  for (const [key, value] of extra) query.set(key, value);
  const prefix = lang === SOURCE_LOCALE ? "" : `/${lang}`;
  return `${prefix}${number ? `/play/${number}` : "/"}${query.size ? `?${query}` : ""}${STAY}`;
}

const read = (store: "localStorage" | "sessionStorage", key: string) => { try { return window[store].getItem(key); } catch { return null; } };
const write = (store: "localStorage" | "sessionStorage", key: string, value: string | null) => {
  try { if (value === null) window[store].removeItem(key); else window[store].setItem(key, value); } catch { /* 存不了就只有這一頁記得 */ }
};

if (onMain && location.hash === STAY) {
  write("sessionStorage", STAY_KEY, "1");
  history.replaceState(history.state, "", location.pathname + location.search);
}

/** 還有沒拿到結果的 AI 呼叫：換網址後那一頁認不得它。沒有時間的當作還在進行。 */
function calling(now = Date.now()): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !CALLS.some((prefix) => key.startsWith(prefix))) continue;
      const entry = JSON.parse(localStorage.getItem(key) ?? "null") as { pendingSince?: number; requestedAt?: number; updatedAt?: number } | null;
      const since = entry?.pendingSince ?? entry?.requestedAt ?? entry?.updatedAt;
      if (entry && !(typeof since === "number" && now - since > CALL_MAX_MS)) return true;
    }
  } catch { return true; }
  return false;
}

type Policy = { allowsFeature?: (name: string) => boolean };
/** 審核中的卡留在主站：審核用的資料不放到 device.。 */
const underReview = () => new URLSearchParams(location.search).has("review");
/** 聯機房間留在主站：房間介面與即時連線不放到 device.。 */
const inRoom = () => new URLSearchParams(location.search).has("room");
/** 目前只有 Chromium 確認過允許是按網址分開記的；Android App 與主畫面 App 過去會多一條網址列，先不開。 */
const usable = () => "userAgentData" in navigator && !inAndroidApp() && !isStandalone();
const allowed = () => (document as { featurePolicy?: Policy }).featurePolicy?.allowsFeature?.("microphone") !== false;

/** 畫布給的：把打好的字存好。真的要換網址時才叫，免得沒去成、之後又跳出舊的字。 */
let keepText = () => {};
let once: { path: string; params: [string, string][] } | null = null;
/** 用過就從網址拿掉的參數：卡片還沒掛上就換網址時要帶過去。 */
export function keepThroughMove(params: Record<string, string>): void { once = { path: location.pathname, params: Object.entries(params) }; }
/** 選好的存檔只記在瀏覽紀錄裡，換網域就沒了，所以放進網址帶過去。 */
function carried(): [string, string][] {
  const archive = (history.state as { playArchive?: { conversationId?: unknown } | null } | null)?.playArchive?.conversationId;
  return [...(once?.path === location.pathname ? once.params : []), ...(typeof archive === "string" && archive ? [["archive", archive] as [string, string]] : [])];
}

/** 帶著登入過去。拿不到換手單就回 false，留在原頁。 */
async function go(): Promise<boolean> {
  const to = devicePath(location, carried());
  if (!to) return false;
  const origin = deviceOrigin();
  let next = origin + to;
  if (useSession().me) {
    try {
      const { url } = await authRequest<{ url: string }>("route-start", { targetOrigin: origin, returnTo: to }, AbortSignal.timeout(HANDOFF_MS));
      if (typeof url !== "string" || !url.startsWith(`${origin}/auth/route/prepare?`)) throw new Error("route_target_invalid");
      next = url;
    } catch {
      track("card_mic", { detail: "move_failed" });
      return false;
    }
    write("sessionStorage", GOING_KEY, JSON.stringify({ to, back: location.pathname + location.search, at: Date.now() }));
  }
  keepText();
  write("localStorage", USED_KEY, "1");
  location.replace(next);
  return true;
}

/** 回主站同一張卡。 */
async function leave(): Promise<void> {
  const to = `https://${communityHost()}${mainPath(location, carried())}`;
  keepText();
  await pushToMain();
  location.replace(to);
}

/** 正在過去：主站的過場頁用。 */
export function goingToDevice(): { to: string; back: string } | null {
  try {
    const going = JSON.parse(read("sessionStorage", GOING_KEY) ?? "null") as { to?: unknown; back?: unknown; at?: unknown } | null;
    if (typeof going?.to !== "string" || typeof going.back !== "string" || !(Date.now() - Number(going.at) < 60_000)) return null;
    return { to: going.to, back: going.back };
  } catch { return null; }
}
export const doneGoing = (): void => write("sessionStorage", GOING_KEY, null);
export const stayOnMain = (): void => write("sessionStorage", STAY_KEY, "1");
/** 主站登出後：那邊的登入、草稿與聊天快取也清掉。沒去過就什麼都不做。 */
export function forgetDevice(): void {
  if (!onMain || !read("localStorage", USED_KEY)) return;
  write("localStorage", USED_KEY, null);
  void fetch(deviceOrigin() + FORGET_PATH, { method: "POST", mode: "no-cors", credentials: "include", keepalive: true }).catch(() => {});
}

/** 按了「重新載入」卻沒過去時要說什麼：回覆還在跑就請他等，再按也不會過去。 */
export const reloadFailure = (): string => calling() ? "play.microphone.replying" : "library.loadFailed";

/** 玩家按了錄音，這一頁卻錄不到的原因；reload＝換過去就能錄。 */
export function whyNotHere(): "reload" | "review" | "embedded" | "app" | "browser" {
  if (underReview()) return "review";
  if (embedded) return "embedded";
  if (inAndroidApp()) return "app";
  return devicePage.canGo() ? "reload" : "browser";
}

export const devicePage = {
  recording: onDevice,
  /** 這一頁真的能錄。編輯頁裡的測試對話、主站、不支援的瀏覽器都不能。 */
  supported: () => onDevice && !embedded && usable() && allowed(),
  /** 卡片掛上之前問一次；true＝正在換網址，不要掛。 */
  move(declared: boolean, keep: () => void = () => {}): boolean | Promise<boolean> {
    keepText = keep;
    if (onDevice) {
      // 這裡只放有宣告的沙箱卡。答案還沒到就先開卡，晚到的答案由舞台接手；確定關著才回主站。
      // 關著但有回覆還在跑：這次先在這裡接完，下次打開再回去。沒宣告的卡與聯機房間不能留，不等。
      if (declared && !embedded && usable() && !inRoom() && (microphoneAnswer.value !== false || calling())) return false;
      void leave();
      return true;
    }
    if (!declared || !onMain || microphoneAnswer.value !== true || !usable() || underReview() || inRoom() || read("sessionStorage", STAY_KEY) || calling()) return false;
    return go();
  },
  /** 玩家在卡片資訊裡自己選擇過去。主站上這張卡有宣告、功能也開著時才有。 */
  canGo: () => onMain && microphoneAnswer.value === true && usable() && !underReview() && !inRoom(),
  /** 有回覆還在跑時不換。 */
  go: async () => !calling() && await go(),
};
