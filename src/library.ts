import {conversationDeleteRoutes} from './conversation-delete';
import { recentConversationRoutes } from './recent-conversations';
import { favoriteRestoreRoutes, removeFavorite } from './favorite-restore';
import { readMaintenance } from './maintenance';
import { authFunnelMetrics } from './auth-funnel';
import {publicPosition,publicCandidates,publicCandidatePage} from './work-pagination';
import { readOwnCardView } from './card-owner-view';
import { ownedHistory, bindOwnedHistory } from "./owned-history";
import { moderationMetrics } from "./moderation";
import { bumpOp, opsMetrics } from "./ops-metrics";
import { emit } from "./analytics";
import { flushMetrics, recordLibraryMetric } from "./metrics-buffer";
import { bodyLimit } from "hono/body-limit";
import { Hono } from "hono";
import { getCard,cardsByIds,listCards, toCard, type CardRow } from "./cards";
import { listCardSocial } from "./card-quality";
import {currentCardAccess,currentCardsAccess,filterPublicRows,unlistedCardRow} from './work-read';
import { upstream } from "./upstream";
import { assertRegionCard, libraryAllowsNsfw, memberByHandle, memberHiddenTags, memberNsfw, requireMember } from "./members";
import { lockedDiscoveryKeys, tagNamesFor } from "../shared/tag-catalog";
import { HttpError, pickLocale, type Env, type Localized } from "./types";
import { DEFAULT_PROVIDER, responseProvider } from './providers';
import { NOT_REVIEWER_DELETED } from './reviewer-card-visibility';
import { isCurrentProviderAlias } from './provider-alias';


export const libraryRoutes = new Hono<{ Bindings: Env }>();
libraryRoutes.use('/v1/me/*', async (c, next) => {
  const match = /^\/v1\/me\/(favorites|following|feed|conversations)(?:\/[^/]+)?$/.exec(c.req.path);
  const recentAction = /^\/v1\/me\/conversations\/(hide|restore)$/.exec(c.req.path)?.[1];
  const favoriteRestore = c.req.path === '/v1/me/favorites/restore';
  if (!match || (!['GET', 'PUT', 'DELETE'].includes(c.req.method) && !(c.req.method === 'POST' && (recentAction || favoriteRestore)))) return next();
  c.header('Cache-Control', 'private, no-store');
  await next();
  const operation = c.req.method === 'POST' ? favoriteRestore ? 'favorites_restore' : `conversations_${recentAction}` : `${match[1]}_${c.req.method.toLowerCase()}`;
  const outcome = c.res.status === 207 ? 'error' : c.res.status < 400 ? 'success' : c.res.status < 500 ? 'denied' : 'error';
  await recordLibraryMetric(c.env.DB, operation, outcome, c.executionCtx);
});

