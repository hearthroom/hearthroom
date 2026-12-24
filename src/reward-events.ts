import { clientIp } from './client-ip';
import { rewardReportingCredentials } from './transport-settings';
import { DEFAULT_PROVIDER, apiBaseOf, openApiBaseOf } from './providers';
import {assertNormalMember,EXCLUDED_AUTHOR_CTES,isTestUpstreamAccount,testCardIds} from './test-accounts';
import { NEWCOMER_COMMENT_MIN_UNITS, NEWCOMER_COMMENT_REPEAT_DAYS } from "../shared/reward-comment-policy";
/**
 * 綺夢社伺服器上報給 Arkolink 應用獎勵的事件（AppRewards 技術設計 §10.3）。
 * 任務、新手七日、推廣分層的進度由 Arkolink 判定；只有綺夢社自己看得到的事由這裡報：
 *   share_open           分享連結被打開（帶推薦碼 refCode，由供應商辨識分享者並排除自點）
 *   share_link_created   產生分享連結（新手第 6 階段）
 *   new_chart_view       已登入的玩家逛新卡榜（按帳號和業務日去重，不必打開卡片）
 *   comment_posted       留言（含字數，Arkolink 不收內容）
 *   comment_removed      留言被刪或被移除
 *   author_reply         作者在自己的卡下回覆（Arkolink 會再核對作者）
 *   rating_set           評分
 * 背景換背景（background_changed）不報：玩家背景由供應商保存並記錄。
 *
 * 寫法：請求裡只寫一列待送清單（快、不會因為 Arkolink 慢而拖慢留言），之後在背景與排程裡整批送。
 * 這把憑證只能上報、不能發點；沒設（B4 上線前、本機、分叉）就留在清單裡，超過 Arkolink 收的時間窗就丟掉並計數。
 *
 * 隱私：不存 IP 原值，不送 IP。訪客只留匿名雜湊（IP 前綴＋UA，以 SHARE_VISITOR_SECRET 衍生、每週換的鑰匙做 HMAC），7 天後清掉。
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireMember } from "./members";
import { bumpOp } from "./ops-metrics";
import { businessDay } from "./rewards";
import { HttpError, type Env } from "./types";

export type RewardEventType = "share_open" | "share_link_created" | "new_chart_view" | "comment_posted" | "comment_removed" | "author_reply" | "rating_set";

export interface RewardEvent {
  eventId: string;
  type: RewardEventType;
  accountNo?: number;
  refCode?: string;
  workRoleId?: string;
  occurredAt: string;
  attrs: Record<string, string | number>;
}

const HOUR = 3_600_000;
/** Arkolink 拒收 48 小時以前的事件；留一小時餘裕，超過就不送了 */
const MAX_AGE = 47 * HOUR;
const BATCH = 100;
const REF_CODE = /^[A-Za-z0-9]{4,32}$/;
const BOT_UA = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|line\/|headless|lighthouse|curl|wget|python|httpclient/i;

export const rewardEventRoutes = new Hono<{ Bindings: Env }>();

// ---- 寫進待送清單 ----------------------------------------------------------------

async function excludedRewardEvent(db:D1Database,ev:RewardEvent):Promise<boolean>{
 if(await isTestUpstreamAccount(db,ev.accountNo,typeof ev.attrs.viewerAccountNo==='number'?ev.attrs.viewerAccountNo:undefined))return true;
 if(ev.workRoleId){
  const rows=await db.prepare('SELECT id FROM cards WHERE source_role_id=? OR approved_hosted_role_id=?').bind(ev.workRoleId,ev.workRoleId).all<{id:string}>();
  if((await testCardIds(db,rows.results.map(r=>String(r.id)))).size)return true;
 }
 return false;
}
export async function enqueueRewardEvent(db: D1Database, ev: RewardEvent, now: number): Promise<boolean> {
  try {
    if(await excludedRewardEvent(db,ev))return false;
    const res = await db.prepare("INSERT OR IGNORE INTO reward_event_outbox (event_id, type, body, created_at, next_at) VALUES (?, ?, ?, ?, ?)")
      .bind(ev.eventId, ev.type, JSON.stringify(ev), now, now).run();
    if (res.meta.changes) await bumpOp(db, "reward_events", ev.type, "queued");
    return !!res.meta.changes;
  } catch {
    // 上報壞掉不能讓留言、評分失敗
    await bumpOp(db, "reward_events", ev.type, "error");
    return false;
  }
}

