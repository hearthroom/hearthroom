/**
 * 同一局一次只在一個視窗玩：網站這一半管存檔，Harbor 管呼叫與事件（設計：docs OneWindowPerConversation V0.5）。
 *
 * 頁面先向 Harbor 接手、拿到號碼，再來這裡登記並一次讀出整份存檔，然後才開始玩。之後的存檔都帶著視窗，
 * 不是目前這個視窗就拒絕，核對跟寫入在同一句 SQL。沒接手過的對話照舊。
 */
import { saveScope, savesFromRows, savesQuery } from "./saves";
import { HttpError } from "./types";

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** 兩邊的時鐘會差一點；號碼平常從 1 往上加，資料庫還原後才是毫秒時間。 */
const CLOCK_SKEW_MS = 5 * 60_000;

/** 頁面寫存檔時說出的來源。conversationId 是 null：這時還沒有對話。 */
export interface SaveWriter {
  conversationId: string | null;
  window?: string;
  /** 同一個視窗、同一個 key 內遞增：晚到的舊值不蓋掉新值。 */
  seq?: number;
}

const CONVERSATION_RE = /^[A-Za-z0-9_-]{1,64}$/;
const conversation = (v: unknown): v is string => typeof v === "string" && CONVERSATION_RE.test(v);
const uuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

export function readSaveWriter(body: Record<string, unknown>): SaveWriter {
  const { conversationId, window, seq } = body;
  if (conversationId !== null && !conversation(conversationId)) throw new HttpError(400, "conversation_invalid");
  if ((window !== undefined && !uuid(window)) || (seq !== undefined && !count(seq))) throw new HttpError(400, "window_invalid");
  return { conversationId, window, seq };
}

/** 登記這個視窗並讀出整份存檔。null：已經有更新的視窗。同一個視窗重送同一號，照樣讀得到。 */
export async function startPlayWindow(db: D1Database, memberId: string, roleId: string, body: Record<string, unknown>, now: number): Promise<Record<string, unknown> | null> {
  const { conversationId, window, number } = body;
  if (!conversation(conversationId)) throw new HttpError(400, "conversation_invalid");
  if (!uuid(window) || !count(number) || number > now + CLOCK_SKEW_MS) throw new HttpError(400, "window_invalid");
  const scope = await saveScope(db, roleId);
  const [, current, rows] = await db.batch([
    db.prepare(
      `INSERT INTO play_windows (member_id, conversation_id, save_key, window, number, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (member_id, conversation_id) DO UPDATE SET save_key = excluded.save_key, window = excluded.window,
         number = excluded.number, seqs = '{}', updated_at = excluded.updated_at
       WHERE excluded.number > play_windows.number`,
    ).bind(memberId, conversationId, scope.key, window, number, now),
    db.prepare("SELECT 1 AS ok FROM play_windows WHERE member_id = ? AND conversation_id = ? AND window = ? AND number = ?").bind(memberId, conversationId, window, number),
    savesQuery(db, memberId, scope),
  ]);
  return current!.results.length ? savesFromRows(rows!.results as { key: string; value: string }[]) : null;
}

/**
 * 存檔寫入那一句要接上的條件（?1 會員、?2 存檔 key，其餘由 next 往後編號）。
 * 帶對話的只看那段對話；不帶的是還開著的舊頁面，說不出是哪一段，所以這份存檔有任何一段接手過就拒絕。
 */
export function saveGuard(writer: SaveWriter | undefined, scopeIds: string, next: number): { sql: string; binds: (string | number)[] } {
  if (!writer) return { sql: `NOT EXISTS (SELECT 1 FROM play_windows w WHERE w.member_id = ?1 AND w.save_key IN (${scopeIds}))`, binds: [] };
  if (writer.conversationId === null) return { sql: "1", binds: [] };
  return {
    sql: `NOT EXISTS (SELECT 1 FROM play_windows w WHERE w.member_id = ?1 AND w.conversation_id = ?${next}
      AND (w.window IS NOT ?${next + 1} OR COALESCE(json_extract(w.seqs, '$."' || ?2 || '"'), 0) > ?${next + 2}))`,
    binds: [writer.conversationId, writer.window ?? "", writer.seq ?? Number.MAX_SAFE_INTEGER],
  };
}

/** 執行寫入，回改了幾列。帶筆數的在同一批記下這個 key 收到第幾筆；被別的視窗接手時兩句都不會中。 */
export async function runSaveWrite(db: D1Database, write: D1PreparedStatement, memberId: string, key: string, writer: SaveWriter | undefined): Promise<number> {
  if (!writer?.conversationId || !writer.window || !writer.seq) return (await write.run()).meta.changes;
  const [written] = await db.batch([
    write,
    db.prepare(
      `UPDATE play_windows SET seqs = json_set(seqs, '$."' || ?2 || '"', ?5)
       WHERE member_id = ?1 AND conversation_id = ?3 AND window = ?4 AND COALESCE(json_extract(seqs, '$."' || ?2 || '"'), 0) < ?5`,
    ).bind(memberId, key, writer.conversationId, writer.window, writer.seq),
  ]);
  return written!.meta.changes;
}

/**
 * 沒寫進去之後問原因。replaced：由別的視窗接手了；superseded：同一個視窗已經有更新的一筆，
 * 這一筆本來就該被蓋掉，不算失敗；null：不是視窗的關係。
 */
export async function whyRefused(db: D1Database, memberId: string, key: string, writer: SaveWriter | undefined, ids: string[]): Promise<"replaced" | "superseded" | null> {
  if (!writer) {
    const found = await db.prepare(`SELECT 1 FROM play_windows WHERE member_id = ? AND save_key IN (${ids.map(() => "?").join(",")}) LIMIT 1`).bind(memberId, ...ids).first();
    return found ? "replaced" : null;
  }
  const row = await db
    .prepare(`SELECT window, COALESCE(json_extract(seqs, '$."' || ?3 || '"'), 0) AS seq FROM play_windows WHERE member_id = ?1 AND conversation_id = ?2`)
    .bind(memberId, writer.conversationId, key)
    .first<{ window: string | null; seq: number }>();
  if (!row) return null;
  if (row.window === null || row.window !== writer.window) return "replaced";
  return writer.seq !== undefined && row.seq > writer.seq ? "superseded" : null;
}
