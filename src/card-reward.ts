import { posterUrls } from "./campaign-posters";
import { auditStmt, auditStmtIfChanged } from "./audit";
import { imageUrl } from "./blog";
import { campaignPhase } from "./campaign";
import { ownsAccount } from "./campaign-review";
import { WEEKLY_LIMIT } from "./quota";
import { bumpOp } from "./ops-metrics";
import { DEFAULT_PROVIDER, type ProviderId } from "./providers";
import { providerReceiptNamespace } from './provider-alias';
import { cardRewardFeatures, REWARD_DISPLAY_RULE, REWARD_WORLDBOOK } from "./review-snapshot";
import { upstream, type PayResult } from "./upstream";
import { HttpError, type Env } from "./types";

/**
 * 發卡獎勵（創作季）：活動期間第一次登記、通過審核的卡，給作者一筆積分。錢只在 Provider（跟分享季同一個點數池），
 * 本站只記發放紀錄；card_rewards.id 就是 Provider 的冪等鍵，同一筆紀錄不管送幾次都是同一把 key、同一個金額與帳號。
 *
 * 一張卡以 work_key 認（同 community_registration_usage）：下架重發、改版重審都是同一個作品，只給一次。
 * 活動資格看第一次上架與該版本的原始送件時間。新分級同樣以原始送件時間決定。
 *
 * 狀態機與 share_payouts 相同（見 campaign-payout.ts 的說明）：pending → paid／blocked_insufficient／failed；
 * 池不足 → paid／failed／cancelled；pending 在對帳查無且夠久之後 → cancelled。刻意不跟分享季共用程式：
 * 那邊的發放綁著內容與檔位，分享季正在線上發錢，不為這期活動改它。
 *
 * 呼叫端（路由）已經確認：真人審核員、Provider 回報是本站應用管理員。令牌只用來呼叫 Provider，不落地、不進日誌。
 */
export type Payer = { env: Env; bearer: string; provider: ProviderId; memberId: string; now: () => number; service?: true };

const TEN_MIN = 600_000;
const PAGE = 20;
export const BATCH_MAX = 20;
const STATUSES = ["pending", "paid", "blocked_insufficient", "failed", "cancelled"] as const;
const OPEN = ["pending", "blocked_insufficient"];

// ---- 活動設定 -----------------------------------------------------------------

type CampaignRow = {
  id: string; slug: string; title: string; starts_at: number; ends_at: number; payout_deadline: number | null; weekly_limit: number; public_days:number; reward: number; status: "draft" | "active";
  posters: string; timezone: string; banner_key: string | null; featured: number; featured_rank: number | null;
  tier_starts_at: number | null; tier_weekly_limit: number | null; no_worldbook_discount: number | null; no_regex_discount: number | null;
};
function campaignTier(r: CampaignRow) {
  if (r.tier_starts_at === null || r.tier_weekly_limit === null || r.no_worldbook_discount === null || r.no_regex_discount === null) return null;
  return {
    startsAt: r.tier_starts_at, weeklyLimit: r.tier_weekly_limit,
    withoutWorldbook: r.reward - r.no_worldbook_discount,
    withoutDisplayRules: r.reward - r.no_regex_discount,
    withoutBoth: r.reward - r.no_worldbook_discount - r.no_regex_discount,
  };
}
const campaignView = (r: CampaignRow) => ({
  id: r.id, slug: r.slug, title: JSON.parse(r.title) as Record<string, string>, startsAt: r.starts_at, endsAt: r.ends_at, payoutDeadline: r.payout_deadline,
  posterUrls: posterUrls(JSON.parse(r.posters)), weeklyLimit: r.weekly_limit, publicDays:r.public_days, reward: r.reward, status: r.status, timezone: r.timezone, bannerUrl: imageUrl(r.banner_key), featured: r.featured === 1, featuredRank: r.featured_rank, tier: campaignTier(r),
});
export type RewardCampaign = ReturnType<typeof campaignView>;

export async function getRewardCampaign(db: D1Database, slug: string): Promise<RewardCampaign | null> {
  const r = await db.prepare("SELECT * FROM card_reward_campaigns WHERE slug = ?").bind(slug).first<CampaignRow>();
  return r ? campaignView(r) : null;
}

export async function listRewardCampaigns(db: D1Database): Promise<RewardCampaign[]> {
  return (await db.prepare("SELECT * FROM card_reward_campaigns WHERE status = 'active' ORDER BY starts_at DESC").all<CampaignRow>()).results.map(campaignView);
}

/** 公開列表的一列（同分享活動的 summaryView，多 kind 與排序值）。 */
export const cardRewardSummary = (k: RewardCampaign, now: number) => ({
  kind: "card_reward" as const, slug: k.slug, title: k.title, phase: campaignPhase(k, now), startsAt: k.startsAt, endsAt: k.endsAt, timezone: k.timezone,
  bannerUrl: k.bannerUrl, ...(Object.keys(k.posterUrls).length ? { posterUrls: k.posterUrls } : {}), featured: k.featured, featuredRank: k.featuredRank,
});
/** 公開活動頁：規則卡要的數字。 */
export const cardRewardDetail = (k: RewardCampaign, now: number, deviceCapEffectiveAt: number | null = null) => ({
  ...cardRewardSummary(k, now), payoutDeadline: k.payoutDeadline, reward: k.reward, publicDays: k.publicDays,
  weeklyLimit: k.tier && now >= k.tier.startsAt ? k.tier.weeklyLimit : k.weeklyLimit,
  normalWeeklyLimit: WEEKLY_LIMIT, deviceCapEffectiveAt, ...(k.tier ? { tier: k.tier } : {}),
});

