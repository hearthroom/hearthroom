/**
 * 功能開關與測試分組（任務 2026-12-14-game-zone-frontend，test-group-design.md）。
 *
 * 一個功能有三種狀態：off 全站關、group 只對某個測試分組開、on 全開（feature_gates 表）。
 * 判斷只在伺服器做：前端只拿 /v1/me/features 的結果，遊戲相關介面與卡片欄位由這裡決定給不給。
 *
 * 失敗一律當關（讀不到開關、認不出人、資料庫出錯）——寧可成員暫時看不到，也不讓非成員看到。
 * 沒帶登入的請求在 on 以外不查成員；開關本身在每個 isolate 快取 30 秒，熱路徑（榜單）不會每次打 D1。
 */
import type { Context } from "hono";
import { siteSessionReader } from "./account-auth";
import { providerOf, requestIdentity } from "./members";
import { siteSessionCookie } from "./session-read";
import type { Env } from "./types";

export const FEATURES = ["games", "events", "rooms", "room_ai", "room_save", "microphone"] as const;
export type Feature = (typeof FEATURES)[number];
export type GateMode = { mode: "off" | "group" | "on"; group: string | null };

type Ctx = Pick<Context<{ Bindings: Env }>, "env" | "req">;

const MODE_TTL_MS = 30_000;
/** 房間共同 AI 開關快取上限（5 秒，確保關掉後全房 30 秒內停止）。 */
export const ROOM_AI_GATE_TTL_MS = 5_000;
const modeCache = new Map<Feature, { value: GateMode; at: number }>();
const OFF: GateMode = { mode: "off", group: null };

/** 測試用：清掉 isolate 內的開關快取。 */
export function resetFeatureGateCache(): void { modeCache.clear(); }

export async function gateMode(db: D1Database, feature: Feature, now = Date.now(), ttl = MODE_TTL_MS): Promise<GateMode> {
  const hit = modeCache.get(feature);
  if (hit && now - hit.at < ttl) return hit.value;
  const row = await db.prepare("SELECT mode, group_id FROM feature_gates WHERE feature=?").bind(feature)
    .first<{ mode: GateMode["mode"]; group_id: string | null }>();
  const value: GateMode = row && (row.mode === "on" || row.mode === "off" || (row.mode === "group" && row.group_id))
    ? { mode: row.mode, group: row.mode === "group" ? row.group_id : null } : OFF;
  modeCache.set(feature, { value, at: now });
  return value;
}

/** 這幾位（站內成員編號）是不是每一位都能用；ttl 是最多用多舊的開關。查不到就丟錯，由問的人當作關。 */
export async function everyoneHas(db: D1Database, feature: Feature, members: string[], ttl: number): Promise<boolean> {
  const gate = await gateMode(db, feature, Date.now(), ttl);
  if (gate.mode !== "group" || !gate.group) return gate.mode === "on";
  const wanted = [...new Set(members)];
  const row = await db.prepare("SELECT COUNT(*) AS n FROM test_group_members WHERE group_id=? AND member_id IN (SELECT value FROM json_each(?))")
    .bind(gate.group, JSON.stringify(wanted)).first<{ n: number }>();
  return wanted.length > 0 && row?.n === wanted.length;
}

/** 這個請求的帳號編號：bearer 或本站 session；認不出來回 null。 */
/**
 * 看的人是哪個站內成員（只讀，不代建）：跟登入時認人的順序一樣，先看帳號連結、再看原始身分；
 * 分組成員表存的就是這個 id。沒登入或還沒成為成員就是 null。
 */
async function viewerMember(c: Ctx): Promise<string | null> {
  const provider = providerOf(c);
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(\S+)$/)?.[1];
  if (!bearer) return (await siteSessionReader(c as Parameters<typeof siteSessionReader>[0], provider))?.memberId ?? null;
  const me = await requestIdentity(c as Parameters<typeof requestIdentity>[0], bearer, provider);
  const ext = String(me.accountNumId);
  const row = await c.env.DB.prepare(`SELECT COALESCE(
      (SELECT owner_member_id FROM member_connections WHERE provider=? AND external_id=?),
      (SELECT member_id FROM member_identities WHERE provider=? AND external_id=?)) AS id`)
    .bind(provider, ext, provider, ext).first<{ id: string | null }>();
  return row?.id ?? null;
}

function hasCredentials(c: Ctx): boolean {
  return /^Bearer\s+\S+$/.test(c.req.header("Authorization") ?? "") || !!siteSessionCookie(c.req.header("Cookie"));
}

async function decide(c: Ctx, feature: Feature): Promise<boolean> {
  try {
    const gate = await gateMode(c.env.DB, feature);
    if (gate.mode === "on") return true;
    if (gate.mode === "off" || !gate.group || !hasCredentials(c)) return false;
    const member = await viewerMember(c);
    if (!member) return false;
    return !!await c.env.DB.prepare("SELECT 1 FROM test_group_members WHERE group_id=? AND member_id=?").bind(gate.group, member).first();
  } catch {
    return false;
  }
}

// 同一個請求只判斷一次：遊戲介面閘門、卡片欄位過濾、回應過濾可能各問一次。
const decisions = new WeakMap<object, Map<Feature, Promise<boolean>>>();
export function featureOn(c: Ctx, feature: Feature): Promise<boolean> {
  const key = c.req as object;
  let byFeature = decisions.get(key);
  if (!byFeature) decisions.set(key, byFeature = new Map());
  let pending = byFeature.get(feature);
  if (!pending) byFeature.set(feature, pending = decide(c, feature));
  return pending;
}