libraryRoutes.get('/metrics', async c => {
  await flushMetrics(c.env.DB, { force: true, scrape: true });
  const rows = await c.env.DB.prepare('SELECT operation,outcome,value FROM library_metrics ORDER BY operation,outcome').all<{ operation: string; outcome: string; value: number }>();
  const maintenance = await readMaintenance(c.env.DB);
  const lines = rows.results.filter(r => /^(?:(favorites|following|feed|conversations)_(get|put|delete)|conversations_(hide|restore)|favorites_restore)$/.test(r.operation) && /^(success|denied|error)$/.test(r.outcome))
    .map(r => `hearthroom_library_requests_total{operation="${r.operation}",outcome="${r.outcome}"} ${r.value}`);
  const community = await c.env.DB.prepare('SELECT operation,outcome,value FROM community_metrics').all<{operation:string;outcome:string;value:number}>();
  const communityLines=community.results.filter(r=>/^(member|bridge|oauth|media|badge_read|badge_write|badge_admin|official_admin)$/.test(r.operation)&&/^(success|denied|error)$/.test(r.outcome)).map(r=>`hearthroom_community_requests_total{operation="${r.operation}",outcome="${r.outcome}"} ${r.value}`);
  lines.push('# HELP hearthroom_maintenance_enabled Whether site maintenance is enabled.','# TYPE hearthroom_maintenance_enabled gauge',`hearthroom_maintenance_enabled ${maintenance.enabled?1:0}`);
  lines.push('# HELP hearthroom_community_requests_total Community integration requests.','# TYPE hearthroom_community_requests_total counter',...communityLines);
  const updates = await c.env.DB.prepare('SELECT operation,outcome,value FROM update_metrics ORDER BY operation,outcome').all<{operation:string;outcome:string;value:number}>();
  lines.push('# HELP hearthroom_updates_operations_total Update announcement work: registering a build, building the daily digest, digest delivery acks, reporter notices, read-state writes.','# TYPE hearthroom_updates_operations_total counter',
    ...updates.results.filter(r=>/^(register|digest_build|delivery_ack|report_notify|state_write)$/.test(r.operation)&&/^(success|error)$/.test(r.outcome)).map(r=>`hearthroom_updates_operations_total{operation="${r.operation}",outcome="${r.outcome}"} ${r.value}`));
  const suki = await c.env.DB.prepare('SELECT operation,outcome,value FROM suki_metrics ORDER BY operation,outcome').all<{operation:string;outcome:string;value:number}>().catch(() => ({ results: [] as {operation:string;outcome:string;value:number}[] }));
  lines.push('# HELP hearthroom_suki_operations_total Desk pet Suki: visits, recall opt-in changes, recall notices written, cravings met.','# TYPE hearthroom_suki_operations_total counter',
    ...suki.results.filter(r=>/^(visit|recall_on|recall_off|recall|craving)$/.test(r.operation)&&/^(success|sent|card_error|met|error)$/.test(r.outcome)).map(r=>`hearthroom_suki_operations_total{operation="${r.operation}",outcome="${r.outcome}"} ${r.value}`));
  return c.text('# HELP hearthroom_library_requests_total Community library requests.\n# TYPE hearthroom_library_requests_total counter\n' + lines.join('\n') + '\n' + await moderationMetrics(c.env.DB) + await opsMetrics(c.env.DB,c.env.API_PROXY_METRIC_KEY) + await authFunnelMetrics(c.env.DB).catch(() => ''), 200, { 'Content-Type': 'text/plain; version=0.0.4', 'Cache-Control': 'no-store' });
});
libraryRoutes.route('/',conversationDeleteRoutes);
libraryRoutes.route('/',recentConversationRoutes);
libraryRoutes.route('/',favoriteRestoreRoutes);
const kinds = ["favorites", "following"] as const;
const offsetOf = (raw?: string) => Math.min(100000, Math.max(0, Math.floor(Number(raw) || 0)));

/** Current card rating and exact historical snapshot rating are independent fences. */
async function knownRegionAdultRole(db:D1Database,roleId:string):Promise<boolean>{
  return !!await db.prepare(`WITH target_work(work_id) AS (
    SELECT id FROM works WHERE source_provider='${DEFAULT_PROVIDER}' AND source_role_id=?
    UNION SELECT work_id FROM work_copies WHERE provider='${DEFAULT_PROVIDER}' AND role_id=?
    UNION SELECT work_id FROM hosting_versions WHERE provider='${DEFAULT_PROVIDER}' AND hosted_revision_id=?
    UNION SELECT v.work_id FROM hosting_replicas r JOIN hosting_versions v ON v.version_id=r.version_id WHERE r.provider='${DEFAULT_PROVIDER}' AND r.hosted_revision_id=?
  ) SELECT 1 FROM cards c WHERE c.provider='${DEFAULT_PROVIDER}' AND c.rating='R' AND (
    c.source_role_id=? OR c.approved_hosted_role_id=? OR EXISTS(SELECT 1 FROM works w WHERE w.source_provider=c.provider AND w.source_role_id=c.source_role_id AND w.id IN (SELECT work_id FROM target_work)))
    UNION SELECT 1 FROM hosting_versions WHERE provider='${DEFAULT_PROVIDER}' AND hosted_revision_id=? AND rating='R'
    UNION SELECT 1 FROM hosting_replicas r JOIN hosting_versions v ON v.version_id=r.version_id WHERE r.provider='${DEFAULT_PROVIDER}' AND r.hosted_revision_id=? AND v.rating='R' LIMIT 1`)
    .bind(roleId,roleId,roleId,roleId,roleId,roleId,roleId,roleId).first();
}