/** 公開詳情和活動列表可快取，但不能把舊額度或階段帶過這期的切換時刻。 */
export function cardRewardPublicCache(now: number, campaigns: RewardCampaign[]) {
  let seconds = 60;
  for (const campaign of campaigns) {
    if (!campaign.tier) continue;
    for (const boundary of [campaign.tier.startsAt, campaign.endsAt]) {
      if (boundary > now) seconds = Math.min(seconds, Math.floor((boundary - now) / 1000));
    }
  }
  return { "Cache-Control": `public, max-age=${seconds}` };
}

// ---- 誰該拿 -------------------------------------------------------------------

/** 卡的作品鍵與作者成員；跟 community_registration_usage 同一套對應。不篩審核狀態（作者進度要列審核中與被拒的）。 */
const receiptNamespace = providerReceiptNamespace(DEFAULT_PROVIDER);
const rewardKey = (provider: string, role: string) =>
  `(CASE WHEN ${provider} IN ('${receiptNamespace}','${DEFAULT_PROVIDER}') THEN '${receiptNamespace}'
    ELSE ${provider} END)||':'||${role}`;
const CARD_BASE = `SELECT c.id AS card_id, c.author_num_id, c.names, c.background_url AS avatar_url, c.provider, c.source_role_id,
  COALESCE((SELECT ${rewardKey('w.source_provider','w.source_role_id')} FROM work_copies cp JOIN works w ON w.id=cp.work_id WHERE cp.provider=c.provider AND cp.role_id=c.source_role_id), ${rewardKey('c.provider','c.source_role_id')}) AS work_key,
  COALESCE((SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
           (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))) AS member_id
  FROM cards c WHERE c.provider = '${DEFAULT_PROVIDER}'`;
/**
 * 這張卡的初審（kind first）過審紀錄，依過審時間排序。卡號（cards.id＝card_numbers）以上游角色為鍵，下架重發不換號，
 * 所以同一張卡歷次的送審都掛在同一個 card_id 上；過審的送審在下架時不會被刪。不經 hosting_versions：
 * 那張表 2026-09-20 才有，之前上架過的卡沒有對應列。改版重審（kind re）不算上架。
 */
const FIRST_LISTING = `FROM review_submissions s WHERE s.card_id = cw.card_id AND s.kind = 'first' AND s.status = 'approved'`;
/**
 * 審核制度開始之前，登記就等於上架、沒有送審紀錄。這種卡的「第一次上架」是那時的登記時間，不然下架重發一次就會被當成新上架。
 * 時間點是正式站第一筆送審（2026-09-07 16:22 台北）；用固定值而不是查最早一筆送審：撤回會刪掉審核中的送審，查出來的值會往後移。
 */
export const REVIEW_ERA_START = 1788769346472;
const PRE_REVIEW_LISTING = `(SELECT MIN(r.registered_at) FROM card_registrations r WHERE r.provider = cw.provider AND r.source_role_id = cw.source_role_id
  AND r.registered_at < ${REVIEW_ERA_START})`;
/** 第一次過審上架的時間（資格的起點，owner 2026-10-17）；從沒上架過是 NULL。 */
const LISTED_AT = `COALESCE(MIN((SELECT MIN(s.decided_at) ${FIRST_LISTING}), ${PRE_REVIEW_LISTING}), (SELECT MIN(s.decided_at) ${FIRST_LISTING}), ${PRE_REVIEW_LISTING})`;
/** 那一次上架是什麼時候送審的（資格的終點：活動結束前送審，之後才過審也算）。 */
// 駁回改判為通過（0152）：改判單是同一次送審，送審時間看它改判的那張
const LISTED_SUBMITTED = `(SELECT COALESCE((SELECT o.submitted_at FROM review_submissions o WHERE o.id = s.flip_of), s.submitted_at) ${FIRST_LISTING} ORDER BY s.decided_at, s.rowid LIMIT 1)`;
const LIVE = "('pending', 'blocked_insufficient', 'paid')";

/**
 * 該發而還沒發的卡：審核通過過、沒被站方封鎖、**第一次過審上架**在活動開始之後、那次上架的送審在活動結束之前、
 * 還沒過發獎截止、沒有進行中或已入帳的發放（以作品認，也以卡認）。登記、送審、撤回的時間不看（owner 2026-10-17）。
 * ?1 現在時間，?2 限定一張卡（NULL＝全部）。
 * 卡的 registered_at 是這張卡列第一次過審的時間，不早於第一次上架，所以先用最早的活動開始時間篩掉舊卡。
 */
