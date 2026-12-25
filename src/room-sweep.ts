/**
 * 每 5 分鐘看一次進行中的房間。先用資料庫與 Provider 判斷，只有真的要處理的才叫房間，不為了巡查叫醒休眠的。
 * 查不到、逾時、同步中都當作沒事：不能因為查詢失敗就把人趕出去。
 */
import { accountStatuses, STATUS_BATCH_LIMIT } from "./game-votes";
import { hostingKey } from "./hosting";
import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER } from "./providers";
import { roomsOf } from "./room-cards";
import { DEFAULT_ROOM_RETENTION_MS } from "./room-reports";
import { loadRoomTextRulesSnapshotSafe, ROOM_TEXT_RULES_VERSION_KEY } from "./room-text-rules";
import { evaluateRoomCardPolicy, evaluateRoomExtensionsPolicy, releaseRoomCardVersion, ROOM_VERSION_MAX_TTL_MS, type RoomCardVersionRow } from "./room-version";
import type { RoomNamespace } from "./room-entry";
import type { Env } from "./types";

/** 每一趟最多看幾種卡片（一種要好幾次查詢）、通知幾間房。超過的輪流，下一趟接著看。 */
const CARDS_PER_RUN = 40;
const ROOMS_PER_RUN = 200;
export const ROOM_REVIEW_MS = 5 * 60_000;
/** 剛開的房間，版本先寫進資料庫、房間才建立：這段時間不碰。 */
const SETTLE_MS = 60_000;

/** 照時間輪流取一段：不用記上次看到哪裡，漏跑一趟也不會卡住。 */
const turn = (now: number, total: number, size: number) => (total <= size ? 0 : (Math.floor(now / ROOM_REVIEW_MS) % Math.ceil(total / size)) * size);

export async function reviewActiveRooms(env: Env, now: number): Promise<void> {
  const at = roomsOf(env);
  if (!at) return;
  const jobs = { cards: withdrawRooms, accounts: expelSuspended, text: sendTextRules };
  for (const [name, job] of Object.entries(jobs)) {
    try { const n = await job(env, at, now); if (n) await bumpOp(env.DB, "room_review", name, "acted", n); }
    catch { await bumpOp(env.DB, "room_review", name, "error"); }
  }
}

/** 卡片下架、停權、刪除、那一版被撤回，或鎖定的擴充因安全被關：請房間倒數結束。改成私人不算。 */
async function withdrawRooms(env: Env, at: RoomNamespace, now: number): Promise<number> {
  const active = "ended_at IS NULL AND expires_at > ?1 AND created_at < ?2";
  const { total } = (await env.DB.prepare(`SELECT COUNT(DISTINCT provider || source_role_id || version_token) AS total FROM room_card_versions WHERE ${active}`)
    .bind(now, now - SETTLE_MS).first<{ total: number }>())!;
  if (!total) return 0;
  const cards = await env.DB.prepare(`SELECT * FROM room_card_versions WHERE ${active} GROUP BY provider, source_role_id, version_token ORDER BY provider, source_role_id, version_token LIMIT ?3 OFFSET ?4`)
    .bind(now, now - SETTLE_MS, CARDS_PER_RUN, turn(now, total, CARDS_PER_RUN)).all<RoomCardVersionRow>();
  let acted = 0, failed = false;
  for (const card of cards.results) {
    try {
      if (!(await withdrawn(env, card))) continue;
      const rooms = await env.DB.prepare(`SELECT room_id FROM room_card_versions WHERE ${active} AND provider = ?3 AND source_role_id = ?4 AND version_token = ?5 ORDER BY created_at LIMIT ?6`)
        .bind(now, now - SETTLE_MS, card.provider, card.source_role_id, card.version_token, ROOMS_PER_RUN).all<{ room_id: string }>();
      for (const { room_id } of rooms.results) {
        // 已經結束的就登記結束，下一趟才輪得到後面的
        if (await at.get(at.idFromString(room_id)).withdraw()) acted += 1;
        else await releaseRoomCardVersion(env, room_id, now);
      }
    } catch { failed = true; }
  }
  if (failed) await bumpOp(env.DB, "room_review", "cards", "error");
  return acted;
}
async function withdrawn(env: Env, room: RoomCardVersionRow): Promise<boolean> {
  const card = await evaluateRoomCardPolicy(env, room, "member_read");
  if (!card.allowed) return card.status === 410;
  // 每個人的分級與地區另外看，這裡只問擴充是不是全房都不能用了
  const extensions = await evaluateRoomExtensionsPolicy(env, room, { allowAdult: true, countryRegion: null }, { cardAccess: card.access });
  return !extensions.allowed && extensions.status === 410;
}