/**
 * 非成員看到的遊戲介面：跟已撤下的介面同一個 404（不說「無權限」，不透露有這個功能）。
 * 組件與源的介面不在這裡：組件庫開給所有人（任務 2026-12-24-component-library-entry），
 * 只有「使用此組件的遊戲」與使用張數由 game-routes.ts 依這個開關決定給不給。
 */
export const GAME_API = /^\/v1\/(?:me\/cards\/[^/]+\/game-review|game-tags|cards\/[^/]+\/game-tags)(?:\/|$)/;

/** 卡片賽事介面：非成員同樣拿到 404。審核路徑也要擋（與遊戲不同）。 */
export const EVENT_API = /^\/v1\/(?:card-events|me\/card-events|review\/card-events)(?:\/|$)/;

/** 聯機房間玩家介面（開房、邀請、進房、去下一間、封鎖、檢舉、近期房間）：受總開關 rooms 保護，預設關；站方審核與到期清理不受限。 */
export const ROOM_API = /^\/v1\/(?:me\/(?:blocks|room-reports|recent-rooms)|rooms(?:\/[^/]+\/(?:reports|invite|enter|next|card|ai))?)(?:\/|$)/;

const ROOM_REPORT_SUBMIT_PATH = /^\/v1\/rooms\/([A-Za-z0-9]{6,20})\/reports$/;
const ROOM_RECENT_ROOMS_PATH = /^\/v1\/me\/recent-rooms$/;
const ROOM_MY_REPORTS_PATH = /^\/v1\/me\/room-reports$/;

/**
 * 聯機總開關關著（或呼叫者不在分組內）時：
 * - POST /v1/rooms/:code/reports：僅放行「本人已是該房成員且 report_until > now」；
 * - GET/HEAD /v1/me/recent-rooms：僅放行「本人有任一未過期可檢舉房間（report_until > now）」；
 * - GET/HEAD /v1/me/room-reports：放行「有未過期可檢舉房間，或本人已有檢舉紀錄」（只回本人狀態與結果，不含摘錄或處分細節）；
 * 開房、進房、發票、封鎖照舊回 404，對未登入、非成員、或紀錄不存在者一律回 404，不呼叫房間服務、不透露房間存在。
 */
export async function canReportRoomWhileGateOff(c: Ctx, now = Date.now()): Promise<boolean> {
  const method = c.req.method;
  const path = c.req.path;
  const submitMatch = method === "POST" ? ROOM_REPORT_SUBMIT_PATH.exec(path) : null;
  const isReadMethod = method === "GET" || method === "HEAD";
  const isRecentRooms = isReadMethod && ROOM_RECENT_ROOMS_PATH.test(path);
  const isMyReports = isReadMethod && ROOM_MY_REPORTS_PATH.test(path);
  if (!submitMatch && !isRecentRooms && !isMyReports) return false;
  if (!hasCredentials(c)) return false;
  try {
    const member = await viewerMember(c);
    if (!member) return false;
    if (submitMatch) {
      const code = submitMatch[1]!.toUpperCase();
      return !!await c.env.DB.prepare(
        "SELECT 1 FROM member_recent_rooms WHERE member_id = ?1 AND room_code = ?2 AND report_until > ?3",
      ).bind(member, code, now).first();
    }
    if (isRecentRooms) {
      return !!await c.env.DB.prepare(
        "SELECT 1 FROM member_recent_rooms WHERE member_id = ?1 AND report_until > ?2 LIMIT 1",
      ).bind(member, now).first();
    }
    return !!await c.env.DB.prepare(
      `SELECT 1 WHERE
        EXISTS (SELECT 1 FROM member_recent_rooms WHERE member_id = ?1 AND report_until > ?2)
        OR EXISTS (SELECT 1 FROM room_reports WHERE reporter_member_id = ?1)`,
    ).bind(member, now).first();
  } catch {
    return false;
  }
}

/** 房間邀請頁。網址就是邀請碼，不讓搜尋引擎收。 */
export const ROOM_INVITE_PATH = /^(?:\/(?:zh-Hant|zh-Hans|en|ja|ko))?\/r\/[^/]+\/?$/;

/** 只對成員輸出的卡片欄位。isGame 不刪而是改成 false：一般卡本來就帶 isGame:false，形狀才一樣。 */
export const MEMBER_ONLY_CARD_FIELDS = ["promoImages", "gameTagVotes", "gameVote"] as const;

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if ((MEMBER_ONLY_CARD_FIELDS as readonly string[]).includes(k)) continue;
    out[k] = k === "isGame" ? false : scrub(v);
  }
  return out;
}

/** 回應裡有沒有遊戲欄位（只看字串，不解析）。 */
export function carriesGameFields(text: string): boolean {
  return text.includes('"isGame":true') || MEMBER_ONLY_CARD_FIELDS.some((k) => text.includes(`"${k}"`));
}

/** 把一份 JSON 回應改成非成員版本：isGame 一律 false、成員專屬欄位拿掉。 */
export function scrubGameFields(text: string): string {
  if (!MEMBER_ONLY_CARD_FIELDS.some((k) => text.includes(`"${k}"`))) return text.replaceAll('"isGame":true', '"isGame":false');
  return JSON.stringify(scrub(JSON.parse(text)));
}