for (const kind of kinds) {
  const table = kind === "favorites" ? "member_favorites" : "member_follows";
  const column = kind === "favorites" ? "card_id" : "author_id";
  libraryRoutes.on(["GET", "PUT", "DELETE"], `/v1/me/${kind}/:target`, async c => {
    c.header("Cache-Control", "private, no-store");
    const member = await requireMember(c);
    const raw = c.req.param("target")!;
    const target = kind === "favorites" ? raw : await memberByHandle(c.env.DB, raw);
    if (!target) throw new HttpError(404, "not_found");
    if (c.req.method !== "DELETE" && kind === "favorites") {
      const card = await getCard(c.env.DB,target);
      const current=card?await currentCardAccess(c.env,card,'library'):null;
      const access = await memberNsfw(c.env.DB, member.id);
      // 看自己已經收藏的那一張照收藏區的規則；新收藏還是要現在開著成人內容才行（卡片頁本身也要）
      const allowed = c.req.method === "GET" ? libraryAllowsNsfw(access) : access.showNsfw && !!access.ageVerifiedAt;
      if (!card || !current?.reachable || ((current.access==='unlisted'||card.rating === 'R') && !allowed)) throw new HttpError(404, "not_found");
    }
    if (c.req.method === "PUT") {
      await c.env.DB.prepare(`INSERT OR IGNORE INTO ${table}(member_id,${column},created_at) VALUES(?,?,?)`).bind(member.id, target, Date.now()).run();
    } else if (c.req.method === "DELETE") {
      if(kind==='favorites') return c.json(await removeFavorite(c.env,member,target));
      await c.env.DB.prepare(`DELETE FROM ${table} WHERE member_id=? AND ${column}=?`).bind(member.id, target).run();
    }
    const row = await c.env.DB.prepare(`SELECT 1 FROM ${table} WHERE member_id=? AND ${column}=?`).bind(member.id, target).first();
    const count = kind === "favorites" ? await c.env.DB.prepare("SELECT COUNT(*) AS n FROM member_favorites WHERE card_id=?").bind(target).first<{ n: number }>() : null;
    return c.json({ active: !!row, ...(count ? { count: count.n } : {}) });
  });
}

for (const kind of ["favorites", "feed"] as const) {
  libraryRoutes.get(`/v1/me/${kind}`, async c => {
    c.header("Cache-Control", "private, no-store");
    const member = await requireMember(c);
    const access = await memberNsfw(c.env.DB, member.id);
    const hidden = await memberHiddenTags(c.env.DB, member.id);
    const offset = offsetOf(c.req.query("offset"));
    const limit = 24;
    if(kind==='favorites'){
      const favorites=await c.env.DB.prepare(`SELECT c.* FROM member_favorites f JOIN cards c ON c.id=f.card_id
       WHERE f.member_id=? AND (?=0 OR c.rating IS NOT 'R') AND ${NOT_REVIEWER_DELETED('c.id')}
       ORDER BY f.created_at DESC,f.card_id DESC LIMIT 25 OFFSET ?`).bind(member.id,access.countryRegion==='CN'?1:0,offset).all<CardRow>();
      const displayRows=await cardsByIds(c.env.DB,favorites.results.slice(0,limit).map(r=>String(r.id)));
      const displayMap=new Map(displayRows.map(r=>[String(r.id),r]));
      const rows=favorites.results.slice(0,limit).map(r=>displayMap.get(String(r.id))!).filter(Boolean),policies=await currentCardsAccess(c.env,rows,'library');
      const allowAdult=libraryAllowsNsfw(access),hiddenNames=new Set(hidden.flatMap(k=>tagNamesFor(k)??[]));
      const entries:({unavailable:true;bookmarkId:string}|{row:CardRow;visible:CardRow})[]=[];
      for(const row of rows){
        const current=policies.get(String(row.id))!;
        if(!current.reachable){
          if(current.managed)entries.push({unavailable:true,bookmarkId:String(row.id)});
          continue;
        }
        if((row.rating==='R'||current.access==='unlisted')&&!allowAdult)continue;
        const visible=current.access==='unlisted'?await unlistedCardRow(c.env,row):row;
        if((JSON.parse(visible.tags) as string[]).some(tag=>hiddenNames.has(tag)))continue;
        entries.push({row,visible});
      }
      // 預覽要的評分與留言數只給照常上榜的那幾張（連結版沒有過審的數字）
      const social=await listCardSocial(c.env,entries.flatMap(e=>'row' in e&&e.visible===e.row?[e.row]:[]),{ctx:c.executionCtx});
      const lang=c.req.query('lang')||'zh-Hant';
      const items=entries.map(e=>'row' in e?toCard(e.visible,lang,true,e.visible===e.row?social?.[String(e.row.id)]:undefined):e);
      return c.json({items,hasNext:favorites.results.length>limit,total:null,offset,limit});
    }
    const allowNsfw=access.showNsfw&&!!access.ageVerifiedAt;
    const unlockedTags=allowNsfw ? access.unlockedTags : [];
    const lockedTags=lockedDiscoveryKeys(unlockedTags);
    const position=await publicPosition(c.env,c.req.url,offset,allowNsfw,[member.id,...unlockedTags].join(","));
    const source={followedBy:member.id,sort:'feed' as const,limit,offset,allowNsfw,lockedTags,excludeTags:hidden.flatMap(k=>tagNamesFor(k)??[])};
    const candidates=await publicCandidates(c.env,source,position.raw);
    const result=await publicCandidatePage(c.env,candidates,position,{limit,offset,lang:c.req.query('lang')||'zh-Hant',allowNsfw,surface:'library',ctx:c.executionCtx},source);
    const events=await feedEvents(c.env.DB,result.items.map(card=>card.id),allowNsfw);
    return c.json({...result,items:result.items.map(card=>({...card,feedEvent:events.get(card.id)}))});
  });
}