/** 最近一天進過房、帳號被 Provider 停權的人，從他待過的房間移出。沒設定金鑰就不查。 */
async function expelSuspended(env: Env, at: RoomNamespace, now: number): Promise<number> {
  if (!hostingKey(env, DEFAULT_PROVIDER)) return 0;
  // report_until 是進房時間加上房間最長壽命與保留期；用它的索引取出還可能在房裡的人
  const recent = `FROM member_recent_rooms r JOIN member_identities i ON i.member_id = r.member_id AND i.provider = ?2
    WHERE r.report_until > ?1 AND r.ended_at IS NULL`;
  const since = now + DEFAULT_ROOM_RETENTION_MS;
  const { total } = (await env.DB.prepare(`SELECT COUNT(DISTINCT i.external_id) AS total ${recent}`).bind(since, DEFAULT_PROVIDER).first<{ total: number }>())!;
  if (!total) return 0;
  const people = await env.DB.prepare(`SELECT i.external_id AS id, MIN(r.member_id) AS member ${recent} GROUP BY i.external_id ORDER BY i.external_id LIMIT ?3 OFFSET ?4`)
    .bind(since, DEFAULT_PROVIDER, STATUS_BATCH_LIMIT, turn(now, total, STATUS_BATCH_LIMIT)).all<{ id: string; member: string }>();
  const byNumber = new Map(people.results.map(({ id, member }) => [Number(id), member] as const).filter(([id]) => Number.isSafeInteger(id) && id > 0));
  if (!byNumber.size) return 0;
  const members = (await accountStatuses(env, [...byNumber.keys()])).filter((x) => !x.active).map((x) => byNumber.get(x.accountNumId)!);
  let acted = 0;
  for (const member of members) {
    const rooms = await env.DB.prepare("SELECT room_code FROM member_recent_rooms WHERE member_id = ? AND joined_at > ? ORDER BY joined_at DESC LIMIT 20")
      .bind(member, now - ROOM_VERSION_MAX_TTL_MS).all<{ room_code: string }>();
    for (const { room_code } of rooms.results) if (await at.get(at.idFromName(room_code)).expel(member)) acted += 1;
  }
  return acted;
}

/** 文字規則剛改過才送。進房的人本來就會帶最新的，這裡是給沒有人進出的房間；送兩趟，漏跑一趟也補得到。 */
async function sendTextRules(env: Env, at: RoomNamespace, now: number): Promise<number> {
  const changed = await env.DB.prepare("SELECT 1 FROM community_settings WHERE key = ? AND updated_at > ?").bind(ROOM_TEXT_RULES_VERSION_KEY, now - 2 * ROOM_REVIEW_MS).first();
  if (!changed) return 0;
  const { snapshot } = await loadRoomTextRulesSnapshotSafe(env.DB);
  if (!snapshot) return 0;
  const rooms = await env.DB.prepare("SELECT room_id FROM room_card_versions WHERE ended_at IS NULL AND expires_at > ? ORDER BY expires_at DESC LIMIT 500").bind(now).all<{ room_id: string }>();
  let acted = 0;
  for (let i = 0; i < rooms.results.length; i += 20) {
    const sent = await Promise.allSettled(rooms.results.slice(i, i + 20).map(({ room_id }) => at.get(at.idFromString(room_id)).textRules(snapshot)));
    acted += sent.filter((x) => x.status === "fulfilled" && x.value).length;
  }
  return acted;
}
