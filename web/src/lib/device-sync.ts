/**
 * device. 這一邊：把主站的草稿與顯示偏好拿過來，之後有變動就寫回去（規則在 shared/device-bridge.ts）。
 *
 * 兩邊各留一份、較新的為準，所以拿不到、或來不及寫回時不會少東西。拿到的字只放進輸入框，不會自己送出。
 * 草稿只搬正在玩的這張卡的。兩邊同步過的那一份記在 SYNCED：主站沒有、這裡還是同一份，就是在主站送出或刪掉了，
 * 這裡的也刪；跟記的不同才是這裡新打的字。反過來，主站還是同一份、這裡沒有了，就是在這裡送出後來不及寫回，主站的也刪。
 */
import { DEVICE_BRIDGE_PATH } from "../../../shared/device-policy";
import { draftRole, FORGET_PATH, readItems, writeItems, type BridgeItems, type FromBridge, type ToBridge } from "../../../shared/device-bridge";
import { communityHost } from "./site";

/** 打開卡片前最多等主站多久。 */
const PULL_MS = 2000;
/** 離開前寫回主站最多等多久。 */
const PUSH_MS = 1000;
const EVERY_MS = 1000;
const SYNCED = "hearthroom.device.synced";

let frame: HTMLIFrameElement | null = null;
let ready: Promise<boolean> | null = null;
let known: BridgeItems = {};
/** 主站那邊有、還沒搬過來的。 */
let offered: BridgeItems = {};
/** 這一頁玩過的卡：只搬它們的草稿。 */
const roles = new Set<string>();
let lastId = 0;
let pulled = false;
const waiting = new Map<number, () => void>();
let onState: ((items: BridgeItems) => void) | null = null;

const main = () => `https://${communityHost()}`;
const stores = () => ({ local: localStorage, session: sessionStorage });
const send = (message: ToBridge) => frame?.contentWindow?.postMessage(message, main());
const within = <T>(work: Promise<T>, ms: number, late: T) => Promise.race([work, new Promise<T>((done) => { setTimeout(done, ms, late); })]);

function connect(): Promise<boolean> {
  return ready ??= new Promise((resolve) => {
    window.addEventListener("message", (event: MessageEvent<FromBridge>) => {
      if (event.origin !== main() || !frame || event.source !== frame.contentWindow) return;
      const message = event.data;
      if (message?.t === "ready") resolve(true);
      else if (message?.t === "state") onState?.(message.items);
      else if (message?.t === "done") { waiting.get(message.id)?.(); waiting.delete(message.id); }
    });
    frame = document.createElement("iframe");
    frame.hidden = true;
    frame.setAttribute("aria-hidden", "true");
    frame.src = main() + DEVICE_BRIDGE_PATH;
    document.body.append(frame);
  });
}

const ours = (key: string) => { const role = draftRole(key); return role === null || roles.has(role); };

/** 同一份的記號：草稿用存的時間（不多留一份內容），其餘用值本身。 */
function markOf(value: string): string {
  try { return String((JSON.parse(value) as { savedAt?: number }).savedAt ?? value); } catch { return value; }
}
function readSynced(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(SYNCED) ?? "{}") as Record<string, string> ?? {}; } catch { return {}; }
}
/** 把 known 記下來；不在這裡的卡維持原樣，已經沒有的拿掉。 */
function noteSynced(): void {
  const next = Object.fromEntries(Object.entries(readSynced()).filter(([key]) => !ours(key)));
  for (const [key, value] of Object.entries(known)) if (value !== null) next[key] = markOf(value);
  try { localStorage.setItem(SYNCED, JSON.stringify(next)); } catch { /* 記不下來：下次當成這裡新打的，寧可多留 */ }
}

/** 搬 wanted 這些：主站的放過來，在主站已經沒有的刪掉。 */
function take(wanted: (key: string) => boolean): void {
  try {
    const synced = readSynced(), items = Object.fromEntries(Object.entries(offered).filter(([key]) => wanted(key)));
    for (const [key, value] of Object.entries(readItems(stores(), wanted))) {
      if (wanted(key) && !(key in items) && synced[key] === markOf(value!)) writeItems(stores(), { [key]: null });
    }
    const here = readItems(stores(), wanted);
    for (const [key, value] of Object.entries(items)) {
      // 記成主站有這份，下一次寫回就會把它刪掉。
      if (value !== null && !(key in here) && synced[key] === markOf(value)) { known[key] = value; delete items[key]; }
    }
    writeItems(stores(), items);
    for (const [key, value] of Object.entries(readItems(stores(), wanted))) if (items[key] === value) known[key] = value!;
    noteSynced();
  } catch { /* 存不了就照這裡有的開 */ }
}

/** 寫回跟上次不同的部分；全部一樣就不送。 */
function push(): Promise<void> {
  const now = readItems(stores(), ours);
  const changed: BridgeItems = {};
  for (const [key, value] of Object.entries(now)) if (known[key] !== value) changed[key] = value;
  for (const key of Object.keys(known)) if (!(key in now)) changed[key] = null;
  if (!Object.keys(changed).length) return Promise.resolve();
  const id = ++lastId;
  return new Promise((resolve) => {
    waiting.set(id, () => { known = { ...known, ...now }; for (const key of Object.keys(changed)) if (changed[key] === null) delete known[key]; noteSynced(); resolve(); });
    send({ t: "write", id, items: changed });
  });
}

/** 打開卡片之前叫一次。拿不到就照原樣開，之後也不寫回：沒看過主站那份，不能說哪些被刪了。 */
export async function pullFromMain(): Promise<void> {
  if (pulled) return;
  const items = await within(connect().then(() => new Promise<BridgeItems | null>((resolve) => { onState = resolve; send({ t: "read" }); })), PULL_MS, null);
  onState = null;
  if (!items || pulled) return;
  pulled = true;
  offered = items;
  take((key) => draftRole(key) === null);
  setInterval(() => { void push(); }, EVERY_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void push(); });
}

/** 知道是哪張卡之後、掛上之前叫：這張卡的草稿。每張卡一頁只搬一次，之後以這裡的為準。 */
export function takeDrafts(roleId: string): void {
  if (!pulled || roles.has(roleId)) return;
  roles.add(roleId);
  take((key) => draftRole(key) === roleId);
}

/** 回主站之前：把還沒寫回的寫回去。 */
export const pushToMain = (): Promise<void> => pulled ? within(push(), PUSH_MS, undefined) : Promise.resolve();

/** 在這裡登出：主站那邊的登入、草稿與聊天快取也清掉。 */
export async function signOutMain(): Promise<void> {
  pulled = true;
  known = {};
  void fetch(main() + FORGET_PATH, { method: "POST", mode: "no-cors", credentials: "include", keepalive: true }).catch(() => {});
  await within(connect().then(() => new Promise<void>((resolve) => { const id = ++lastId; waiting.set(id, resolve); send({ t: "signout", id }); })), PULL_MS, undefined);
}
