import { deferOrRunCleanup } from "./no-network";
import { componentCache } from '../src/component-catalog-cache';
import { snapshotCache } from '../src/snapshot-cache';
import { resetQueueCountsMemo } from '../src/review';
import { resetMaintenanceMemo } from '../src/maintenance';
import {frozenFixtureRoles,restoreHostedFixture,hostedFixture} from './hosted-fixture';
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { type UpstreamRole, upstream } from "../src/upstream";
import type { ProviderId } from "../src/providers";
import { HttpError } from "../src/types";
import { mineCache } from "../src/mine";
import worker, { boardCache } from "../src/index";
import { resetMetricsBufferForTest } from "../src/metrics-buffer";
import { resetFeatureGateCache } from "../src/feature-gates";
import { evaluateRating, RATING_QUESTIONNAIRE_VERSION } from "../shared/content-rating";
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";

let cacheGeneration = 0;

// Card updates read sealed revisions in waitUntil. Finish those reads before
// afterEach restores the provider or the next test clears the database.
export async function fetchAndWait(url: string, init: RequestInit): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(url, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

/**
 * vitest-pool-workers v0.22 拿掉了 isolatedStorage，測試之間要自己清乾淨。
 * 邊緣快取也一樣——不換命名空間的話，後面的測試會讀到前一個測試留下的結果。
 */
export async function resetDb(): Promise<void> {
  resetQueueCountsMemo();
  resetMaintenanceMemo();
  // D1 batch executes in order. Preserve dependency/trigger cleanup order while
  // resetting the database in one RPC instead of a round trip for every table.
  const statements:D1PreparedStatement[]=[
    env.DB.prepare('DELETE FROM room_card_versions'),
    env.DB.prepare('DELETE FROM room_card_snapshots'),
    env.DB.prepare('DELETE FROM announcements'),
  ];
  statements.push(...["game_action_limits", "member_recent_rooms", "member_block_revisions", "room_report_alerts", "room_report_evidence", "room_reports", "room_report_group_participants", "room_report_groups", "room_mute_history", "room_mutes", "member_blocks", "moderation_operations", "moderation_proposals", "reviewer_card_deletions", "card_report_alerts", "card_reports", "card_report_groups", "card_moderation_receipts"].map(table => env.DB.prepare(`DELETE FROM ${table}`)));
  statements.push(env.DB.prepare("UPDATE card_report_sla SET hours=CASE reason WHEN 'minor' THEN 12 ELSE 72 END"));
  statements.push(env.DB.prepare('DELETE FROM public_aggregate_proof'));
  statements.push(env.DB.prepare("UPDATE card_heat_sync_cursor SET last_id=0,high_water=0,started_at=0,scanned=0,failed_batches=0,lease='',lease_until=0 WHERE singleton=1"));
  statements.push(env.DB.prepare('DELETE FROM review_length_exemptions'));
  statements.push(env.DB.prepare('DELETE FROM quota_device_exemptions'));
  statements.push(env.DB.prepare('DELETE FROM reward_devices'));
  statements.push(env.DB.prepare("INSERT OR REPLACE INTO quota_device_policy (id, effective_at, scope, updated_at) VALUES (1, 1795996800000, 'campaign', 0)"));
 statements.push(env.DB.prepare('DELETE FROM workshop_sync_rejections'));
  statements.push(env.DB.prepare('DELETE FROM badge_stats_backfill_members'));
  statements.push(env.DB.prepare("UPDATE badge_stats_backfill_runs SET completed_at=NULL,outcome='running' WHERE job_key='invite-source-v2'"));
  statements.push(env.DB.prepare('DELETE FROM badge_reward_claims'),env.DB.prepare('DELETE FROM annual_awards'),env.DB.prepare('DELETE FROM annual_settlements'),...['event_payouts','event_pick_awards','event_award_releases','event_award_reviews','event_award_marks','event_award_lists'].map(t=>env.DB.prepare(`DELETE FROM ${t}`)),env.DB.prepare("UPDATE card_events SET results_expected_at=1799683200000 WHERE id='xmas-2026'"));
  statements.push(...['badge_qualification_refresh','badge_qualifications','rank_payout_releases','rank_settlement_supplements','rank_window_scores','rank_attempts','rank_awards','rank_settlements','rank_publications'].map(t=>env.DB.prepare(`DELETE FROM ${t}`)));
  statements.push(env.DB.prepare('DELETE FROM leaderboard_privacy_operations'));
  statements.push(env.DB.prepare('DELETE FROM leaderboard_privacy'));
  frozenFixtureRoles.clear();hostedFixture();
  statements.push(...['qa_session_exclusion','legacy_account_fence','qa_account_operation','qa_session_generation','qa_browser_nonce','qa_browser_receipt'].map(table=>env.DB.prepare(`DELETE FROM ${table}`)));
  statements.push(env.DB.prepare('DELETE FROM rating_drafts'));
  statements.push(env.DB.prepare('DELETE FROM author_card_deletions'));
  statements.push(env.DB.prepare('DELETE FROM review_corrections'));
  statements.push(...['review_ai_persuasion','review_ai_author_notes','review_rating_floors','review_blind_judgments','review_snapshot_retention','review_ai_arbitrations','review_ai_suggestions','review_submission_diffs','review_events','review_drops','review_drop_cases','review_submission_features','review_submission_devices','review_author_marks'].map(t=>env.DB.prepare(`DELETE FROM ${t}`)));
  statements.push(env.DB.prepare('DELETE FROM author_visibility_operations'));
  statements.push(env.DB.prepare('DELETE FROM account_route_handoffs'));
  statements.push(env.DB.prepare('DELETE FROM account_route_families'));
  statements.push(env.DB.prepare('DELETE FROM account_route_logouts'));
  statements.push(env.DB.prepare('DELETE FROM member_conversation_hides'));
  statements.push(env.DB.prepare('DELETE FROM promo_attributions'));
  statements.push(...['workshop_review_holds','workshop_review_stamps','workshop_review_submissions','workshop_appeals','workshop_versions','card_workshop_interest','workshop_sync_events','workshop_outbox_cursor','workshop_policies','workshops'].map(t=>env.DB.prepare(`DELETE FROM ${t}`)));
for (const table of ["card_update_cooldown_exempt", "card_update_events", "card_state_eligibility", "card_share_snapshots", "card_share_tokens", "card_state_members", "card_state_totals", "card_state_controls", "work_review_decisions", "work_publication_permits", "visibility_operations", "managed_work_access","reward_event_outbox", "share_opens", "checkin_prompts", "official_author_audit","suki_states", "suki_metrics", "update_entries", "member_update_state", "update_digests", "update_deliveries", "update_reports", "update_metrics", "originality_prints", "originality_texts", "account_auth_attempts", "account_sessions", "account_credentials", "account_auth_revocations", "account_auth_clients", "account_auth_metrics", "auth_funnel_metrics", "review_deliveries", "review_holds", "community_badge_audit", "community_cosmetic_grants", "member_cosmetics", "community_appearance_media", "community_discord_appearance", "community_appearance_preferences", "community_review_signal", "community_case_jobs", "community_notifications", "community_metrics", "community_nonces", "community_awards", "community_xp", "discord_link_attempts", "discord_links", "community_subjects", "community_preferences", "member_conversations", "library_metrics", "member_favorites", "member_follows", "hosting_transfers", "hosting_replicas", "hosting_seal_jobs", "hosting_versions", "avatar_cleanup", "work_copies", "works", "member_connections", "card_saves", "play_windows", "card_scores", "comment_reports", "comment_mutes", "comment_keywords", "review_agents", "community_settings", "ops_metrics", "reward_backlog_sample", "audit_log", "comment_likes", "comments", "campaign_active_days", "campaign_attributions", "campaign_share_visits", "card_reward_topups", "card_rewards", "card_reward_campaigns", "share_payouts", "share_evidence", "share_placements", "share_contents", "campaigns", "blog_post_likes", "blog_post_revisions", "blog_posts", "blog_translation_groups", "blog_columns", "game_worlds", "cards", "fandom_entities", "card_numbers", "card_registrations", "registration_packs", "review_stamps", "review_snapshots", "review_submissions", "reviewers", "member_identities", "members", "moderation_blocked_versions", "moderation_votes", "moderation_cases", "moderation_compensation", "moderation_events", "moderation_state", "moderation_metrics", "landing_exclusions"]) {
    statements.push(env.DB.prepare(`DELETE FROM ${table}`));
  }
  statements.push(env.DB.prepare("DELETE FROM community_badge_definitions WHERE category='event'"));
  // 卡號是 AUTOINCREMENT（刪過的號不再發），測試之間把序號推回起點，每個測試都從 100001 數起
  // sqlite_sequence 沒有唯一鍵，不能 INSERT OR REPLACE（只會多一列）；刪掉再放
  statements.push(env.DB.prepare("DELETE FROM sqlite_sequence WHERE name = 'card_numbers'"));
  statements.push(env.DB.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('card_numbers', 100000)"));
  statements.push(env.DB.prepare('DELETE FROM catalog_count_outbox'));
  // 測試分組回到上線時的樣子：遊戲專區只對 game-preview 開、分組是空的（migrations/0211）
  statements.push(env.DB.prepare('DELETE FROM test_group_members'));
  statements.push(env.DB.prepare("UPDATE feature_gates SET mode='group',group_id='game-preview' WHERE feature='games'"));
  // 卡片賽事：開關回到上線值，只留聖誕屆次（migrations/0228）
  statements.push(env.DB.prepare("UPDATE feature_gates SET mode='group',group_id='events-preview' WHERE feature='events'"));
  statements.push(env.DB.prepare("UPDATE feature_gates SET mode='off',group_id=NULL WHERE feature IN ('rooms','room_ai','room_save','microphone')"));
  statements.push(env.DB.prepare("DELETE FROM card_event_entries"), env.DB.prepare("DELETE FROM card_event_groups WHERE event_id<>'xmas-2026'"));
  statements.push(env.DB.prepare("DELETE FROM card_events WHERE id<>'xmas-2026'"));
  await env.DB.batch(statements);
  resetFeatureGateCache();
  mineCache.namespace = `mine-test-${++cacheGeneration}`;
  snapshotCache.namespace = `snapshot-test-${cacheGeneration}`;
  boardCache.namespace = `board-test-${cacheGeneration}`;
  componentCache.namespace = `component-test-${cacheGeneration}`;
  resetMetricsBufferForTest();
}

const real = { ...upstream };
export function restoreUpstream(): void {
  deferOrRunCleanup(() => {
    Object.assign(upstream, real);
    sealed.clear();
    restoreHostedFixture();
  });
}

/** 這些令牌的主人在供應商那邊是本站應用的 owner／admin（部落格、運營設定、發點數都看這個）。 */
export function appAdmins(...tokens: string[]): void {
  upstream.fetchCommunityStatus = async (_env, token) => ({ admin: tokens.includes(token), featuredUsed: 0, featuredQuota: 50 });
}

// ---- 審核的假上游 ----------------------------------------------------------------

/** 記錄每次「用作者的 token 讀整份設定」：測試才驗得出提交真的讀了、而且是拿作者的 token 讀的。 */
export const settingsReads: { token: string; roleId: string; provider: string }[] = [];
/** 記錄每次「審核時向 Harbor 讀封存版」：審核頁的完整內容來自這裡，不是本站存的副本。 */
export const sealedReads: { roleId: string; provider: string }[] = [];
/** 封存版不可變：同一個封存版 ID 永遠讀到封存當下的內容，跟 Harbor 一樣。每個測試結束時清空。 */
const sealed = new Map<string, Record<string, unknown>>();

/** 切換社群審核配置；公開測試資料同樣必須完成封存與審核。 */
export function reviewOn(): void { (env as { REVIEW_ENABLED?: string }).REVIEW_ENABLED = "true"; }
export function reviewOff(): void { (env as { REVIEW_ENABLED?: string }).REVIEW_ENABLED = "false"; }

const blankSettings = (roleId: string) => ({
  document: { roleName: roleId, roleTag:["Roleplay"], roleDetailDesc:"Synthetic character definition" },
  greetings: {welcome:"Welcome",alternates:[],prologue:[]},
  worldbooks: [{entries:[{content:"Synthetic constant setting ".repeat(150),isConstant:true,isEnabled:true}]}],
  hashes: { card: "c", welcome: "w", worldbook: "", authorAsset: "a", content: `sha256:${roleId}` },
});

export function reviewUpstream(detailFor: (roleId: string) => Record<string, unknown> = blankSettings): void {
  const settingsFor = (roleId: string) => {
    const base = blankSettings(roleId), overrides = detailFor(roleId);
    return {...base,...overrides,document:{...base.document,...(overrides.document as Record<string,unknown>??{})}} as Awaited<ReturnType<typeof real.readForReview>>;
  };
  settingsReads.length = 0;
  upstream.readForReview = async (_env, token, roleId, provider) => {
    settingsReads.push({ token, roleId, provider });
    const settings = settingsFor(roleId);
    if (!sealed.has(roleId)) sealed.set(roleId, structuredClone(settings));
    return settings;
  };
  sealedReads.length = 0;
  upstream.readSealedForReview = async (_env, roleId, provider) => {
    sealedReads.push({ roleId, provider });
    return structuredClone(sealed.get(roleId) ?? settingsFor(roleId)) as Awaited<ReturnType<typeof real.readSealedForReview>>;
  };
}

/** 測試用的公開 ID：8 個小寫字母，由數字 ID 決定，跑幾次都一樣（10001 → "aaabaaab" 之類）。 */
export function testHandle(accountNumId: number): string {
  const digits = String(accountNumId).padStart(8, "0").slice(-8);
  return [...digits].map((d) => "abcdefghij"[Number(d)]).join("");
}

/**
 * 遊戲專區的開關（test-group-design.md）。"on" 全開、"off" 全關；給帳號編號就是「只對 game-preview 開」並把他們加進去。
 * 開關在 isolate 裡有快取，改完一併清掉。
 */
export async function gamesGate(mode: "on" | "off" | "group", ...members: number[]): Promise<void> {
  const ids = await Promise.all(members.map(makeMember));
  await env.DB.batch([
    env.DB.prepare("UPDATE feature_gates SET mode=?, group_id=? WHERE feature='games'").bind(mode, mode === "group" ? "game-preview" : null),
    env.DB.prepare("DELETE FROM test_group_members"),
    ...ids.map(id => env.DB.prepare("INSERT INTO test_group_members(group_id, member_id, added_at) VALUES ('game-preview', ?, 0)").bind(id)),
  ]);
  resetFeatureGateCache();
}

/** 卡片賽事的開關，用法同 gamesGate，但只動 events-preview 的成員，不碰遊戲分組。 */
export async function eventsGate(mode: "on" | "off" | "group", ...members: number[]): Promise<void> {
  const ids = await Promise.all(members.map(makeMember));
  await env.DB.batch([
    env.DB.prepare("UPDATE feature_gates SET mode=?, group_id=? WHERE feature='events'").bind(mode, mode === "group" ? "events-preview" : null),
    env.DB.prepare("DELETE FROM test_group_members WHERE group_id='events-preview'"),
    ...ids.map(id => env.DB.prepare("INSERT INTO test_group_members(group_id, member_id, added_at) VALUES ('events-preview', ?, 0)").bind(id)),
  ]);
  resetFeatureGateCache();
}

/** 聯機房間玩家介面（封鎖、檢舉、近期房間）的開關；預設 off。 */
export async function roomsGate(mode: "on" | "off" | "group", ...members: number[]): Promise<void> {
  const ids = await Promise.all(members.map(makeMember));
  await env.DB.batch([
    env.DB.prepare("UPDATE feature_gates SET mode=?, group_id=? WHERE feature='rooms'").bind(mode, mode === "group" ? "rooms-preview" : null),
    env.DB.prepare("DELETE FROM test_group_members WHERE group_id='rooms-preview'"),
    ...ids.map(id => env.DB.prepare("INSERT INTO test_group_members(group_id, member_id, added_at) VALUES ('rooms-preview', ?, 0)").bind(id)),
  ]);
  resetFeatureGateCache();
}

export async function roomSaveGate(mode: "on" | "off" | "group", ...members: number[]): Promise<void> {
  const ids = await Promise.all(members.map(makeMember));
  await env.DB.batch([
    env.DB.prepare("UPDATE feature_gates SET mode=?, group_id=? WHERE feature='room_save'").bind(mode, mode === "group" ? "rooms-preview" : null),
    ...(mode === "group" ? ids.map(id => env.DB.prepare("INSERT OR IGNORE INTO test_group_members(group_id, member_id, added_at) VALUES ('rooms-preview', ?, 0)").bind(id)) : []),
  ]);
  resetFeatureGateCache();
}

/** 卡片使用麥克風的總開關；上線值是全站關（migrations/0254）。 */
export async function microphoneGate(mode: "on" | "off" | "group"): Promise<void> {
  await env.DB.prepare("UPDATE feature_gates SET mode=?, group_id=? WHERE feature='microphone'").bind(mode, mode === "group" ? "game-preview" : null).run();
  resetFeatureGateCache();
}

/** 把某個供應商公開 ID 建成成員（綁身分、給公開 ID）。回成員 id。 */
export async function makeMember(accountNumId: number): Promise<string> {
  const id = `member-${accountNumId}`;
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO members (id, handle, created_at) VALUES (?, ?, ?)").bind(id, testHandle(accountNumId), now),
    env.DB.prepare("INSERT OR IGNORE INTO member_identities (provider, external_id, member_id, linked_at) VALUES ('arkolink', ?, ?, ?)").bind(String(accountNumId), id, now),
  ]);
  return id;
}

