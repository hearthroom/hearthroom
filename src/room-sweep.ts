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
const turn = <T,>(now: number, all: T[], size: number): T[] => { const at = (Math.floor(now / ROOM_REVIEW_MS) % Math.max(1, Math.ceil(all.length / size))) * size; return all.slice(at, at + size); };

/** 巡查只掃近 26 小時有活動的房間（24h 主站重驗上限 + 2h 緩衝）；休眠中的保留房靠 /enter 擋，避免擠爆 5 分鐘排程配額。 */
export const ROOM_SWEEP_ACTIVE_WINDOW_MS = 26 * 60 * 60 * 1000;

const ACTIVE = `ended_at IS NULL AND expires_at > ?1 AND created_at < ?2 AND last_active_at > (?1 - ${ROOM_SWEEP_ACTIVE_WINDOW_MS})`;
/** 都要走索引、不排序：查詢計畫有測試守著。cards 會掃未結束房的覆蓋索引（含休眠房）並於索引內濾掉超過 26 小時未活動者（不回表）；people／text 直接用活躍時間索引只取近 26 小時列。 */
export const ROOM_REVIEW_SQL = {
  cards: `SELECT MIN(room_id) AS room_id FROM room_card_versions INDEXED BY idx_room_card_versions_card_active WHERE ${ACTIVE} GROUP BY provider, source_role_id, version_token LIMIT 5000`,
  rooms: `SELECT room_id FROM room_card_versions WHERE provider = ?3 AND source_role_id = ?4 AND version_token = ?5 AND ${ACTIVE} LIMIT ?6`,
  people: "SELECT member_id FROM member_recent_rooms WHERE ended_at IS NULL AND removed_at IS NULL AND last_entered_at > ?1 ORDER BY last_entered_at DESC LIMIT 5000",
  codes: "SELECT room_code FROM member_recent_rooms WHERE member_id = ? AND last_entered_at > ? AND ended_at IS NULL AND removed_at IS NULL ORDER BY last_entered_at DESC LIMIT 20",
  text: `SELECT room_id FROM room_card_versions WHERE ended_at IS NULL AND last_active_at > (?1 - ${ROOM_SWEEP_ACTIVE_WINDOW_MS}) AND expires_at > ?1 LIMIT 500`,
};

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
  const playing = await env.DB.prepare(ROOM_REVIEW_SQL.cards).bind(now, now - SETTLE_MS).all<{ room_id: string }>();
  const samples = turn(now, playing.results, CARDS_PER_RUN).map((x) => x.room_id);
  if (!samples.length) return 0;
  const cards = await env.DB.prepare("SELECT * FROM room_card_versions WHERE room_id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(samples)).all<RoomCardVersionRow>();
  let acted = 0, failed = false;
  for (const card of cards.results) {
    try {
      if (!(await withdrawn(env, card))) continue;
      const rooms = await env.DB.prepare(ROOM_REVIEW_SQL.rooms)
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

/** 最近 26 小時活躍進過房、帳號被 Provider 停權的人，從他待過的房間移出；休眠中的保留房靠 /enter 擋，不擠占巡查名額。沒設定金鑰就不查。 */
async function expelSuspended(env: Env, at: RoomNamespace, now: number): Promise<number> {
  if (!hostingKey(env, DEFAULT_PROVIDER)) return 0;
  // 只掃近 26 小時有走 /enter 的活躍成員；走索引 member_recent_rooms_active_sweep
  const recent = await env.DB.prepare(ROOM_REVIEW_SQL.people).bind(now - ROOM_SWEEP_ACTIVE_WINDOW_MS).all<{ member_id: string }>();
  const batch = turn(now, [...new Set(recent.results.map((x) => x.member_id))].sort(), STATUS_BATCH_LIMIT);
  if (!batch.length) return 0;
  const people = await env.DB.prepare("SELECT external_id AS id, member_id AS member FROM member_identities WHERE provider = ?1 AND member_id IN (SELECT value FROM json_each(?2)) LIMIT ?3")
    .bind(DEFAULT_PROVIDER, JSON.stringify(batch), STATUS_BATCH_LIMIT).all<{ id: string; member: string }>();
  const byNumber = new Map(people.results.map(({ id, member }) => [Number(id), member] as const).filter(([id]) => Number.isSafeInteger(id) && id > 0));
  if (!byNumber.size) return 0;
  const members = (await accountStatuses(env, [...byNumber.keys()])).filter((x) => !x.active).map((x) => byNumber.get(x.accountNumId)!);
  let acted = 0;
  for (const member of members) {
    const rooms = await env.DB.prepare(ROOM_REVIEW_SQL.codes)
      .bind(member, now - ROOM_SWEEP_ACTIVE_WINDOW_MS).all<{ room_code: string }>();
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
  const rooms = await env.DB.prepare(ROOM_REVIEW_SQL.text).bind(now).all<{ room_id: string }>();
  let acted = 0;
  for (let i = 0; i < rooms.results.length; i += 20) {
    const sent = await Promise.allSettled(rooms.results.slice(i, i + 20).map(({ room_id }) => at.get(at.idFromString(room_id)).textRules(snapshot)));
    acted += sent.filter((x) => x.status === "fulfilled" && x.value).length;
  }
  return acted;
}
