import type { Engine } from "./game-contract";
import { NOT_REVIEWER_DELETED } from "./reviewer-card-visibility";
import { rankOutageCandidateBounds, rankOutageExpiry, type RankOutageExposure } from './rank-outage-exposure';
import { effectiveCover, type CoverFlags } from "./cover-sensitive";
import { DEFAULT_PROVIDER, type ProviderId } from "./providers";
import type { UpstreamRole, Zone } from "./upstream";
import { buildSearchBody, buildSearchName, buildSearchText } from "./upstream";
import { boundedSearchPattern, expandTerm, hanziGlob, searchForm, searchTerms } from "./search-text";
import { fandomLabel } from "./wikidata";
import { allowsCoverControls, DISCOVERY_LOCK_BITS, LOCKABLE_TAGS, TAG_CATALOG } from "../shared/tag-catalog";
import { RATINGS, type Rating } from "../shared/content-rating";
import { HttpError, type Env, type Localized, pickLocale } from "./types";
import {managedWork,type ManagedWork} from './work-policy';
import {fenceManagedWork} from './work-fence';
import { EXCLUDED_AUTHOR_CTES } from './test-accounts';
import {COVER_HONORS} from './rank-honors';
import {NOV_20_COMPENSATION_DEPLOYED_AT,NOV_20_DAILY_COHORT_START,NOV_20_OUTAGE_BOARD_SINCE,NOV_20_OUTAGE_START,RANK_DURATION} from './rank-settlement';
import { FRESH_PLAY_SNAPSHOT, QUALITY_COLUMNS, cardQualitySignal, qualityProjection, type CardSocial, type QualityRow } from './card-quality';
import type {RankHonor,RankWindow} from '../shared/rank-honors';

export interface CardRow extends CoverFlags, QualityRow {
  honors?:string;
  update_kind?: 'minor'|'major';
  update_note?: string;
  favorite_count?: number;
  comment_revision?: string;
  score_revision?: string;
  updated_at?: number;
  approved_version_id: string | null;
  is_game: number;
  game_engine: Engine | null;
  approved_hosted_role_id: string | null;
  id: string;
  source_role_id: string;
  zone: string;
  author_num_id: number;
  author_name: string;
  author_avatar: string;
  names: string;
  summaries: string;
  background_url: string | null;
  /** 作者畫的分享圖（0054 起）：連結預覽的 og:image 先用它。NULL＝沒有，改用橫式背景或直式背景。 */
  share_image_url?: string | null;
  /** 橫式背景（0054 起）：連結預覽沒有分享圖時先用它。NULL＝沒有。 */
  landscape_url?: string | null;
  slug: string | null;
  tags: string;
  talk_num: number;
  follow_num: number;
  talk_num_prev: number;
  hot_score: number;
  /** 熱度（0074 起）：Harbor 算好的作品熱度（2026-12-01 起是 v2），每小時批次同步，這裡不再換算。 */
  heat: number;
  registered_at: number;
  board_hidden: number;
  public_blocked: number;
  provider_public_blocked?: number;
  last_synced_at: number;
  /** 供應商代號（0004 起）。目前只接受 harbor。 */
  provider: string;
  /** 審核狀態（0004 起）：pending / approved / rejected / needs_review / unshared。榜單只算 approved。 */
  status: string;
  /** 過審時綁上的內容雜湊；空字串＝過審前登記的舊卡，同步時第一次看到就綁上。 */
  reviewed_hash: string;
  /** HearthRoom 精選卡（0010 起）：社群代表標記的時間；NULL＝不是精選。 */
  featured_at: number | null;
  /** 作者的本站公開 ID（members.handle，0005 起），從身分表接上來的；作者還沒成為成員時是 null。 */
  author_handle?: string | null;
  author_official?: number | null;
  /** 作者的打賞連結（members.tip_links 原文）；只有單卡頁輸出，見 cardTips */
  author_tip_links?: string | null;
  community_name?: string | null;
  community_avatar?: string | null;
  /** 分級（0056 起）：G／P／PG12／PG15／R；NULL＝評級缺失（這之前上架的一般卡，不是成人卡）。限制級＝成人內容，預設不展示。 */
  rating: string | null;
  /** 情節名稱（JSON 陣列），照級別由高到低 */
  rating_descriptors?: string | null;
  /** 永久卡號，從 100001 起跳。私有卡也會分配，發布或撤銷不換號；0037 起同時是 cards 主鍵。 */
  num?: number | null;
  /** 原作（0045 起）：作者宣告、審核人可改的作品名；fandom_key 是篩選與分組用的鍵（對到 Wikidata 的是 wd:Q…，自由文字是正規形）。 */
  fandom?: string;
  fandom_key?: string;
  /** 對到的 Wikidata 編號與它各語言的名字（0046 起，JOIN fandom_entities 帶出來） */
  fandom_qid?: string | null;
  fandom_labels?: string | null;
}

/**
 * 卡片列表與單卡都把作者的本站公開 ID 接上來：對外的作者連結用它，不用上游的數字 ID。
 * LEFT JOIN——作者還沒有成員列（只在很早期登記過、還沒再登入）時 handle 是 null，前端把名字畫成純文字。
 */
const AUTHOR_IDENTITY_JOIN = `LEFT JOIN member_identities ai ON ai.provider = c.provider AND ai.external_id = CAST(c.author_num_id AS TEXT)
  LEFT JOIN member_connections ac ON ac.provider=c.provider AND ac.external_id=CAST(c.author_num_id AS TEXT)
  LEFT JOIN members am ON am.id = COALESCE(ac.owner_member_id,ai.member_id)`;
const AUTHOR_JOIN = `${AUTHOR_IDENTITY_JOIN}
  LEFT JOIN card_numbers cn ON cn.provider = c.provider AND cn.source_role_id = c.source_role_id
  LEFT JOIN fandom_entities fe ON fe.qid = c.fandom_qid`;
/**
 * 最近更新的時間（「更新」那個榜的排序鍵，也是卡片上的「幾天前更新」）：目前上線那一版審核通過的時刻——作者改了卡、新版過審，玩家才看得到新內容。
 * 沒有審核紀錄（早期直接上線的版本）退回那一版建立的時間；沒有版本退回上榜時間。兩次查找都走主鍵。
 */
export const UPDATED_AT = `COALESCE((SELECT COALESCE(v.published_at, r.decided_at, v.created_at) FROM hosting_versions v LEFT JOIN review_submissions r ON r.id = v.submission_id WHERE v.version_id = c.approved_version_id), c.registered_at)`;

/**
 * 關注動態的事件時間：上榜時間，或作者選擇「更新並通知」的那一版公開的時刻，取較晚的。
 * 靜默更新不寫 card_update_events，所以不會把卡推上來——作者說不通知，動態就不列。
 */
const LATEST_ANNOUNCED_UPDATE = `(SELECT MAX(e.published_at) FROM works w JOIN card_update_events e ON e.work_id=w.id AND e.state='published' WHERE w.source_provider=c.provider AND w.source_role_id=c.source_role_id)`;
const FEED_EVENT_AT = `MAX(c.registered_at, COALESCE(${LATEST_ANNOUNCED_UPDATE}, 0))`;

const cardMetadata = (updateKind: string, updateNote: string, updatedAt: string, alternateKey: string) => [
  `cn.cover_author_sensitive, cn.cover_review_sensitive, ${updateKind} AS update_kind, ${updateNote} AS update_note,`,
  `cn.cover_alternate_enabled, cn.cover_alternate_key, CASE WHEN cn.cover_alternate_enabled=1 THEN ${alternateKey} END AS approved_alternate_key,`,
  `CAST(c.id AS TEXT) AS id, ${updatedAt} AS updated_at, fe.labels AS fandom_labels, am.handle AS author_handle,`,
  "am.is_official AS author_official, am.tip_links AS author_tip_links, am.display_name AS community_name,",
  "CASE WHEN am.display_name IS NOT NULL THEN am.avatar_url END AS community_avatar, cn.num AS num,",
  "(SELECT COUNT(*) FROM member_favorites mf WHERE mf.card_id=c.id) AS favorite_count",
].join(" ");
// Keep scalar reads for top-N queries: SQLite can defer them until after sorting.
const CARD_METADATA = cardMetadata(
  "(SELECT update_kind FROM hosting_versions WHERE version_id=c.approved_version_id)",
  "(SELECT update_note FROM hosting_versions WHERE version_id=c.approved_version_id)",
  UPDATED_AT,
  "(SELECT cover_alternate_key FROM hosting_versions WHERE version_id=c.approved_version_id AND state='approved')",
);
const SCOPED_CARD_METADATA = cardMetadata(
  "cv.update_kind", "cv.update_note", "COALESCE(cv.published_at, cr.decided_at, cv.created_at, c.registered_at)",
  "CASE WHEN cv.state='approved' THEN cv.cover_alternate_key END",
);
const QUALITY_JOINS = `LEFT JOIN card_quality_lengths ql ON ql.version_id=c.approved_version_id
  LEFT JOIN card_quality_play qp ON qp.card_id=c.id AND ${FRESH_PLAY_SNAPSHOT}`;
const SCOPED_PRESENTATION_JOINS = `LEFT JOIN hosting_versions cv ON cv.version_id=c.approved_version_id
  LEFT JOIN review_submissions cr ON cr.id=cv.submission_id
  ${QUALITY_JOINS}`;
const CARD_COLUMNS = `${COVER_HONORS} AS honors, c.*, ${CARD_METADATA}, ${QUALITY_COLUMNS}`;
const SCOPED_CARD_COLUMNS = `${COVER_HONORS} AS honors, c.*, ${SCOPED_CARD_METADATA}, ${QUALITY_COLUMNS}`;
// Capture card content and the visibility binding together, without presentation joins.
const LIST_CARD_COLUMNS = "CAST(c.id AS TEXT) AS id, " + [
  'provider','source_role_id','approved_version_id','approved_hosted_role_id','zone',
  'author_num_id','author_name','author_avatar','names','summaries','background_url',
  'share_image_url','landscape_url','slug','tags','talk_num','follow_num','talk_num_prev',
  'hot_score','heat','is_game','registered_at','board_hidden','public_blocked','provider_public_blocked','last_synced_at',
  'status','reviewed_hash','featured_at','rating','rating_descriptors','fandom','fandom_key','fandom_qid',
].map(column => `c.${column}`).join(', ');

const GAME_TAGS_MATCH = `NOT EXISTS (SELECT 1 FROM json_each(?) requested WHERE NOT EXISTS (
  SELECT 1 FROM card_game_tag_filters f WHERE f.card_id=c.id AND f.adult_view=? AND f.tag_id=requested.value
  AND f.version_id=c.approved_version_id))`;

export async function listCardRowsByIds(db:D1Database,ids:string[],source?:ListOptions):Promise<CardRow[]>{
 if(!ids.length)return [];
 const window=source?.since!==undefined&&(source.dailyRankExtension||source.rankOutageExposure?.length)
  ? boardWindowCondition(source.since,source.boardWindow,source.dailyRankExtension,source.nov19OutageExposure,source.nov20OutageReexposure,source.nov20PartialReexposureElapsed,source.rankOutageExposure) : null;
 const gameTags = source?.gameTags?.length ? source.gameTags : null;
 const lockFilter = discoveryLockClause("c", source?.lockedTags);
 const from = source?.gameOnly ? "json_each(?) wanted CROSS JOIN cards c ON c.id=wanted.value WHERE c.is_game=1"
   : "cards c WHERE c.id IN(SELECT value FROM json_each(?))";
 return (await db.prepare(`SELECT ${LIST_CARD_COLUMNS} FROM ${from}${window?` AND ${window.sql}`:''}${gameTags?` AND ${GAME_TAGS_MATCH}`:""}${lockFilter ? ` AND ${lockFilter}` : ""}`)
  .bind(JSON.stringify(source?.gameOnly ? [...new Set(ids)] : ids),...(window?.binds??[]),...(gameTags ? [JSON.stringify(gameTags), source?.allowNsfw ? 1 : 0] : [])).all<CardRow>()).results;
}

/** Decorate only displayed rows. Never reload card content after its access proof. */
export async function decorateCardRows(db:D1Database,rows:CardRow[]):Promise<CardRow[]>{
 if(!rows.length)return [];
 const captured=rows.map(({id,provider,source_role_id,author_num_id,fandom_qid,approved_version_id,registered_at})=>({id,provider,source_role_id,author_num_id,fandom_qid,approved_version_id,registered_at}));
 const metadata=await db.prepare(`WITH c AS (
  SELECT CAST(json_extract(value,'$.id') AS INTEGER) AS id,
   json_extract(value,'$.provider') AS provider,json_extract(value,'$.source_role_id') AS source_role_id,
   json_extract(value,'$.author_num_id') AS author_num_id,json_extract(value,'$.fandom_qid') AS fandom_qid,
   json_extract(value,'$.approved_version_id') AS approved_version_id,json_extract(value,'$.registered_at') AS registered_at
  FROM json_each(?)
 ) SELECT ${COVER_HONORS} AS honors, ${SCOPED_CARD_METADATA}, ${QUALITY_COLUMNS} FROM c ${AUTHOR_JOIN} ${SCOPED_PRESENTATION_JOINS}`)
  .bind(JSON.stringify(captured)).all<Partial<CardRow>&{id:string}>();
 const byId=new Map(metadata.results.map(row=>[row.id,row]));
 return rows.map(row=>({...row,...byId.get(row.id)}));
}