// Connections select the current owner, while founding identities are retained.
const upstreamAccountSql = (memberParameter = "?") => `SELECT COALESCE(
    (SELECT external_id FROM member_connections WHERE owner_member_id=m.id AND provider='${DEFAULT_PROVIDER}'),
    (SELECT i.external_id FROM member_identities i WHERE i.member_id=m.id AND i.provider='${DEFAULT_PROVIDER}'
      AND NOT EXISTS(SELECT 1 FROM member_connections c WHERE c.provider=i.provider AND c.external_id=i.external_id))
  ) AS external_id FROM members m WHERE m.id=${memberParameter} AND m.account_class='normal'`;

/** 成員在 Arkolink 的公開數字帳號；沒有 Arkolink 身分就是 null（那就不是 Arkolink 的玩家，不報）。 */
export async function upstreamAccountNo(db: D1Database, memberId: string): Promise<number | null> {
  const row = await db.prepare(upstreamAccountSql()).bind(memberId).first<{ external_id: string | null }>();
  const n = Number(row?.external_id);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Arkolink 卡片的 roleId；別家供應商的卡不報。 */
export async function upstreamRoleId(db: D1Database, cardId: string): Promise<string | null> {
  const row = await db.prepare(`SELECT source_role_id FROM cards WHERE id = ? AND provider = '${DEFAULT_PROVIDER}'`).bind(cardId).first<{ source_role_id: string }>();
  return row?.source_role_id ?? null;
}

/** 留言主要用哪種文字（契約的 script）：中日韓字比拉丁字母多就是 cjk，Arkolink 依它挑字數門檻。 */
export function scriptOf(text: string): "cjk" | "latin" {
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z\u00c0-\u024f]/g) ?? []).length;
  return cjk > 0 && cjk >= latin ? "cjk" : "latin";
}

/** 字數：中日韓一字一單位，英文以字元計；空白不算（Arkolink 用它判斷留言是否達門檻）。 */
export const textUnits = (s: string): number => [...s.replace(/\s+/g, "")].length;

const commentWords = (text: string): string => text
  .replace(/[0-9#*][\uFE0E\uFE0F]?\u20E3|\p{Emoji}\uFE0F|\p{Emoji_Presentation}/gu, "")
  .replace(/[^\p{L}\p{M}\p{N}]/gu, "")
  .normalize("NFKC")
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]/gu, "");
type CommentEligibility = "eligible" | "short" | "template" | "duplicate" | "error";
const COMMENT_HISTORY_PAGE_SIZE = 512;

async function newcomerCommentEligibility(
  db: D1Database,
  input: { content: string; memberId: string; commentId: string; now: number },
): Promise<CommentEligibility> {
  const normalized = commentWords(input.content);
  const units = [...normalized];
  if (units.length < NEWCOMER_COMMENT_MIN_UNITS) return "short";
  for (let size = 1; size <= 4; size++) {
    if (units.every((unit, index) => unit === units[index % size])) return "template";
  }
  try {
    // The insert order breaks timestamp ties and excludes a newer concurrent post.
    const history = db.prepare(`SELECT earlier.content, earlier.created_at, earlier.rowid FROM comments earlier
      JOIN cards card ON card.id=earlier.card_id AND card.provider='${DEFAULT_PROVIDER}'
      WHERE earlier.member_id=? AND earlier.created_at>=?
        AND earlier.rowid < (SELECT rowid FROM comments WHERE id=?)
        AND earlier.post_id IS NULL AND earlier.workshop_id IS NULL
        AND (earlier.created_at, earlier.rowid) < (?, ?)
      ORDER BY earlier.created_at DESC, earlier.rowid DESC LIMIT ?`);
    const since = input.now - NEWCOMER_COMMENT_REPEAT_DAYS * 24 * HOUR;
    let cursor = { created_at: Number.MAX_SAFE_INTEGER, rowid: Number.MAX_SAFE_INTEGER };
    for (;;) {
      const { results } = await history
        .bind(input.memberId, since, input.commentId, cursor.created_at, cursor.rowid, COMMENT_HISTORY_PAGE_SIZE)
        .all<{ content: string; created_at: number; rowid: number }>();
      if (results.some(row => commentWords(row.content) === normalized)) return "duplicate";
      if (results.length < COMMENT_HISTORY_PAGE_SIZE) return "eligible";
      cursor = results[results.length - 1];
    }
  } catch {
    return "error";
  }
}

