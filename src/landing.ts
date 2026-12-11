import { NOT_A_COPY, decorateCardRows, listCardIds, listCardRowsByIds, listed, toDiscoveryCard } from "./cards";
import { filterPublicRows } from "./work-read";
import { bumpOp } from "./ops-metrics";
import { ADULT_TAG_KEYS, tagNamesFor } from "../shared/tag-catalog";
import { LANDING_TITLE_WORDS } from "../shared/landing-title-words";
import { DEFAULT_PROVIDER } from "./providers";
import { ZONES, type Zone } from "./upstream";
import type { Env } from "./types";

/**
 * 介紹頁的卡牆（任務 2026-12-11-landing-page）。
 *
 * 來源是月榜與總榜的全年齡卡，一張月榜、一張總榜交錯、去重（owner 12/11 第五次意見：總榜的封面都不會難看，
 * 穿插月榜帶進新鮮的；只用封面，不放遊玩畫面）。桌機約 30 張、手機取前 12 張。
 * 一天定一次名單，訪客看到同一批；名單只存卡號，讀取時每張再判一次目前資格，
 * 所以下架、檢舉、封面標記、後台排除都不必等到隔天，也不必清名單。
 *
 * 回應只給卡號、卡名、封面：介紹頁是給沒登入的人看的，不需要作者、標籤、統計這些欄位。
 */
export const LANDING_SHOW = 30;
/** 少於這麼多張，介紹頁整面牆不畫（ui.md §6）；每日建名單時記成 few */
export const LANDING_MIN = 12;
/** 每日名單多留幾張：當天被排除或下架的卡讀取時會被濾掉，留餘量才補得回 30 張 */
const LANDING_KEEP = 40;
/** 月榜、總榜各要的候選數；過濾後兩邊加起來通常遠多於 LANDING_KEEP */
const CANDIDATES = 80;
const DAY_MS = 86_400_000;
/** 名單的日界以台北時間為準（跟榜單結算同一天） */
const TAIPEI_MS = 8 * 3_600_000;
const LIST_TTL = 2 * 86_400;
/** 讀取結果在邊緣停留的秒數：排除與下架最遲這麼久後生效 */
export const LANDING_EDGE_TTL = 300;

export const landingDay = (now: number) => new Date(now + TAIPEI_MS).toISOString().slice(0, 10);
const listKey = (zone: Zone, day: string) => `landing:showcase:v2:${zone}:${day}`;

/** 成人類型（含 R18G、重口味）的五語名字：有其中任何一個標籤的卡都不上介紹頁 */
const adultTagNames = () => [...new Set([...ADULT_TAG_KEYS].flatMap((key) => tagNamesFor(key) ?? []))];
/** 資格查詢用的小寫版：作者自訂標籤只去頭尾空白、不改大小寫，比對時兩邊都轉小寫 */
const adultTagNamesLower = () => [...new Set(adultTagNames().map((name) => name.trim().toLowerCase()))];

/**
 * 介紹頁的資格（除了「在榜、公開、不是測試作者、託管作品可列」這組榜單本身的條件）：
 * 全年齡且沒有分級描述（情節標示）、沒有成人類型標籤、卡名（任一語）不含露骨字眼、封面沒有敏感標記、沒有未結的檢舉、沒有未結的處置案、沒有被後台排除。
 * 卡名用 json_each 取值再比對，JSON 裡若存成 \u 跳脫也解得開；lower() 只轉 ASCII，字表本身已是小寫。
 */
const LANDING_ELIGIBLE = `c.rating = 'G'
 AND (c.rating_descriptors IS NULL OR c.rating_descriptors IN ('', '[]'))
 AND NOT EXISTS (SELECT 1 FROM json_each(c.tags) t WHERE lower(trim(t.value)) IN (SELECT value FROM json_each(?)))
 AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(c.names) THEN c.names ELSE '{}' END) nm, json_each(?) w WHERE instr(lower(nm.value), w.value) > 0)
 AND NOT EXISTS (SELECT 1 FROM card_numbers n WHERE n.num = c.id AND (n.cover_author_sensitive = 1 OR n.cover_review_sensitive = 1))
 AND NOT EXISTS (SELECT 1 FROM card_report_groups g WHERE g.card_id = c.id AND g.closed_at IS NULL)
 AND NOT EXISTS (SELECT 1 FROM moderation_cases m WHERE m.provider = c.provider AND m.source_role_id = c.source_role_id AND m.status IN ('pending', 'disputed'))`;
const NOT_EXCLUDED = `NOT EXISTS (SELECT 1 FROM landing_exclusions x WHERE x.card_id = c.id)`;

/**
 * 依序保留仍然符合資格的卡號（候選順序不變）。
 * 卡號轉成整數、供應商條件前加 `+`：不然查詢規劃會改走供應商索引把整個供應商的卡掃一遍，
 * 這樣才是逐張按卡號找（EXPLAIN QUERY PLAN：idx_cards_status (status=? AND rowid=?)）。
 */
