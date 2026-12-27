/**
 * 沙箱卡的存檔（sdk.save.*）：每個成員、每張卡、每個 key 一列。
 *
 * 規則跟殼那一側一致（殼先擋、這裡再擋一次，直接打 API 的也守得住）：
 *   - key 只許 [A-Za-z0-9_-]{1,64}（400 key_invalid）
 *   - 單值 JSON 序列化後 ≤ 1 MB（400 value_too_large）
 *   - 每張卡最多 10 個 key，所有 key 加總 ≤ 1 MB（400 saves_full）；覆寫既有 key 不算新增、只算新值
 *     （2026-12-20 由每 key 64 KB 改為總額度，owner 核准；評估見 docs studio/tasks/2026-12-19-card-save-quota-eval.md）
 *
 * 「每張卡」是卡本身，不是某一版：每次過審都換一個新的託管 roleId，玩家下次進來拿的是新的那個。
 * 存檔若跟著 roleId 走，每次更新玩家的設定、收藏、看過的版本全都歸零（卡的更新公告也就永遠不跳）。
 * 所以先把 roleId 對回卡（原稿、任一版託管、任一副本都算同一張），寫到 `card:<卡號>` 這一份；
 * 讀的時候連同這張卡以前各版留下的列一起讀，同一個 key 取最新的——舊玩家的存檔不用遷移就接得上。
 *
 * 每一格有版本（migrations 0236），任何寫入都會換。寫入時可以附「我看到的是哪一版」，不同就不寫（checkedSave）；
 * 沒附的照舊直接寫（putSave）。設計：docs CardSaveVersionCondition V0.3。
 */
import { getCardSaveTarget } from "./cards";
import { advanceSeq, refusedBy, runSaveWrite, saveGuard, whyRefused, windowState, type SaveWriter, type WindowState } from "./play-windows";
import { HttpError } from "./types";

export const SAVE_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const SAVE_MAX_KEYS = 10;
export const SAVE_MAX_VALUE_BYTES = 1024 * 1024;
export const SAVE_MAX_TOTAL_BYTES = 1024 * 1024;

export function assertSaveKey(key: string): void {
  if (!SAVE_KEY_RE.test(key)) throw new HttpError(400, "key_invalid");
}

/** 存檔的版本：不透明的字串；null 是「這一格是空的」。 */
export type SaveVersion = string | null;
export const VERSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** 頁面替這次寫入產生的新版本。至少 16 字，才不會跟沒有 rev 的舊列（t 加 13 位時間）撞在一起。 */
const REV_RE = /^[A-Za-z0-9_-]{16,64}$/;

export function parseSaveRev(raw: unknown): string {
  if (typeof raw !== "string" || !REV_RE.test(raw)) throw new HttpError(400, "version_invalid");
  return raw;
}

/** 寫入的條件：一版，或離頁那一筆可以認的兩版。沒給跟給 null 是兩回事，格式不對也不能當成沒給。 */
export function parseSaveCondition(raw: unknown): SaveVersion[] {
  if (raw === undefined) throw new HttpError(400, "version_required");
  const wanted = Array.isArray(raw) ? raw : [raw];
  if (wanted.length < 1 || wanted.length > 2 || !wanted.every((v) => v === null || (typeof v === "string" && VERSION_RE.test(v)))) throw new HttpError(400, "version_invalid");
  return wanted;
}

/** 一張卡的存檔落在哪：寫入的那一份（key），與讀取時一併算進來的所有舊 roleId（ids，含 key 本身）。 */
export interface SaveScope { key: string; ids: string[] }

export async function saveScope(db: D1Database, roleId: string): Promise<SaveScope> {
  // 查詢失敗跟「沒有這張卡」是兩回事：當成沒有的話，讀到的是空存檔，寫的落在 roleId 那一列、時間又比較新，
  // 之後會蓋住 `card:<卡號>` 那份正確的進度。所以不接住錯誤：onError 會照資料庫暫時失敗回應，由頁面重試。
  const card = await getCardSaveTarget(db, roleId);
  // 沒登記的卡才用 roleId 本身
  if (!card) return { key: roleId, ids: [roleId] };
  const key = `card:${card.id}`;
  const rows = await db
    .prepare(`SELECT hosted_revision_id AS id FROM hosting_versions WHERE card_id = ?
      UNION SELECT r.hosted_revision_id FROM hosting_replicas r JOIN hosting_versions v ON r.version_id = v.version_id WHERE v.card_id = ?`)
    .bind(card.id, card.id)
    .all<{ id: string | null }>();
  const ids = new Set<string>([key, roleId]);
  for (const v of [card.source_role_id, card.approved_hosted_role_id, ...rows.results.map((r) => r.id)]) if (v) ids.add(String(v));
  return { key, ids: [...ids] };
}