/** A member who has enabled adult discovery, with exactly the specified tag unlocks. */
export async function makeDiscoveryReader(accountNumId: number, unlockedTags: readonly string[] = []): Promise<string> {
  const id = await makeMember(accountNumId);
  const unlocks = Object.fromEntries(unlockedTags.map(key => [key, true]));
  await env.DB.prepare("UPDATE members SET country_region='TW', show_nsfw=1, age_verified_at=1, adult_consent_version=?, unlocked_tags=? WHERE id=?")
    .bind(ADULT_CONSENT_VERSION, JSON.stringify(unlocks), id).run();
  return id;
}

/** 把某個供應商公開 ID 登記成審核人（建成員、綁身分、標記）。 */
export async function makeReviewer(accountNumId: number): Promise<string> {
  const id = await makeMember(accountNumId);
  await env.DB.prepare("INSERT OR IGNORE INTO reviewers (member_id, granted_at, granted_by) VALUES (?, ?, 'test')").bind(id, Date.now()).run();
  return id;
}

/** 需要審限制級合成卡時，建立一位有驗齡資料的真人審核員。 */
export async function makeAdultReviewer(accountNumId: number): Promise<string> {
  const id = await makeReviewer(accountNumId);
  await env.DB.prepare("UPDATE members SET age_verified_at=? WHERE id=?").bind(Date.now(), id).run();
  return id;
}