export const REWARD_ELIGIBLE = `SELECT x.card_id, x.source_role_id,x.author_num_id, x.names, x.work_key, x.member_id, x.listed_at, k.id AS campaign_id, k.slug, k.public_days,
    CASE WHEN x.listed_submitted >= k.tier_starts_at AND x.reward_features IS NULL THEN NULL
         WHEN x.listed_submitted >= k.tier_starts_at THEN
      k.reward - CASE WHEN x.reward_features & ${REWARD_WORLDBOOK} THEN 0 ELSE k.no_worldbook_discount END
               - CASE WHEN x.reward_features & ${REWARD_DISPLAY_RULE} THEN 0 ELSE k.no_regex_discount END
    ELSE k.reward END AS calculated_reward, x.reward_features,
    (x.listed_submitted >= k.tier_starts_at AND x.reward_features IS NULL) AS missing_reward_features,
    x.original_submission_id, x.approval_id, (x.listed_submitted >= k.tier_starts_at) AS tier_applies
  FROM (SELECT cw.*,
    COALESCE(MIN(first_approval.decided_at, ${PRE_REVIEW_LISTING}), first_approval.decided_at, ${PRE_REVIEW_LISTING}) AS listed_at,
    COALESCE(original.submitted_at, first_approval.submitted_at) AS listed_submitted,
    COALESCE(original.reward_features, first_approval.reward_features) AS reward_features,
    COALESCE(original.id, first_approval.id) AS original_submission_id, first_approval.id AS approval_id
    FROM (${CARD_BASE}
    AND c.status = 'approved' AND c.board_hidden = 0 AND c.public_blocked = 0 AND (?2 IS NULL OR c.id = ?2)
    AND NOT EXISTS(SELECT 1 FROM managed_work_access policy WHERE policy.provider=c.provider AND policy.source_role_id=c.source_role_id
      AND (policy.access<>'public' OR policy.restriction<>'none' OR policy.sync_state<>'complete' OR policy.moderation_revision<>policy.confirmed_moderation_revision))
    AND c.registered_at >= (SELECT MIN(starts_at) FROM card_reward_campaigns WHERE status = 'active')) cw
    LEFT JOIN review_submissions first_approval ON first_approval.id = (SELECT s.id ${FIRST_LISTING} ORDER BY s.decided_at, s.rowid LIMIT 1)
    LEFT JOIN review_submissions original ON original.id = first_approval.flip_of) x
  JOIN card_reward_campaigns k ON k.status = 'active' AND k.starts_at <= x.listed_at AND k.ends_at > x.listed_submitted AND (k.payout_deadline IS NULL OR k.payout_deadline > ?1)
  WHERE x.member_id IS NOT NULL`;
export const DUE = `${REWARD_ELIGIBLE}
    AND NOT EXISTS (SELECT 1 FROM card_rewards r WHERE r.work_key = x.work_key AND r.status IN ${LIVE})
    AND NOT EXISTS (SELECT 1 FROM card_rewards r WHERE r.card_id = x.card_id AND r.status IN ${LIVE})`;

type Due = { source_role_id:string;public_days:number;card_id: number; author_num_id: number; names: string; work_key: string; member_id: string; listed_at: number; campaign_id: string; slug: string; calculated_reward: number | null;
  original_submission_id: string; approval_id: string; reward_features: number | null; tier_applies: 0 | 1 | null; missing_reward_features: 0 | 1 | null };

// ---- 發放紀錄 -----------------------------------------------------------------

type Row = {
 retention_role_id:string|null;public_days:number|null;
  id: string; campaign_id: string; work_key: string; card_id: number; member_id: string; recipient_account_no: number; amount: number; status: string;
  provider_entry_id: string | null; error: string | null; attempts: number; checked_absent_at: number | null; created_at: number; updated_at: number; settled_at: number | null;
};
const view = (r: Row) => ({
  id: r.id, cardId: r.card_id, amount: r.amount, status: r.status, error: r.error, attempts: r.attempts, providerEntryId: r.provider_entry_id,
  checkedAbsentAt: r.checked_absent_at, createdAt: r.created_at, updatedAt: r.updated_at, settledAt: r.settled_at,
});
export type RewardView = ReturnType<typeof view>;

const load = (db: D1Database, id: string) => db.prepare("SELECT * FROM card_rewards WHERE id = ?").bind(id).first<Row>();
const current = async (db: D1Database, id: string) => view((await load(db, id))!);

/** 這個操作編號這個人用過沒有：用過且是同一種動作 → 回那筆的 id；用在別的事上 → 409。衍生編號帶冒號，用戶端送不出來。 */
async function replayed(db: D1Database, actor: string | null, op: string, action: string): Promise<string | null> {
  const r = await db.prepare("SELECT subject_kind, subject_id, action FROM audit_log WHERE actor_member_id IS ? AND operation_id = ? AND (actor_member_id IS NOT NULL OR actor_kind='system')").bind(actor, op)
    .first<{ subject_kind: string; subject_id: string; action: string }>();
  if (!r) return null;
  if (r.subject_kind !== "card_reward" || r.action !== action) throw new HttpError(409, "card_reward_operation_repeated");
  return r.subject_id;
}

/** 錢不能發到操作者自己：卡是自己的，或作者帳號是自己的（登入或連結的）Harbor 帳號。 */
async function notSelf(db: D1Database, actor: string, memberId: string, accountNo: number) {
  if (memberId === actor || (await ownsAccount(db, actor, accountNo))) throw new HttpError(403, "card_reward_self");
}

