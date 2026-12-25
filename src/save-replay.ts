/**
 * 離頁沒送完的存檔（docs：D-20261223-34）。
 *
 * 卡片存檔要半秒左右才寫完，這段時間重新整理或關頁，瀏覽器會中斷請求。頁面因此先在瀏覽器留一份，離開的當下、
 * 以及同一位玩家下次在同一個瀏覽器打開這張卡時，把還沒有結果的整包送來這裡（頁面那一半：web/src/lib/save-replay.ts）。
 *
 * 整包一起寫或一起放棄。每一格現在的版本，要是離開的那一頁認得的（它開始寫這一格之前的那一版，或它自己寫的），
 * 或已經是這次要寫成的樣子；有一格不是，就表示別處存過，整包都不寫。只補其中幾格會留下新舊各半的存檔。
 *
 * 跟「卡片附版本的存檔」（CARD_SAVE_VERSIONS）是兩回事：這裡的版本只給網站自己用，卡片看不到。
 */
import { HttpError } from "./types";
import { assertSaveKey, CURRENT_SAVES, parseSaveRev, readRows, SAVE_MAX_KEYS, SAVE_MAX_TOTAL_BYTES, SAVE_SCOPE, saveScope, saveText, snapshotOf, VERSION_RE, type SaveRow, type SaveSnapshot, type SaveVersion } from "./saves";

/** 一格：accept 是現在可以是哪幾版；寫成 rev 這一版，或刪掉。 */
export type ReplayItem = { key: string; accept: SaveVersion[] } & ({ value: unknown; rev: string } | { remove: true });
/** stored：這次寫了；same：早就寫成了；outdated：有一格別處存過；full：補完會超過上限。後兩種什麼都沒動。 */
export interface ReplayResult extends SaveSnapshot { result: "stored" | "same" | "outdated" | "full" }

/** 寫到一半的那幾格加上同一包要刪的格子，不會超過兩份存檔的格數。 */
const MAX_ITEMS = SAVE_MAX_KEYS * 2;
const MAX_ACCEPT = 64;

export function parseReplay(raw: unknown): ReplayItem[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_ITEMS) throw new HttpError(400, "items_invalid");
  const seen = new Set<string>();
  return raw.map((one: Record<string, unknown> | null) => {
    if (!one || typeof one !== "object" || typeof one.key !== "string" || seen.has(one.key)) throw new HttpError(400, "items_invalid");
    const { key, accept } = one;
    assertSaveKey(key);
    seen.add(key);
    if (!Array.isArray(accept) || !accept.length || accept.length > MAX_ACCEPT || !accept.every((v) => v === null || (typeof v === "string" && VERSION_RE.test(v)))) throw new HttpError(400, "version_invalid");
    if (one.remove === true) return { key, accept, remove: true };
    if (!("value" in one)) throw new HttpError(400, "value_required");
    const rev = parseSaveRev(one.rev);
    if (accept.includes(rev)) throw new HttpError(400, "version_invalid");
    return { key, accept, value: one.value, rev };
  });
}

/** 頁面用來分辨「同一位玩家」的代號：不透明，換帳號就不同。 */
export async function replayOwner(memberId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`save-replay:${memberId}`)));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** card 是存檔實際落在哪一份，過審換版也不變。 */
export const replayBase = async (memberId: string, card: string, versions: Record<string, string>) => ({ owner: await replayOwner(memberId), card, versions });

export async function replaySaves(db: D1Database, memberId: string, roleId: string, items: ReplayItem[], now: number): Promise<ReplayResult> {
  const scope = await saveScope(db, roleId);
  const ids = JSON.stringify(scope.ids);
  const cells = items.map((one) => ("remove" in one ? { ...one, rev: null, text: null, size: 0 } : { ...one, ...saveText(one.value) }));
  // 每一格：k 鍵、t 寫成之後的版本（null 是刪掉）、a 現在可以是哪幾版（已經寫成的也算）、n 內容的位元組數
  const pack = JSON.stringify(cells.map(({ key, accept, rev, size }) => ({ k: key, t: rev, a: [...accept, rev], n: size })));
  // 整包能不能寫。每一句都帶著它：同一批裡前面幾格寫完之後，那幾格就是「已經寫成」，額度也一律算全部補完的樣子，所以答案不會變。
  const allowed = `NOT EXISTS (SELECT 1 FROM json_each(?3) i WHERE NOT EXISTS (
        SELECT 1 FROM json_each(i.value, '$.a') w WHERE w.value IS (SELECT version FROM cur WHERE key = i.value ->> '$.k')))
      AND (SELECT count(*) FROM cur WHERE key NOT IN (SELECT value ->> '$.k' FROM json_each(?3)))
        + (SELECT count(*) FROM json_each(?3) WHERE value ->> '$.t' IS NOT NULL) <= ${SAVE_MAX_KEYS}
      AND (SELECT coalesce(sum(len), 0) FROM cur WHERE key NOT IN (SELECT value ->> '$.k' FROM json_each(?3)))
        + (SELECT sum(value ->> '$.n') FROM json_each(?3)) <= ${SAVE_MAX_TOTAL_BYTES}`;
  const cur = `WITH cur AS MATERIALIZED (${CURRENT_SAVES})`;
  const writes = cells.map(({ key, rev, text }) => rev === null
    ? db.prepare(`${cur} DELETE FROM card_saves WHERE member_id = ?1 AND role_id IN (${SAVE_SCOPE}) AND key = ?4 AND ${allowed}`).bind(memberId, ids, pack, key)
    // 已經是這一版就不再寫：同一個版本再寫一次，觸發器會換成別的，頁面就認不得了
    : db.prepare(`${cur}
        INSERT INTO card_saves (member_id, role_id, key, value, updated_at, rev)
        SELECT ?1, ?5, ?4, ?6, max(?7, 1 + coalesce((SELECT updated_at FROM cur WHERE key = ?4), 0)), ?8
        WHERE ?8 IS NOT (SELECT version FROM cur WHERE key = ?4) AND ${allowed}
        ON CONFLICT (member_id, role_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, rev = excluded.rev`)
      .bind(memberId, ids, pack, key, scope.key, text, now, rev));
  const done = await db.batch<SaveRow>([...writes, readRows(db, memberId, scope)]);
  const rows = done.at(-1)!.results;
  const version = (key: string) => rows.filter((r) => r.key === key).at(-1)?.version ?? null;
  const result = cells.every(({ key, rev }) => version(key) === rev)
    ? (done.slice(0, -1).some((w) => w.meta.changes > 0) ? "stored" : "same")
    : cells.every(({ key, rev, accept }) => version(key) === rev || accept.includes(version(key))) ? "full" : "outdated";
  return { result, ...snapshotOf(rows) };
}
