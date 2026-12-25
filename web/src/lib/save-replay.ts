/**
 * 離頁沒送完的卡片存檔（docs：D-20261223-34；伺服器那一半：src/save-replay.ts）。
 *
 * 沒附版本的存檔要半秒左右才寫完，這段時間重新整理或關頁，請求會中斷。所以送出前先在瀏覽器記一份，有結果就清掉；
 * 離開的當下整包送一次，同一位玩家下次在這個瀏覽器打開這張卡、把存檔交給卡片之前再送一次。伺服器核對每一格的版本，
 * 有一格別處存過就整包放棄。
 *
 * 留下不只一份時新的先補：它們多半從同一版開始，先到的會讓後到的被判成別處存過。
 * 補不成而玩家接著往下存，之前那幾份就作廢：核對只看包裡的格子，之後才補會把舊的一格插進新的進度。
 *
 * - 一個頁面一份紀錄，不合併：兩個分頁共用一份會互相蓋掉。
 * - 頁面開著時握著一把鎖，別的頁面拿不到就不碰它的紀錄。分頁被直接殺掉時瀏覽器會放開鎖，所以不靠離頁通知。
 * - 伺服器說這張卡是誰的哪一張（owner、card），同時也是開關：沒有附就不記也不補。
 * - 版本只留在這裡，不交給卡片。
 */
type Version = string | null;
type Change = { value: unknown } | { remove: true };
export type ReplayItem = { key: string; accept: Version[] } & ({ value: unknown; rev: string } | { remove: true });
export interface ReplayBase { owner: string; card: string; versions: Record<string, string> }
export interface OpenedSaves { saves: Record<string, unknown>; versions: Record<string, string> | null; replay?: ReplayBase | null }
export interface Replayed { result: "stored" | "same" | "outdated" | "full"; saves: Record<string, unknown>; versions: Record<string, string> }

/** navigator.locks 用得到的那一點。 */
export interface Locks {
  request<T>(name: string, work: () => Promise<T>): Promise<T>;
  request<T>(name: string, options: { signal: AbortSignal } | { ifAvailable: true }, work: (lock: unknown) => Promise<T>): Promise<T>;
}
export interface SaveReplayDeps {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length"> | null;
  locks: Locks | null;
  /** owner 要跟著送：登入的人在這段時間可能換過，網站認出不是同一位就拒絕（409）。 */
  send(roleId: string, pack: { owner: string; items: ReplayItem[] }, how: { keepalive: true } | { signal: AbortSignal }): Promise<Replayed>;
  /** 補送沒有結果時重讀：可能其實寫成了。 */
  reread(roleId: string): Promise<{ saves: Record<string, unknown>; versions: Record<string, string> }>;
  /** 試了幾次都不成，丟掉了。 */
  dropped?(): void;
  /** 過一會兒再做；頁面不見了就不做。 */
  later?(work: () => void): void;
}

const PREFIX = "hearthroom.saves.unsent.";
const LOCK = "hearthroom.saves.page.";
const KEEP_MS = 7 * 24 * 60 * 60_000;
const TRIES = 3;
/** 補送、與沒有結果時的重讀，各最多等多久；不能因為一直沒回應，卡片就打不開。 */
const SEND_MS = 6_000;
const READ_MS = 3_000;
/** 重新整理時，上一頁的鎖可能晚一點才放開。整次開卡只等這一回，其餘的當場看。 */
const LOCK_MS = 1_000;
/** 瀏覽器規定關頁後仍會送的請求合計不超過 64 KB；留一點給標頭與別的請求。 */
const LEAVE_BYTES = 60 * 1024;
const MAX_ACCEPT = 60;
/**
 * 沒有答覆的失敗等多久才算有結果。離開頁面時瀏覽器先中斷請求，失敗比 pagehide 早到（本機實測 Chrome 不到
 * 1 毫秒，WebKit 14 毫秒）；當場算數的話，紀錄在真正要用的時候剛好被清掉。
 */
const LOST_MS = 3_000;