/** AI 審核帳號：審核人＋代理標記。 */
export async function makeAgent(accountNumId: number): Promise<string> {
  const id = await makeReviewer(accountNumId);
  await env.DB.prepare("INSERT OR IGNORE INTO review_agents (member_id, granted_by, granted_at) VALUES (?, 'test', ?)").bind(id, Date.now()).run();
  return id;
}

export interface RoleFixture {
  roleId: string;
  zone?: UpstreamRole["zone"];
  welcome?: string;
  authorNumId?: number;
  authorName?: string;
  name?: string;
  nameEn?: string;
  nameJa?: string;
  desc?: string;
  tags?: string[];
  talkNum?: number;
  followNum?: number;
  /** 上游記的建卡來源。沒給就當社群站建的——大多數登記測試關心的不是這件事。 */
  creationMethod?: string;
}

export function role(f: RoleFixture): UpstreamRole {
  return {
    roleId: f.roleId,
    zone: f.zone ?? "zh",
    authorNumId: f.authorNumId ?? 10001,
    authorName: f.authorName ?? "月光",
    authorAvatar: "https://assets.arkolink.com/author.png",
    names: { zh: f.name ?? "夜行偵探", en: f.nameEn ?? "", ja: f.nameJa ?? "", ko: "" },
    summaries: { zh: f.desc ?? "民國背景推理", en: "", ja: "", ko: "" },
    avatarUrl: "https://assets.arkolink.com/cover.png",
    backgroundUrl: "https://assets.arkolink.com/bg.png",
    slug: null,
    tags: f.tags ?? ["懸疑"],
    welcome: f.welcome ?? "",
    talkNum: f.talkNum ?? 0,
    followNum: f.followNum ?? 0,
    creationMethod: f.creationMethod ?? "hearthroom",
  };
}