/** Presentation rows only; callers must apply current access before returning. */
export async function cardsByIds(db:D1Database,ids:string[]):Promise<CardRow[]>{
 if(!ids.length)return [];
 return (await db.prepare(`SELECT ${SCOPED_CARD_COLUMNS} FROM cards c ${AUTHOR_JOIN} ${SCOPED_PRESENTATION_JOINS} WHERE c.id IN(SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<CardRow>()).results;
}

/** 卡號長什麼樣：純數字。網址與搜尋框裡看到這種形狀就當卡號查，其餘當上游的卡片 ID。 */
export const CARD_NUMBER = /^[1-9]\d{0,11}$/;

/** 成人內容＝限制級（0056 起取代舊的 nsfw 旗標）。評級缺失（NULL）的舊一般卡不是成人內容。 */
export const isAdult = (row: { rating?: string | null }) => row.rating === "R";
/** 同一件事的 SQL 版；IS NOT 讓 NULL 也算「不是成人內容」。 */
export const NOT_ADULT = "rating IS NOT 'R'";

/** 對外露出的卡片只有在榜的。榜單、標籤、作者榜、卡片頁都走這個條件。 */
/**
 * 加上成人內容的門：沒開啟（或沒登入）的人只看得到一般內容。
 * 標籤列只算一般內容；卡片與作者清單依讀者偏好篩選，內部快取按成人存取權分開。
 */
// 待放出的報名卡由放榜佇列的觸發器記在同一列（0233），不必每張候選卡另查佇列。
const approvedOnBoard = (alias: string) =>
  `${alias}.status='approved' AND ${alias}.board_hidden=0 AND ${alias}.public_blocked=0 AND ${alias}.provider_public_blocked=0
   AND ${alias}.event_release_held=0`;
const managedWorkListable = (alias: string, indexed = false) =>
  `NOT EXISTS(SELECT 1 FROM managed_work_access policy${indexed ? " INDEXED BY idx_managed_unlisted" : ""} WHERE policy.provider=${alias}.provider AND policy.source_role_id=${alias}.source_role_id
 AND (policy.access<>'public' OR policy.restriction<>'none' OR policy.sync_state<>'complete' OR policy.moderation_revision<>policy.confirmed_moderation_revision))`;
export const listed = (allowNsfw:boolean,alias='c') => `${approvedOnBoard(alias)}
 AND NOT EXISTS(SELECT 1 FROM members qm WHERE (qm.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence qf WHERE qf.member_id=qm.id)) AND qm.id IN(
  (SELECT owner_member_id FROM member_connections WHERE provider=${alias}.provider AND external_id=CAST(${alias}.author_num_id AS TEXT)),
  (SELECT member_id FROM member_identities WHERE provider=${alias}.provider AND external_id=CAST(${alias}.author_num_id AS TEXT))))
 AND ${managedWorkListable(alias)}
 ${allowNsfw?'':`AND ${alias}.${NOT_ADULT}`}`;

// Use only in scans with EXCLUDED_AUTHOR_CTES. Both identity paths count,
// even when the connection and the identity point to different members.
export const indexedListed = (allowNsfw: boolean, alias = "c") => `${approvedOnBoard(alias)}
 AND NOT EXISTS(SELECT 1 FROM excluded_authors x
  WHERE x.provider=${alias}.provider AND x.external_id=CAST(${alias}.author_num_id AS TEXT))
 AND ${managedWorkListable(alias, true)}
 ${allowNsfw ? "" : `AND ${alias}.${NOT_ADULT}`}`;

const catalogPrefix = (indexed?: boolean) => indexed ? `WITH ${EXCLUDED_AUTHOR_CTES} ` : "";

/** 回應按請求語言解析好名稱與簡介，同時附上原始多語，讓客戶端能自己切換。 */
/**
 * includeQuality：公開列表帶磚上的品質信號。social 有值時再附上預覽要的整組數據（qualitySignal.detail），
 * 點預覽不必再打一次單卡端點；讀不到評分留言時不附，前端照舊單卡請求。
 */
export function toCard(row: CardRow, lang: string, includeQuality = false, social?: CardSocial) {
  const names = JSON.parse(row.names) as Localized;
  const summaries = JSON.parse(row.summaries) as Localized;
  return {
    id: String(row.id),
    isGame: row.is_game === 1,
    ...(includeQuality && row.status === 'approved' ? { qualitySignal: {
      ...cardQualitySignal(row),
      ...(social ? { detail: { ...qualityProjection(row), ...social } } : {}),
    } } : {}),
    roleId: row.approved_hosted_role_id ?? row.source_role_id,
    sourceRoleId: row.source_role_id,
    /** 本站卡號：短、能唸出來、能在不准貼連結的地方報。撤銷再登記不換號（card_numbers）。 */
    num: row.num ?? Number(row.id),
    zone: row.zone,
    /** 這張卡支援哪家供應商（拿那家的帳號、用那家的 AI 服務在本站玩）。不是來源、不是由誰提供——卡是作者的。 */
    provider: row.provider,
    /** 台灣遊戲分級五級之一；null＝不顯示評級（例如未公開卡）；存取另按公開範圍檢查。R＝已分類的成人內容 */
    rating: row.status === 'unlisted' ? null : row.rating ?? null,
    /** 法規第 12 條的情節名稱（性、暴力⋯⋯的代號），照級別由高到低 */
    ratingDescriptors: row.status !== 'unlisted' && row.rating_descriptors ? (JSON.parse(row.rating_descriptors) as string[]) : [],
    /** HearthRoom 精選卡：社群代表標的，供應商那邊據此給作者較高的返點 */
    featured: row.featured_at !== null && row.featured_at !== undefined,
    name: pickLocale(names, lang),
    summary: pickLocale(summaries, lang),
    names,
    summaries,
    avatarUrl: row.background_url,
    coverSensitive: effectiveCover(row,row.background_url),
    backgroundUrl: row.background_url,
    /** 作者畫的分享圖（1.91:1）；null＝沒有 */
    shareImageUrl: row.share_image_url ?? null,
    /** 橫式背景（16:9）；null＝沒有 */
    landscapeUrl: row.landscape_url ?? null,
    slug: row.slug,
    tags: JSON.parse(row.tags) as string[],
    /** 原作：改編或致敬的作品名，照看的人的語言出（對到 Wikidata 的才有多語）；空字串＝沒有 */
    fandom: row.fandom_qid && row.fandom_labels ? fandomLabel(JSON.parse(row.fandom_labels) as Record<string, string>, lang) || row.fandom || "" : row.fandom ?? "",
    /** 原作的篩選鍵（?fandom= 帶它）；fandomLabels 是各語言的名字，前端照介面語言挑 */
    fandomKey: row.fandom_key || undefined,
    fandomLabels: row.fandom_qid && row.fandom_labels ? (JSON.parse(row.fandom_labels) as Record<string, string>) : undefined,
    author: {
      handle: row.author_handle ?? null,
      official: row.author_official === 1,
      accountNumId: row.author_num_id,
      name: row.community_name ?? row.author_name,
      avatar: row.community_avatar ?? row.author_avatar,
    },
    talkNum: row.talk_num,
    followNum: row.follow_num,
    favoriteCount: row.favorite_count ?? 0,
    trending: Math.max(0, row.hot_score),
    heat: row.heat ?? 0,
    honors:row.honors?(JSON.parse(row.honors) as RankHonor[]).sort((a,b)=>['day','week','month'].indexOf(a.window)-['day','week','month'].indexOf(b.window)):[],
    registeredAt: row.registered_at,
    updatedAt: row.updated_at ?? row.registered_at,
    updateKind: row.update_kind ?? 'minor',
    updateNote: row.update_kind === 'major' ? row.update_note ?? '' : '',
    syncedAt: row.last_synced_at,
  };
}

export function alternateCoverSelected(card: CardRow, tags: readonly string[]) {
  return card.cover_alternate_enabled === 1 && allowsCoverControls(tags);
}

export function approvedAlternateCover(card: CardRow, tags: readonly string[]) {
  if (card.status !== 'approved' || !alternateCoverSelected(card, tags) ||
      card.approved_alternate_key !== card.cover_alternate_key) return null;
  return card.approved_alternate_key ?? null;
}

export function toDiscoveryCard(row: CardRow, lang: string, includeQuality = false, social?: CardSocial) {
  const card = toCard(row,lang,includeQuality,social);
  if (!alternateCoverSelected(row,card.tags)) return card;
  const key = approvedAlternateCover(row,card.tags);
  return key
    ? { ...card, coverAlternateUrl: `/v1/cards/${card.num}/alternate-cover?revision=${key}` }
    : { ...card, coverAlternatePending: true };
}

/** Allocate identity independently of publication. Only call after verifying the
 * provider returned the role or its authenticated owner inventory. */
export async function ensureCardNumber(db: D1Database, provider: ProviderId, roleId: string): Promise<number> {
  const existing = await db.prepare("SELECT num FROM card_numbers WHERE provider=? AND source_role_id=?").bind(provider, roleId).first<{num:number}>();
  if (existing) return existing.num;
  await db.prepare("INSERT OR IGNORE INTO card_numbers(provider,source_role_id) VALUES (?,?)").bind(provider,roleId).run();
  const row = await db.prepare("SELECT num FROM card_numbers WHERE provider=? AND source_role_id=?").bind(provider,roleId).first<{num:number}>();
  if (!row) throw new HttpError(503,"card_identity_unavailable");
  return row.num;
}

/**
 * ensureCardNumber 的整頁版：已經發過的卡號每家供應商一趟查完，還沒發過的（第一次被看到）才逐張發。
 * 鍵是 `${provider}\n${roleId}`。
 */
export async function ensureCardNumbers(db: D1Database, pairs: readonly { provider: ProviderId; roleId: string }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const byProvider = new Map<ProviderId, string[]>();
  for (const { provider, roleId } of pairs) byProvider.set(provider, [...(byProvider.get(provider) ?? []), roleId]);
  for (const [provider, roleIds] of byProvider) {
    const { results } = await db.prepare("SELECT source_role_id, num FROM card_numbers WHERE provider=? AND source_role_id IN (SELECT value FROM json_each(?))")
      .bind(provider, JSON.stringify(roleIds)).all<{ source_role_id: string; num: number }>();
    for (const row of results) out.set(`${provider}\n${row.source_role_id}`, row.num);
  }
  for (const { provider, roleId } of pairs) {
    const key = `${provider}\n${roleId}`;
    if (!out.has(key)) out.set(key, await ensureCardNumber(db, provider, roleId));
  }
  return out;
}

/** trigram 至少要 3 個字元才有 token 可比；有任何一個詞更短，整個查詢就只能掃 LIKE。 */
const FTS_MIN_CHARS = 3;
/** 包成 phrase，順便讓使用者輸入的 AND/OR/NEAR/* 失去 FTS 語法意義。 */
const ftsPhrase = (q: string) => `"${q.replace(/"/g, '""')}"`;
const likeTerm = (q: string) => `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
/** 三欄的 bm25 權重：名稱、簡介／標籤／作者名、開場白（1）。bm25 越小越相關，權重大的欄位命中就更靠前。 */
const FTS_NAME_WEIGHT = 10;
const FTS_TEXT_WEIGHT = 3;

export interface ListOptions {
  indexedCatalog?: boolean;
  gameOnly?: boolean;
  gameTags?: readonly number[];
  /**
   * 只有作者看自己的清單才帶（anyStatus）：上游的卡片 ID 與作者數字 ID 在兩家各自編號，
   * 「我的」一定要鎖在一家。公開的榜單與搜尋不帶——兩家的卡列在同一個榜上（owner 2026-09-17）。
   */
  provider?: ProviderId;
  /** 語區。榜單永遠帶著；作者主頁不帶，列他所有語言的作品。 */
  zone?: Zone;
  q?: string;
  /** 標籤名字們（類型鍵展開後）；任一命中都算。 */
  tags?: string[];
  /** 每組代表一個類型；組內任一名稱命中，組與組取交集。 */
  tagGroups?: string[][];
  /** 看的人不想看的標籤名字們（類型鍵展開後）；任一命中就不列。 */
  excludeTags?: string[];
  /** Account locks apply only when discovering cards, even for explicitly selected tags. */
  lockedTags?: readonly string[];
  excludedCardIds?: readonly number[];
  /** 原作：寫法不拘（繁簡、大小寫、別名都算同一個） */
  fandom?: string;
  /** 作者頁：這個成員（本站 id）的卡 */
  authorMemberId?: string;
  /** Only profile grids opt into the author's order. */
  profilePinIds?: readonly string[];
  favoritedBy?: string;
  followedBy?: string;
  /** relevance 只在有搜尋字時有意義；沒有搜尋字或走 LIKE 時退回 hot。 */
  /** 上榜時間下限（毫秒），日／週／月榜用。 */
  since?: number;
  boardWindow?: string;
  dailyRankExtension?: number;
  nov19OutageExposure?: boolean;
  nov20OutageReexposure?: boolean;
  nov20PartialReexposureElapsed?: number;
  rankOutageExposure?: readonly RankOutageExposure[];
  /** feed＝關注動態：依每張卡最近一次事件（新卡或通知過的更新）排，見 FEED_EVENT_AT。 */
  sort: "hot" | "new" | "random" | "relevance" | "score" | "favorites" | "updated" | "feed";
  /** Internal seed keeps random candidate batches in one ordering. */
  randomSeed?: number;
  /** 分級最高到這一級（見 ratingClause）；不給就不篩 */
  maxRating?: Rating;
  limit: number;
  offset: number;
  /** 不論審核狀態全列。只有作者看自己的「已登記」那一組用；對外的榜單永遠只列在榜的。 */
  anyStatus?: boolean;
  submittedOnly?: boolean;
  /** 看的人開了成人內容（且驗過年齡）；沒開就只列一般內容 */
  allowNsfw?: boolean;
  /** Skip the unfiltered COUNT(*) when the caller will discard total (e.g. managed discovery pages). */
  skipCount?: boolean;
}

export interface ListResult {
  rows: CardRow[];
  hasNext: boolean;
  /**
   * 未篩選時才給精確總數。
   *
   * 有篩選時 COUNT(*) 得把整組結果算出來才知道有幾筆——FTS MATCH 與 json_each 的
   * tag 過濾尤其貴，常常比排序本身還慢，而使用者其實只需要知道「還有沒有下一頁」。
   * 未篩選的那次是掃一個小索引，便宜，而那也正是「共 N 張」最有意義的場合。
   */
  total: number | null;
  /** 幾個詞全部命中的沒有、改列任一命中的：畫面要說清楚這不是全部符合。 */
  partial?: boolean;
}

/** Add outage time to cards within the public daily window when the outage started. */
function boardWindowCondition(
  since: number,
  board = "",
  extension = 0,
  nov19OutageExposure = false,
  nov20OutageReexposure = false,
  nov20PartialReexposureElapsed?: number,
  rankOutageExposure?: readonly RankOutageExposure[],
) {
  const registered = "c.registered_at + COALESCE((SELECT SUM(milliseconds) FROM moderation_compensation mc WHERE mc.provider=c.provider AND mc.source_role_id=c.source_role_id AND mc.board=?),0)";
  if (!extension && !rankOutageExposure?.length) return {sql: `${registered} >= ?`, binds: [board, since]};
  const extended = `${registered} + CASE WHEN c.id IN (
    SELECT card_id FROM rank_publications WHERE published_at BETWEEN ? AND ?
  ) THEN ? ELSE 0 END >= ?`;
  const clauses = [extension ? extended : `${registered} >= ?`];
  const binds: unknown[] = extension ? [board, NOV_20_DAILY_COHORT_START, NOV_20_OUTAGE_START, extension, since] : [board, since];
  if (rankOutageExposure?.length && (board === "day" || board === "week" || board === "month")) {
    const expiry = rankOutageExpiry(board, rankOutageExposure);
    clauses.push(`${expiry.sql} > ?`);
    binds.push(...expiry.binds, since + RANK_DURATION[board]);
  }
  if (nov19OutageExposure) {
    clauses.push(`c.id IN (
      SELECT card_id FROM rank_publications WHERE published_at >= ? AND published_at < ?
    )`);
    binds.push(NOV_20_OUTAGE_BOARD_SINCE, NOV_20_DAILY_COHORT_START);
  }
  if (nov20OutageReexposure) {
    // Cards whose extended exposure ended before the Nov 21 cutover get a full 6h window on their own start clock.
    clauses.push(`(c.id IN (
      SELECT card_id FROM rank_publications WHERE published_at BETWEEN ? AND ?
    ) AND ${registered} + ? < ?)`);
    binds.push(
      NOV_20_DAILY_COHORT_START,
      NOV_20_OUTAGE_START,
      board,
      RANK_DURATION.day + extension,
      NOV_20_COMPENSATION_DEPLOYED_AT,
    );
  }
  if (nov20PartialReexposureElapsed !== undefined) {
    // Disjoint set: cards whose 24h window ended before the Nov 21 cutover while their +6h window stayed live
    // receive their exact missed difference (deployAt - normalExpiry) on an independent start clock.
    clauses.push(`(c.id IN (
      SELECT card_id FROM rank_publications WHERE published_at BETWEEN ? AND ?
    ) AND ${registered} + ? >= ? AND ${registered} + ? < ?)`);
    binds.push(
      NOV_20_DAILY_COHORT_START,
      NOV_20_OUTAGE_START,
      board,
      RANK_DURATION.day + extension,
      NOV_20_COMPENSATION_DEPLOYED_AT,
      board,
      RANK_DURATION.day,
      NOV_20_COMPENSATION_DEPLOYED_AT - nov20PartialReexposureElapsed,
    );
  }
  if (clauses.length === 1) return {sql: extended, binds};
  return {sql: `(${clauses.join(" OR ")})`, binds};
}

/**
 * 名單整份當一個 JSON 陣列綁進去，用 json_each 展開比對，而不是一個名字綁一個 `?`：
 * 類型鍵展開成五種語言的名字，藏三十種類型就是一百五十個變數，超過 D1 一條語句 100 個的上限，
 * 整個榜單直接 500（2026-09-15 實測）。
 */
/**
 * 搬到另一家的副本（work_copies.role_id）不上榜：榜上只列來源那張，卡片頁的「用哪家玩」
 * 才列副本。副本若被作者在那家提交登記，會有自己的 cards 列——這條把它藏起來。
 */
export const NOT_A_COPY = (table: string) =>
  `NOT EXISTS (SELECT 1 FROM work_copies w WHERE w.provider = ${table}.provider AND w.role_id = ${table}.source_role_id)`;

const inList = (table: string, parameter = "?") => `EXISTS (SELECT 1 FROM json_each(${table}.tags) WHERE json_each.value IN (SELECT value FROM json_each(${parameter})))`;
/** 「卡片標籤裡沒有任何一個在名單裡」：跟 tags 的 EXISTS 同一個形狀，反過來。 */
const excludeClause = (table: string) => `NOT ${inList(table)}`;

/**
 * Locked discovery tags, read from the per-card bitmask that the tags triggers keep current.
 * Only catalog integers enter SQL. Keeping this in the public scope also filters the indexed top-N queries before LIMIT.
 */
function discoveryLockClause(alias: string, keys?: readonly string[]): string | undefined {
  const mask = (keys ?? []).reduce((bits, key) => bits | (DISCOVERY_LOCK_BITS[key] ?? 0), 0);
  return mask ? `(${alias}.discovery_locks & ${mask})=0` : undefined;
}

/** Same lock for rows outside the cards table (the separate public catalog groups): trim and case-fold like the SQL triggers. */
function lockedNamesFor(keys?: readonly string[]): Set<string> | null {
  if (!keys?.length) return null;
  const names = new Set(LOCKABLE_TAGS.filter(entry => keys.includes(entry.key))
    .flatMap(entry => [entry.key, ...Object.values(entry.names)].map(name => name.toLowerCase())));
  return names.size ? names : null;
}

/**
 * 類型列每顆籤後面的張數：跟 listCards 同一組範圍條件（在榜、不是副本、本站、語區、已選類型、不想看的類型、成人門），
 * 每個類型再加上「有這一類」——選了調教，劇情那顆的數字就是兩個都有的卡。沒有命中的類型是 0。
 * 目錄的五語名字整份當一個 JSON 綁進去，理由同 inList（D1 一條語句 100 個變數的上限）。
 * 先彙總相同的原始標籤組合，再依目錄累計；別名只在程式中展開，不讓 D1 逐卡讀目錄。
 */
type CountScope = { indexedCatalog?: boolean; zone?: string; tagGroups?: string[][]; excludeTags?: string[]; lockedTags?: readonly string[]; allowNsfw: boolean; maxRating?: Rating; excludedCardIds?: readonly number[] };
function proofExclusion(ids?:readonly number[]):{sql:string;value:number|string}|null {
  if (!ids?.length) return null;
  return ids.length===1
    ? {sql:'c.id<>?',value:ids[0]!}
    : {sql:'c.id NOT IN (SELECT value FROM json_each(?))',value:JSON.stringify(ids)};
}

function addProofExclusions(where:string[],binds:unknown[],ids?:readonly number[]) {
  const exclusion=proofExclusion(ids);
  if (!exclusion) return;
  where.push(exclusion.sql);
  binds.push(exclusion.value);
}
/** 數量用的範圍條件：跟 listCards 同一組（在榜、不是副本、本站、語區、已選類型、不想看的類型、分級、成人門） */
function countScope(opts: CountScope) {
  const visible = opts.indexedCatalog ? indexedListed : listed;
  const where = [visible(opts.allowNsfw), NOT_A_COPY("c"), `c.provider = '${DEFAULT_PROVIDER}'`];
  const lockFilter = discoveryLockClause("c", opts.lockedTags);
  if (lockFilter) where.push(lockFilter);
  const binds: unknown[] = [];
  addProofExclusions(where,binds,opts.excludedCardIds);
  if (opts.zone) { where.push("c.zone IN (?, 'all')"); binds.push(opts.zone); }
  for (const group of opts.tagGroups ?? []) { where.push(inList("c")); binds.push(JSON.stringify(group)); }
  if (opts.excludeTags?.length) { where.push(excludeClause("c")); binds.push(JSON.stringify(opts.excludeTags)); }
  const rating = ratingClause(opts.maxRating);
  if (rating) { where.push(rating.sql); binds.push(rating.bind); }
  return { where, binds };
}

/**
 * 分級篩選是「最高到這一級」：想看安全內容的人要的是「不超過 X」，不是一級一級勾。
 * 沒標分級的舊卡只知道不是限制級（分級問卷之前的一般卡），具體幾級不知道：只算進「輔15級以下」。
 * 限制級（或不給）＝不篩；限制級本來就由成人內容的門管。
 */
export function ratingClause(max: Rating | undefined): { sql: string; bind: string } | null {
  if (!max || max === "R") return null;
  const levels = RATINGS.slice(0, RATINGS.indexOf(max) + 1);
  return { sql: `(c.rating IN (SELECT value FROM json_each(?))${max === "PG15" ? " OR c.rating IS NULL" : ""})`, bind: JSON.stringify(levels) };
}

/** 各級的張數（沒標分級的算 none），給分級選單標數字。條件跟類型數量一樣，只是不套分級本身。 */
export async function ratingCounts(db: D1Database, opts: CountScope): Promise<Record<Rating | "none", number>> {
  const { where, binds } = countScope({ ...opts, maxRating: undefined });
  const { results } = await db.prepare(`${catalogPrefix(opts.indexedCatalog)}SELECT COALESCE(c.rating, 'none') AS r, COUNT(*) AS n FROM cards c WHERE ${where.join(" AND ")} GROUP BY r`).bind(...binds).all<{ r: string; n: number }>();
  const counts = Object.fromEntries([...RATINGS, "none"].map((r) => [r, 0])) as Record<Rating | "none", number>;
  for (const row of results) if (row.r in counts) counts[row.r as Rating | "none"] = row.n;
  return counts;
}

export async function catalogTagCounts(db: D1Database, opts: CountScope): Promise<Record<string, number>> {
  const { where, binds } = countScope(opts);
  const { results } = await db.prepare(
    `${catalogPrefix(opts.indexedCatalog)}SELECT c.tags, COUNT(*) AS n FROM cards c WHERE ${where.join(" AND ")} GROUP BY c.tags`,
  ).bind(...binds).all<{ tags: string; n: number }>();
  const counts: Record<string, number> = Object.fromEntries(TAG_CATALOG.map((e) => [e.key, 0]));
  const keysByName = new Map<string, string[]>();
  for (const entry of TAG_CATALOG) for (const name of new Set(Object.values(entry.names))) {
    keysByName.set(name, [...(keysByName.get(name) ?? []), entry.key]);
  }
  for (const row of results) {
    let tags: unknown;
    try { tags = JSON.parse(row.tags); } catch { /* Preserve SQLite JSON support for legacy values below. */ }
    // Normal writes store arrays. Delegate legacy JSON objects/scalars to the same
    // json_each semantics as before (including duplicate object keys and invalid JSON errors).
    if (!Array.isArray(tags)) tags = (await db.prepare('SELECT value FROM json_each(?)').bind(row.tags).all<{ value: unknown }>()).results.map(r => r.value);
    const keys = new Set<string>();
    for (const tag of tags as unknown[]) if (typeof tag === 'string') {
      for (const key of keysByName.get(tag) ?? []) keys.add(key);
    }
    for (const key of keys) counts[key] += row.n;
  }
  return counts;
}

/**
 * Single-scan computation for /v1/tags/counts: computes ratingCounts (ignoring maxRating)
 * and catalogTagCounts (applying maxRating) in one GROUP BY c.tags, rating pass.
 */
export async function catalogAndRatingCounts(
  db: D1Database,
  opts: CountScope,
): Promise<{ counts: Record<string, number>; ratings: Record<Rating | "none", number> }> {
  const { where, binds } = countScope({ ...opts, maxRating: undefined });
  const { results } = await db
    .prepare(`${catalogPrefix(opts.indexedCatalog)}SELECT c.tags, COALESCE(c.rating, 'none') AS r, COUNT(*) AS n FROM cards c WHERE ${where.join(" AND ")} GROUP BY c.tags, r`)
    .bind(...binds)
    .all<{ tags: string; r: string; n: number }>();
  return summarizeCatalogCounts(db, results, opts.maxRating);
}

async function summarizeCatalogCounts(
  db: D1Database,
  results: readonly { tags: string; r: string; n: number }[],
  max: Rating | undefined,
  locked: Set<string> | null = null,
) {

  const ratings = Object.fromEntries([...RATINGS, "none"].map((r) => [r, 0])) as Record<Rating | "none", number>;
  const counts: Record<string, number> = Object.fromEntries(TAG_CATALOG.map((e) => [e.key, 0]));
  const keysByName = new Map<string, string[]>();
  for (const entry of TAG_CATALOG) for (const name of new Set(Object.values(entry.names))) {
    keysByName.set(name, [...(keysByName.get(name) ?? []), entry.key]);
  }

  const allowedRatings = max && max !== "R" ? new Set<string>(RATINGS.slice(0, RATINGS.indexOf(max) + 1)) : null;
  const ratingMatches = (r: string) =>
    !allowedRatings || allowedRatings.has(r) || (max === "PG15" && r === "none");

  // A locked group is left out of both the rating and the tag counts, as the SQL lock does for cards.
  const parsedKeysCache = new Map<string, Set<string> | null>();
  for (const row of results) {
    // Without a lock, rows outside the rating cap are counted by rating only and never parsed.
    if (!locked) {
      if (row.r in ratings) ratings[row.r as Rating | "none"] += row.n;
      if (!ratingMatches(row.r)) continue;
    }
    let keys = parsedKeysCache.get(row.tags);
    if (keys === undefined) {
      let tags: unknown;
      try { tags = JSON.parse(row.tags); } catch { /* Preserve SQLite JSON support for legacy values below. */ }
      if (!Array.isArray(tags)) {
        tags = (await db.prepare('SELECT value FROM json_each(?)').bind(row.tags).all<{ value: unknown }>()).results.map((r) => r.value);
      }
      const names = (tags as unknown[]).filter((tag): tag is string => typeof tag === 'string');
      if (locked && names.some((tag) => locked.has(tag.trim().toLowerCase()))) keys = null;
      else {
        keys = new Set<string>();
        for (const tag of names) for (const key of keysByName.get(tag) ?? []) keys.add(key);
      }
      parsedKeysCache.set(row.tags, keys);
    }
    if (!keys) continue;
    if (locked) {
      if (row.r in ratings) ratings[row.r as Rating | "none"] += row.n;
      if (!ratingMatches(row.r)) continue;
    }
    for (const key of keys) counts[key] += row.n;
  }
  return { counts, ratings };
}

/** The independent catalog only stores previously verified public rows. */
export async function projectedCatalogAndRatingCounts(db: D1Database, opts: CountScope) {
  const where: string[] = [];
  const binds: string[] = [];
  if (opts.zone) {
    where.push("g.zone IN (?, 'all')");
    binds.push(opts.zone);
  }
  if (!opts.allowNsfw) where.push("g.rating IS NOT 'R'");
  const matchesTag = "EXISTS (SELECT 1 FROM json_each(g.tag_set) WHERE json_each.value IN (SELECT value FROM json_each(?)))";
  for (const group of opts.tagGroups ?? []) {
    where.push(matchesTag);
    binds.push(JSON.stringify(group));
  }
  if (opts.excludeTags?.length) {
    where.push(`NOT ${matchesTag}`);
    binds.push(JSON.stringify(opts.excludeTags));
  }
  const scope = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const { results } = await db.prepare(`
    SELECT g.tag_set AS tags, g.rating AS r, SUM(g.n) AS n
    FROM catalog_count_groups g ${scope}
    GROUP BY g.tag_set, g.rating
  `).bind(...binds).all<{ tags: string; r: string; n: number }>();
  // The groups are already one row per tag set; locking them here avoids expanding every set in SQL.
  return summarizeCatalogCounts(db, results, opts.maxRating, lockedNamesFor(opts.lockedTags));
}

type CatalogCountSourceRow = Pick<CardRow, 'id' | 'provider' | 'source_role_id' | 'author_num_id' | 'status'
  | 'board_hidden' | 'public_blocked' | 'approved_hosted_role_id' | 'zone' | 'rating' | 'tags'>;
const CATALOG_COUNT_SOURCE_COLUMNS = `c.id, c.provider, c.source_role_id, c.author_num_id, c.status, c.board_hidden, c.public_blocked,
  c.approved_hosted_role_id, c.zone, c.rating, c.tags`;

export async function catalogCountSources(db: D1Database, ids: readonly number[]): Promise<CatalogCountSourceRow[]> {
  if (!ids.length) return [];
  const { where } = countScope({ allowNsfw: true });
  const { results } = await db.prepare(`
    SELECT ${CATALOG_COUNT_SOURCE_COLUMNS}
    FROM json_each(?) i CROSS JOIN cards c ON c.id = CAST(i.value AS INTEGER)
    WHERE ${where.join(" AND ")}
  `).bind(JSON.stringify(ids)).all<CatalogCountSourceRow>();
  return results;
}

export async function catalogCountSeedPage(db: D1Database, after: number, limit: number): Promise<CatalogCountSourceRow[]> {
  const { where } = countScope({ allowNsfw: true });
  const { results } = await db.prepare(`
    SELECT ${CATALOG_COUNT_SOURCE_COLUMNS}
    FROM cards c WHERE c.id > ? AND ${where.join(" AND ")}
    ORDER BY c.id LIMIT ?
  `).bind(after,limit).all<CatalogCountSourceRow>();
  return results;
}

/**
 * 評分最高的排序鍵：貝氏平均，先驗是每張卡先有 PRIOR_VOTES 票 PRIOR_MEAN 星。一票 5 星贏過沒人評的，
 * 滿 MIN_SCORE_COUNT 人評分才算貝氏平均；未滿門檻或沒人評的全是先驗均值，再照累積對話數排，榜不會空。
 * 0112 已把評分卡號正規化為整數字串；轉換外層卡號以使用評分主鍵索引，與 readScore 相同。
 */
import { MIN_SCORE_COUNT } from "../shared/card-score";

const PRIOR_VOTES = MIN_SCORE_COUNT;
const PRIOR_MEAN = 3;
const BAYES_SCORE = `(SELECT CASE WHEN COUNT(*) >= ${MIN_SCORE_COUNT} THEN (${PRIOR_VOTES * PRIOR_MEAN} + COALESCE(SUM(s.score), 0)) * 1.0 / (${PRIOR_VOTES} + COUNT(*)) ELSE ${PRIOR_MEAN} END FROM card_scores s WHERE s.card_id = CAST(c.id AS TEXT) AND EXISTS(SELECT 1 FROM members m WHERE m.id=s.member_id AND m.account_class='normal'))`;

const CARD_ID_COLUMN = 'CAST(c.id AS TEXT) AS id';
const AUTHOR_CANDIDATES = `c.author_num_id IN (
  SELECT external_id FROM member_connections WHERE owner_member_id = ? AND provider = '${DEFAULT_PROVIDER}'
  UNION
  SELECT external_id FROM member_identities WHERE member_id = ? AND provider = '${DEFAULT_PROVIDER}'
)`;

export async function listCards(db: D1Database, opts: ListOptions) {
  return listCardRows<CardRow>(db,opts,CARD_COLUMNS);
}

/** Same filters, ordering, fallback and counts; no discarded presentation work. */
export async function listCardIds(db:D1Database,opts:ListOptions){
  return listCardRows<Pick<CardRow,'id'>>(db,opts,CARD_ID_COLUMN);
}

async function listCardRows<T>(db:D1Database,opts:ListOptions,columns:string){
  const indexed = opts.indexedCatalog && !opts.anyStatus;
  const visible = indexed ? indexedListed : listed;
  const prefix = catalogPrefix(indexed);
  const where: string[] = opts.anyStatus ? ["1=1"] : [visible(!!opts.allowNsfw), NOT_A_COPY("c"), `c.provider = '${DEFAULT_PROVIDER}'`];
  const lockFilter = discoveryLockClause("c", opts.lockedTags);
  if (lockFilter) where.push(lockFilter);
  const publicClauseCount = where.length;
  if(opts.submittedOnly)where.push(SUBMITTED_CARD, NOT_REVIEWER_DELETED("c.id"));
  const binds: unknown[] = [];
  addProofExclusions(where,binds,opts.excludedCardIds);
  if (opts.gameOnly) where.push("c.is_game = 1");
  if (opts.gameTags?.length) {
    where.push(GAME_TAGS_MATCH);
    binds.push(JSON.stringify(opts.gameTags), opts.allowNsfw ? 1 : 0);
  }
  if (opts.provider) {
    where.push("c.provider = ?");
    binds.push(opts.provider);
  }
  const zoneIndex = where.length;
  const zoneBind = binds.length + 1;
  if (opts.zone) {
    where.push("c.zone IN (?, 'all')");
    binds.push(opts.zone);
  }
  // 查詢字串先正規化、按空白拆詞，每個詞再展開別名：一個詞＝一組寫法，組內任一命中就算這個詞命中。
  const groups = opts.q ? searchTerms(opts.q).map(expandTerm) : [];
  // 整串都是標點：什麼都不會命中，但也不該整個榜吐出來
  if (opts.q && groups.length === 0) where.push("0");
  // trigram 要每個寫法都 >= 3 字元才有 token；有一個更短就整個走 LIKE
  const allLong = groups.every((g) => g.every((t) => [...t].length >= FTS_MIN_CHARS));
  if (!allLong && groups.some((g) => g.some((t) => boundedSearchPattern(likeTerm(t)) === null))) {
    return { rows: [], hasNext: false, total: 0, partial: false };
  }
  /**
   * 搜尋條件與相關度鍵。and：每個詞都要命中；any：任一個詞命中（全部命中沒結果時退一步用）。
   * 相關度：FTS 是三欄加權的 bm25（越小越相關）；LIKE 是名字命中幾個詞乘 4 加簡介命中幾個詞，取負數同樣越小越前。
   */
  const searchClause = (mode: "and" | "any") => {
    if (!groups.length) return null;
    if (allLong) {
      const phrases = groups.map((g) => `(${g.map(ftsPhrase).join(" OR ")})`);
      return {
        from: "cards_fts JOIN cards c ON c.rowid = cards_fts.rowid",
        where: "cards_fts MATCH ?",
        binds: [phrases.join(mode === "and" ? " AND " : " OR ")],
        relevance: { sql: `bm25(cards_fts, ${FTS_NAME_WEIGHT}, ${FTS_TEXT_WEIGHT}, 1)`, binds: [] as unknown[] },
      };
    }
    const hit = (col: string) => `(c.${col} LIKE ? ESCAPE '\\')`;
    const anyColumn = `(${hit("search_name")} OR ${hit("search_text")} OR ${hit("search_body")})`;
    return {
      from: "cards c",
      where: groups.map((g) => `(${g.map(() => anyColumn).join(" OR ")})`).join(mode === "and" ? " AND " : " OR "),
      binds: groups.flatMap((g) => g.flatMap((t) => [likeTerm(t), likeTerm(t), likeTerm(t)])),
      relevance: {
        sql: `-(${groups.flatMap((g) => g.map(() => `${hit("search_name")} * 4 + ${hit("search_text")}`)).join(" + ")})`,
        binds: groups.flatMap((g) => g.flatMap((t) => [likeTerm(t), likeTerm(t)])),
      },
    };
  };
  if (opts.tags?.length) {
    // 類型鍵展開成幾種語言的名字，任一命中都算；字面標籤就是一個名字
    where.push(inList("c"));
    binds.push(JSON.stringify(opts.tags));
  }
  for (const group of opts.tagGroups ?? []) {
    where.push(inList("c"));
    binds.push(JSON.stringify(group));
  }
  const rating = ratingClause(opts.maxRating);
  if (rating) {
    where.push(rating.sql);
    binds.push(rating.bind);
  }
  if (opts.excludeTags?.length) {
    where.push(excludeClause("c"));
    binds.push(JSON.stringify(opts.excludeTags));
  }
  if (opts.fandom) {
    if (opts.fandom.startsWith("wd:")) {
      // 鍵本身（卡片頁與清單帶的）
      where.push("c.fandom_key = ?");
      binds.push(opts.fandom);
    } else {
      // 打的字：自由文字的鍵直接比；對到 Wikidata 的作品用它的名字與別名比（「星铁」「HSR」都落到同一個作品）
      const forms = expandTerm(searchForm(opts.fandom));
      if (forms.some((f) => boundedSearchPattern(`% ${f} %`) === null)) {
        return { rows: [], hasNext: false, total: 0, partial: false };
      }
      where.push(`(c.fandom_key IN (SELECT value FROM json_each(?)) OR c.fandom_qid IN (SELECT qid FROM fandom_entities WHERE ${forms.map(() => "(' ' || search_text || ' ') LIKE ?").join(" OR ")}))`);
      binds.push(JSON.stringify(forms), ...forms.map((f) => `% ${f.replace(/[\\%_]/g, (ch) => `\\${ch}`)} %`));
    }
  }
  const windowStart = binds.length;
  if (opts.since !== undefined) {
    // 日／週／月榜：只看上榜時間在窗口內的卡（owner 2026-09-07：時間是卡片上榜的那一刻）
    const window = boardWindowCondition(opts.since, opts.boardWindow, opts.dailyRankExtension, opts.nov19OutageExposure, opts.nov20OutageReexposure, opts.nov20PartialReexposureElapsed, opts.rankOutageExposure);
    where.push(window.sql);
    binds.push(...window.binds);
  }
  if (opts.authorMemberId !== undefined) {
    // 作者＝這個成員在任一家供應商上的身分
    where.push("am.id = ?");
    binds.push(opts.authorMemberId);
  }

  if (opts.favoritedBy !== undefined) {
    where.push("EXISTS (SELECT 1 FROM member_favorites f WHERE f.card_id=c.id AND f.member_id=?)");
    binds.push(opts.favoritedBy);
  }
  if (opts.followedBy !== undefined) {
    where.push("EXISTS (SELECT 1 FROM member_follows f WHERE f.author_id=am.id AND f.member_id=?)");
    binds.push(opts.followedBy);
  }
  const filtered = Boolean(opts.gameOnly || opts.favoritedBy !== undefined || opts.followedBy !== undefined || opts.q || opts.fandom || opts.tags?.length || opts.tagGroups?.length || opts.authorMemberId !== undefined || opts.since !== undefined || !!rating);

  // 日／週／月榜與最熱都按累計熱度（owner 2026-10-18；窗口由 since 決定），一樣多比對話數、再比上榜時間；
  // 最新按上榜時間，推薦隨機。相關度見 searchClause；沒有搜尋字就退回熱度。
  // 舊的 hot_score（同步窗口增量）不當排序鍵，只留在 API 的 trending 欄位。
  const run = async (mode: "and" | "any") => {
    const search = searchClause(mode);
    const board = opts.boardWindow;
    // Only public, card-local predicates can run without AUTHOR_JOIN. The
    // date-bounded paths below additionally require the window to be last.
    const publicZone = indexed && columns === CARD_ID_COLUMN && opts.zone && !opts.q &&
      !opts.provider && !opts.submittedOnly && !opts.gameOnly && !opts.gameTags?.length &&
      !opts.fandom && opts.authorMemberId === undefined && opts.favoritedBy === undefined &&
      opts.followedBy === undefined;
    if (columns === CARD_ID_COLUMN && !opts.anyStatus && opts.sort === "hot" && !search && opts.zone &&
        (publicZone || where.length === publicClauseCount + 2) &&
        opts.since !== undefined && opts.rankOutageExposure?.length &&
        (board === "day" || board === "week")) {
      // Only these cards can pass the exact window predicate. First publication
      // and current registration can differ, and moderation can revive older cards.
      const { earliest, latest } = rankOutageCandidateBounds(board, opts.rankOutageExposure);
      const registeredSource = "cards INDEXED BY idx_cards_provider_zone WHERE provider=? AND zone IN (?, 'all')";
      const extension = opts.dailyRankExtension ?? 0;
      const ordinaryStart = opts.since - extension;
      // Two registration ranges that touch or overlap need a single index seek.
      const separateRanges = ordinaryStart > latest;
      const startsAtOrdinary = separateRanges || ordinaryStart <= earliest;
      const registrationStart = startsAtOrdinary ? ordinaryStart : earliest;
      const earlierRegistrations = separateRanges
        ? `UNION SELECT id FROM ${registeredSource} AND registered_at>? AND registered_at<?`
        : "";
      const legacy = opts.nov19OutageExposure || opts.nov20OutageReexposure || opts.nov20PartialReexposureElapsed !== undefined;
      const legacyCandidates = legacy
        ? "UNION SELECT card_id FROM rank_publications WHERE published_at BETWEEN ? AND ?"
        : "";
      // The window is last, after any public filters.
      // At or after since, the ordinary window already passes: compensation is positive.
      const window = extension >= 0
        ? [...where.slice(0, -1), `CASE WHEN c.registered_at>=? THEN 1 ELSE ${where.at(-1)} END`]
        : where;
      const windowBinds = extension >= 0 ? [...binds.slice(0, windowStart), opts.since, ...binds.slice(windowStart)] : binds;
      const rankBinds = [
        DEFAULT_PROVIDER, opts.zone, registrationStart,
        ...(separateRanges ? [DEFAULT_PROVIDER, opts.zone, earliest, latest] : []),
        earliest, latest, DEFAULT_PROVIDER, board,
        ...(legacy ? [NOV_20_OUTAGE_BOARD_SINCE, NOV_20_OUTAGE_START] : []),
        ...windowBinds, opts.limit + 1, opts.offset,
      ];
      // D1 caps a statement at 100 bindings. Several simultaneous restoration
      // windows plus 60 tags can exceed that only in the expanded range plan.
      if (rankBinds.length <= 100) return db.prepare(`WITH ${indexed ? EXCLUDED_AUTHOR_CTES + ", " : ""}rank_candidates(id) AS (
        SELECT id FROM ${registeredSource} AND registered_at${startsAtOrdinary ? ">=" : ">"}?
        ${earlierRegistrations}
        UNION SELECT card_id FROM rank_publications WHERE published_at>? AND published_at<?
        UNION SELECT c.id FROM moderation_compensation mc CROSS JOIN cards c ON c.provider=mc.provider AND c.source_role_id=mc.source_role_id
          WHERE mc.provider=? AND mc.board=?
        ${legacyCandidates}
      )
      SELECT ${CARD_ID_COLUMN} FROM rank_candidates candidate CROSS JOIN cards c ON c.id=candidate.id
      ${AUTHOR_JOIN}
      WHERE ${window.join(" AND ")}
      ORDER BY c.heat DESC, c.talk_num DESC, c.registered_at DESC, c.zone, c.id
      LIMIT ? OFFSET ?`).bind(...rankBinds).all<T>();
    }
    if (columns === CARD_ID_COLUMN && !opts.anyStatus && opts.sort === "hot" && !search &&
        opts.zone && opts.since !== undefined && opts.boardWindow === "day" &&
        opts.dailyRankExtension !== undefined && opts.dailyRankExtension > 0 &&
        Number.isSafeInteger(opts.since - opts.dailyRankExtension) &&
        !opts.nov19OutageExposure && !opts.nov20OutageReexposure && opts.nov20PartialReexposureElapsed === undefined &&
        !opts.rankOutageExposure?.length &&
        binds.length + 6 <= 100 && (publicZone || where.length === publicClauseCount + 2)) {
      // The outage can extend a card by at most dailyRankExtension. A card
      // earlier than that lower bound must have moderation compensation.
      // The original predicates still decide eligibility, including cohort membership.
      return db.prepare(`WITH ${indexed ? EXCLUDED_AUTHOR_CTES + ", " : ""}day_candidates(id) AS (
        SELECT c.id FROM cards c INDEXED BY idx_cards_provider_zone
        WHERE c.provider = ? AND c.zone IN (?, 'all') AND c.registered_at >= ?
        UNION
        SELECT c.id FROM moderation_compensation mc CROSS JOIN cards c ON c.provider = mc.provider AND c.source_role_id = mc.source_role_id
        WHERE mc.provider = ? AND mc.board = 'day'
      )
      SELECT ${CARD_ID_COLUMN} FROM day_candidates candidate CROSS JOIN cards c ON c.id = candidate.id
      WHERE ${where.join(" AND ")}
      ORDER BY c.heat DESC, c.talk_num DESC, c.registered_at DESC, c.zone, c.id
      LIMIT ? OFFSET ?`)
        .bind(DEFAULT_PROVIDER, opts.zone, opts.since - opts.dailyRankExtension, DEFAULT_PROVIDER, ...binds, opts.limit + 1, opts.offset)
        .all<T>();
    }
    const singleTag = opts.tagGroups?.length === 1;
    const zonedHeat = columns === CARD_ID_COLUMN && !opts.anyStatus && opts.sort === "hot" &&
      opts.zone && where.length === publicClauseCount + (singleTag ? 2 : 1) && !search;
    const recent = opts.sort === "new";
    if ((zonedHeat || (publicZone && (opts.sort === "hot" || recent))) && binds.length + 4 <= 100 &&
        opts.offset >= 0 && opts.limit >= 0 && Number.isSafeInteger(opts.offset + opts.limit + 1)) {
      // Share bound values across both branches, including up to 60 tag groups.
      // These generated predicates contain only anonymous parameters. The zone
      // is replaced by one equality per branch to preserve the index order.
      let param = 0;
      const tagPredicates: string[] = [];
      const filters = where.map((clause, i) => {
        const sql = clause.replace(/\?/g, () => `?${++param}`);
        if (i === zoneIndex) return "";
        // Keep SQLite from flattening the per-card tag test into a join.
        if (clause.includes("json_each(c.tags)")) {
          tagPredicates.push(`(${sql}) IS TRUE`);
          return "";
        }
        if (i === where.length - 1 && opts.since !== undefined && (opts.dailyRankExtension ?? 0) >= 0) {
          // Compensation can only extend eligibility. Avoid evaluating the
          // recursive expiry calculation for already eligible registrations.
          return `CASE WHEN c.registered_at>=?${binds.length + 1} THEN 1 ELSE ${sql} END`;
        }
        return sql;
      }).filter(Boolean);
      // Rare tags can reject almost the entire zone before any policy or
      // ownership probes. Keep this order on the legacy branch as well.
      filters.unshift(...tagPredicates);
      const args = [...binds];
      if (opts.since !== undefined && (opts.dailyRankExtension ?? 0) >= 0) args.push(opts.since);
      const branchLimit = args.length + 1;
      const index = recent ? "idx_cards_provider_zone" : indexed ? "idx_cards_listed_heat" : "idx_cards_zone_heat";
      if (indexed && !recent) filters.push("(c.board_hidden=0) IS TRUE");
      // Before the split, complete heat ties followed provider/zone traversal
      // (zone then rowid). Newest already has a global descending id tie break.
      const order = recent ? "registered_at DESC, id DESC" : "heat DESC, talk_num DESC, registered_at DESC";
      const topInZone = (zoneCondition: string) => `
        SELECT c.id, c.zone, c.heat, c.talk_num, c.registered_at
        FROM cards c INDEXED BY ${index}
        WHERE ${zoneCondition} AND ${filters.join(" AND ")}
        ORDER BY ${order}${recent ? "" : ", id"}
        LIMIT ?${branchLimit}`;
      return db.prepare(`${prefix}
        SELECT CAST(r.id AS TEXT) AS id FROM (
          SELECT * FROM (${topInZone(`c.zone = ?${zoneBind}`)})
          UNION ALL
          SELECT * FROM (${topInZone(`c.zone = 'all' AND ?${zoneBind} <> 'all'`)})
        ) r
        ORDER BY ${recent ? "r.registered_at DESC, r.id DESC" : "r.heat DESC, r.talk_num DESC, r.registered_at DESC, r.zone, r.id"}
        LIMIT ?${branchLimit + 1} OFFSET ?${branchLimit + 2}`)
        .bind(...args, opts.offset + opts.limit + 1, opts.limit + 1, opts.offset)
        .all<T>();
    }
    const authorSeek = columns === CARD_ID_COLUMN && !opts.anyStatus &&
      (opts.sort === "hot" || opts.sort === "new") && opts.authorMemberId !== undefined &&
      where.length === publicClauseCount + 1 && !search;
    const from = authorSeek ? "cards c INDEXED BY idx_cards_author" : (search?.from ?? "cards c");
    // Keep am.id as the ownership check. The index probe also finds identities
    // now overridden by a connection and spellings that share INTEGER affinity.
    const whereSql = [...where, ...(search ? [search.where] : []), ...(authorSeek ? [AUTHOR_CANDIDATES] : [])].join(" AND ");
    const orderBinds: unknown[] = [];
    let orderBy: string;
    if (opts.sort === "new") orderBy = "c.registered_at DESC, c.id DESC";
    else if (opts.sort === "score") orderBy = `${BAYES_SCORE} DESC, c.talk_num DESC, c.registered_at DESC`;
    else if (opts.sort === "feed") orderBy = `${FEED_EVENT_AT} DESC, c.id DESC`;
    else if (opts.sort === "updated") orderBy = `${UPDATED_AT} DESC, c.id DESC`;
    else if (opts.sort === "favorites") orderBy = "(SELECT COUNT(*) FROM member_favorites mf WHERE mf.card_id=c.id) DESC, c.talk_num DESC, c.registered_at DESC";
    else if (opts.sort === "random") {
      if(opts.randomSeed!==undefined){orderBy="((c.id * ?) % 2147483647), c.id";orderBinds.push(opts.randomSeed);}
      else orderBy = "RANDOM()";
    }
    else if (opts.sort === "relevance" && search) {
      orderBy = `${search.relevance.sql}, c.talk_num DESC, c.follow_num DESC, c.registered_at DESC`;
      orderBinds.push(...search.relevance.binds);
    } else {
      orderBy = "c.heat DESC, c.talk_num DESC, c.registered_at DESC";
      // The previous production plan traversed uniq_cards_provider_role for
      // this exact query. Keep its order for complete ties across old cursors.
      if (authorSeek) orderBy += ", c.source_role_id ASC";
    }
    // Rank within the already filtered author set, before LIMIT/OFFSET.
    // No extra join or per-candidate subquery, even on deep pages.
    if (opts.profilePinIds?.length && opts.authorMemberId) {
      const positions = opts.profilePinIds.map((_,i)=>`WHEN ? THEN ${i}`).join(" ");
      orderBy = `CASE c.id ${positions} ELSE ${opts.profilePinIds.length} END, ${orderBy}`;
      orderBinds.unshift(...opts.profilePinIds);
    }
    // 多撈一筆就知道還有沒有下一頁，不必數完整組結果。
    return db
      .prepare(`${prefix}SELECT ${columns} FROM ${from} ${AUTHOR_JOIN} ${columns === CARD_COLUMNS ? QUALITY_JOINS : ""} WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .bind(...binds, ...(search?.binds ?? []), ...(authorSeek ? [opts.authorMemberId, opts.authorMemberId] : []), ...orderBinds, opts.limit + 1, opts.offset)
      .all<T>();
  };
  let probe = await run("and");
  // 幾個詞全部命中的一張也沒有：退一步列任一命中的，並標 partial 讓畫面說清楚這不是全部符合。
  // 只給一頁：翻頁的請求帶著 offset 回來時走的是「全部命中」那條，第二頁會是空的；一頁就夠人換個詞了。
  let partial = false;
  if (groups.length > 1 && opts.offset === 0 && probe.results.length === 0) {
    probe = await run("any");
    partial = probe.results.length > 0;
  }

  const hasNext = !partial && probe.results.length > opts.limit;
  const rows = probe.results.length > opts.limit ? probe.results.slice(0, opts.limit) : probe.results;

  let total: number | null = null;
  if (!filtered && !opts.skipCount) {
    // 語區條件走索引，數起來便宜；只有搜尋與標籤過濾才貴到不值得數。
    // 「不想看的類型」不算篩選：它是這個人的常態視角，「共 N 張」要照他看得到的數，所以數的時候一起排除。
    const countWhere = [visible(!!opts.allowNsfw,'cards'), NOT_A_COPY("cards"), `provider = '${DEFAULT_PROVIDER}'`];
    const lockedCount = discoveryLockClause("cards", opts.lockedTags);
    if (lockedCount) countWhere.push(lockedCount);
    const countBinds: unknown[] = [];
    if (opts.provider) { countWhere.push("provider = ?"); countBinds.push(opts.provider); }
    if (opts.zone) { countWhere.push("zone IN (?, 'all')"); countBinds.push(opts.zone); }
    if (opts.excludeTags?.length) { countWhere.push(excludeClause("cards")); countBinds.push(JSON.stringify(opts.excludeTags)); }
    const counted = await db.prepare(`${prefix}SELECT COUNT(*) AS n FROM cards WHERE ${countWhere.join(" AND ")}`).bind(...countBinds).first<{ n: number }>();
    total = counted?.n ?? 0;
  } else if (!hasNext) {
    // 已經翻到最後一頁，總數就是走過的量，不必再問一次資料庫。
    total = opts.offset + rows.length;
  }

  return { rows, hasNext, total, partial };
}

