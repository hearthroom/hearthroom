import { beforeEach } from 'vitest';
import { resetManagedAuthForTest } from '../src/lib/managed-auth';
// Existing suites exercise an unconfigured self-hosted deployment explicitly.
beforeEach(()=>resetManagedAuthForTest(false));
// Node 26 起，執行環境自己帶了一個 globalThis.localStorage；沒給 --localstorage-file
// 時它讀不到也寫不進去。而這個測試環境的 window 也沒有自己的 Storage，於是程式裡
// 每一處「存一下再讀回來」（選了哪一家供應商、成人閘門、登入憑證）在測試裡都靜默
// 失效——整套測試會紅得像產品壞了，其實只是儲存不見了。
//
// 這裡補一份最小的 Storage，行為跟瀏覽器一致：存得進去、讀得回來、清得掉。
const STORAGE_METHODS = new Set<PropertyKey>([
  "length",
  "clear",
  "getItem",
  "key",
  "removeItem",
  "setItem",
]);

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  const base: Storage = {
    get length() { return data.size; },
    clear() { data.clear(); },
    getItem(key: string) { return data.has(key) ? data.get(key)! : null; },
    key(index: number) { return [...data.keys()][index] ?? null; },
    removeItem(key: string) { data.delete(String(key)); },
    setItem(key: string, value: string) { data.set(String(key), String(value)); },
  };
  return new Proxy(base, {
    get(target, prop) {
      if (typeof prop === "symbol" || STORAGE_METHODS.has(prop) || prop in Object.prototype) {
        const val = Reflect.get(target, prop, target);
        return typeof val === "function" ? val.bind(target) : val;
      }
      return data.has(prop) ? data.get(prop) : undefined;
    },
    set(target, prop, value) {
      if (typeof prop === "symbol" || STORAGE_METHODS.has(prop)) {
        return Reflect.set(target, prop, value);
      }
      data.set(prop, String(value));
      return true;
    },
    deleteProperty(_target, prop) {
      if (typeof prop === "string" && !STORAGE_METHODS.has(prop)) {
        data.delete(prop);
      }
      return true;
    },
    has(target, prop) {
      if (typeof prop === "symbol" || STORAGE_METHODS.has(prop) || prop in Object.prototype) {
        return Reflect.has(target, prop);
      }
      return data.has(prop);
    },
    ownKeys() {
      return [...data.keys()];
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop === "string" && data.has(prop)) {
        return { value: data.get(prop), writable: true, enumerable: true, configurable: true };
      }
      return undefined;
    },
  });
}

function usable(candidate: unknown): boolean {
  try {
    const store = candidate as Storage | undefined;
    if (!store) return false;
    store.setItem("__probe__", "1");
    const ok = store.getItem("__probe__") === "1" && Object.keys(store).includes("__probe__");
    store.removeItem("__probe__");
    return ok;
  } catch {
    return false;
  }
}

for (const name of ["localStorage", "sessionStorage"] as const) {
  if (usable((globalThis as Record<string, unknown>)[name])) continue;
  const store = createMemoryStorage();
  Object.defineProperty(globalThis, name, { value: store, configurable: true, writable: true });
  if (typeof window !== "undefined") {
    Object.defineProperty(window, name, { value: store, configurable: true, writable: true });
  }
}

// 埋點用 navigator.sendBeacon 送出（lib/track）。瀏覽器的 sendBeacon 只是排隊、不回 Promise；
// happy-dom 的版本底層是一個 fetch，連不上（測試裡沒有 localhost:3000）時那個 Promise 的失敗沒人接，
// 變成「未處理的拒絕」，整套測試因此不定期紅在不相干的檔案上（updates、play-loading，2026-10-11）。
// 這裡換成照瀏覽器語義的空實現：收下、回 true，不真的發請求。
if (typeof navigator !== 'undefined') {
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, writable: true, value: () => true });
}

// Vue 3 的事件代理在掛載監聽器時會記下 invoker.attached = Date.now()，事件路徑上第一個監聽器
// （例如 BoardPage 的 @click.capture）會記下 e._vts = Date.now()，後續子元件監聽器遇到
// e._vts <= invoker.attached 時會直接丟棄事件。Linux VM 校時可能讓 CLOCK_REALTIME 往回跳
// 0.1–0.9 秒，導致正常的真實點擊被靜默吃掉（例如 board-tag-groups.test.ts）。
// 這裡把未 mock 的 Date.now 錨定到 CLOCK_MONOTONIC（performance.now），不回跳也不停滯；
// vi.useFakeTimers() 與 vi.spyOn(Date, 'now') 照常覆寫 Date.now。
export function createMonotonicNow(wallNow: () => number, monoNow: () => number): () => number {
  const baseWall = wallNow();
  const baseMono = monoNow();
  let last = baseWall;
  return () => {
    const next = Math.floor(baseWall + (monoNow() - baseMono));
    if (next > last) last = next;
    return last;
  };
}

// 先綁住真的 performance.now：有的測試只假 performance、不假 Date，Date.now 不能跟著假時間走。
const monotonicDateNow = createMonotonicNow(Date.now.bind(Date), performance.now.bind(performance));
Date.now = monotonicDateNow;
if (typeof window !== 'undefined' && window.Date && window.Date !== Date) {
  window.Date.now = monotonicDateNow;
}