/**
 * 上報失敗不能讓留言、評分、刪除、審核失敗：那些寫入已經成功了，回錯誤只會讓人重送一次。
 * 查不到身分、寫不進清單都只計數，不往外丟。
 */
async function safely(db: D1Database, type: RewardEventType, run: () => Promise<void>): Promise<void> {
  try { await run(); } catch { await bumpOp(db, "reward_events", type, "error"); }
}

/** 留言公開了（直接公開，或待審後放行）：報留言；作者在自己的卡下回覆另報一筆，Arkolink 會再核對作者。 */
export async function reportComment(db: D1Database, input: { cardId: string; memberId: string; commentId: string; content: string; reply: boolean; now: number }): Promise<void> {
  await safely(db, "comment_posted", async () => {
    const [accountNo, card] = await Promise.all([
      upstreamAccountNo(db, input.memberId),
      db.prepare(`SELECT source_role_id, author_num_id FROM cards WHERE id = ? AND provider = '${DEFAULT_PROVIDER}'`).bind(input.cardId).first<{ source_role_id: string; author_num_id: number }>(),
    ]);
    if (!accountNo || !card) return;
    const workRoleId = card.source_role_id;
    const occurredAt = new Date(input.now).toISOString();
    const newcomerEligibility = await newcomerCommentEligibility(db, input);
    const queued = await enqueueRewardEvent(db, {
      eventId: `comment_posted:${input.commentId}`, type: "comment_posted", accountNo, workRoleId, occurredAt,
      attrs: { commentId: input.commentId, textUnits: textUnits(input.content), script: scriptOf(input.content), newcomerEligibility },
    }, input.now);
    if (queued) await bumpOp(db, "newcomer_comment", "classify", newcomerEligibility);
    if (input.reply && Number(card.author_num_id) === accountNo) await enqueueRewardEvent(db, { eventId: `author_reply:${input.commentId}`, type: "author_reply", accountNo, workRoleId, occurredAt, attrs: { commentId: input.commentId } }, input.now);
  });
}

export async function reportCommentRemoved(db: D1Database, input: { cardId: string | null; memberId: string; commentId: string; now: number }): Promise<void> {
  if (!input.cardId) return;
  await safely(db, "comment_removed", async () => {
    const [accountNo, workRoleId] = await Promise.all([upstreamAccountNo(db, input.memberId), upstreamRoleId(db, input.cardId!)]);
    if (!accountNo || !workRoleId) return;
    await enqueueRewardEvent(db, { eventId: `comment_removed:${input.commentId}`, type: "comment_removed", accountNo, workRoleId, occurredAt: new Date(input.now).toISOString(), attrs: { commentId: input.commentId } }, input.now);
  });
}

