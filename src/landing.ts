import { NOT_A_COPY, decorateCardRows, listCardIds, listCardRowsByIds, listed, toDiscoveryCard } from "./cards";
import { filterPublicRows } from "./work-read";
import { bumpOp } from "./ops-metrics";
import { ADULT_TAG_KEYS, tagNamesFor } from "../shared/tag-catalog";
import { DEFAULT_PROVIDER } from "./providers";
import { ZONES, type Zone } from "./upstream";
import type { Env } from "./types";

/**
 * 介紹頁的卡牆（任務 2026-12-11-landing-page）。
 *
 * 來源是月榜前段的全年齡卡，不足再補總榜（owner 12/11：沉澱一個月還在頭部的卡，大概率沒有問題）。
 * 一天定一次名單，訪客看到同一批；名單只存卡號，讀取時每張再判一次目前資格，
 * 所以下架、檢舉、封面標記、後台排除都不必等到隔天，也不必清名單。
 *
 * 回應只給卡號、卡名、封面：介紹頁是給沒登入的人看的，不需要作者、標籤、統計這些欄位。
 */
export const LANDING_SHOW = 18;
/** 卡名照介面語言出；邊緣快取依這幾種分開 */
export const LANDING_LOCALES = ["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const;
/** 每日名單多留幾張：當天被排除或下架的卡讀取時會被濾掉，留餘量才補得回 18 張 */
const LANDING_KEEP = 30;
/** 一次向榜單要的候選數。月榜過濾後通常剩一半以上 */
const CANDIDATES = 80;
/** 月榜剩下的卡少於這個數才去補總榜 */
const FILL_BELOW = 12;
const DAY_MS = 86_400_000;
/** 名單的日界以台北時間為準（跟榜單結算同一天） */
const TAIPEI_MS = 8 * 3_600_000;
const LIST_TTL = 2 * 86_400;
/** 讀取結果在邊緣停留的秒數：排除與下架最遲這麼久後生效 */
export const LANDING_EDGE_TTL = 300;

export const landingDay = (now: number) => new Date(now + TAIPEI_MS).toISOString().slice(0, 10);
const listKey = (zone: Zone, day: string) => `landing:showcase:v1:${zone}:${day}`;

/** 成人類型（含 R18G、重口味）的五語名字：有其中任何一個標籤的卡都不上介紹頁 */
const adultTagNames = () => [...new Set([...ADULT_TAG_KEYS].flatMap((key) => tagNamesFor(key) ?? []))];

/**
 * 介紹頁的資格（除了「在榜、公開、不是測試作者、託管作品可列」這組榜單本身的條件）：
 * 全年齡、沒有成人類型標籤、封面沒有敏感標記、沒有未結的檢舉、沒有未結的處置案、沒有被後台排除。
 */
const LANDING_ELIGIBLE = `c.rating = 'G'
 AND NOT EXISTS (SELECT 1 FROM json_each(c.tags) t WHERE t.value IN (SELECT value FROM json_each(?)))
 AND NOT EXISTS (SELECT 1 FROM card_numbers n WHERE n.num = c.id AND (n.cover_author_sensitive = 1 OR n.cover_review_sensitive = 1))
 AND NOT EXISTS (SELECT 1 FROM card_report_groups g WHERE g.card_id = c.id AND g.closed_at IS NULL)
 AND NOT EXISTS (SELECT 1 FROM moderation_cases m WHERE m.provider = c.provider AND m.source_role_id = c.source_role_id AND m.status IN ('pending', 'disputed'))
 AND NOT EXISTS (SELECT 1 FROM landing_exclusions x WHERE x.card_id = c.id)`;

/** 依序保留仍然符合資格的卡號（候選順序不變） */
export async function eligibleLandingIds(db: D1Database, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const { results } = await db.prepare(
    `SELECT CAST(c.id AS TEXT) AS id FROM cards c
     WHERE c.id IN (SELECT value FROM json_each(?))
     AND ${listed(false)} AND ${NOT_A_COPY("c")} AND c.provider = '${DEFAULT_PROVIDER}'
     AND ${LANDING_ELIGIBLE}`,
  ).bind(JSON.stringify(ids), JSON.stringify(adultTagNames())).all<{ id: string }>();
  const ok = new Set(results.map((r) => r.id));
  return ids.filter((id) => ok.has(id));
}

/** 今天的名單：月榜（近 30 天上榜、照累計熱度）前段，不足 12 張再接總榜 */
export async function buildLandingList(env: Env, zone: Zone, now: number): Promise<{ ids: string[]; filled: boolean }> {
  const base = { sort: "hot" as const, zone, maxRating: "G" as const, excludeTags: adultTagNames(), allowNsfw: false, limit: CANDIDATES, offset: 0, skipCount: true };
  const month = await listCardIds(env.DB, { ...base, since: now - 30 * DAY_MS, boardWindow: "month" });
  let ids = await eligibleLandingIds(env.DB, month.rows.map((r) => String(r.id)));
  const filled = ids.length < FILL_BELOW;
  if (filled) {
    const hot = await listCardIds(env.DB, base);
    const more = await eligibleLandingIds(env.DB, hot.rows.map((r) => String(r.id)).filter((id) => !ids.includes(id)));
    ids = [...ids, ...more];
  }
  return { ids: ids.slice(0, LANDING_KEEP), filled };
}

async function readList(env: Env, zone: Zone, now: number): Promise<string[]> {
  const key = listKey(zone, landingDay(now));
  const saved = await env.CACHE.get(key).catch(() => null);
  if (saved) {
    try {
      const ids = JSON.parse(saved) as unknown;
      if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) return ids;
    } catch { /* 壞掉的名單當沒有，重建 */ }
  }
  return refreshLandingList(env, zone, now);
}

/** 建今天的名單並存起來（每日排程與名單缺漏時共用） */
export async function refreshLandingList(env: Env, zone: Zone, now: number): Promise<string[]> {
  try {
    const { ids, filled } = await buildLandingList(env, zone, now);
    await env.CACHE.put(listKey(zone, landingDay(now)), JSON.stringify(ids), { expirationTtl: LIST_TTL });
    await bumpOp(env.DB, "landing_showcase", "build", ids.length < 4 ? "few" : filled ? "filled" : "month");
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

/** 邊緣快取的鍵：語區、介面語言、台北日期 */
export const landingEdgeKey = (zone: Zone, locale: string, now: number) =>
  new Request(`https://landing.cache/v1/landing/cards?zone=${zone}&lang=${locale}&day=${landingDay(now)}`);

/** 清掉本機房今天的卡牆回應（後台排除或放回時用） */
export async function dropLandingEdge(now: number): Promise<void> {
  const cache = await caches.open("landing");
  await Promise.all(ZONES.flatMap((zone) => LANDING_LOCALES.map((locale) => cache.delete(landingEdgeKey(zone, locale, now)))));
}