/** 上游回答「這個 token 屬於這個公開數字 ID」。 */
export function whoAmI(accountNumId: number | null): void {
  upstream.fetchMe = async () => {
    if (accountNumId === null) throw new HttpError(401, "upstream rejected the token");
    return { accountNumId };
  };
}

/** 上游上有哪些卡。沒列出的一律當成不存在。 */
export function rolesOnMainSite(...fixtures: RoleFixture[]): void {
  const byId = new Map(fixtures.map((f) => [f.roleId, role(f)]));
  upstream.fetchRole = async (_env, roleId) => {
    const found = frozenFixtureRoles.get(roleId) ?? byId.get(roleId);
    if (!found) throw new HttpError(404, "role not found");
    return found;
  };
}

/**
 * 兩家供應商上各有哪些卡。同一個 roleId 在兩家可以是不同的卡——撞號正是要驗的事。
 */
export function rolesOnProviders(byProvider: Partial<Record<ProviderId, RoleFixture[]>>): void {
  const maps = new Map<ProviderId, Map<string, UpstreamRole>>();
  for (const [id, fixtures] of Object.entries(byProvider)) {
    maps.set(id as ProviderId, new Map((fixtures ?? []).map((f) => [f.roleId, role(f)])));
  }
  upstream.fetchRole = async (_env, roleId, provider = "arkolink") => {
    const found = frozenFixtureRoles.get(roleId) ?? maps.get(provider)?.get(roleId);
    if (!found) throw new HttpError(404, "role not found");
    return found;
  };
}