type FeedEvent = { kind: 'new' | 'update'; at: number; note?: string };
/**
 * 關注動態每張卡的事件，口徑跟排序（cards.ts FEED_EVENT_AT）一致：上榜算「新卡」，
 * 之後作者選擇通知的更新算「更新」，只取最近一次。更新日誌跟版本歷史一樣照那一版的分級擋。
 */
async function feedEvents(db: D1Database, ids: string[], allowAdult: boolean): Promise<Map<string, FeedEvent>> {
  if (!ids.length) return new Map();
  const rows = await db.prepare(`SELECT CAST(c.id AS TEXT) AS id, c.registered_at AS registeredAt, e.published_at AS updatedAt, v.update_note AS note, v.rating AS rating
    FROM cards c
    LEFT JOIN works w ON w.source_provider=c.provider AND w.source_role_id=c.source_role_id
    LEFT JOIN card_update_events e ON e.work_id=w.id AND e.state='published'
      AND e.published_at=(SELECT MAX(x.published_at) FROM card_update_events x WHERE x.work_id=w.id AND x.state='published')
    LEFT JOIN hosting_versions v ON v.version_id=e.version_id
    WHERE c.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))
    .all<{ id: string; registeredAt: number; updatedAt: number | null; note: string | null; rating: string | null }>();
  const events = new Map<string, FeedEvent>();
  for (const row of rows.results) {
    if (events.has(row.id)) continue;
    const update = row.updatedAt !== null && row.updatedAt > row.registeredAt;
    events.set(row.id, update
      ? { kind: 'update', at: row.updatedAt!, note: row.rating === 'R' && !allowAdult ? '' : row.note ?? '' }
      : { kind: 'new', at: row.registeredAt });
  }
  return events;
}

libraryRoutes.get("/v1/me/following", async c => {
  c.header("Cache-Control", "private, no-store");
  const member = await requireMember(c);
  const offset = offsetOf(c.req.query("offset"));
  const result = await c.env.DB.prepare(`SELECT m.handle, COALESCE(m.display_name,m.handle) AS name, m.avatar_url AS avatar, m.bio
    FROM member_follows f JOIN members m ON m.id=f.author_id WHERE f.member_id=? ORDER BY f.created_at DESC,m.handle LIMIT 25 OFFSET ?`).bind(member.id, offset).all();
  return c.json({ items: result.results.slice(0,24), hasNext: result.results.length > 24, offset, limit: 24 });
});

// The caller records a session only after the player opens it successfully. These
// are private pointers owned by the community member, never imported chat bodies.
libraryRoutes.put('/v1/me/conversations', bodyLimit({ maxSize: 2048 }), async c => {
  const member = await requireMember(c);
  const body = await c.req.json().catch(() => null) as { roleId?: unknown; conversationId?: unknown } | null;
  const valid = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  if (!valid(body?.roleId) || !valid(body?.conversationId)) throw new HttpError(400, 'invalid_arguments');
  const now = Date.now();
  // 一次往返：原本的 upsert，加上活動歸因的首玩時間與當天活躍日。沒有歸因的人兩條都不寫列
  // （UPDATE 比不到列；INSERT 的 EXISTS 為假）。日序 = UTC 日序，見 campaign_active_days。
  const db = c.env.DB;
  // 測試帳號仍保存私人續玩指標，但不產生首玩分析或活動成效；資料庫護欄保持啟用。
  const publicActivity = member.accountClass === 'test' ? 0 : 1;
  const results = await db.batch([
    db.prepare("INSERT OR IGNORE INTO analytics_milestones(member_id,event,created_at) SELECT ?, 'first_chat', ? WHERE ?=1 AND NOT EXISTS (SELECT 1 FROM member_conversations WHERE member_id=?)")
      .bind(member.id, now, publicActivity, member.id),
    db.prepare(`INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(member_id,provider,role_id) DO UPDATE SET conversation_id=excluded.conversation_id,updated_at=excluded.updated_at`)
      .bind(member.id, member.provider, body.roleId, body.conversationId, now, now),
    db.prepare('DELETE FROM member_conversation_hides WHERE member_id=? AND provider=? AND role_id=?')
      .bind(member.id, member.provider, body.roleId),
    db.prepare("UPDATE campaign_attributions SET first_play_at = ? WHERE member_id = ? AND first_play_at IS NULL AND ?=1").bind(now, member.id, publicActivity),
    db.prepare("INSERT OR IGNORE INTO campaign_active_days (member_id, day) SELECT ?, ? WHERE ?=1 AND EXISTS (SELECT 1 FROM campaign_attributions WHERE member_id = ?)")
      .bind(member.id, Math.floor(now / 86_400_000), publicActivity, member.id),
    // 推廣貼文歸因的首聊：主鍵更新，沒有歸因或已記過就比不到列；記到了才回代號給 AE
    db.prepare("UPDATE promo_attributions SET first_play_at = ? WHERE member_id = ? AND first_play_at IS NULL AND ?=1 RETURNING campaign").bind(now, member.id, publicActivity),
  ]);
  const promo = (results[5].results as { campaign?: string }[] | undefined)?.[0]?.campaign;
  if (promo) {
    await bumpOp(db, 'promo_attribution', 'first_play', 'recorded');
    emit(c.env, c.executionCtx, { event: 'promo_first_play', subject: promo, outcome: 'ok', client: 'server' });
  }
  return c.json({ saved: true, first: results[0].meta.changes === 1 });
});

// Seek both locators independently and keep every distinct matched card.
const conversationCardJoin = `LEFT JOIN cards c ON c.id IN (
      SELECT source_match.id FROM cards source_match
      WHERE source_match.provider=COALESCE(w.source_provider,r.provider) AND source_match.source_role_id=COALESCE(w.source_role_id,r.role_id)
      UNION
      SELECT hosted_match.id FROM cards hosted_match
      WHERE hosted_match.provider=COALESCE(w.source_provider,r.provider) AND hosted_match.approved_hosted_role_id=r.role_id
    )`;

libraryRoutes.get('/v1/me/conversations', async c => {
  const member = await requireMember(c);
  const access = await memberNsfw(c.env.DB, member.id);
  const page = Math.min(4000, Math.max(1, Math.floor(Number(c.req.query('pageNum')) || 1)));
  // 紀錄一個版本一列；作者更新後玩家玩到新版，同一張卡就有好幾列。續玩一律開目前的版本，
  // 所以每張卡只列最近的那一列。對不到卡號的紀錄各自成一列。
  // A prefix is sufficient only when it contains a complete page plus the
  // lookahead after filtering, deduplication and hides. Grow the prefix
  // geometrically if needed. Never merge rows from different snapshots.
  const offset=(page-1)*24;
  const recent = (limit:number) => c.env.DB.prepare(`WITH pointers AS MATERIALIZED (
    SELECT * FROM member_conversations WHERE member_id=?1 AND provider='${DEFAULT_PROVIDER}'
    ORDER BY updated_at DESC,role_id LIMIT ?4
  ) SELECT page.*, n.examined FROM (SELECT count(*) AS examined FROM pointers) n
  LEFT JOIN (SELECT * FROM (SELECT c.*, cn.num AS cardNumber, r.provider AS conversationProvider, r.role_id AS conversationRoleId,
    r.conversation_id AS conversationId, r.created_at AS createdAt, r.updated_at AS updatedAt,
    COALESCE(w.source_role_id,c.source_role_id,r.role_id) AS hostRoleId, ms.public_blocked AS moderationBlocked,
    ROW_NUMBER() OVER (PARTITION BY COALESCE('n'||cn.num,'r'||r.role_id) ORDER BY r.updated_at DESC,r.role_id) AS cardRank FROM pointers r
    LEFT JOIN work_copies cp ON cp.provider=r.provider AND cp.role_id=r.role_id
    LEFT JOIN hosting_replicas hr ON hr.provider=r.provider AND hr.hosted_revision_id=r.role_id
    LEFT JOIN hosting_versions hv ON hv.version_id=hr.version_id
    LEFT JOIN works w ON w.id=COALESCE(hv.work_id,cp.work_id)
    ${conversationCardJoin}
    LEFT JOIN card_numbers cn ON cn.provider=COALESCE(w.source_provider,r.provider)
      AND cn.source_role_id=COALESCE(w.source_role_id,c.source_role_id,r.role_id)
    LEFT JOIN moderation_state ms ON ms.provider=COALESCE(w.source_provider,r.provider)
      AND ms.source_role_id=COALESCE(w.source_role_id,c.source_role_id,r.role_id)
    WHERE (?2=0 OR (c.rating IS NOT 'R' AND hv.rating IS NOT 'R'
      AND NOT EXISTS(SELECT 1 FROM hosting_versions rv WHERE rv.provider=r.provider AND rv.hosted_revision_id=r.role_id AND rv.rating='R')))) AS recent WHERE cardRank=1
      AND NOT EXISTS(SELECT 1 FROM member_conversation_hides h WHERE h.member_id=?1 AND h.provider=recent.conversationProvider
        AND h.role_id=recent.conversationRoleId AND h.conversation_id=recent.conversationId AND h.pointer_updated_at=recent.updatedAt)
      ORDER BY updatedAt DESC,conversationRoleId LIMIT 25 OFFSET ?3) page ON true
    ORDER BY page.updatedAt DESC,page.conversationRoleId`)
    .bind(member.id, access.countryRegion==='CN'?1:0, offset,limit).all<CardRow & { examined:number; cardRank:number|null; cardNumber: number | null; conversationProvider: string; conversationRoleId: string; conversationId: string; createdAt: number; updatedAt: number; hostRoleId: string; moderationBlocked: number | null }>();
  let limit=offset+32;
  let rows=await recent(limit);
  while(rows.results.length<25 && rows.results[0]?.examined===limit){
    limit=limit>=4096 ? -1 : limit*4;
    rows=await recent(limit);
  }
  // The count survives an empty page as one null-extended row.
  if(rows.results[0]?.cardRank==null)rows.results=[];
  const lang = c.req.query('lang') || 'zh-Hant';
  const conversations=await Promise.all(rows.results.slice(0,24).map(async row => {
    const token = c.req.header('Authorization')?.match(/^Bearer\s+(\S+)$/)?.[1] || '';
    const raw = await ownedHistory.read(c.env, token, row.conversationId);
    const capability = await bindOwnedHistory(c.env,row.conversationRoleId,row.conversationId,raw);
    if(access.countryRegion==='CN'&&capability&&await knownRegionAdultRole(c.env.DB,capability.roleId))return null;
    const binding = capability!==null;
    const canGenerate = binding && capability?.canGenerate === true;
    const reason = canGenerate ? undefined : binding && ['author_private','restricted','unavailable'].includes(capability?.reason || '') ? capability!.reason : 'unavailable';
    const historyVisible = !row.public_blocked && !row.moderationBlocked && (row.rating !== 'R' || libraryAllowsNsfw(access));
    const visible = canGenerate && historyVisible;
    const card = row.id && row.status === 'approved' && visible ? toCard(row, lang) : null;
    // 不在榜上的卡（只靠分享連結玩、還在審、沒登記）這裡只有卡號，名字跟卡片頁一樣去託管平台拿
    const hosted = !card && visible ? await hostedTitle(c.env, row.hostRoleId) : null;
    // 首頁面板是發現面，要照開關藏成人卡；清單本身照上面的收藏區規則，所以把等級一起給前端
    const rebuild = binding && capability?.memoryRebuildStatus ? {
      memoryRebuildStatus: capability.memoryRebuildStatus,
      ...(capability.importJobId ? { importJobId: capability.importJobId } : {}),
      ...(typeof capability.memoryCompletedSegments === 'number' ? { memoryCompletedSegments: capability.memoryCompletedSegments } : {}),
      ...(typeof capability.memoryTotalSegments === 'number' ? { memoryTotalSegments: capability.memoryTotalSegments } : {}),
      ...(typeof capability.memoryEstimatedSeconds === 'number' ? { memoryEstimatedSeconds: capability.memoryEstimatedSeconds } : {}),
      ...(typeof capability.memoryActualCredits === 'number' ? { memoryActualCredits: capability.memoryActualCredits } : {}),
      ...(typeof capability.memoryEstimatedCredits === 'number' ? { memoryEstimatedCredits: capability.memoryEstimatedCredits } : {}),
      ...(typeof capability.memoryHeldCredits === 'number' ? { memoryHeldCredits: capability.memoryHeldCredits } : {}),
      ...(capability.memoryErrorCode ? { memoryErrorCode: capability.memoryErrorCode } : {}),
      ...(typeof capability.memoryCompletedMessages === 'number' ? { memoryCompletedMessages: capability.memoryCompletedMessages } : {}),
      ...(typeof capability.memoryTotalMessages === 'number' ? { memoryTotalMessages: capability.memoryTotalMessages } : {}),
      ...(capability.memoryStage ? { memoryStage: capability.memoryStage } : {}),
      ...(capability.memoryDelayed === true ? { memoryDelayed: true } : {}),
      ...(capability.memoryStalled === true ? { memoryStalled: true } : {}),
      ...(capability.memoryWaitReason ? { memoryWaitReason: capability.memoryWaitReason } : {}),
      ...(typeof capability.memoryQueueAhead === 'number' ? { memoryQueueAhead: capability.memoryQueueAhead } : {}),
    } : {};
    return { provider: row.conversationProvider, cardNumber: row.cardNumber, conversationRoleId: capability?.roleId??row.conversationRoleId, conversationId: row.conversationId, adult: row.rating === 'R',
      canGenerate, reason, conversationTitle: binding ? capability?.title || null : null,
      roleName: card?.name || (hosted ? pickLocale(hosted.names, lang) : historyVisible && (visible || (binding && reason === 'author_private')) ? capability?.roleName || '' : ''), roleAvatar: card?.avatarUrl || hosted?.avatarUrl || '',
      lastChatTime: new Date(Number(row.updatedAt)).toISOString(), createTime: new Date(Number(row.createdAt)).toISOString(),
      ...rebuild };
  }));
  return c.json({conversations:conversations.filter(row=>row!==null),hasNextPage:rows.results.length>24});
});

/**
 * 不在榜上的卡的名字與封面，從託管平台讀。每張卡快取十分鐘：清單每次開都要列，
 * 不必每次都問上游；作者改名晚幾分鐘出現沒關係。讀不到（刪了、上游掛了）就留空，
 * 前端顯示「未命名對話」，整張清單不跟著失敗。
 */
async function hostedTitle(env: Env, roleId: string): Promise<{ names: Localized; avatarUrl: string } | null> {
  const key = new Request(`https://library-title.internal/${DEFAULT_PROVIDER}/${encodeURIComponent(roleId)}`);
  try {
    const cache = await caches.open('library-titles');
    const hit = await cache.match(key);
    if (hit) return await hit.json();
    const role = await upstream.fetchRole(env, roleId, DEFAULT_PROVIDER);
    const title = { names: role.names, avatarUrl: role.backgroundUrl || role.avatarUrl || '' };
    await cache.put(key, new Response(JSON.stringify(title), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } }));
    return title;
  } catch {
    return null;
  }
}