export async function eligibleLandingIds(db: D1Database, ids: string[], opts: { ignoreExclusion?: boolean } = {}): Promise<string[]> {
  if (!ids.length) return [];
  const { results } = await db.prepare(
    `SELECT CAST(c.id AS TEXT) AS id FROM cards c
     WHERE c.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))
     AND ${listed(false)} AND ${NOT_A_COPY("c")} AND +c.provider = '${DEFAULT_PROVIDER}'
     AND ${LANDING_ELIGIBLE}${opts.ignoreExclusion ? "" : ` AND ${NOT_EXCLUDED}`}`,
  ).bind(JSON.stringify(ids), JSON.stringify(adultTagNamesLower()), JSON.stringify(LANDING_TITLE_WORDS)).all<{ id: string }>();
  const ok = new Set(results.map((r) => r.id));
  return ids.filter((id) => ok.has(id));
}

/** 今天的名單：月榜（近 30 天上榜、照累計熱度）前段，不足 12 張再接總榜 */
export async function buildLandingList(env: Env, zone: Zone, now: number): Promise<string[]> {
  const base = { sort: "hot" as const, zone, maxRating: "G" as const, excludeTags: adultTagNames(), allowNsfw: false, limit: CANDIDATES, offset: 0, skipCount: true };
  const [month, all] = await Promise.all([
    listCardIds(env.DB, { ...base, since: now - 30 * DAY_MS, boardWindow: "month" }),
    listCardIds(env.DB, base),
  ]);
  const [monthIds, allIds] = await Promise.all([
    eligibleLandingIds(env.DB, month.rows.map((r) => String(r.id))),
    eligibleLandingIds(env.DB, all.rows.map((r) => String(r.id))),
  ]);
  // 月榜一張、總榜一張交錯；已經放過的跳過，一邊用完就接另一邊
  const ids: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; ids.length < LANDING_KEEP && (i < monthIds.length || i < allIds.length); i++) {
    for (const id of [monthIds[i], allIds[i]]) {
      if (id && !seen.has(id) && ids.length < LANDING_KEEP) { seen.add(id); ids.push(id); }
    }
  }
  return ids;
}

function parseList(saved: string | null): string[] | null {
  if (!saved) return null;
  try {
    const ids = JSON.parse(saved) as unknown;
    return Array.isArray(ids) && ids.every((id) => typeof id === "string") ? ids : null;
  } catch { return null; }
}

/**
 * 今天的名單；每日排程（台北 00:23，榜單結算之後）還沒寫好時先沿用昨天那份，
 * 一天只換一次，也不讓第一位訪客拿結算前的資料去建。兩份都沒有才當場建。
 */
async function readList(env: Env, zone: Zone, now: number): Promise<string[]> {
  for (const day of [landingDay(now), landingDay(now - DAY_MS)]) {
    const ids = parseList(await env.CACHE.get(listKey(zone, day)).catch(() => null));
    if (ids) return ids;
  }
  return refreshLandingList(env, zone, now);
}

/** 建今天的名單並存起來（每日排程與名單缺漏時共用） */
export async function refreshLandingList(env: Env, zone: Zone, now: number): Promise<string[]> {
  try {
    const ids = await buildLandingList(env, zone, now);
    await env.CACHE.put(listKey(zone, landingDay(now)), JSON.stringify(ids), { expirationTtl: LIST_TTL });
    await bumpOp(env.DB, "landing_showcase", "build", ids.length < LANDING_MIN ? "few" : "success");
    return ids;
  } catch (error) {
    await bumpOp(env.DB, "landing_showcase", "build", "error");
    throw error;
  }
}

export interface LandingCard { id: string; name: string; cover: string }

/** 介紹頁要畫的卡：今天的名單逐張重判資格與公開狀態，取前 18 張 */
export async function landingShowcase(env: Env, zone: Zone, lang: string, now: number): Promise<LandingCard[]> {
  const ids = await eligibleLandingIds(env.DB, await readList(env, zone, now));
  const rows = await listCardRowsByIds(env.DB, ids);
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const ordered = ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
  const visible = (await filterPublicRows(env, ordered, "list")).rows;
  const cards = (await decorateCardRows(env.DB, visible)).map((r) => toDiscoveryCard(r, lang));
  return cards
    .filter((card) => !!card.avatarUrl && !card.coverSensitive && card.rating === "G")
    .slice(0, LANDING_SHOW)
    .map((card) => ({ id: card.id, name: card.name, cover: card.avatarUrl as string }));
}

/** 邊緣快取的鍵：語區、卡名語言（跟榜單一樣是 zh／en／ja／ko）、台北日期 */
export const landingEdgeKey = (zone: Zone, lang: Zone, now: number) =>
  new Request(`https://landing.cache/v1/landing/cards?zone=${zone}&lang=${lang}&day=${landingDay(now)}`);

/** 清掉本機房今天的卡牆回應（後台排除或放回時用） */
export async function dropLandingEdge(now: number): Promise<void> {
  const cache = await caches.open("landing");
  await Promise.all(ZONES.flatMap((zone) => ZONES.map((lang) => cache.delete(landingEdgeKey(zone, lang, now)))));
}