const send = (x: Payer, r: Row): Promise<PayResult> =>
  upstream.payCampaign(x.env, x.bearer, { key: r.id, accountNo: r.recipient_account_no, amount: r.amount, campaignRef: r.campaign_id, contentRef: r.work_key,...(r.retention_role_id&&r.public_days?{retentionRoleId:r.retention_role_id,publicRetentionDays:r.public_days}:{}) }, x.provider)
    .catch(() => ({ kind: "unknown" }) as const);

/**
 * 把一次 Provider 結果寫回去（同 campaign-payout.ts 的 settle）：入帳不看次數；其他結果只在列仍是 pending、次數還是這一次時才寫。
 * rejectFails：這次被拒能不能證明這把 key 從沒入帳（第一次送出，或重試前是池不足）。
 */
async function settle(x: Payer, r: Row, res: PayResult, op: string, rejectFails: boolean, metric: "payout" | "reconcile") {
  const db = x.env.DB, now = x.now();
  const audit = (action: string, extra: { reason?: string; after?: unknown } = {}) =>
    ({ subjectKind: "card_reward", subjectId: r.id, actorMemberId: x.service ? null : x.memberId, actorKind: x.service ? "system" : "human", action, before: { status: r.status }, operationId: `${op}:settle`, now, ...extra }) as const;
  let writes: D1PreparedStatement[];
  if (res.kind === "paid") {
    writes = [
      db.prepare("UPDATE card_rewards SET status = 'paid', provider_entry_id = ?, error = NULL, settled_at = ?, updated_at = ? WHERE id = ? AND status <> 'paid'").bind(res.entryId, now, now, r.id),
      auditStmtIfChanged(db, audit("paid", { after: { status: "paid", entryId: res.entryId, replayed: res.replayed } })),
    ];
  } else if (res.kind === "insufficient") {
    writes = [
      db.prepare("UPDATE card_rewards SET status = 'blocked_insufficient', error = 'pool_insufficient', updated_at = ? WHERE id = ? AND status = 'pending' AND attempts = ?").bind(now, r.id, r.attempts),
      auditStmtIfChanged(db, audit("insufficient", { after: { status: "blocked_insufficient" } })),
    ];
  } else if (res.kind === "rejected" && rejectFails && res.code !== "idempotency_conflict") {
    writes = [
      db.prepare("UPDATE card_rewards SET status = 'failed', error = ?, settled_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND attempts = ?").bind(res.code, now, now, r.id, r.attempts),
      auditStmtIfChanged(db, audit("failed", { reason: res.code, after: { status: "failed" } })),
    ];
  } else if (res.kind === "rejected") {
    writes = [
      db.prepare("UPDATE card_rewards SET error = ? WHERE id = ? AND status = 'pending' AND attempts = ?").bind(res.code, r.id, r.attempts),
      auditStmtIfChanged(db, audit("rejected", { reason: res.code, after: { status: "pending" } })),
    ];
  } else {
    // 不知道有沒有入帳：狀態與次數都不動，只留紀錄。之後用同一把 key 重試或對帳。
    writes = [auditStmt(db, audit("unknown"))];
  }
  await db.batch(writes);
  await bumpOp(db, "card_reward", metric, res.kind === "paid" ? "success" : res.kind === "insufficient" ? "insufficient" : res.kind === "rejected" ? "denied" : "error");
}

const isUnique = (e: unknown) => /UNIQUE constraint failed: card_rewards\./.test(String(e));

/** 滾動發布可能留下舊 Worker 封存但未記啟用狀態的卡。只能從同一個封存版補證據。 */
async function recoverRewardFeatures(x: Payer, due: Due): Promise<void> {
  const db = x.env.DB;
  try {
    // 改判核准會把同一個版本轉到新單。讀核准單的版本，證據仍記在原送審單。
    const revision = await db.prepare(`SELECT hosted_revision_id FROM hosting_versions
      WHERE submission_id = ? AND provider = '${DEFAULT_PROVIDER}' AND card_id = ?`)
      .bind(due.approval_id, due.card_id).first<{ hosted_revision_id: string | null }>();
    if (!revision?.hosted_revision_id) throw new Error("missing_sealed_revision");
    const settings = await upstream.readSealedForReview(x.env, revision.hosted_revision_id, DEFAULT_PROVIDER);
    await db.prepare("UPDATE review_submissions SET reward_features = ? WHERE id = ? AND reward_features IS NULL")
      .bind(cardRewardFeatures(settings), due.original_submission_id).run();
  } catch {
    await bumpOp(db, "card_reward_tier", "evidence", "unavailable");
    throw new HttpError(503, "card_reward_evidence_unavailable");
  }
  await bumpOp(db, "card_reward_tier", "evidence", "recovered");
}