export interface SaveSnapshot { saves: Record<string, unknown>; versions: Record<string, string> }
export interface SaveRow { key: string; value: string; version: string }

// roleId 清單用一個 JSON 參數傳：不受 D1 每句 100 個參數的限制，版本再多的卡也不會漏掉舊列。
export const SAVE_SCOPE = "SELECT value FROM json_each(?2)";
const VERSION = "coalesce(rev, 't' || updated_at)";
// 同一個 key 的最新一列排在最後；時間相同時的先後，要跟 CURRENT_SAVES 與 putSave 的總額度一致。
export const readRows = (db: D1Database, memberId: string, scope: SaveScope) =>
  db.prepare(`SELECT key, value, ${VERSION} AS version FROM card_saves WHERE member_id = ?1 AND role_id IN (${SAVE_SCOPE}) ORDER BY key, updated_at, role_id`).bind(memberId, JSON.stringify(scope.ids));

export function snapshotOf(rows: SaveRow[]): SaveSnapshot {
  const out: SaveSnapshot = { saves: {}, versions: {} };
  for (const r of rows) {
    // 壞列跳過：不讓一筆壞資料把整張卡的存檔弄掛。內容和版本取自同一列。
    try { out.saves[r.key] = JSON.parse(r.value); out.versions[r.key] = r.version; } catch { /* 用較舊的那一列 */ }
  }
  return out;
}

/** 寫存檔怎麼核對視窗。關著時（PLAY_WINDOWS 不是 "on"）傳 "off"，誰都能寫。 */
export type SaveCheck = SaveWriter | "legacy" | "off";
const writerOf = (check: SaveCheck): SaveWriter | undefined => (check === "off" ? { conversationId: null } : check === "legacy" ? undefined : check);

/** 整份存檔，與它落在哪一份（saveScope 的 key）。 */
export async function openSaves(db: D1Database, memberId: string, roleId: string): Promise<{ card: string; snapshot: SaveSnapshot }> {
  const scope = await saveScope(db, roleId);
  return { card: scope.key, snapshot: snapshotOf((await readRows(db, memberId, scope).all<SaveRow>()).results) };
}

export const saveSnapshot = async (db: D1Database, memberId: string, roleId: string) => (await openSaves(db, memberId, roleId)).snapshot;

export const listSaves = async (db: D1Database, memberId: string, roleId: string) => (await saveSnapshot(db, memberId, roleId)).saves;

/** 存進資料庫的文字與它的位元組數；單值的上限在這裡擋。 */
export function saveText(value: unknown): { text: string; size: number } {
  let text: string;
  try {
    text = JSON.stringify(value === undefined ? null : value);
  } catch {
    throw new HttpError(400, "value_invalid");
  }
  const size = new TextEncoder().encode(text).length;
  if (size > SAVE_MAX_VALUE_BYTES) throw new HttpError(400, "value_too_large");
  return { text, size };
}

/**
 * rev 不能是空的：更新時寫進空值，觸發器不會補，版本就退回成時間。
 * 已經是這一版就不動、算成功：同一筆又到（離頁時補過，原本的請求才到），再寫一次會讓觸發器換成別的版本。
 */
