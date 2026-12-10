/** Overflow storage for editor snapshots that exceed Web Storage's per-origin quota. */
const databaseName = "hearthroom-editor-drafts";
const storeName = "snapshots";
const waitMs = 1_000;
let opening: Promise<IDBDatabase | null> | undefined;

function openDatabase() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  return opening ??= new Promise<IDBDatabase | null>((resolve) => {
    const request = indexedDB.open(databaseName, 1);
    let expired = false;
    const abandon = () => {
      expired = true;
      clearTimeout(timer);
      resolve(null);
    };
    const timer = setTimeout(abandon, waitMs);
    request.onupgradeneeded = () => {
      if (expired) request.transaction?.abort();
      else request.result.createObjectStore(storeName);
    };
    request.onblocked = abandon;
    request.onerror = abandon;
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      if (expired) { db.close(); return; }
      const close = () => { db.close(); opening = undefined; };
      db.onversionchange = close;
      db.onclose = close;
      resolve(db);
    };
  }).catch(() => null).then(db => {
    if (!db) opening = undefined;
    return db;
  });
}

async function inDatabase<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<{ value: T } | null> {
  try {
    const db = await openDatabase();
    if (!db) return null;
    return await new Promise((resolve) => {
      const tx = db.transaction(storeName, mode);
      const request = run(tx.objectStore(storeName));
      const timer = setTimeout(() => {
        try { tx.abort(); } catch { /* The transaction already ended. */ }
        resolve(null);
      }, waitMs);
      tx.oncomplete = () => { clearTimeout(timer); resolve({ value: request.result }); };
      tx.onabort = () => { clearTimeout(timer); resolve(null); };
    });
  } catch {
    return null;
  }
}

function parse<T>(raw: unknown): T | null {
  try { return typeof raw === "string" ? JSON.parse(raw) as T : null; }
  catch { return null; }
}

interface DraftStorageOptions<T> {
  overflowKey?: string;
  matches?: (draft: T) => boolean;
}

export async function readEditorDraft<T extends { savedAt?: number }>(
  key: string, { overflowKey = key, matches }: DraftStorageOptions<T> = {},
): Promise<T | null> {
  const overflow = parse<T>((await inDatabase("readonly", store => store.get(overflowKey)))?.value);
  let local: T | null = null;
  try { local = parse<T>(localStorage.getItem(key)); } catch { /* Storage may be disabled. */ }
  if (local && matches && !matches(local)) local = null;
  if (!overflow) return local;
  return local && (local.savedAt ?? 0) >= (overflow.savedAt ?? 0) ? local : overflow;
}

export async function writeEditorDraft<T extends { savedAt: number }>(
  key: string, snapshot: T, overflowKey = key,
): Promise<void> {
  let raw: string;
  try { raw = JSON.stringify(snapshot); } catch { return; }
  try {
    localStorage.setItem(key, raw);
  } catch {
    await inDatabase("readwrite", store => store.put(raw, overflowKey));
    return;
  }
  // A successful synchronous write can be used immediately. Reads prefer it
  // over any older overflow snapshot while this cleanup is in progress.
  void inDatabase("readwrite", store => store.delete(overflowKey));
}

export async function clearEditorDraft<T>(
  key: string, { overflowKey = key, matches }: DraftStorageOptions<T> = {},
): Promise<void> {
  try {
    const local = matches && parse<T>(localStorage.getItem(key));
    if (!matches || (local && matches(local))) localStorage.removeItem(key);
  } catch { /* Storage may be disabled. */ }
  await inDatabase("readwrite", (store) => {
    if (!matches) return store.delete(overflowKey);
    const request = store.get(overflowKey);
    request.onsuccess = () => {
      const value = parse<T>(request.result);
      if (value && matches(value)) store.delete(overflowKey);
    };
    return request;
  });
}