/** 發一張卡的獎勵：確認該發，開一筆 pending（同一個作品同時只能有一筆），再送 Provider。 */
export async function requestReward(x: Payer, cardId: number, op: string): Promise<RewardView> {
  const db = x.env.DB, now = x.now();
  const replay = async () => {
    const prior = await replayed(db, x.service ? null : x.memberId, op, "request");
    if (!prior) return null;
    const r = await load(db, prior);
    if (!r || r.card_id !== cardId) throw new HttpError(409, "card_reward_operation_repeated");
    return view(r);
  };
  const again = await replay();
  if (again) return again;

  let due = await db.prepare(DUE).bind(now, cardId).first<Due>();
  if (!due) throw new HttpError(409, "card_reward_not_due");
  if (!x.service) await notSelf(db, x.memberId, due.member_id, due.author_num_id);
  if (due.missing_reward_features === 1) {
    await recoverRewardFeatures(x, due);
    due = await db.prepare(DUE).bind(now, cardId).first<Due>();
    if (!due) throw new HttpError(409, "card_reward_not_due");
    if (!x.service) await notSelf(db, x.memberId, due.member_id, due.author_num_id);
  }

  if (due.calculated_reward === null) throw new HttpError(503, "card_reward_evidence_unavailable");

  const id = crypto.randomUUID();
  let inserted = 0;
  try {
    const [ins] = await db.batch([
      db.prepare(`INSERT INTO card_rewards (id, campaign_id, work_key, card_id, member_id, recipient_account_no, amount, status, requested_by, attempts, created_at, updated_at,retention_role_id,public_days,tier_aware)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, 1, ?, ?,?,?,1)`)
        .bind(id, due.campaign_id, due.work_key, due.card_id, due.member_id, due.author_num_id, due.calculated_reward, x.memberId, now, now,due.source_role_id,due.public_days),
      auditStmtIfChanged(db, { subjectKind: "card_reward", subjectId: id, actorMemberId: x.service ? null : x.memberId, actorKind: x.service ? "system" : "human", action: "request", after: { cardId, amount: due.calculated_reward }, operationId: op, now }),
    ]);
    inserted = ins!.meta.changes;
  } catch (e) {
    const r = await replay();
    if (r) return r;
    if (isUnique(e)) throw new HttpError(409, "card_reward_in_progress");
    throw e;
  }
  if (!inserted) throw new HttpError(409, "card_reward_in_progress");
  if (due.tier_applies === 1 && due.reward_features !== null) {
    const tier = ["neither", "worldbook_only", "display_rules_only", "both"] as const;
    const outcome = tier[due.reward_features];
    if (outcome) await bumpOp(db, "card_reward_tier", "allocate", outcome);
  }
  const row = (await load(db, id))!;
  await settle(x, row, await send(x, row), op, true, "payout");
  return current(db, id);
}

/**
 * 審核通過後自動發（呼叫端已確認是真人應用管理員）。過審已經成立，這裡的失敗不推翻它：
 * 不在活動裡的卡 → reward:null；其他拒絕 → reward:null 加 rewardError，卡留在待發放清單。
 */
export async function autoReward(x: Payer, cardId: number, op: string): Promise<{ reward: RewardView | null; rewardError?: string }> {
  try {
    return { reward: await requestReward(x, cardId, `${op}:reward`) };
  } catch (e) {
    if (e instanceof HttpError && e.message === "card_reward_not_due") return { reward: null };
    // 資料庫出錯也一樣不推翻過審：留了 pending 的由對帳收，沒留的卡還在待發放清單。
    const known = e instanceof HttpError;
    if (!known) console.error("card_reward_auto_failed");
    await bumpOp(x.env.DB, "card_reward", "payout", known && e.status < 500 ? "denied" : "error");
    return { reward: null, rewardError: known ? e.message : "internal_error" };
  }
}

/** 批次發放：逐筆（Worker 的子請求有上限），一筆被拒不影響其他筆；每筆的操作編號是 `<op>:<i>`。 */
export async function batchReward(x: Payer, cardIds: number[], op: string) {
  const items: ({ cardId: number; reward: RewardView } | { cardId: number; error: string })[] = [];
  for (const [i, cardId] of cardIds.entries()) {
    try {
      items.push({ cardId, reward: await requestReward(x, cardId, `${op}:${i}`) });
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error("card_reward_batch_item_failed");
      await bumpOp(x.env.DB, "card_reward", "payout", known && e.status < 500 ? "denied" : "error");
      items.push({ cardId, error: known ? e.message : "internal_error" });
    }
  }
  return { items };
}

/** 重試：只限 pending 或池不足；同一把 key、同一個金額與帳號（不重算）。規則同分享季的 retryPayout。 */
export async function retryReward(x: Payer, id: string, op: string): Promise<RewardView> {
  const db = x.env.DB, now = x.now();
  const prior = await replayed(db, x.service ? null : x.memberId, op, "retry");
  if (prior) {
    if (prior !== id) throw new HttpError(409, "card_reward_operation_repeated");
    return current(db, id);
  }
  const r = await load(db, id);
  if (!r) throw new HttpError(404, "card_reward_not_found");
  if (!OPEN.includes(r.status) && !(x.service && r.status === "failed")) throw new HttpError(409, "card_reward_not_retryable");
  if (!x.service) await notSelf(db, x.memberId, r.member_id, r.recipient_account_no);
  const [upd] = await db.batch([
    db.prepare("UPDATE card_rewards SET status = 'pending', error = NULL, attempts = attempts + 1, checked_absent_at = NULL, updated_at = ? WHERE id = ? AND status = ? AND attempts = ?").bind(now, id, r.status, r.attempts),
    auditStmtIfChanged(db, { subjectKind: "card_reward", subjectId: id, actorMemberId: x.service ? null : x.memberId, actorKind: x.service ? "system" : "human", action: "retry", before: { status: r.status, attempts: r.attempts }, after: { status: "pending", attempts: r.attempts + 1 }, operationId: op, now }),
  ]);
  if (!upd!.meta.changes) throw new HttpError(409, "card_reward_not_retryable");
  const row = (await load(db, id))!;
  await settle(x, row, await send(x, row), op, r.status === "blocked_insufficient", "payout");
  return current(db, id);
}