export async function putSave(db: D1Database, memberId: string, roleId: string, key: string, value: unknown, now: number, rev: string = crypto.randomUUID(), check: SaveCheck = "off"): Promise<void> {
  assertSaveKey(key);
  const { text, size } = saveText(value);
  const scope = await saveScope(db, roleId);
  const roleIds = scope.ids.slice(0, 90);
  // 總額度只算其他 key 最新的那一列（讀的時候也只取最新的）：舊版 roleId 留下、已被蓋過的列不算，老玩家才不會被誤判額滿。
  // octet_length 只讀列頭記的長度，不讀值本身（實測 10 MB 加總 0.2 ms）；同一組 roleId 用編號參數重複引用，守在 D1 的 100 個參數內。
  const n = roleIds.length;
  const ids = roleIds.map((_, i) => `?${i + 3}`).join(",");
  const existing = await db
    .prepare(`SELECT COUNT(DISTINCT key) AS n, MAX(key = ?2) AS has FROM card_saves WHERE member_id = ?1 AND role_id IN (${ids})`)
    .bind(memberId, key, ...roleIds)
    .first<{ n: number; has: number | null }>();
  if (!(existing?.has ?? 0) && (existing?.n ?? 0) >= SAVE_MAX_KEYS) throw new HttpError(400, "saves_full");
  const writer = writerOf(check);
  const guard = saveGuard(writer, "?2", ids, n + 9);
  // 視窗與總額度的檢查都和寫入放在同一句：分兩句的話，兩台裝置同時寫不同 key 會都看到「還有空間」而一起超額，之後每次寫入都被擋。
  const write = db
    .prepare(
      `INSERT INTO card_saves (member_id, role_id, key, value, updated_at, rev)
       SELECT ?1, ?${n + 3}, ?2, ?${n + 4}, ?${n + 5}, ?${n + 8}
       WHERE ?${n + 6} + (SELECT COALESCE(SUM(octet_length(c.value)), 0) FROM card_saves c
         WHERE c.member_id = ?1 AND c.role_id IN (${ids}) AND c.key <> ?2
           AND NOT EXISTS (SELECT 1 FROM card_saves d WHERE d.member_id = ?1 AND d.role_id IN (${ids}) AND d.key = c.key
             AND (d.updated_at > c.updated_at OR (d.updated_at = c.updated_at AND d.role_id > c.role_id)))) <= ?${n + 7}
         AND ${guard.sql}
       ON CONFLICT (member_id, role_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, rev = excluded.rev
         WHERE card_saves.rev IS NOT excluded.rev`,
    )
    .bind(memberId, key, ...roleIds, scope.key, text, now, size, SAVE_MAX_TOTAL_BYTES, rev, ...guard.binds);
  if (await runSaveWrite(db, write, memberId, key, writer)) return;
  const why = check === "off" ? null : await whyRefused(db, memberId, key, writer, scope.ids);
  if (why === "replaced") throw new HttpError(409, "play_window_replaced");
  if (!why) {
    const same = await db.prepare("SELECT 1 FROM card_saves WHERE member_id = ? AND role_id = ? AND key = ? AND rev = ?").bind(memberId, scope.key, key, rev).first();
    if (!same) throw new HttpError(400, "saves_full");
  }
}

export async function removeSave(db: D1Database, memberId: string, roleId: string, key: string, check: SaveCheck = "off"): Promise<void> {
  assertSaveKey(key);
  // 刪掉這張卡每一版的這個 key，否則舊版留下的那列會在下次讀取時「復活」
  const scope = await saveScope(db, roleId);
  const writer = writerOf(check);
  const guard = saveGuard(writer, "?3", SAVE_SCOPE, 4);
  const write = db.prepare(`DELETE FROM card_saves WHERE member_id = ?1 AND role_id IN (${SAVE_SCOPE}) AND key = ?3 AND ${guard.sql}`).bind(memberId, JSON.stringify(scope.ids), key, ...guard.binds);
  if (!(await runSaveWrite(db, write, memberId, key, writer)) && check !== "off" && (await whyRefused(db, memberId, key, writer, scope.ids)) === "replaced") throw new HttpError(409, "play_window_replaced");
}

// 每一格現在是哪一列：更新時間最大的，相同時取 role_id 較大的。只取內容的長度，不讀內容。
export const CURRENT_SAVES = `SELECT key, len, updated_at, version FROM (
  SELECT key, octet_length(value) AS len, updated_at, ${VERSION} AS version,
    row_number() OVER (PARTITION BY key ORDER BY updated_at DESC, role_id DESC) AS n
  FROM card_saves WHERE member_id = ?1 AND role_id IN (${SAVE_SCOPE})) WHERE n = 1`;

export interface CheckedSave extends SaveSnapshot { result: "ok" | "outdated" | "full" | "replaced" }

