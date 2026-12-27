/**
 * 主站與 device. 之間搬的東西：沒送出的草稿、遊客挑好的開場白、顯示偏好。兩邊都用這一份規則檢查收到的值。
 *
 * 主站的 /device-bridge（web/src/device-bridge.ts）是唯一的出口。收到的每個值都當不可信：
 * 只收認得的鍵，草稿只當純文字並限長度，其餘只收整數或清單裡的值，重新組過才寫進去。
 */
export const COMPOSER_DRAFT = "moonstage-composer-draft:";
export const GUEST_DRAFT = "moonstage-guest-draft";
const PREFERENCES: Record<string, RegExp> = {
  "hearthroom.mode": /^(?:system|light|dark)$/,
  "hearthroom.theme": /^[a-z][a-z0-9-]{0,31}$/,
  "hearthroom.skin": /^(?:red|night|warm)$/,
  "hearthroom.fx": /^[01]$/,
  "hearthroom.locale": /^(?:zh-Hant|zh-Hans|en|ja|ko)$/,
};
/** 主站記著這個瀏覽器用過 device.：主站登出時才需要連那邊一起。 */
export const DEVICE_USED = "hearthroom.device.used";
/** 登出時請對面也登出（src/device-host.ts）。 */
export const FORGET_PATH = "/v1/auth/forget";
const TEXT_MAX = 100_000;
const DRAFTS_MAX = 20;

/** 訊息：小頁面載好先說 ready；state 是整份內容；write 的 null 是刪除。 */
export type BridgeItems = Record<string, string | null>;
export type ToBridge = { t: "read" } | { t: "write"; id: number; items: BridgeItems } | { t: "signout"; id: number };
export type FromBridge = { t: "ready" } | { t: "state"; items: BridgeItems } | { t: "done"; id: number };

export type Stores = { local: Storage; session: Storage };
const storeOf = (key: string, stores: Stores) => key === GUEST_DRAFT ? stores.session : stores.local;

function known(key: string): boolean {
  if (key === GUEST_DRAFT || Object.hasOwn(PREFERENCES, key)) return true;
  if (!key.startsWith(COMPOSER_DRAFT) || key.length > 400) return false;
  try {
    const scope: unknown = JSON.parse(key.slice(COMPOSER_DRAFT.length));
    return Array.isArray(scope) && scope.length === 3 && scope.every(part => typeof part === "string");
  } catch { return false; }
}

/** 認得、而且檢查過的值；否則 null。 */
export function acceptedItem(key: string, value: unknown, now = Date.now()): string | null {
  if (!known(key) || typeof value !== "string") return null;
  const preference = PREFERENCES[key];
  if (preference) return preference.test(value) ? value : null;
  try {
    const raw = JSON.parse(value) as Record<string, unknown> | null;
    const text = key === GUEST_DRAFT ? raw?.content : raw?.text;
    const savedAt = raw?.savedAt;
    if (typeof text !== "string" || text.length > TEXT_MAX || typeof savedAt !== "number" || !(savedAt > 0) || savedAt > now + 60_000) return null;
    if (key !== GUEST_DRAFT) return JSON.stringify({ text, savedAt });
    const { roleId, greetingIndex } = raw!;
    if (typeof roleId !== "string" || !/^[\w-]{1,80}$/.test(roleId) || !Number.isInteger(greetingIndex) || (greetingIndex as number) < 0 || (greetingIndex as number) > 9999) return null;
    return JSON.stringify({ roleId, content: text, greetingIndex, savedAt });
  } catch { return null; }
}

/** 草稿屬於哪張卡；不是草稿就是 null。 */
export function draftRole(key: string): string | null {
  return key.startsWith(COMPOSER_DRAFT) && known(key) ? (JSON.parse(key.slice(COMPOSER_DRAFT.length)) as string[])[1]! : null;
}

export function readItems(stores: Stores, wanted: (key: string) => boolean = () => true): BridgeItems {
  const items: BridgeItems = {};
  const drafts: string[] = [];
  for (let i = 0; i < stores.local.length; i++) {
    const key = stores.local.key(i);
    if (key?.startsWith(COMPOSER_DRAFT)) drafts.push(key);
  }
  for (const key of [...Object.keys(PREFERENCES), GUEST_DRAFT, ...drafts.filter(wanted).slice(0, DRAFTS_MAX)]) {
    const value = acceptedItem(key, storeOf(key, stores).getItem(key));
    if (value !== null) items[key] = value;
  }
  return items;
}

const savedAt = (value: string | null): number => { try { return Number((JSON.parse(value ?? "") as { savedAt?: unknown }).savedAt) || 0; } catch { return 0; } };

/** 寫進這一邊。草稿兩邊都有時留較新的那份；不認得或不合格的值略過。 */
export function writeItems(stores: Stores, items: unknown): void {
  if (!items || typeof items !== "object") return;
  for (const [key, value] of Object.entries(items).slice(0, DRAFTS_MAX * 2 + 10)) {
    if (!known(key)) continue;
    const store = storeOf(key, stores);
    if (value === null) { store.removeItem(key); continue; }
    const next = acceptedItem(key, value);
    if (next === null || (!Object.hasOwn(PREFERENCES, key) && savedAt(store.getItem(key)) > savedAt(next))) continue;
    store.setItem(key, next);
  }
}