export function mainSiteDown(): void {
  upstream.fetchRole = async () => {
    throw new HttpError(502, "upstream role failed with 500");
  };
}

export const bearer = (t = "author-token") => ({ Authorization: `Bearer ${t}` });

/** token → 公開數字 ID 的對照，用來模擬「不同的人拿著不同的 token」。 */
export function identities(map: Record<string, number>): void {
  identitiesFor({ arkolink: map });
}

/**
 * 每家供應商各自一組 token → 公開數字 ID。同一個數字在兩家是兩個人，
 * 假上游也必須照這個規矩答，否則測不出資料有沒有混。
 */
export function identitiesFor(byProvider: Partial<Record<ProviderId, Record<string, number>>>): void {
  upstream.fetchMe = async (_env, token, provider = "arkolink") => {
    const id = byProvider[provider]?.[token];
    if (!id) throw new HttpError(401, "upstream rejected the token");
    return { accountNumId: id };
  };
}

export interface MyRoleFixture {
  roleId: string;
  zone?: UpstreamRole["zone"];
  name?: string;
  visibility?: string;
  talkNum?: number;
  /** 草稿現在的內容版本（供應商的 contentHash）；沒給就當供應商還沒回這個欄位 */
  contentHash?: string;
}

/** 記錄每次上游清單呼叫，測試才驗得出快取到底有沒有省掉請求。 */
export const upstreamCalls: { token: string; page: number; pageSize: number; q: string }[] = [];