/** 取消：池不足的隨時可以；pending 要建立超過 10 分鐘、而且最近一次送出之後對帳查無。取消後這張卡回到待發放。 */
export async function cancelReward(x: Payer, id: string, reason: string, op: string): Promise<RewardView> {
  const db = x.env.DB, now = x.now();
  const prior = await replayed(db, x.memberId, op, "cancel");
  if (prior) {
    if (prior !== id) throw new HttpError(409, "card_reward_operation_repeated");
    return current(db, id);
  }
  const r = await load(db, id);
  if (!r) throw new HttpError(404, "card_reward_not_found");
  const ok = r.status === "blocked_insufficient" || (r.status === "pending" && now - r.created_at >= TEN_MIN && r.checked_absent_at !== null);
  if (!ok) throw new HttpError(409, "card_reward_not_cancellable");
  const [upd] = await db.batch([
    db.prepare(`UPDATE card_rewards SET status = 'cancelled', settled_at = ?, updated_at = ? WHERE id = ? AND status = ?
      AND (status = 'blocked_insufficient' OR checked_absent_at IS NOT NULL)`).bind(now, now, id, r.status),
    auditStmtIfChanged(db, { subjectKind: "card_reward", subjectId: id, actorMemberId: x.service ? null : x.memberId, actorKind: x.service ? "system" : "human", action: "cancel", reason, before: { status: r.status }, after: { status: "cancelled" }, operationId: op, now }),
  ]);
  if (!upd!.meta.changes) throw new HttpError(409, "card_reward_not_cancellable");
  return current(db, id);
}

export type CheckResult = "paid" | "absent" | "unknown";

/** 向 Provider 查一筆 pending：入帳了就記 paid；最近一次送出超過 10 分鐘仍查無就記下時間（取消要用）；不知道就不動。 */
async function checkRow(x: Payer, r: Row, op: string): Promise<CheckResult> {
  const db = x.env.DB;
  const got = await upstream.getCampaignPayout(x.env, x.bearer, r.id, x.provider).catch(() => ({ kind: "unknown" }) as const);
  if (got.kind === "paid") {
    await settle(x, r, { kind: "paid", entryId: got.entryId, paidAt: got.paidAt, replayed: false }, op, false, "reconcile");
    return "paid";
  }
  if (got.kind === "absent") {
    const now = x.now();
    await db.batch([
      db.prepare("UPDATE card_rewards SET checked_absent_at = ? WHERE id = ? AND status = 'pending' AND checked_absent_at IS NULL AND updated_at <= ?").bind(now, r.id, now - TEN_MIN),
      auditStmtIfChanged(db, { subjectKind: "card_reward", subjectId: r.id, actorMemberId: x.service ? null : x.memberId, actorKind: x.service ? "system" : "human", action: "absent", after: { checkedAbsentAt: now }, operationId: op, now }),
    ]);
  }
  await bumpOp(db, "card_reward", "reconcile", got.kind === "unknown" ? "error" : "success");
  return got.kind;
}

/** 對帳：一次最多 20 筆建立與最後一次送出都超過 10 分鐘的 pending，還沒查無過的優先。 */
export async function reconcileRewards(x: Payer): Promise<{ items: { result: CheckResult; reward: RewardView }[] }> {
  const db = x.env.DB, op = crypto.randomUUID();
  const rows = (await db.prepare("SELECT * FROM card_rewards WHERE status = 'pending' AND created_at <= ?1 AND updated_at <= ?1 ORDER BY checked_absent_at IS NOT NULL, created_at, id LIMIT ?2")
    .bind(x.now() - TEN_MIN, BATCH_MAX).all<Row>()).results;
  const items = [];
  for (const r of rows) items.push({ result: await checkRow(x, r, `${op}:${r.id}`), reward: await current(db, r.id) });
  return { items };
}

// ---- 後台清單 -----------------------------------------------------------------

const cardName = (names: string) => {
  try {
    const n = JSON.parse(names) as Record<string, string>;
    return n.zh || n["zh-Hant"] || Object.values(n).find(Boolean) || "";
  } catch {
    return "";
  }
};

/** 待發放（應用管理員）：舊的在前，每頁 20 筆。作者只以 handle 出現，不回成員 id 與收款帳號。 */
export async function listDue(db: D1Database, page: number, now: number) {
  const [total, rows] = await db.batch([
    db.prepare(`SELECT count(*) AS n FROM (${DUE}) WHERE calculated_reward IS NOT NULL`).bind(now, null),
    db.prepare(`SELECT d.*, m.handle FROM (${DUE}) d JOIN members m ON m.id = d.member_id WHERE d.calculated_reward IS NOT NULL ORDER BY d.listed_at, d.card_id LIMIT ?3 OFFSET ?4`).bind(now, null, PAGE, (page - 1) * PAGE),
  ]);
  return {
    total: (total!.results[0] as { n: number }).n,
    items: (rows!.results as (Due & { handle: string })[]).map((d) => ({ cardId: d.card_id, cardName: cardName(d.names), campaignSlug: d.slug, author: { handle: d.handle }, listedAt: d.listed_at, amount: d.calculated_reward })),
  };
}