/** 保留單則移除的上報規則；批次在同一筆交易寫待送清單，避免逐則呼叫 D1。 */
export function commentRemovalOutbox(
  db: D1Database, targetSql: string, batchId: string, actorId: string, memberId: string, now: number,
): D1PreparedStatement {
  // targetSql is the server-owned selection of comment IDs for this transaction.
  return db.prepare(`WITH ${EXCLUDED_AUTHOR_CTES},
    recipient AS MATERIALIZED (${upstreamAccountSql("?3")}),
    eligible AS MATERIALIZED (
      SELECT CAST(external_id AS INTEGER) AS accountNo FROM recipient r
      WHERE CAST(external_id AS INTEGER) BETWEEN 1 AND 9007199254740991
        AND CAST(CAST(external_id AS INTEGER) AS TEXT) = external_id
        AND NOT EXISTS (SELECT 1 FROM legacy_account_fence WHERE public_no = CAST(r.external_id AS INTEGER))
        AND NOT EXISTS (SELECT 1 FROM excluded_authors e WHERE e.provider = '${DEFAULT_PROVIDER}' AND e.external_id = r.external_id)
    ),
    removed AS MATERIALIZED (
      SELECT c.id, k.source_role_id AS roleId FROM (${targetSql}) a CROSS JOIN comments c ON c.id = a.id
      CROSS JOIN cards k ON k.id = c.card_id
      WHERE c.post_id IS NULL AND c.workshop_id IS NULL AND k.provider = '${DEFAULT_PROVIDER}'
    ),
    roles AS MATERIALIZED (
      SELECT DISTINCT roleId FROM removed
    ),
    eligible_roles AS MATERIALIZED (
      SELECT roleId FROM roles r WHERE NOT EXISTS (
        SELECT 1 FROM cards k
        WHERE (k.source_role_id = r.roleId OR k.approved_hosted_role_id = r.roleId)
          AND (k.provider, CAST(k.author_num_id AS TEXT)) IN (SELECT provider, external_id FROM excluded_authors)
      )
    )
    INSERT OR IGNORE INTO reward_event_outbox (event_id, type, body, created_at, next_at)
    SELECT 'comment_removed:' || c.id, 'comment_removed',
      json_object('eventId', 'comment_removed:' || c.id, 'type', 'comment_removed',
        'accountNo', e.accountNo, 'workRoleId', c.roleId, 'occurredAt', ?4, 'attrs', json_object('commentId', c.id)), ?5, ?5
    FROM eligible e CROSS JOIN removed c WHERE c.roleId IN (SELECT roleId FROM eligible_roles)`)
    .bind(batchId, actorId, memberId, new Date(now).toISOString(), now);
}

export async function reportRating(db: D1Database, input: { cardId: string; memberId: string; now: number }): Promise<void> {
  await safely(db, "rating_set", async () => {
    const [accountNo, workRoleId] = await Promise.all([upstreamAccountNo(db, input.memberId), upstreamRoleId(db, input.cardId)]);
    if (!accountNo || !workRoleId) return;
    // 同一張卡一天報一次就夠：Arkolink 只認「第一次評分」
    await enqueueRewardEvent(db, { eventId: `rating_set:${input.cardId}:${accountNo}:${businessDay(input.now)}`, type: "rating_set", accountNo, workRoleId, occurredAt: new Date(input.now).toISOString(), attrs: {} }, input.now);
  });
}

// ---- 分享連結被打開 --------------------------------------------------------------

/** 網址上的卡（卡號或卡片 id）→ Arkolink 的 roleId；不是 Arkolink 的卡回 null。 */
async function shareCardRoleId(db: D1Database, card: string): Promise<string | null> {
  const row = await db.prepare(`SELECT source_role_id FROM cards WHERE provider = '${DEFAULT_PROVIDER}' AND (id = ?1
      OR source_role_id = (SELECT source_role_id FROM card_numbers WHERE provider = '${DEFAULT_PROVIDER}' AND num = CAST(?1 AS INTEGER)))`).bind(card).first<{ source_role_id: string }>();
  return row?.source_role_id ?? null;
}

/** 每週一 04:00（台北）換鑰匙：跨週無法串起同一個訪客。 */
function weekKey(now: number): string {
  const day = businessDay(now);
  const d = new Date(`${day}T00:00:00Z`);
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000);
  return monday.toISOString().slice(0, 10);
}