export function myRolesOnUpstream(byToken: Record<string, MyRoleFixture[]>): void {
  upstreamCalls.length = 0;
  upstream.fetchMyRoles = async (_env, token, page, pageSize, _provider, q = "") => {
    upstreamCalls.push({ token, page, pageSize, q });
    // 供應商照關鍵字篩（這裡只比卡名，夠驗本站有沒有把 q 帶過去）
    const all = (byToken[token] ?? []).filter((r) => !q || (r.name ?? r.roleId).includes(q));
    const start = (page - 1) * pageSize;
    const slice = all.slice(start, start + pageSize);
    return {
      items: slice.map((r) => ({
        roleId: r.roleId,
        zone: r.zone ?? "zh",
        name: r.name ?? r.roleId,
        summary: "",
        avatarUrl: null,
        backgroundUrl: null,
        visibility: r.visibility ?? "private",
        talkNum: r.talkNum ?? 0,
        ...(r.contentHash ? { contentHash: r.contentHash } : {}),
      })),
      total: all.length,
      hasNext: start + pageSize < all.length,
    };
  };
}

/** 記錄每次逐張問草稿內容版本的呼叫（「已提交」那組才會問，只問已發布的卡）。 */
export const contentHashCalls: { token: string; roleIds: string[] }[] = [];