/** Resume the member's recorded host revision after public URLs switch to card numbers. */
libraryRoutes.get('/v1/me/conversations/:conversationId', async c => {
  const member = await requireMember(c);
  const requestedProvider = c.req.query('provider');
  if (!isCurrentProviderAlias(requestedProvider)) throw new HttpError(400, 'invalid_provider');
  const provider = DEFAULT_PROVIDER;
  const conversationId = c.req.param('conversationId');
  // Cap the rows before preserving the old production traversal order for collisions.
  const lookup = (pointerId: string, byRole = false) => c.env.DB.prepare(`WITH resume_rows AS MATERIALIZED (
      SELECT r.provider,r.role_id AS roleId,cn.num AS cardNumber,c.rating,
        -- Reuse only this exact edition's rating after the active grant retires.
        COALESCE(c.approved_hosted_role_id,CASE WHEN p.requires_review=1 AND c.status='unshared'
          AND hv.version_id=c.approved_version_id AND hv.hosted_revision_id=r.role_id AND hv.state='approved'
          AND hv.work_id=p.work_id AND hv.card_id=c.id AND hv.provider=c.provider AND hv.source_role_id=c.source_role_id
          THEN hv.hosted_revision_id END) AS approvedRoleId,
        CASE WHEN p.access='private' AND p.restriction<>'suspended' AND p.sync_state='complete'
          AND p.moderation_revision=p.confirmed_moderation_revision
          AND coalesce(c.public_blocked,1)=0 AND coalesce(ms.public_blocked,0)=0 THEN 1 ELSE 0 END AS canResumeExact,
        c.zone AS cardZone,c.registered_at AS cardRegisteredAt,c.id AS cardId,c.public_blocked AS blocked,
        c.source_role_id AS sourceRoleId,
        CASE WHEN c.id=cn.num AND (cp.work_id IS NULL OR cp.work_id=p.work_id)
          AND (hv.work_id IS NULL OR hv.work_id=p.work_id)
          AND (r.role_id IN (c.source_role_id,c.approved_hosted_role_id) OR w.id=p.work_id)
          THEN 1 ELSE 0 END AS bound
      FROM member_conversations r
      LEFT JOIN work_copies cp ON cp.provider=r.provider AND cp.role_id=r.role_id
      LEFT JOIN hosting_replicas hr ON hr.provider=r.provider AND hr.hosted_revision_id=r.role_id
      LEFT JOIN hosting_versions hv ON hv.version_id=hr.version_id
      LEFT JOIN works w ON w.id=COALESCE(hv.work_id,cp.work_id)
      ${conversationCardJoin}
      LEFT JOIN card_numbers cn ON cn.provider=COALESCE(w.source_provider,r.provider) AND cn.source_role_id=COALESCE(w.source_role_id,c.source_role_id,r.role_id)
      LEFT JOIN managed_work_access p ON p.provider=COALESCE(w.source_provider,r.provider) AND p.source_role_id=COALESCE(w.source_role_id,c.source_role_id,r.role_id)
      LEFT JOIN moderation_state ms ON ms.provider=COALESCE(w.source_provider,r.provider) AND ms.source_role_id=COALESCE(w.source_role_id,c.source_role_id,r.role_id)
      WHERE r.member_id=? AND r.provider=? AND ${byRole ? 'r.role_id' : 'r.conversation_id'}=?
      LIMIT 201
    )
    SELECT provider,roleId,cardNumber,rating,approvedRoleId,canResumeExact,blocked,sourceRoleId,bound FROM resume_rows
    ORDER BY roleId,cardZone,cardRegisteredAt DESC,cardId`)
    .bind(member.id,provider,pointerId).all<{provider:string;roleId:string;cardNumber:number|null;rating:string|null;approvedRoleId:string|null;canResumeExact:number;blocked:number|null;sourceRoleId:string|null;bound:number}>();
  let rows = await lookup(conversationId);
  const resumeFromRole = c.req.query('resumeFromRole');
  // An empty save may not have a recent entry. The original member pointer
  // supplies the community work binding, never proof of owning the new save.
  const usesPriorPointer = !rows.results.length && resumeFromRole !== undefined
    && /^[A-Za-z0-9_-]{1,128}$/.test(resumeFromRole);
  if (usesPriorPointer) rows = await lookup(resumeFromRole, true);
  if (!rows.results.length) throw new HttpError(404, 'not_found');
  if(rows.results.length>200)throw new HttpError(503,'conversation_read_budget_exceeded');
  const access=await memberNsfw(c.env.DB,member.id);
  if(access.countryRegion==='CN'){
    for(const row of rows.results)if(row.rating==='R'||await knownRegionAdultRole(c.env.DB,row.roleId))await assertRegionCard(c,{rating:'R'});
  }
  const token=c.req.header('Authorization')?.match(/^Bearer\s+(\S+)$/)?.[1]||'';
  const capability=await ownedHistory.read(c.env,token,conversationId);
  if (usesPriorPointer && !capability) throw new HttpError(404,'not_found');
  if(!capability&&rows.results.length>1)throw new HttpError(503,'conversation_binding_unavailable');
  if(capability){
    const bindings=await Promise.all(rows.results.map(row=>bindOwnedHistory(c.env,row.roleId,conversationId,capability)));
    if(bindings.some(binding=>!binding))throw new HttpError(404,'conversation_card_mismatch');
  }
  const row=rows.results.find(row=>row.roleId===capability?.roleId)??rows.results[0];
  const roleId=capability?.roleId??row.roleId;
  if(access.countryRegion==='CN'&&await knownRegionAdultRole(c.env.DB,roleId))await assertRegionCard(c,{rating:'R'});
  // This is a local fence, never proof of play. The client must additionally
  // verify actual Provider ownership and canGenerate for this exact revision.
  const needsAdult=row.rating==='R'||roleId!==row.approvedRoleId;
  const adultAllowed=!needsAdult||libraryAllowsNsfw(access);
  // The author's saved source is playable but is never a replacement for a
  // suspended conversation. Require unambiguous lineage and live owner proof.
  const exactOnly=rows.results.some(r=>r.blocked===1);
  let canResumeExact=row.canResumeExact===1 && adultAllowed && (!usesPriorPointer || capability?.canGenerate===true);
  if(exactOnly){
    canResumeExact=false;
    // bindOwnedHistory has already checked any Provider migration. Old and
    // canonical pointers may coexist, but every row must identify this work.
    const bound=rows.results.every(r=>r.bound===1 && r.blocked===1 && r.cardNumber===row.cardNumber && r.sourceRoleId===row.sourceRoleId);
    if(bound && capability?.canGenerate && row.cardNumber){
      const card=await getCard(c.env.DB,String(row.cardNumber),provider);
      if(card?.public_blocked && card.source_role_id===row.sourceRoleId && card.author_num_id===member.externalId){
        // Apply the author's playtest gate to the saved source. Other historical
        // revisions still require the existing conservative library check.
        const allowed=libraryAllowsNsfw(access) || (card.rating!=='R' && (roleId===card.source_role_id || roleId===card.approved_hosted_role_id));
        canResumeExact=allowed && !!await readOwnCardView(c.env,card.source_role_id,card,'en',token,provider);
      }
    }
  }
  return c.json({
    provider: responseProvider(row.provider, requestedProvider),
    roleId,
    pointerRoleId: row.roleId,
    cardNumber: row.cardNumber,
    canResumeExact,
    ...(exactOnly?{exactOnly:true}:{}),
  }, 200, {'Cache-Control':'private, no-store'});
});