/** 發放紀錄（應用管理員）：新的在前，每頁 20 筆。 */
export async function listRewards(db: D1Database, q: { status?: string; page: number }) {
  if (q.status !== undefined && !(STATUSES as readonly string[]).includes(q.status)) throw new HttpError(400, "card_reward_invalid", undefined, { field: "status" });
  const [total, rows] = await db.batch([
    db.prepare("SELECT count(*) AS n FROM card_rewards WHERE ?1 IS NULL OR status = ?1").bind(q.status ?? null),
    db.prepare(`SELECT r.*, m.handle, k.slug, c.names FROM card_rewards r JOIN members m ON m.id = r.member_id JOIN card_reward_campaigns k ON k.id = r.campaign_id
      LEFT JOIN cards c ON c.id = r.card_id WHERE ?1 IS NULL OR r.status = ?1 ORDER BY r.created_at DESC, r.id DESC LIMIT ?2 OFFSET ?3`).bind(q.status ?? null, PAGE, (q.page - 1) * PAGE),
  ]);
  type L = Row & { handle: string; slug: string; names: string | null };
  return {
    total: (total!.results[0] as { n: number }).n,
    items: (rows!.results as L[]).map((r) => ({ ...view(r), cardName: cardName(r.names ?? "{}"), campaignSlug: r.slug, author: { handle: r.handle } })),
  };
}

// ---- 作者自己的進度 -------------------------------------------------------------

/**
 * 這期活動裡作者的卡，新的在上；每張的審核狀態與獎勵。算進來的是：第一次過審上架在活動開始之後、那次送審在活動結束之前；
 * 還沒上架過的（審核中、未通過）看這張卡最近一次初審送審是不是在活動結束之前（之後過審就符合資格）；
 * 送審在活動開始前也算（資格看第一次過審，不看送審，owner 2026-10-17），所以活動前送審、被退回的卡也會列成「未通過」。
 * 活動開始前就上架過的卡不列（下架重發也不再給）。已過審而還沒發的 reward 是 null，畫面顯示「已通過」。
 */
export async function myProgress(db: D1Database, memberId: string, campaign: RewardCampaign) {
  type P = { card_id: number; names: string; submitted_names: string | null; avatar_url: string | null; status: string; approved_version_id: string | null; submitted_at: number; reward_status: string | null; amount: number | null };
  const rows = (await db.prepare(`SELECT x.card_id, x.names, json_extract(v.public_role,'$.names') AS submitted_names,
      COALESCE(NULLIF(json_extract(v.public_role,'$.backgroundUrl'),''), NULLIF(json_extract(v.public_role,'$.avatarUrl'),''), x.avatar_url) AS avatar_url,
      c.status, c.approved_version_id, COALESCE(x.listed_submitted, current_submission.submitted_at) AS submitted_at,
      (SELECT r.status FROM card_rewards r WHERE r.work_key = x.work_key AND r.status IN ${LIVE}) AS reward_status,
      (SELECT r.amount + CASE WHEN r.status='paid' THEN COALESCE((SELECT SUM(t.amount) FROM card_reward_topups t WHERE t.reward_id=r.id AND t.status='paid'),0) ELSE 0 END
       FROM card_rewards r WHERE r.work_key = x.work_key AND r.status IN ${LIVE}) AS amount
    FROM (SELECT cw.*, ${LISTED_AT} AS listed_at, ${LISTED_SUBMITTED} AS listed_submitted,
            (SELECT s.id FROM review_submissions s WHERE s.card_id = cw.card_id AND s.kind = 'first' AND s.flip_of IS NULL
             ORDER BY s.submitted_at DESC, s.rowid DESC LIMIT 1) AS current_submission_id
          FROM (${CARD_BASE}) cw WHERE cw.member_id = ?1) x
    JOIN cards c ON c.id = x.card_id
    LEFT JOIN review_submissions current_submission ON current_submission.id = x.current_submission_id
    -- Only use the sealed metadata when the row's date comes from this submission.
    LEFT JOIN hosting_versions v ON v.submission_id = current_submission.id AND v.card_id = x.card_id AND v.provider = x.provider
      AND x.listed_submitted IS NULL AND c.approved_version_id IS NULL AND c.status = 'pending' AND current_submission.status = 'pending'
    WHERE (x.listed_at >= ?2 AND x.listed_submitted < ?3) OR (x.listed_at IS NULL AND current_submission.submitted_at < ?3)
    ORDER BY submitted_at DESC, x.card_id DESC`).bind(memberId, campaign.startsAt, campaign.endsAt).all<P>()).results;
  const items = rows.map((r) => ({
    cardId: r.card_id, name: (r.submitted_names ? cardName(r.submitted_names) : "") || cardName(r.names), avatarUrl: r.avatar_url, submittedAt: r.submitted_at,
    review: r.status === "approved" || r.approved_version_id ? "approved" : r.status === "rejected" ? "rejected" : "pending",
    reward: r.reward_status ? { status: r.reward_status === "paid" ? "paid" : "pending", amount: r.amount! } : null,
  }));
  return {
    approvedCount: items.filter((i) => i.review === "approved").length,
    pendingCount: items.filter((i) => i.review === "pending").length,
    creditsPaid: items.reduce((n, i) => n + (i.reward?.status === "paid" ? i.reward.amount : 0), 0),
    items,
  };
}