/**
 * 供應商上每張卡草稿現在的內容版本；沒列出的當成讀不到（不回）。revisions 是整份內容版本（revisionHash），
 * 沒給的卡就像較舊的供應商一樣不回這個值。逐張讀詳情的兩個入口（fetchContentHashes／fetchDraftVersions）都記在 contentHashCalls。
 */
export function contentHashesOnUpstream(byRoleId: Record<string, string>, revisions: Record<string, string> = {}): void {
  contentHashCalls.length = 0;
  upstream.fetchContentHashes = async (_env, token, roleIds) => {
    contentHashCalls.push({ token, roleIds: [...roleIds] });
    return new Map(roleIds.filter((id) => byRoleId[id]).map((id) => [id, byRoleId[id]]));
  };
  upstream.fetchDraftVersions = async (_env, token, roleIds) => {
    contentHashCalls.push({ token, roleIds: [...roleIds] });
    return new Map(roleIds.filter((id) => byRoleId[id]).map((id) => [id, { content: byRoleId[id]!, ...(revisions[id] ? { revision: revisions[id] } : {}) }]));
  };
}

// ── 假的資源層 ───────────────────────────────────────────────
//
// 唯一的一份，所有測試共用。契約照 wrangler.toml 的 `not_found_handling = "single-page-application"`：
// 列出的檔回它本身，其餘**一律 200 + index.html，不是 404**。2026-09-07 的 /assets/* KV 回退曾因為各測試
// 自己手寫的假物件回 404 而全綠、線上卻從沒觸發——假物件的契約錯，測試就只是在測自己。