interface Write { rev: Version; change: Change; state: "sent" | "ok" | "lost" | "refused" }
/** 一格從「上次大家都有結果」到現在的寫入。base：開始之前可能是哪幾版。 */
interface Cell { base: Version[]; writes: Write[] }
/** passed：這次沒補成、那一頁也確定關了的紀錄。 */
interface Open { owner: string; card: string; roleId: string; known: Map<string, Version[]>; cells: Map<string, Cell>; passed: string[] }
interface Unsent { v: 1; at: number; tries: number; items: ReplayItem[] }

/** 時間到就中斷，不讓它在卡片打開之後才寫成。 */
const within = <T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work(stop.signal), new Promise<never>((_, no) => { timer = setTimeout(() => { no(new Error("timed out")); stop.abort(); }, ms); })]).finally(() => clearTimeout(timer));
};
const uniq = <T>(list: T[]) => [...new Set(list)];
const recent = (list: Version[]) => (list.length > MAX_ACCEPT ? [list[0], ...list.slice(1 - MAX_ACCEPT)] : list);

function keysOf(storage: SaveReplayDeps["storage"], prefix = PREFIX): string[] {
  const out: string[] = [];
  try {
    for (let i = 0; storage && i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(prefix)) out.push(k); }
  } catch { /* 讀不到就當作沒有 */ }
  return out;
}

const drop = (storage: SaveReplayDeps["storage"], key: string) => { try { storage!.removeItem(key); } catch { /* 下次再清 */ } };
/** 過期或壞掉的當作沒有。 */
function load(storage: SaveReplayDeps["storage"], key: string): Unsent | null {
  try {
    const one = JSON.parse(storage!.getItem(key) ?? "null") as Unsent | null;
    return one?.v === 1 && Array.isArray(one.items) && Date.now() - one.at < KEEP_MS ? one : null;
  } catch { return null; }
}

/** 登出時全部清掉：沒確認的存檔內容不留給下一個用這個瀏覽器的人。 */
export function clearUnsentSaves(storage: SaveReplayDeps["storage"]): void {
  for (const key of keysOf(storage)) drop(storage, key);
}
/** 打開網站任何一頁都清過期的：不必等玩家再開那張卡，開關關掉之後也照清。 */
export function clearExpiredSaves(storage: SaveReplayDeps["storage"]): void {
  for (const key of keysOf(storage)) if (!load(storage, key)) drop(storage, key);
}

/** 這一格要補哪一筆：最後一筆沒被拒絕、也沒告訴卡片失敗的。比它更早的自己的寫入都認得，更晚的不認。 */
function itemOf(key: string, cell: Cell): ReplayItem | null {
  if (!cell.writes.some((w) => w.state === "sent")) return null;
  const at = cell.writes.reduce((found, w, i) => (w.state === "sent" || w.state === "ok" ? i : found), -1);
  const { rev, change } = cell.writes[at];
  const accept = recent(uniq([...cell.base, ...cell.writes.slice(0, at).filter((w) => w.state !== "refused").map((w) => w.rev)])).filter((v) => v !== rev || rev === null);
  return "remove" in change ? { key, accept, remove: true } : { key, accept, value: change.value, rev: rev! };
}

/** 都有結果之後，這一格可能是哪幾版。有一筆確定寫成，開始之前的就不算了。 */
function settled(cell: Cell): Version[] {
  const landed = cell.writes.filter((w) => w.state === "ok" || w.state === "lost");
  const sure = cell.writes.filter((w) => w.state === "ok").at(-1);
  if (!sure) return recent(uniq([...cell.base, ...landed.map((w) => w.rev)]));
  // 空格分不出是誰刪的：只有最後確定的那一筆就是刪除，才認得空格
  return recent(uniq(landed.map((w) => w.rev).filter((v) => v !== null || sure.rev === null)));
}