/**
 * 本季參與作者名單查詢（以 card_rewards 與 review_submissions UNION 驅動，再點查 members，
 * 避免全表掃描 members 搭配相關子查詢在正式 D1 觸發 7429 CPU 超時）。
 */
export const RULE_NOTICE_INSERT_SQL = `WITH candidates(member_id) AS (
       SELECT r.member_id
       FROM card_rewards r
       WHERE r.campaign_id = ?5
       UNION
       SELECT COALESCE(
         (SELECT owner_member_id FROM member_connections WHERE provider = c.provider AND external_id = CAST(c.author_num_id AS TEXT)),
         (SELECT member_id FROM member_identities WHERE provider = c.provider AND external_id = CAST(c.author_num_id AS TEXT))
       )
       FROM review_submissions s
       JOIN cards c ON c.id = s.card_id
       WHERE c.provider = '${DEFAULT_PROVIDER}'
         AND s.kind = 'first' AND s.flip_of IS NULL
         AND s.submitted_at >= ?6
         AND s.submitted_at < ?7
     )
     INSERT OR IGNORE INTO community_notifications (event_key, member_id, kind, path, created_at, extra)
     SELECT ?1 || m.id, m.id, 'campaign_rule_notice', ?2, ?3, ?4
     FROM candidates k
     JOIN members m ON m.id = k.member_id
     WHERE k.member_id IS NOT NULL
       AND m.account_class = 'normal'
       AND NOT EXISTS (SELECT 1 FROM legacy_account_fence f WHERE f.member_id = m.id)
       AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id = m.id AND p.notifications = 0)`;

/**
 * 發送規則變更站內通知給本季參與發卡獎的作者（有 card_rewards 紀錄，或活動期間內送過初審的正常成員）。
 * 以固定 event_key 冪等寫入 community_notifications，尊重使用者的通知開關，重送不重複推播。
 */
export async function notifyCampaignRuleChange(
  db: D1Database,
  campaign: RewardCampaign,
  effectiveAt: number,
  actorMemberId: string,
  op: string,
  now = Date.now(),
): Promise<{ slug: string; effectiveAt: number; delivered: number }> {
  const path = `/campaign/${campaign.slug}`;
  const extra = JSON.stringify({ slug: campaign.slug, effectiveAt });
  const keyPrefix = `campaign_quota_device:${campaign.slug}:${effectiveAt}:`;
  const keyEnd = `${keyPrefix.slice(0, -1)};`;
  const checkPrior = async (): Promise<{ slug: string; effectiveAt: number; delivered: number } | null> => {
    const prior = await db.prepare(
      "SELECT subject_kind, subject_id, action, after_json FROM audit_log WHERE actor_member_id = ? AND operation_id = ?",
    ).bind(actorMemberId, op).first<{ subject_kind: string; subject_id: string; action: string; after_json: string | null }>();
    if (!prior) return null;
    const after = prior.after_json ? (JSON.parse(prior.after_json) as { slug?: string; effectiveAt?: number }) : {};
    if (
      prior.subject_kind !== "card_reward" ||
      prior.subject_id !== campaign.id ||
      prior.action !== "rule_notice" ||
      after.slug !== campaign.slug ||
      after.effectiveAt !== effectiveAt
    ) {
      throw new HttpError(409, "card_reward_conflict");
    }
    const existing = await db.prepare(
      "SELECT COUNT(*) AS n FROM community_notifications WHERE event_key >= ?1 AND event_key < ?2",
    ).bind(keyPrefix, keyEnd).first<{ n: number }>();
    await bumpOp(db, "card_reward_device_cap", "notice", "replay");
    return { slug: campaign.slug, effectiveAt, delivered: Number(existing?.n ?? 0) };
  };

  const replayed = await checkPrior();
  if (replayed) return replayed;

  const insertNotif = db.prepare(RULE_NOTICE_INSERT_SQL)
    .bind(keyPrefix, path, now, extra, campaign.id, campaign.startsAt, campaign.endsAt);

  let results: D1Result[];
  try {
    results = await db.batch([
      auditStmt(db, {
        subjectKind: "card_reward",
        subjectId: campaign.id,
        actorMemberId,
        actorKind: "human",
        action: "rule_notice",
        after: { slug: campaign.slug, effectiveAt },
        operationId: op,
        now,
      }),
      insertNotif,
    ]);
  } catch (err) {
    if (String(err).includes("UNIQUE")) {
      const concurrent = await checkPrior();
      if (concurrent) return concurrent;
      throw new HttpError(409, "card_reward_conflict");
    }
    throw err;
  }

  const delivered = results[1]?.meta.changes ?? 0;
  await bumpOp(db, "card_reward_device_cap", "notice", "delivered", delivered > 0 ? delivered : 0);
  return { slug: campaign.slug, effectiveAt, delivered };
}