async function hmacHex(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** IP 只取前綴（IPv4 前三段、IPv6 前四組）再雜湊：同一個家用網路換手機仍算同一個人，也不留下可還原的位址。 */
const ipPrefix = (ip: string) => (ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip.split(".").slice(0, 3).join("."));

export async function visitorHash(env: Env, ip: string, ua: string, now: number): Promise<string> {
  const week = await hmacHex(env.SHARE_VISITOR_SECRET ?? "", `share-visitor:${weekKey(now)}`);
  return (await hmacHex(week, `${ipPrefix(ip)}|${ua}`)).slice(0, 32);
}

rewardEventRoutes.post("/v1/share/open", bodyLimit({ maxSize: 512, onError: (c) => c.body(null, 204) }), async (c) => {
  // 不需登入、不透露碼存不存在：什麼情況都回 204，資料庫出錯也一樣（只記一筆 error 計數）
  const allowed = await c.env.VISIT_LIMIT?.limit({ key: clientIp(c.req.raw) || "anon" });
  if (allowed && !allowed.success) return c.body(null, 204);
  await safely(c.env.DB, "share_open", () => recordShareOpen(c)).catch(() => undefined);
  return c.body(null, 204);
});

async function recordShareOpen(c: Context<{ Bindings: Env }>): Promise<void> {
  let viewer: number | null = null;
  if(c.req.header('Authorization')){
   const member=await requireMember(c);await assertNormalMember(c.env.DB,member.id);
   viewer=await upstreamAccountNo(c.env.DB,member.id);
  }
  const body = (await c.req.json().catch(() => ({}))) as { ref?: unknown; card?: unknown };
  const ref = typeof body.ref === "string" && REF_CODE.test(body.ref) ? body.ref : null;
  if (!ref) { await bumpOp(c.env.DB, "reward_events", "share_open", "dropped"); return; }
  // 被分享的那張卡（網址上的卡號或 id）有就帶上（推廣第 3 層要看在那張卡試玩）；首頁的邀請連結沒有卡，照樣上報
  const card = typeof body.card === "string" && /^[A-Za-z0-9-]{1,64}$/.test(body.card) ? body.card : null;
  const workRoleId = card ? await shareCardRoleId(c.env.DB, card) : null;
  const ua = c.req.header("User-Agent") ?? "";
  // 沒設訪客鑰匙就不算：每個 isolate 各用一把隨機鑰匙的話，同一個人會被算成好幾個（部署要設 SHARE_VISITOR_SECRET）
  if (!c.env.SHARE_VISITOR_SECRET || !ua || BOT_UA.test(ua)) { await bumpOp(c.env.DB, "reward_events", "share_open", "dropped"); return; }
  const now = Date.now();
  const day = businessDay(now);
  const hash = await visitorHash(c.env, clientIp(c.req.raw) ?? "", ua, now);
  const fresh = await c.env.DB.prepare("INSERT OR IGNORE INTO share_opens (ref_code, day, visitor_hash, created_at) VALUES (?, ?, ?, ?)").bind(ref, day, hash, now).run();
  if (!fresh.meta.changes) { await bumpOp(c.env.DB, "reward_events", "share_open", "dropped"); return; }
  // 登入的訪客帶上自己的帳號，Arkolink 才擋得掉「自己打開自己的連結」
  const attrs: Record<string, string | number> = { visitorHash: hash };
  if (viewer) attrs.viewerAccountNo = viewer;
  await enqueueRewardEvent(c.env.DB, { eventId: `share_open:${ref}:${day}:${hash}`, type: "share_open", refCode: ref, ...(workRoleId ? { workRoleId } : {}), occurredAt: new Date(now).toISOString(), attrs }, now);
  c.executionCtx.waitUntil(flushRewardEvents(c.env, now).catch(() => undefined));
}

rewardEventRoutes.post("/v1/me/share/created", bodyLimit({ maxSize: 512, onError: (c) => c.body(null, 204) }), async (c) => {
  const member = await requireMember(c);
  const body = (await c.req.json().catch(() => ({}))) as { roleId?: unknown };
  const roleId = typeof body.roleId === "string" && body.roleId.length <= 64 ? body.roleId : null;
  if (!roleId) return c.body(null, 204);
  // 卡片頁拿到的是託管後的 roleId（approved_hosted_role_id）；報的一律是原卡的 roleId，跟留言、評分同一個
  const card = await c.env.DB.prepare(`SELECT source_role_id FROM cards WHERE provider = '${DEFAULT_PROVIDER}' AND (source_role_id = ?1 OR approved_hosted_role_id = ?1)`).bind(roleId).first<{ source_role_id: string }>();
  const accountNo = await upstreamAccountNo(c.env.DB, member.id);
  if (!card || !accountNo) return c.body(null, 204);
  const now = Date.now();
  const workRoleId = card.source_role_id;
  // 新手第 6 階段每個帳號只算一次；同一張卡一天報一次就夠
  await enqueueRewardEvent(c.env.DB, { eventId: `share_link_created:${accountNo}:${workRoleId}:${businessDay(now)}`, type: "share_link_created", accountNo, workRoleId, occurredAt: new Date(now).toISOString(), attrs: {} }, now);
  c.executionCtx.waitUntil(flushRewardEvents(c.env, now).catch(() => undefined));
  return c.body(null, 204);
});

// 只在 GET 最新榜成功後簽發。以用途、供應商和帳號隔離，憑證本身不帶玩家識別資料。
export async function newChartProof(env: Env, provider: string, account: number, now: number) {
  if (!env.SHARE_VISITOR_SECRET) return null;
  const stamp = businessDay(now) + "." + now;
  const signature = await hmacHex(env.SHARE_VISITOR_SECRET, ["new-chart-view", "v1", provider, account, stamp].join(":"));
  return stamp + "." + signature;
}

async function validChartProof(env: Env, provider: string, account: number, proof: unknown, now: number) {
  if (typeof proof !== "string") return false;
  const match = /^(\d{4}-\d{2}-\d{2})\.(\d{13})\.[a-f0-9]{64}$/.exec(proof);
  if (!match || match[1] !== businessDay(now)) return false;
  const issued = Number(match[2]);
  if (issued > now || now - issued > 5 * 60_000) return false;
  const expected = await newChartProof(env, provider, account, issued);
  const encoder = new TextEncoder();
  return expected !== null && proof.length === expected.length &&
    crypto.subtle.timingSafeEqual(encoder.encode(expected), encoder.encode(proof));
}

async function limitChartView(env: Env, key: string) {
  const allowed = await env.VISIT_LIMIT?.limit({ key: "new-chart-view:" + key });
  if (!allowed) throw new HttpError(503, "reward_event_unavailable");
  if (!allowed.success) throw new HttpError(429, "rate_limited");
}

rewardEventRoutes.post("/v1/rewards/new-chart-view", bodyLimit({ maxSize: 256 }), async (c) => {
  const ip = clientIp(c.req.raw);
  if (ip) await limitChartView(c.env, "ip:" + ip);
  const member = await requireMember(c);
  await limitChartView(c.env, "member:" + member.id);
  const body = await c.req.json<{ proof?: unknown }>().catch(() => null);
  const now = Date.now();
  if (!await validChartProof(c.env, member.provider, member.externalId, body?.proof, now)) {
    throw new HttpError(403, "invalid_chart_proof");
  }
  const db = c.env.DB;
  await assertNormalMember(db, member.id);
  const accountNo = await upstreamAccountNo(db, member.id);
  if (!accountNo) throw new HttpError(403, "reward_account_required");
  const eventId = `new_chart_view:${accountNo}:${businessDay(now)}`;
  await enqueueRewardEvent(db, {
    eventId, type: "new_chart_view", accountNo, occurredAt: new Date(now).toISOString(), attrs: {},
  }, now);
  // 只取本人當天已到期的這一筆；其他事件與過期清理由背景批次處理。
  await flushChartVisit(c.env, now, eventId).catch(() => undefined);
  const row = await db.prepare("SELECT sent_at FROM reward_event_outbox WHERE event_id=?")
    .bind(eventId).first<{ sent_at: number | null }>();
  if (!row) throw new HttpError(503, "reward_event_unavailable");
  return c.json(row.sent_at === null ? { ok: true, queued: true } : { ok: true });
});

// ---- 送出 ------------------------------------------------------------------------

/**
 * 跟 Arkolink 換應用令牌（client_credentials，只有 rewards.report）並送一批事件。
 * 抽成一個物件，測試換掉它，不打真的 Arkolink。
 */
let cached: { token: string; until: number } | null = null;
export const rewardTransport = {
  async token(env: Env): Promise<string> {
    const credentials = rewardReportingCredentials(env);
    if (!credentials) throw new Error("reward_service_unconfigured");
    if (cached && cached.until > Date.now() + 60_000) return cached.token;
    const res = await fetch(`${apiBaseOf(env)}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", ...credentials, scope: "rewards.report" }),
    });
    if (!res.ok) throw new Error(`reward token ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    cached = { token: body.access_token, until: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return cached.token;
  },
  async send(env: Env, token: string, events: RewardEvent[]): Promise<SendResult> {
    const res = await fetch(`${openApiBaseOf(env)}/open/v1/app/rewards/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events }),
    });
    const body = res.ok ? ((await res.json().catch(() => ({}))) as { results?: SendResult["results"] }) : {};
    return { ok: res.ok, status: res.status, results: body.results };
  },
};

/** Arkolink 逐筆回結果：accepted 收下、duplicate 先前收過、rejected_stale 超出時間窗、rejected_invalid 格式不合 */
export interface SendResult { ok: boolean; status: number; results?: { eventId: string; status: string }[] }

export interface FlushResult { sent: number; rejected: number; retry: number; expired: number }

type OutboxRow = { event_id: string; type: string; body: string; attempts: number; next_at: number };

// 逛榜請求和背景批次共用短租約。只有取得列的請求可送出，中途斷線一分鐘後可再取。
async function claimChartVisits(db: D1Database, now: number, ids: string[]): Promise<OutboxRow[]> {
  const target = ids.length === 1 ? "event_id = ?" : "event_id IN (SELECT value FROM json_each(?))";
  const { results } = await db.prepare(`UPDATE reward_event_outbox SET next_at = ?
    WHERE ${target} AND type = 'new_chart_view' AND sent_at IS NULL AND next_at <= ? AND created_at >= ?
    RETURNING event_id, type, body, attempts, next_at`)
    .bind(now + 60_000, ids.length === 1 ? ids[0] : JSON.stringify(ids), now, now - MAX_AGE).all<OutboxRow>();
  return results;
}

/** 只等本人的當日事件，其他帳號與過期清理一律留給背景批次。 */
export async function flushChartVisit(env: Env, now: number, eventId: string): Promise<FlushResult> {
  const out: FlushResult = { sent: 0, rejected: 0, retry: 0, expired: 0 };
  if (!rewardReportingCredentials(env)) return out;
  return sendRewardEvents(env, now, await claimChartVisits(env.DB, now, [eventId]), out);
}

/** 送出到期的事件：成功記送出時間；4xx（格式不對、不收）不重試；5xx 與網路錯誤退避重試；太舊的丟掉。 */
export async function flushRewardEvents(env: Env, now: number): Promise<FlushResult> {
  const db = env.DB;
  const out: FlushResult = { sent: 0, rejected: 0, retry: 0, expired: 0 };
  const stale = await db.prepare("SELECT type, COUNT(*) AS n FROM reward_event_outbox WHERE sent_at IS NULL AND created_at < ? GROUP BY type").bind(now - MAX_AGE).all<{ type: string; n: number }>();
  for (const r of stale.results) { out.expired += r.n; await bumpOp(db, "reward_events", r.type, "expired", r.n); }
  if (stale.results.length) await db.prepare("DELETE FROM reward_event_outbox WHERE sent_at IS NULL AND created_at < ?").bind(now - MAX_AGE).run();
  if (!rewardReportingCredentials(env)) return out;
  const { results } = await db.prepare("SELECT event_id, type, body, attempts, next_at FROM reward_event_outbox WHERE sent_at IS NULL AND next_at <= ? ORDER BY created_at LIMIT ?").bind(now, BATCH).all<OutboxRow>();
  const ids = results.filter(r => r.type === "new_chart_view").map(r => r.event_id);
  if (!ids.length) return sendRewardEvents(env, now, results, out);
  // 一次取得這批仍到期的逛榜事件，保留其他事件的順序和原本的寫入次數。
  const claimed = new Map((await claimChartVisits(db, now, ids)).map(r => [r.event_id, r]));
  const rows = results.flatMap(r => r.type === "new_chart_view" ? claimed.get(r.event_id) ?? [] : r);
  return sendRewardEvents(env, now, rows, out);
}

async function sendRewardEvents(env: Env, now: number, rows: OutboxRow[], out: FlushResult): Promise<FlushResult> {
  const db = env.DB;
  const due: OutboxRow[] = [];
  const events: RewardEvent[] = [];
  // 租約逾時後，晚回來的舊請求不可覆蓋新一輪的結果或刪除重試列。
  const pending = "WHERE event_id = ? AND next_at = ? AND sent_at IS NULL";
  for (const row of rows) {
    const event = JSON.parse(row.body) as RewardEvent;
    if (await excludedRewardEvent(db, event)) {
      const update = await db.prepare(`UPDATE reward_event_outbox SET sent_at = ? ${pending}`).bind(now, row.event_id, row.next_at).run();
      if (update.meta.changes) out.rejected++;
    } else {
      due.push(row);
      events.push(event);
    }
  }
  if (!due.length) return out;
  let result: SendResult;
  try {
    result = await rewardTransport.send(env, await rewardTransport.token(env), events);
  } catch {
    result = { ok: false, status: 0 };
  }
  // 令牌被拒：丟掉手上的，下一輪重新換（客戶端被撤銷或輪替密鑰之後）
  if (result.status === 401 || result.status === 403) cached = null;
  // 只有「這批本身不收」（400、413、422…）才不重送；沒開獎勵（404）、權限或令牌（401／403）、限流、伺服器錯誤都是設定或暫時的事，留著等它好
  const retryable = !result.ok && (result.status === 0 || result.status >= 500 || [401, 403, 404, 408, 429].includes(result.status));
  const verdict = new Map((result.results ?? []).map((x) => [x.eventId, x.status]));
  const outcomes = due.map((r) => {
    const v = verdict.get(r.event_id);
    const chart = r.type === "new_chart_view";
    if (retryable) return "retry";
    // 逛榜必須拿到本筆回執；缺回執時保留原瀏覽時間與事件 ID，按退避重送。
    if (chart && result.ok && v === undefined) return "retry";
    // 換日誤差或混版拒收時，以原瀏覽時間在 1、2、4 分鐘後重試。
    if (chart && result.ok && (v === "rejected_stale" || v === "rejected_invalid") && r.attempts < 3) return "retry";
    return result.ok && (v === "accepted" || v === "duplicate" || (!chart && v === undefined)) ? "sent" : "rejected";
  });
  const updates = await db.batch(due.map((r, i) => {
    if (outcomes[i] === "retry") {
      return db.prepare(`UPDATE reward_event_outbox SET attempts = attempts + 1, next_at = ? ${pending}`)
        .bind(now + Math.min(60, 2 ** r.attempts) * 60_000, r.event_id, r.next_at);
    }
    // 不把拒收當作已送達。下次本人再進榜時可以重新記錄，後端仍按業務日去重。
    if (outcomes[i] === "rejected" && r.type === "new_chart_view") {
      return db.prepare(`DELETE FROM reward_event_outbox ${pending}`).bind(r.event_id, r.next_at);
    }
    return db.prepare(`UPDATE reward_event_outbox SET sent_at = ?, attempts = attempts + 1 ${pending}`).bind(now, r.event_id, r.next_at);
  }));
  const tally = new Map<string, { sent: number; rejected: number; retry: number }>();
  updates.forEach((update, i) => {
    if (!update.meta.changes) return;
    const type = due[i].type;
    const t = tally.get(type) ?? { sent: 0, rejected: 0, retry: 0 };
    tally.set(type, t);
    t[outcomes[i]]++;
    out[outcomes[i]]++;
  });
  for (const [type, t] of tally) {
    if (t.retry) await bumpOp(db, "reward_events", type, "error", t.retry);
    if (t.sent) await bumpOp(db, "reward_events", type, "sent", t.sent);
    if (t.rejected) await bumpOp(db, "reward_events", type, "rejected", t.rejected);
  }
  return out;
}

/** 排程：送出待送清單；訪客雜湊 7 天後清掉；送出過的列兩天後清掉。 */
export async function rewardEventMaintenance(env: Env, now: number): Promise<void> {
  await flushRewardEvents(env, now);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM share_opens WHERE created_at < ?").bind(now - 7 * 24 * HOUR),
    env.DB.prepare("DELETE FROM reward_event_outbox WHERE sent_at IS NOT NULL AND sent_at < ?").bind(now - 48 * HOUR),
  ]);
}