export function createSaveReplay({ storage, locks, send, reread, dropped, later = (work) => { setTimeout(work, LOST_MS); } }: SaveReplayDeps) {
  const page = crypto.randomUUID();
  const byCard = new Map<string, Open>();
  const byRole = new Map<string, Open>();
  let holding: Promise<void> | null = null;

  const hold = () => holding ??= new Promise<void>((granted, failed) => {
    locks!.request(LOCK + page, () => { granted(); return new Promise<never>(() => {}); }).catch(failed);
  });
  const cardPrefix = (one: { owner: string; card: string }) => `${PREFIX}${one.owner}.${encodeURIComponent(one.card).replaceAll(".", "%2E")}.`;

  const itemsOf = (one: Open) => [...one.cells].flatMap(([key, cell]) => itemOf(key, cell) ?? []);
  const keep = (one: Open) => {
    const key = cardPrefix(one) + page;
    const items = itemsOf(one);
    if (!items.length) return drop(storage, key);
    // 放不下就整份不記：留著舊的那一份，補回來的會是更早的內容
    try { storage!.setItem(key, JSON.stringify({ v: 1, at: Date.now(), tries: 0, items } satisfies Unsent)); } catch { drop(storage, key); }
  };

  const newer = (before: OpenedSaves, now: { saves: Record<string, unknown>; versions: Record<string, string> }): OpenedSaves =>
    ({ saves: now.saves, versions: before.versions && now.versions, replay: { ...before.replay!, versions: now.versions } });
  const again = (roleId: string, before: OpenedSaves) => within(READ_MS, () => reread(roleId)).then((now) => newer(before, now), () => before);

  /** 拿到那一頁的鎖才做：拿得到就是它已經不在了。wait：重新整理時等上一頁放開。 */
  const ifClosed = async (key: string, wait: boolean, work: () => Promise<void>): Promise<boolean> => {
    const name = LOCK + key.slice(key.lastIndexOf(".") + 1);
    let closed = false;
    const run = async () => { closed = true; await work(); };
    if (!wait) { await locks!.request(name, { ifAvailable: true }, async (lock) => { if (lock) await run(); }); return closed; }
    const waiting = new AbortController();
    const limit = setTimeout(() => waiting.abort(), LOCK_MS);
    try { await locks!.request(name, { signal: waiting.signal }, async () => { clearTimeout(limit); await run(); }); }
    catch (error) { if (closed) throw error; } finally { clearTimeout(limit); }
    return closed;
  };

  /** 補送別的頁面留下的紀錄，新的先送。那一頁還開著就不碰。passed 是這次沒補成的。 */
  const takeOver = async (roleId: string, read: OpenedSaves): Promise<{ now: OpenedSaves; passed: string[] }> => {
    const { owner } = read.replay!;
    const theirs = keysOf(storage, cardPrefix(read.replay!)).filter((key) => !key.endsWith(`.${page}`))
      .map((key) => ({ key, at: load(storage, key)?.at ?? 0 })).sort((a, b) => b.at - a.at);
    let now = read, wait = true;
    const passed: string[] = [];
    for (const { key } of theirs) {
      const closed = await ifClosed(key, wait && !passed.length, async () => {
        const one = load(storage, key);
        // 剛才還在：別的分頁先補了，手上讀到的是補之前的
        if (!one) { drop(storage, key); now = await again(roleId, now); return; }
        // 一份補不成，其餘的多半也不成：留到下次，不讓卡片一直等
        if (passed.length) { passed.push(key); return; }
        try {
          const done = await within(SEND_MS, (signal) => send(roleId, { owner, items: one.items }, { signal }));
          drop(storage, key);
          now = newer(now, done);
        } catch (error) {
          // 登入的人換過了：不是這位的存檔，丟掉
          if ((error as { status?: unknown } | null)?.status === 409) drop(storage, key);
          else if (one.tries + 1 >= TRIES) { drop(storage, key); dropped?.(); }
          else { try { storage!.setItem(key, JSON.stringify({ ...one, tries: one.tries + 1 })); passed.push(key); } catch { drop(storage, key); } }
          now = await again(roleId, now);
        }
      }).catch(() => false);
      if (!closed) wait = false;
    }
    return { now, passed };
  };
  /** 玩家從沒補到的進度往下存了：之前沒補成的不能再補。 */
  const moveOn = (one: Open) => { for (const key of one.passed.splice(0)) if (load(storage, key)) { drop(storage, key); dropped?.(); } };

  return {
    /** 讀到存檔之後、交給卡片之前。有要補的就先補，回補完的那一份。 */
    async opened(roleId: string, read: OpenedSaves): Promise<OpenedSaves> {
      byRole.delete(roleId);
      if (!read.replay || !storage || !locks) return { saves: read.saves, versions: read.versions };
      const { owner, card } = read.replay;
      try { await hold(); } catch { return { saves: read.saves, versions: read.versions }; }
      for (const key of keysOf(storage)) if (!key.startsWith(`${PREFIX}${owner}.`) || !load(storage, key)) drop(storage, key);
      const { now, passed } = await takeOver(roleId, read);
      const id = `${owner}.${card}`;
      const one = byCard.get(id) ?? { owner, card, roleId, known: new Map(), cells: new Map(), passed: [] };
      one.roleId = roleId;
      one.passed = passed;
      // 還有寫入在路上的那幾格，由那一串自己接著算
      one.known = new Map(Object.entries(now.replay!.versions).map(([key, version]) => [key, [version]]));
      // 沒補成的可能其實寫成了，只是答覆丟了：那也是這位玩家自己的版本，接著存的才不會被當成別處存過
      for (const item of passed.flatMap((key) => load(storage, key)?.items ?? [])) if ("rev" in item) one.known.set(item.key, uniq([...(one.known.get(item.key) ?? [null]), item.rev]));
      byCard.set(id, one);
      byRole.set(roleId, one);
      return { saves: now.saves, versions: now.versions };
    },

    /** 要送出一筆沒附版本的存檔或刪除。rev 要跟著請求送出；有結果時叫 done。沒有開著這張卡就回 null，照以前的寫法送。 */
    write(roleId: string, key: string, change: Change): { rev: string | undefined; done(error?: unknown): void } | null {
      const one = byRole.get(roleId);
      if (!one) return null;
      moveOn(one);
      const rev = "remove" in change ? null : crypto.randomUUID();
      const cell = one.cells.get(key) ?? { base: one.known.get(key) ?? [null], writes: [] };
      const write: Write = { rev, change, state: "sent" };
      cell.writes.push(write);
      one.cells.set(key, cell);
      keep(one);
      return {
        rev: rev ?? undefined,
        done(error) {
          const status = Number((error as { status?: unknown } | null | undefined)?.status);
          const settle = () => {
            // 網站明白拒絕的沒有寫；其餘的失敗不知道寫了沒
            write.state = error === undefined ? "ok" : status >= 400 && status < 500 ? "refused" : "lost";
            if (byCard.get(`${one.owner}.${one.card}`) !== one || one.cells.get(key) !== cell) return;
            if (cell.writes.every((w) => w.state !== "sent")) {
              one.known.set(key, settled(cell));
              one.cells.delete(key);
            }
            keep(one);
          };
          if (error === undefined || status) settle(); else later(settle);
        },
      };
    },

    /** 卡片自己附了版本：這一格由卡片處理，之前記的作廢。answer 是寫完之後這一格的版本，不知道就不給。 */
    versioned(roleId: string, key: string, answer?: Version): void {
      const one = byRole.get(roleId);
      if (!one) return;
      if (answer !== undefined) { if (!one.cells.has(key)) one.known.set(key, [answer]); return; }
      moveOn(one);
      if (one.cells.delete(key)) keep(one);
    },

    /** 登出：還在路上的寫入有結果時，不能又把紀錄寫回來。 */
    forget(): void { byCard.clear(); byRole.clear(); },

    /** 離開頁面：還沒有結果的當下就送一次。送不出去也沒關係，紀錄還在。send 要在這一輪就把請求發出去。 */
    leave(): void {
      let left = LEAVE_BYTES;
      for (const one of byCard.values()) {
        const items = itemsOf(one);
        if (!items.length) continue;
        left -= new TextEncoder().encode(JSON.stringify(items)).length;
        if (left < 0) return;
        void send(one.roleId, { owner: one.owner, items }, { keepalive: true }).catch(() => {});
      }
    },
  };
}

export type SaveReplay = ReturnType<typeof createSaveReplay>;
