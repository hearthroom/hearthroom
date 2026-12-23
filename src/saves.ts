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
 */
import { getCardSaveTarget } from "./cards";
import { runSaveWrite, saveGuard, whyRefused, type SaveWriter } from "./play-windows";
import { HttpError } from "./types";

export const SAVE_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const SAVE_MAX_KEYS = 10;
export const SAVE_MAX_VALUE_BYTES = 1024 * 1024;
export const SAVE_MAX_TOTAL_BYTES = 1024 * 1024;

export function assertSaveKey(key: string): void {
  if (!SAVE_KEY_RE.test(key)) throw new HttpError(400, "key_invalid");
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
  return { key, ids: [...ids].slice(0, 90) };
}

const inList = (n: number) => new Array(n).fill("?").join(",");

export const savesQuery = (db: D1Database, memberId: string, scope: SaveScope) =>
  db.prepare(`SELECT key, value FROM card_saves WHERE member_id = ? AND role_id IN (${inList(scope.ids.length)}) ORDER BY key, updated_at`).bind(memberId, ...scope.ids);

export async function listSaves(db: D1Database, memberId: string, roleId: string): Promise<Record<string, unknown>> {
  return savesFromRows((await savesQuery(db, memberId, await saveScope(db, roleId)).all<{ key: string; value: string }>()).results);
}

export function savesFromRows(rows: { key: string; value: string }[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    try { out[r.key] = JSON.parse(r.value); } catch { /* 壞列跳過：不讓一筆壞資料把整張卡的存檔弄掛 */ }
  }
  return out;
}

/** 寫存檔怎麼核對視窗。關著時（PLAY_WINDOWS 不是 "on"）傳 "off"，誰都能寫。 */
export type SaveCheck = SaveWriter | "legacy" | "off";
const writerOf = (check: SaveCheck): SaveWriter | undefined => (check === "off" ? { conversationId: null } : check === "legacy" ? undefined : check);

export async function putSave(db: D1Database, memberId: string, roleId: string, key: string, value: unknown, now: number, check: SaveCheck = "off"): Promise<void> {
  assertSaveKey(key);
  let text: string;
  try {
    text = JSON.stringify(value === undefined ? null : value);
  } catch {
    throw new HttpError(400, "value_invalid");
  }
  const size = new TextEncoder().encode(text).length;
  if (size > SAVE_MAX_VALUE_BYTES) throw new HttpError(400, "value_too_large");
  const scope = await saveScope(db, roleId);
  // 總額度只算其他 key 最新的那一列（讀的時候也只取最新的）：舊版 roleId 留下、已被蓋過的列不算，老玩家才不會被誤判額滿。
  // octet_length 只讀列頭記的長度，不讀值本身（實測 10 MB 加總 0.2 ms）；同一組 roleId 用編號參數重複引用，守在 D1 的 100 個參數內。
  const n = scope.ids.length;
  const ids = scope.ids.map((_, i) => `?${i + 3}`).join(",");
  const existing = await db
    .prepare(`SELECT COUNT(DISTINCT key) AS n, MAX(key = ?2) AS has FROM card_saves WHERE member_id = ?1 AND role_id IN (${ids})`)
    .bind(memberId, key, ...scope.ids)
    .first<{ n: number; has: number | null }>();
  if (!(existing?.has ?? 0) && (existing?.n ?? 0) >= SAVE_MAX_KEYS) throw new HttpError(400, "saves_full");
  const writer = writerOf(check);
  const guard = saveGuard(writer, ids, n + 8);
  // 視窗與總額度的檢查都和寫入放在同一句：分兩句的話，兩台裝置同時寫不同 key 會都看到「還有空間」而一起超額，之後每次寫入都被擋。
  const write = db
    .prepare(
      `INSERT INTO card_saves (member_id, role_id, key, value, updated_at)
       SELECT ?1, ?${n + 3}, ?2, ?${n + 4}, ?${n + 5}
       WHERE ?${n + 6} + (SELECT COALESCE(SUM(octet_length(c.value)), 0) FROM card_saves c
         WHERE c.member_id = ?1 AND c.role_id IN (${ids}) AND c.key <> ?2
           AND NOT EXISTS (SELECT 1 FROM card_saves d WHERE d.member_id = ?1 AND d.role_id IN (${ids}) AND d.key = c.key
             AND (d.updated_at > c.updated_at OR (d.updated_at = c.updated_at AND d.role_id > c.role_id)))) <= ?${n + 7}
         AND ${guard.sql}
       ON CONFLICT (member_id, role_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(memberId, key, ...scope.ids, scope.key, text, now, size, SAVE_MAX_TOTAL_BYTES, ...guard.binds);
  if (await runSaveWrite(db, write, memberId, key, writer)) return;
  const why = check === "off" ? null : await whyRefused(db, memberId, key, writer, scope.ids);
  if (why === "replaced") throw new HttpError(409, "play_window_replaced");
  if (!why) throw new HttpError(400, "saves_full");
}

export async function removeSave(db: D1Database, memberId: string, roleId: string, key: string, check: SaveCheck = "off"): Promise<void> {
  assertSaveKey(key);
  // 刪掉這張卡每一版的這個 key，否則舊版留下的那列會在下次讀取時「復活」
  const scope = await saveScope(db, roleId);
  const ids = scope.ids.map((_, i) => `?${i + 3}`).join(",");
  const writer = writerOf(check);
  const guard = saveGuard(writer, ids, scope.ids.length + 3);
  const write = db.prepare(`DELETE FROM card_saves WHERE member_id = ?1 AND role_id IN (${ids}) AND key = ?2 AND ${guard.sql}`).bind(memberId, key, ...scope.ids, ...guard.binds);
  if (!(await runSaveWrite(db, write, memberId, key, writer)) && check !== "off" && (await whyRefused(db, memberId, key, writer, scope.ids)) === "replaced") throw new HttpError(409, "play_window_replaced");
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
    .prepare(`SELECT role_id AS id FROM member_conversations WHERE member_id = ? AND provider = ? AND role_id IN (${inList(ids.length)}) ORDER BY updated_at DESC LIMIT 8`)
    .bind(memberId, provider, ...ids)
    .all<{ id: string }>();
  return rows.results.map((r) => r.id);
}