/**
 * 登記／更新一張卡。呼叫者的擁有關係由 index.ts 先跟上游確認過。
 *
 * 內容全部來自同步結果，作者送不進任何欄位——這是「登記完再偷換成別的東西」
 * 在結構上不可能發生的原因。
 */
export async function upsertCard(db: D1Database, role: UpstreamRole, now: number, opts: { status?: string; provider?: ProviderId; recordRegistration?: boolean; /** 這次登記扣哪個補充包（見 quota.ts openPack）；沒帶就走週額度 */ packId?: string | null; deviceHash?: string | null; preserveExisting?: boolean; additionalWrites?: (id:string)=>D1PreparedStatement[] } = {}) {
  const provider: ProviderId = opts.provider ?? DEFAULT_PROVIDER;
  const existing = await db
    .prepare("SELECT CAST(id AS TEXT) AS id, talk_num FROM cards WHERE provider = ? AND source_role_id = ?")
    .bind(provider, role.roleId)
    .first<{ id: string; talk_num: number }>();

  const shared = [
    role.zone,
    role.authorNumId,
    role.authorName,
    role.authorAvatar,
    JSON.stringify(role.names),
    JSON.stringify(role.summaries),
    role.backgroundUrl || role.avatarUrl,
    role.shareImageUrl || null,
    role.backgroundLandscapeUrl || null,
    role.slug,
    JSON.stringify(role.tags),
    role.talkNum,
    role.followNum,
    buildSearchName(role),
    buildSearchText(role),
    buildSearchBody(role),
    now,
  ];

  if (existing) {
    if(opts.preserveExisting){
      if(opts.additionalWrites)await db.batch(opts.additionalWrites(existing.id));
      return {id:existing.id,created:false};
    }
    await db
      .prepare(
        `UPDATE cards SET zone=?, author_num_id=?, author_name=?, author_avatar=?, names=?, summaries=?,
           background_url=?, share_image_url=?, landscape_url=?, slug=?, tags=?, talk_num=?, follow_num=?, search_name=?, search_text=?, search_body=?,
           last_synced_at=?, talk_num_prev=?
         WHERE id=?`,
      )
      .bind(...shared, existing.talk_num, existing.id)
      .run();
    return { id: existing.id, created: false };
  }

  const id = String(await ensureCardNumber(db, provider, role.roleId));
  const insert = db
    .prepare(
      `INSERT INTO cards (id, source_role_id, zone, author_num_id, author_name, author_avatar, names, summaries,
         background_url, share_image_url, landscape_url, slug, tags, talk_num, follow_num, search_name, search_text, search_body, last_synced_at,
         talk_num_prev, registered_at, provider, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    // 首次登記把 prev 設成當前值 → trending 從 0 起算。
    // 不這樣的話一張老熱卡剛登記就會用累積總量霸榜。
    .bind(id, role.roleId, ...shared, role.talkNum, now, opts.provider ?? DEFAULT_PROVIDER, opts.status ?? "approved");
  try {
    await db.batch([
      ...(opts.recordRegistration ? [db.prepare("INSERT INTO card_registrations(provider,author_num_id,source_role_id,registered_at,pack_id,device_hash) VALUES (?,?,?,?,?,?)").bind(provider,role.authorNumId,role.roleId,now,opts.packId??null,opts.deviceHash??null)] : []),
      insert,
      ...(opts.additionalWrites?.(id) ?? []),
    ]);
  } catch (error) {
    // 補充包在同一瞬間被另一個請求扣掉：對作者來說一樣是「這週不能再登」，用同一個錯誤碼
    if (/weekly_quota_exceeded|registration_pack_unavailable/.test(String(error))) throw new HttpError(403,'weekly_quota_exceeded');
    throw error;
  }
  return { id, created: true };
}

/** 改審核狀態。只有審核流程（index.ts 的提交、review.ts 的蓋章、同步的比對）會叫它。 */
export async function setCardStatus(db: D1Database, id: string, status: string): Promise<void> {
  await db.prepare("UPDATE cards SET status = ? WHERE id = ?").bind(status, id).run();
}

/** 標記或取消精選。供應商那邊先成功了才會走到這裡，所以這裡只是記時間。 */
export async function setCardFeatured(db: D1Database, cardId: string, featuredAt: number | null): Promise<void> {
  await db.prepare("UPDATE cards SET featured_at = ? WHERE id = ?").bind(featuredAt, cardId).run();
}

// Collect only IDs, then hydrate each match by primary key. CROSS JOIN keeps
// SQLite from starting at cards (or at the provider-wide index) again.
const CARD_ID_MATCHES = `SELECT id FROM cards WHERE id = ?1
  UNION SELECT id FROM cards WHERE source_role_id = ?1
  UNION SELECT id FROM cards WHERE approved_hosted_role_id = ?1`;

export type AccessRow = Pick<CardRow,'id'|'provider'|'source_role_id'|'author_num_id'|'status'|'board_hidden'|
  'public_blocked'|'provider_public_blocked'|'approved_hosted_role_id'|'approved_version_id'|'rating'|
  'comment_revision'|'score_revision'|'num'>;
export type AccessPolicy = Pick<ManagedWork,'work_id'|'epoch'|'access'|'restriction'|'sync_state'|'moderation_revision'|'confirmed_moderation_revision'>;
const ACCESS_COLUMNS = `CAST(c.id AS TEXT) AS id,c.provider,c.source_role_id,c.author_num_id,c.status,c.board_hidden,
  c.public_blocked,c.provider_public_blocked,c.approved_hosted_role_id,c.approved_version_id,c.rating,
  c.comment_revision,c.score_revision,cn.num`;

// Only the immediately paired access check may consume this local fence.
// undefined means no join (legacy identifier), null means no managed policy.
// The live Provider check still runs. Never spread policy columns into a card.
export async function readAccessCard<Full extends boolean = false>(
  db:D1Database,id:string,provider:ProviderId=DEFAULT_PROVIDER,full?:Full,publicLink=false,
) {
  type Row = Full extends true ? CardRow : AccessRow;
  if (!CARD_NUMBER.test(id)) {
    const row = await (publicLink ? getPublicCard : getCard)(db,id,provider);
    return {row:row as Row|null,policy:undefined};
  }
  const columns=full ? SCOPED_CARD_COLUMNS : ACCESS_COLUMNS;
  const joins=full ? `${AUTHOR_JOIN} ${SCOPED_PRESENTATION_JOINS}`
    : 'LEFT JOIN card_numbers cn ON cn.provider=c.provider AND cn.source_role_id=c.source_role_id';
  const match=await db.prepare(`SELECT ${columns},p.work_id AS fence_id,p.epoch AS fence_epoch,
    p.access AS fence_access,p.restriction AS fence_restriction,p.sync_state AS fence_state,
    p.moderation_revision AS fence_revision,p.confirmed_moderation_revision AS fence_confirmed
    FROM cards c ${joins}
    LEFT JOIN managed_work_access p ON p.provider='${DEFAULT_PROVIDER}' AND c.provider=p.provider AND p.source_role_id=c.source_role_id
    WHERE c.id=?`).bind(Number(id)).first<Row & {
      fence_id:string|null;fence_epoch:number;fence_access:ManagedWork['access']|null;fence_restriction:ManagedWork['restriction'];
      fence_state:ManagedWork['sync_state'];fence_revision:number;fence_confirmed:number;
    }>();
  if(!match)return {row:null,policy:undefined};
  const {fence_id:work_id,fence_epoch:epoch,fence_access:access,fence_restriction:restriction,
    fence_state:sync_state,fence_revision:moderation_revision,fence_confirmed:confirmed_moderation_revision,...row}=match;
  // SQLite allows NULL in a TEXT PRIMARY KEY. A joined private row with a
  // missing work ID must still use the original policy check.
  const policy:AccessPolicy|null|undefined=access===null ? null : work_id===null ? undefined :
    {work_id,epoch,access,restriction,sync_state,moderation_revision,confirmed_moderation_revision};
  return {row:row as unknown as Row,policy};
}

/**
 * 找一張卡：卡號（純數字）、上游的卡片 ID、或本站列的 id 都認。
 * 卡號是站內唯一的，不看供應商；另外兩種在兩家會撞號，要帶供應商。
 */
export async function getCard(db: D1Database, id: string, provider: ProviderId = DEFAULT_PROVIDER) {
  if (CARD_NUMBER.test(id)) {
    return await db
      .prepare(`SELECT ${SCOPED_CARD_COLUMNS} FROM cards c ${AUTHOR_JOIN} ${SCOPED_PRESENTATION_JOINS} WHERE c.id = ?`)
      .bind(Number(id))
      .first<CardRow>();
  }
  // Preserve the former provider/zone index order if different identifier types collide.
  return await db
    .prepare(`SELECT ${SCOPED_CARD_COLUMNS} FROM (
      ${CARD_ID_MATCHES}
      UNION SELECT card_id FROM hosting_versions WHERE hosted_revision_id = ?1 AND state = 'approved'
    ) matches CROSS JOIN cards c ON c.id = matches.id ${AUTHOR_JOIN} ${SCOPED_PRESENTATION_JOINS}
    WHERE c.provider = ?2
    ORDER BY c.zone, c.registered_at DESC, c.id LIMIT 1`)
    .bind(id, provider)
    .first<CardRow>();
}

/**
 * 公開卡片入口不受訪客的登入平台限制。本站 ID／卡號全站唯一；舊上游 ID
 * 撞號時才以 provider 消歧。呼叫端仍須檢查審核、封鎖、成人內容與作者權限。
 * 身分綁定的編輯／登記路徑繼續使用 getCard，不可改用這個跨平台查詢。
 */
export async function getPublicCard(db: D1Database, id: string, provider: ProviderId = DEFAULT_PROVIDER) {
  if (CARD_NUMBER.test(id)) return getCard(db, id, provider);
  return await db
    .prepare(`SELECT ${SCOPED_CARD_COLUMNS} FROM (
      ${CARD_ID_MATCHES}
      UNION SELECT v.card_id FROM hosting_replicas r JOIN hosting_versions v ON v.version_id = r.version_id
      WHERE r.hosted_revision_id = ?1 AND r.state = 'ready' AND v.state = 'approved'
    ) matches CROSS JOIN cards c ON c.id = matches.id ${AUTHOR_JOIN} ${SCOPED_PRESENTATION_JOINS}
    ORDER BY (c.id = ?1) DESC, (c.provider = ?2) DESC, c.id LIMIT 1`)
    .bind(id, provider)
    .first<CardRow>();
}

export interface SaveCardTarget {
  id: string;
  source_role_id: string;
  approved_hosted_role_id: string | null;
}

/**
 * 存檔範圍（src/saves.ts）只需要卡片主鍵與兩個既有 role 欄位，不帶作者、榜章、品質與收藏數
 * 等展示查詢，避免每次 save.set 在 D1 主庫上多做 10+ JOIN 與 member_favorites 掃描。
 *
 * 現行的稿件、託管版與副本都對不到時，再看是不是這張卡出過的任何一版（不論狀態）：玩家可能還開著
 * 已被新版取代、或事後改判駁回的頁面，對不回卡的話存檔會落在那一版的 roleId，之後又蓋住卡的那一份。
 */
export async function getCardSaveTarget(db: D1Database, id: string, provider: ProviderId = DEFAULT_PROVIDER): Promise<SaveCardTarget | null> {
  if (CARD_NUMBER.test(id)) {
    return await db
      .prepare("SELECT CAST(c.id AS TEXT) AS id, c.source_role_id, c.approved_hosted_role_id FROM cards c WHERE c.id = ?")
      .bind(Number(id))
      .first<SaveCardTarget>();
  }
  return await db
    .prepare(`SELECT CAST(c.id AS TEXT) AS id, c.source_role_id, c.approved_hosted_role_id FROM (
      SELECT id, 0 AS past FROM (${CARD_ID_MATCHES}
        UNION SELECT v.card_id FROM hosting_replicas r JOIN hosting_versions v ON v.version_id = r.version_id
        WHERE r.hosted_revision_id = ?1 AND r.state = 'ready' AND v.state = 'approved')
      UNION ALL SELECT v.card_id, 1 FROM hosting_versions v WHERE v.provider = ?2 AND v.hosted_revision_id = ?1
      UNION ALL SELECT v.card_id, 1 FROM hosting_replicas r JOIN hosting_versions v ON v.version_id = r.version_id
        WHERE r.hosted_revision_id = ?1 AND r.state = 'ready'
    ) matches CROSS JOIN cards c ON c.id = matches.id
    ORDER BY matches.past, (c.id = ?1) DESC, (c.provider = ?2) DESC, c.id LIMIT 1`)
    .bind(id, provider)
    .first<SaveCardTarget>();
}

/** A source preview can retain a published work's accumulated rounds. */
export function sourceViewTalkCount(row: CardRow, sourceTalkNum: number): number {
  return row.approved_hosted_role_id && !row.public_blocked && !row.provider_public_blocked
    ? row.talk_num
    : sourceTalkNum;
}

/**
 * 尚未登記或過審的卡，從來源平台允許讀取的公開資料組成詳情。
 *
 * 卡號在第一次使用時分配，沒有登記時間，`status: "unlisted"` 讓前端知道這是預覽而不是在榜的卡。
 */
export function previewCard(role: UpstreamRole, lang: string, provider: ProviderId, num: number) {
  return {
    id: String(num),
    num,
    roleId: role.roleId,
    sourceRoleId: role.roleId,
    zone: role.zone,
    provider,
    rating: null,
    ratingDescriptors: [] as string[],
    name: pickLocale(role.names, lang),
    summary: pickLocale(role.summaries, lang),
    names: role.names,
    summaries: role.summaries,
    avatarUrl: role.backgroundUrl || role.avatarUrl,
    backgroundUrl: role.backgroundUrl,
    shareImageUrl: role.shareImageUrl || null,
    landscapeUrl: role.backgroundLandscapeUrl || null,
    slug: role.slug,
    tags: role.tags,
    author: { handle: null as string | null, official: false, accountNumId: role.authorNumId, name: role.authorName, avatar: role.authorAvatar },
    talkNum: role.talkNum,
    followNum: role.followNum,
    trending: 0,
    registeredAt: 0,
    syncedAt: 0,
    status: "unlisted" as const,
  };
}

/** 一個成員的公開作者頁：把他在各家供應商上、登記在本站且在榜的卡彙總。沒有在榜的卡就是 null。 */
export async function getAuthor(db: D1Database, memberId: string, allowNsfw = false, provider: ProviderId = DEFAULT_PROVIDER, excludedCardIds?:readonly number[]) {
  const exclusion=proofExclusion(excludedCardIds);
  const row = await db
    .prepare(
      `SELECT am.handle AS handle, MAX(COALESCE(am.display_name,c.author_name)) AS author_name, MAX(CASE WHEN am.display_name IS NOT NULL THEN am.avatar_url ELSE c.author_avatar END) AS author_avatar,
              MAX(am.is_official) AS is_official, MAX(am.bio) AS bio, MAX(am.cover) AS cover, MAX(am.tip_links) AS tip_links, COUNT(*) AS card_count, SUM(c.talk_num) AS talk_total, MIN(c.registered_at) AS joined_at,
              GROUP_CONCAT(DISTINCT c.provider) AS providers
       FROM cards c INDEXED BY idx_cards_author ${AUTHOR_JOIN}
       WHERE am.id = ? AND ${AUTHOR_CANDIDATES} AND ${NOT_A_COPY("c")} AND ${listed(allowNsfw)} AND c.provider='${DEFAULT_PROVIDER}'
       ${exclusion ? `AND ${exclusion.sql}` : ''}`,
    )
    .bind(memberId,memberId,memberId,...(exclusion ? [exclusion.value] : []))
    .first<{
      handle: string | null;
      is_official: number;
      bio: string;
      cover: string;
      tip_links: string | null;
      author_name: string;
      author_avatar: string;
      card_count: number;
      talk_total: number;
      joined_at: number;
      providers: string | null;
    }>();
  if (!row || !row.card_count) {
    const member=await db.prepare("SELECT handle,display_name AS author_name,avatar_url AS author_avatar,is_official,bio,cover,tip_links,created_at FROM members WHERE id=?").bind(memberId).first<{handle:string;author_name:string;author_avatar:string;is_official:number;bio:string;cover:string;tip_links:string;created_at:number}>();
    return member?{...member,card_count:0,talk_total:0,joined_at:member.created_at,providers:[] as string[]}:null;
  }
  return { ...row, providers: (row.providers ?? "").split(",").filter(Boolean) };
}

export async function unregister(db: D1Database, roleId: string, authorNumId: number, provider: ProviderId = DEFAULT_PROVIDER, env?:Env, token?:string) {
  const row = await db
    .prepare("SELECT id, source_role_id, author_num_id FROM cards WHERE provider = ? AND (source_role_id = ? OR id = ?)")
    .bind(provider, roleId, roleId)
    .first<{ id: string; source_role_id:string; author_num_id: number }>();
  if (!row) throw new HttpError(404, "card not registered");
  if (row.author_num_id !== authorNumId) throw new HttpError(403, "not the author of this card");
  if(provider===DEFAULT_PROVIDER){
    const authorPending=await db.prepare("SELECT 1 FROM author_visibility_operations WHERE source_role_id=? AND state='pending' AND json_extract(intent,'$.targetAccess')='private' LIMIT 1").bind(row.source_role_id).first();
    const p=await managedWork(db,provider,row.source_role_id);
    if(!p||authorPending){
      if(!env||!token)throw new HttpError(503,'visibility_sync_pending');
      const {withdrawLegacyVisibility}=await import('./work-sharing-commands');
      await withdrawLegacyVisibility(env,(await getCard(db,row.id,provider))!,authorNumId,token);
      return;
    }
  }
  const managed=await managedWork(db,provider,row.source_role_id);
  if(managed){
    if(!env||!token)throw new HttpError(503,'visibility_sync_pending');
    // Even an already-private work may have a prepared publication in flight.
    await fenceManagedWork(env,provider,row.source_role_id,'withdraw:'+managed.epoch,'private',{token});
    await finishManagedWithdrawal(db,row.id);
    return;
  }
  // 還在排隊的審核單一併作廢；蓋過章的紀錄留著（那是審核人做過的事，不隨卡片消失）。
  await db.batch([
    db.prepare("DELETE FROM review_snapshots WHERE submission_id IN (SELECT id FROM review_submissions WHERE card_id = ?)").bind(row.id),
    db.prepare("DELETE FROM review_submissions WHERE card_id = ? AND status = 'pending'").bind(row.id),
    db.prepare("DELETE FROM cards WHERE id = ?").bind(row.id),
  ]);
}

/** Only after a confirmed private receipt; never grants or changes PG access. */
export async function finishManagedWithdrawal(db:D1Database,cardId:string,completion:D1PreparedStatement[]=[]):Promise<void>{
 await db.batch([
  // 審核員發起的重新審核留著：作者收回後再公開同一版，重審還在
  db.prepare("UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL WHERE card_id=? AND status='pending' AND reopen_of IS NULL").bind(cardId),
  db.prepare("DELETE FROM review_snapshots WHERE submission_id IN(SELECT id FROM review_submissions WHERE card_id=? AND status='superseded')").bind(cardId),
  db.prepare("UPDATE hosting_seal_jobs SET state='superseded',draft_role_json='{}',fandom_json='{}',updated_at=? WHERE provider=(SELECT provider FROM cards WHERE id=?) AND source_role_id=(SELECT source_role_id FROM cards WHERE id=?) AND state='queued'").bind(Date.now(),cardId,cardId),
  db.prepare("UPDATE hosting_versions SET state='superseded' WHERE submission_id IS NULL AND state IN ('preparing','cancelling','failed') AND work_id IN (SELECT w.id FROM works w JOIN cards c ON c.provider=w.source_provider AND c.source_role_id=w.source_role_id WHERE c.id=?)").bind(cardId),
  db.prepare("UPDATE cards SET status='unshared' WHERE id=?").bind(cardId),
  ...completion,
 ]);
}

/** 排程同步挑最久沒更新的一批。帶著審核狀態與已過審的內容版本，同步順手比對內容有沒有變。 */
export async function dueForSync(db: D1Database, limit: number) {
  const rows = await db
    // Walk the sync order so both fences are checked only until the batch is full.
    .prepare(`SELECT c.id, c.source_role_id, c.talk_num, c.provider, c.status, c.provider_public_epoch, c.reviewed_hash, c.approved_version_id, c.approved_hosted_role_id, c.tags, c.fandom, c.fandom_key, COALESCE(fe.search_text, c.fandom_key) AS fandom_search,
      json_extract(v.public_role,'$.reopenTagsEdited') AS reopen_tags_edited
      FROM cards c INDEXED BY idx_cards_sync_cursor
      LEFT JOIN hosting_versions v ON v.version_id=c.approved_version_id LEFT JOIN fandom_entities fe ON fe.qid=c.fandom_qid
      WHERE c.provider='${DEFAULT_PROVIDER}' AND c.provider_public_blocked=0 AND ${NOT_REVIEWER_DELETED("c.id")}
      ORDER BY c.last_synced_at ASC LIMIT ?`)
    .bind(limit)
    .all<{ id: string; source_role_id: string; talk_num: number; provider: string; status: string; provider_public_epoch:number; reviewed_hash: string; approved_version_id: string|null; approved_hosted_role_id: string|null; tags: string; fandom: string; fandom_key: string; fandom_search: string; reopen_tags_edited: number | null }>();
  return rows.results;
}

/**
 * 同步回寫的語句：把上一輪的 talk_num 挪進 prev，趨勢窗口因此等於一個同步周期。
 *
 * 回傳語句而不是直接執行，呼叫端才能把整批塞進一次 db.batch()——D1 是單寫者，
 * 一筆一個往返的話寫入會變成整個同步的瓶頸（並發抓取反而幫不上忙）。
 */
export function syncStatement(db: D1Database, id: string, prevTalkNum: number, role: UpstreamRole, now: number, expected?: { tags: string; fandom: string; fandom_key: string }) {
  return db
    .prepare(
      // approved_content_hash：讀的是過審的封存版時順手記下它的內容版本（0052）；0052 之前過審的卡靠這裡補齊。
      // 只在讀的確實是過審那一份時寫，供應商沒回版本就保留原值。approved_revision_hash 同理（0055，含作者規則與世界書）。
      `UPDATE cards SET zone=?, author_name=?, author_avatar=?, names=?, summaries=?, background_url=?, share_image_url=?, landscape_url=?,
         slug=?, tags=?, talk_num=?, follow_num=?, search_name=?, search_text=?, search_body=?, talk_num_prev=?, last_synced_at=?,
         approved_content_hash=CASE WHEN approved_hosted_role_id=? THEN COALESCE(?, approved_content_hash) ELSE approved_content_hash END,
         approved_revision_hash=CASE WHEN approved_hosted_role_id=? THEN COALESCE(?, approved_revision_hash) ELSE approved_revision_hash END
       WHERE id=? AND (approved_hosted_role_id IS NULL OR approved_hosted_role_id=?) AND ${NOT_REVIEWER_DELETED("cards.id")}
       ${expected ? "AND approved_hosted_role_id IS NOT NULL AND tags=? AND fandom=? AND fandom_key=?" : ""}`,
    )
    .bind(
      role.zone,
      role.authorName,
      role.authorAvatar,
      JSON.stringify(role.names),
      JSON.stringify(role.summaries),
      role.backgroundUrl || role.avatarUrl,
      role.shareImageUrl || null,
      role.backgroundLandscapeUrl || null,
      role.slug,
      JSON.stringify(role.tags),
      role.talkNum,
      role.followNum,
      buildSearchName(role),
      buildSearchText(role),
      buildSearchBody(role),
      prevTalkNum,
      now,
      role.roleId,
      role.contentHash ?? null,
      role.roleId,
      role.revisionHash ?? null,
      id,
      role.roleId,
      ...(expected ? [expected.tags, expected.fandom, expected.fandom_key] : []),
    );
}


/**
 * 這位作者一共登記了幾張。
 *
 * 「已登記」不能靠掃上游那一頁來數：作者可能有一百多張卡，一頁只看得到二十幾張，
 * 數出來的是「這一頁裡有幾張」而不是「一共有幾張」。本站的 D1 才是登記這件事的權威。
 */
export const SUBMITTED_CARD = `(c.registered_at>0 OR c.approved_version_id IS NOT NULL
 OR EXISTS(SELECT 1 FROM card_registrations r WHERE r.provider=c.provider AND r.source_role_id=c.source_role_id)
 OR EXISTS(SELECT 1 FROM review_submissions s WHERE s.provider=c.provider AND s.card_id=c.id))`;

export async function countByAuthor(db: D1Database, authorNumId: number, provider: ProviderId = DEFAULT_PROVIDER): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM cards c WHERE c.provider = ? AND c.author_num_id = ? AND ${SUBMITTED_CARD} AND ${NOT_REVIEWER_DELETED("c.id")}`)
    .bind(provider, authorNumId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** 這批 roleId 裡，哪些已經登記在本站。永遠直接查庫，不快取——見 src/mine.ts 的說明。 */
export async function registeredAmong(db: D1Database, roleIds: string[], provider: ProviderId = DEFAULT_PROVIDER): Promise<Set<string>> {
  if (!roleIds.length) return new Set();
  const rows = await db
    .prepare(`SELECT source_role_id FROM cards c WHERE c.provider = ? AND c.source_role_id IN (SELECT value FROM json_each(?)) AND ${SUBMITTED_CARD}`)
    .bind(provider, JSON.stringify(roleIds))
    .all<{ source_role_id: string }>();
  return new Set(rows.results.map((r) => r.source_role_id));
}

/**
 * 這一區最常見的標籤。榜單用它做「按類型看」的篩選列——標籤是作者自己打的，
 * 沒有固定分類表，所以「類型」就是大家實際在用的那些詞。
 */
export async function topTags(db: D1Database, zone: Zone | undefined, limit: number, q?: string, offset = 0, excludedCardIds?:readonly number[], indexedCatalog = false) {
  const visible = indexedCatalog ? indexedListed : listed;
  let where = `WHERE ${visible(false)} AND c.provider='${DEFAULT_PROVIDER}' AND ${NOT_A_COPY("c")}`;
  if (zone) where += " AND c.zone IN (?, 'all')";
  const binds: unknown[] = zone ? [zone] : [];
  const exclusion=proofExclusion(excludedCardIds);
  if (exclusion) { where += ` AND ${exclusion.sql}`; binds.push(exclusion.value); }
  // 標籤名存的是作者寫的原文，沒有正規化欄位：用繁簡、大小寫展開的 GLOB 比，一樣互通
  if (q) {
    const pattern = hanziGlob(q);
    if (pattern === null) return [];
    where += " AND j.value GLOB ?"; binds.push(pattern);
  }
  binds.push(limit, offset);
  const rows = await db
    .prepare(
      `${catalogPrefix(indexedCatalog)}SELECT j.value AS tag, COUNT(*) AS n FROM cards c, json_each(c.tags) j ${where}
       GROUP BY j.value ORDER BY n DESC, tag LIMIT ? OFFSET ?`,
    )
    .bind(...binds)
    .all<{ tag: string; n: number }>();
  return rows.results;
}

/** Same tag counts and tie ordering over the public catalog's grouped rows. */
export async function projectedTopTags(db: D1Database, zone: Zone | undefined, limit: number, q?: string, offset = 0) {
  const where = ["g.rating IS NOT 'R'"];
  const binds: unknown[] = [];
  if (zone) {
    where.push("g.zone IN (?, 'all')");
    binds.push(zone);
  }
  if (q) {
    const pattern = hanziGlob(q);
    if (pattern === null) return [];
    where.push("j.value GLOB ?");
    binds.push(pattern);
  }
  const rows = await db.prepare(
    `SELECT j.value AS tag, SUM(g.n) AS n FROM catalog_count_groups g, json_each(g.tag_set) j
     WHERE ${where.join(" AND ")} GROUP BY j.value ORDER BY n DESC, tag LIMIT ? OFFSET ?`,
  ).bind(...binds,limit,offset).all<{ tag: string; n: number }>();
  return rows.results;
}

/**
 * 原作清單：按鍵分組（繁簡、標點不同的寫法算同一個），每組的名字用最多人寫的那一種。
 * 只算一般內容、只算這一區；q 比的是鍵（已正規化），所以查詢字串也先正規化。
 */
export async function rankedFandoms(db: D1Database, zone: Zone | undefined, q?: string, excludedCardIds?:readonly number[], indexedCatalog = false) {
  const visible = indexedCatalog ? indexedListed : listed;
  const where = [visible(false), `c.provider='${DEFAULT_PROVIDER}'`, NOT_A_COPY("c"), "c.fandom_key <> ''"];
  const binds: unknown[] = [];
  addProofExclusions(where,binds,excludedCardIds);
  if (zone) { where.push("c.zone IN (?, 'all')"); binds.push(zone); }
  // q 比的是索引字：對到 Wikidata 的作品是所有語言的名字與別名，自由文字是它的正規形
  if (q) {
    const pattern = boundedSearchPattern(likeTerm(searchForm(q)));
    if (pattern === null) return [];
    where.push(`COALESCE(fe.search_text, c.fandom_key) LIKE ? ESCAPE '\\'`); binds.push(pattern);
  }
  const rows = await db
    // 自由文字同一個鍵有幾種寫法時用最多人寫的那種，平手用最早上榜的那種——清單上的名字才不會隨機跳
    .prepare(`${catalogPrefix(indexedCatalog)}SELECT c.fandom_key AS key, c.fandom AS fandom, fe.labels AS labels, COUNT(*) AS n, MIN(c.registered_at) AS first FROM cards c LEFT JOIN fandom_entities fe ON fe.qid=c.fandom_qid WHERE ${where.join(" AND ")} GROUP BY c.fandom_key, c.fandom ORDER BY n DESC, first ASC`)
    .bind(...binds)
    .all<{ key: string; fandom: string; labels: string | null; n: number; first: number }>();
  const byKey = new Map<string, { key: string; fandom: string; labels?: Record<string, string>; n: number; top: number; first: number }>();
  for (const r of rows.results) {
    const g = byKey.get(r.key);
    if (!g) byKey.set(r.key, { key: r.key, fandom: r.fandom, labels: r.labels ? (JSON.parse(r.labels) as Record<string, string>) : undefined, n: r.n, top: r.n, first: r.first });
    else { g.n += r.n; g.first = Math.min(g.first, r.first); if (r.n > g.top) { g.top = r.n; g.fandom = r.fandom; } }
  }
  // 張數一樣多的，先上榜的在前：清單順序才穩定
  return [...byKey.values()]
    .sort((a, b) => b.n - a.n || a.first - b.first)
    .map(({ key, fandom, labels, n }) => ({ key, fandom, labels, n }));
}

export function fandomPage(rows: Awaited<ReturnType<typeof rankedFandoms>>, lang: string, limit: number, offset: number) {
  return rows
    .slice(offset, offset + limit)
    .map(row => ({ ...row, fandom: row.labels ? fandomLabel(row.labels, lang) || row.fandom : row.fandom }));
}

export async function topFandoms(db: D1Database, zone: Zone | undefined, limit: number, q?: string, offset = 0, lang = "zh", excludedCardIds?:readonly number[], indexedCatalog = false) {
  return fandomPage(await rankedFandoms(db, zone, q, excludedCardIds, indexedCatalog), lang, limit, offset);
}

export interface AuthorRow {
  is_official?: number;
  handle: string | null;
  author_num_id: number;
  author_name: string;
  author_avatar: string;
  card_count: number;
  talk_total: number;
  trending: number;
  joined_at: number;
}

/**
 * 作者榜：把這一區的卡按作者彙總，兩家一起。
 * 數字都是他登記在本站的作品加總，不是他在來源那邊的全部——本站看不到、也不該看到其他的。
 * 一個成員綁了兩家身分就合成一列（am.id）；沒成員列的照「哪家＋數字 ID」分開，兩家撞號不能混。
 */
export async function listAuthors(
  db: D1Database,
  opts: { zone?: Zone; q?: string; sort: "talk" | "cards" | "hot"; limit: number; offset: number; allowNsfw?: boolean; excludedCardIds?:readonly number[] },
) {
  const where = [
    approvedOnBoard("c"),
    `c.provider = '${DEFAULT_PROVIDER}'`,
    `CAST(c.author_num_id AS TEXT) NOT IN (SELECT external_id FROM excluded_authors WHERE provider = '${DEFAULT_PROVIDER}')`,
  ];
  const binds: unknown[] = [];
  addProofExclusions(where,binds,opts.excludedCardIds);
  if (!opts.allowNsfw) where.push(`c.${NOT_ADULT}`);
  if (opts.zone) { where.push("c.zone IN (?, 'all')"); binds.push(opts.zone); }
  const publicCard = `${managedWorkListable("c")} AND ${NOT_A_COPY("c")}`;
  if (opts.q) {
    const pattern = hanziGlob(opts.q);
    if (pattern === null) return { rows: [], hasNext: false };
    // CASE waits until the profile name (or stored name) matches before probing
    // either per-card policy index. The account exclusion is shared by all rows.
    where.push(`CASE WHEN COALESCE(am.display_name,c.author_name) GLOB ? THEN ${publicCard} ELSE 0 END`);
    binds.push(pattern);
  } else {
    where.push(publicCard);
  }
  const orderBy =
    opts.sort === "cards" ? "card_count DESC, talk_total DESC" : opts.sort === "hot" ? "trending DESC, talk_total DESC" : "talk_total DESC, card_count DESC";
  // The display owner prefers the connection. Short-circuit the legacy identity
  // lookup when there is a connection. The exclusion CTE still checks both owners.
  const rows = await db
    .prepare(
      `WITH ${EXCLUDED_AUTHOR_CTES}
       SELECT am.handle AS handle, MAX(am.is_official) AS is_official, c.author_num_id, MAX(COALESCE(am.display_name,c.author_name)) AS author_name, MAX(CASE WHEN am.display_name IS NOT NULL THEN am.avatar_url ELSE c.author_avatar END) AS author_avatar,
              COUNT(*) AS card_count, SUM(c.talk_num) AS talk_total, SUM(MAX(c.hot_score, 0)) AS trending,
              MIN(c.registered_at) AS joined_at
       FROM cards c
       LEFT JOIN members am ON am.id=COALESCE(
         (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
         (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))
       )
       WHERE ${where.join(" AND ")}
       GROUP BY COALESCE(am.id, c.provider || ':' || c.author_num_id) ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    )
    .bind(...binds, opts.limit + 1, opts.offset)
    .all<AuthorRow>();
  const hasNext = rows.results.length > opts.limit;
  return { rows: hasNext ? rows.results.slice(0, opts.limit) : rows.results, hasNext };
}

export const toAuthor = (a: AuthorRow) => ({
  handle: a.handle ?? null,
  official: a.is_official === 1,
  accountNumId: a.author_num_id,
  name: a.author_name,
  avatar: a.author_avatar,
  cardCount: a.card_count,
  talkTotal: a.talk_total ?? 0,
  trending: a.trending ?? 0,
  joinedAt: a.joined_at,
});