/** 前端的殼：測試裡不建 web/dist，資源層回同一份 index.html。 */
export const SHELL = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>Hearthroom</title><meta name="description" content="site"></head><body><div id="app"></div></body></html>`;

/**
 * @param files 有的靜態檔：路徑 → 內容（字串當 JS）或整個 Response
 * @param shellHeaders 殼的額外回應頭（例如 etag／last-modified，測快取驗證器用）
 */
export function fakeAssets(files: Record<string, string | Response> = {}, shellHeaders: Record<string, string> = {}): Fetcher {
  return {
    fetch: async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      const file = files[new URL(url).pathname];
      if (file instanceof Response) return file.clone();
      if (typeof file === "string") return new Response(file, { headers: { "content-type": "text/javascript" } });
      return new Response(SHELL, { headers: { "content-type": "text/html; charset=utf-8", ...shellHeaders } });
    },
  } as unknown as Fetcher;
}

/** 帶假資源層的 env，直接餵 worker.fetch。 */
export const envWithAssets = (files?: Record<string, string | Response>, shellHeaders?: Record<string, string>): typeof env =>
  ({ ...env, ASSETS: fakeAssets(files, shellHeaders) });

/**
 * 記下送進 D1 的每一句 SQL，包括經過讀取複寫工作階段的（src/d1-session.ts）。
 * 請求裡的查詢都走 withSession 開出來的工作階段，只盯 env.DB.prepare 會數到零。
 */
export function recordD1(db: D1Database): { queries: string[]; db: D1Database } {
  // 每次量測從乾淨的維護開關共用狀態開始：量到的第一個請求照舊會讀一次開關
  resetMaintenanceMemo();
  const queries: string[] = [];
  const wrap = <T extends object>(target: T): T => new Proxy(target, { get(t, property) {
    if (property === "prepare") return (sql: string) => { queries.push(sql); return (t as unknown as D1Database).prepare(sql); };
    if (property === "withSession") return (c?: string) => wrap((t as unknown as D1Database).withSession(c as never));
    const value = Reflect.get(t, property);
    return typeof value === "function" ? value.bind(t) : value;
  } });
  return { queries, db: wrap(db) };
}

// ---- 分級問卷 ----------------------------------------------------------------

/** 什麼都沒勾：普遍級。 */
export const GENERAL_ANSWERS = { version: RATING_QUESTIONNAIRE_VERSION, topics: {}, other: "other.none" };
/** 明確的性描寫：限制級（＝成人卡）。 */
export const ADULT_ANSWERS = { version: RATING_QUESTIONNAIRE_VERSION, topics: { sex: "sex.explicit" }, other: "other.none" };
export const GENERAL_RATING = evaluateRating(GENERAL_ANSWERS);
export const ADULT_RATING = evaluateRating(ADULT_ANSWERS);
/** 送審本文的分級部分：測試裡「成人卡／一般卡」對應限制級／普遍級的問卷。 */
export const ratingBody = (adult: boolean) => ({ ratingAnswers: adult ? ADULT_ANSWERS : GENERAL_ANSWERS });

/** 房間共同 AI 的開關，用法同 roomsGate；預設 off。 */
export async function roomAiGate(mode: "on" | "off" | "group", ...members: number[]): Promise<void> {
  const ids = await Promise.all(members.map(makeMember));
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO test_groups(id, created_at) VALUES ('room-ai-preview', 0)"),
    env.DB.prepare("UPDATE feature_gates SET mode=?, group_id=? WHERE feature='room_ai'").bind(mode, mode === "group" ? "room-ai-preview" : null),
    env.DB.prepare("DELETE FROM test_group_members WHERE group_id='room-ai-preview'"),
    ...ids.map(id => env.DB.prepare("INSERT INTO test_group_members(group_id, member_id, added_at) VALUES ('room-ai-preview', ?, 0)").bind(id)),
  ]);
  resetFeatureGateCache();
}