/**
 * 附條件的寫入（change）或刪除（change 是 null）：這一格現在是 wanted 其中一版才做，並把做完之後的整份存檔帶回去。
 *
 * 判斷和寫入是同一句，讀回在同一個批次裡，所以結果說的就是這次的事。
 * 寫成與否看這一格的版本是不是這次的 rev：同一筆晚到或重送，只要還是它，就算成功。
 * 視窗也在同一句核對。真的寫成才記下第幾筆：沒寫成的若也記，還在路上、較早送出的那筆會被當成過期。
 */
export async function checkedSave(db: D1Database, memberId: string, roleId: string, key: string, change: { value: unknown; rev: string } | null, wanted: SaveVersion[], now: number, check: SaveCheck = "off"): Promise<CheckedSave> {
  assertSaveKey(key);
  const text = change && saveText(change.value).text;
  const scope = await saveScope(db, roleId);
  const ids = JSON.stringify(scope.ids), want = JSON.stringify(wanted);
  const matches = (current: string) => `EXISTS (SELECT 1 FROM json_each(?4) w WHERE w.value IS (SELECT version FROM ${current} WHERE key = ?3))`;
  const writer = writerOf(check);
  const guard = saveGuard(writer, "?3", SAVE_SCOPE, change ? 9 : 5);
  const write = change
    // 寫入時間一定比現在那一列晚，留在舊 roleId 的列才不會蓋回來
    ? db.prepare(`WITH cur AS MATERIALIZED (${CURRENT_SAVES})
        INSERT INTO card_saves (member_id, role_id, key, value, updated_at, rev)
        SELECT ?1, ?5, ?3, ?6, max(?7, 1 + coalesce((SELECT updated_at FROM cur WHERE key = ?3), 0)), ?8
        WHERE ${matches("cur")} AND ${guard.sql}
          AND (EXISTS (SELECT 1 FROM cur WHERE key = ?3) OR (SELECT count(*) FROM cur) < ${SAVE_MAX_KEYS})
          AND octet_length(?6) + coalesce((SELECT sum(len) FROM cur WHERE key <> ?3), 0) <= ${SAVE_MAX_TOTAL_BYTES}
        ON CONFLICT (member_id, role_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, rev = excluded.rev`)
      .bind(memberId, ids, key, want, scope.key, text, now, change.rev, ...guard.binds)
    : db.prepare(`DELETE FROM card_saves WHERE member_id = ?1 AND role_id IN (${SAVE_SCOPE}) AND key = ?3 AND ${matches(`(${CURRENT_SAVES})`)} AND ${guard.sql}`)
      .bind(memberId, ids, key, want, ...guard.binds);
  const [, read, state] = await db.batch([write, readRows(db, memberId, scope), windowState(db, memberId, key, writer, scope.ids), ...advanceSeq(db, memberId, key, writer, change?.rev ?? null, ids)]);
  const rows = read!.results as SaveRow[];
  const current = rows.filter((r) => r.key === key).at(-1)?.version ?? null;
  const done = current === (change ? change.rev : null);
  const why = check === "off" ? null : refusedBy((state!.results as WindowState[])[0] ?? null, writer);
  return { result: done ? "ok" : why === "replaced" ? why : change && !why && wanted.includes(current) ? "full" : "outdated", ...snapshotOf(rows) };
}

/**
 * 沙箱殼搬舊網址資料用：這位成員玩過這張卡的哪些版本（含原稿與副本），最近玩的在前。
 * 只回這張卡自己的 roleId（從 roleId 對回卡再取交集），別張卡的紀錄進不來。
 */
export async function sandboxSources(db: D1Database, memberId: string, provider: string, roleId: string): Promise<string[]> {
  const scope = await saveScope(db, roleId);
  // 存檔寫入的那一份是 card:<卡號>，不是 roleId；沒登記的卡 key 就是 roleId 本身，要留著
  const ids = scope.ids.filter((id) => !id.startsWith("card:"));
  const rows = await db
    .prepare(`SELECT role_id AS id FROM member_conversations WHERE member_id = ? AND provider = ? AND role_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC LIMIT 8`)
    .bind(memberId, provider, JSON.stringify(ids))
    .all<{ id: string }>();
  return rows.results.map((r) => r.id);
}
