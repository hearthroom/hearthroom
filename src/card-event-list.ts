import { eventPhase, type EntryMode, type EventKind, type EventPhase } from "../shared/card-events";
import { visibleCardTags } from "../shared/tag-catalog";
import { imageUrl, LOCALES, type Locale, type Localized } from "./blog";
import { listEvents, NOT_DELETED, type CardEvent } from "./card-events";
import { decorateCardRows, listCardRowsByIds, toDiscoveryCard } from "./cards";
import { snapshot } from "./snapshot-cache";
import type { Env } from "./types";
import { PUBLIC_CARD } from "./xmas-pick";

/**
 * 賽事公開名單：只存一份不分讀者的快照（含成人卡與旗標），讀取時再依讀者的成人開關與各組放出時間過濾。
 * 所以「放出了沒有」不能烤進快照（它活 10 分鐘），成人卡、標籤與數量也都在讀取時才決定。
 */
export type EventSort = "heat" | "favorites" | "talks" | "rank";
export interface EventSummary {
  id: string; kind: EventKind; entryMode: EntryMode; phase: EventPhase; title: string; intro: string; bannerUrl: string | null;
  signupUntil: number | null; contentUntil: number | null; groups: { no: number; releaseAt: number }[];
  entered: number; publicCards: number; scoreDays: number; rehearsal: boolean;
}
type Item = { id: number; heat: number; favorites: number; talks: number; adult: boolean; tags: string[]; group: number | null; rank: number | null; publishedAt: number };
type Viewer = { revision: number; lang: string; allowNsfw: boolean };
type Ctx = Pick<ExecutionContext, "waitUntil">;

const MAX_TAGS = 50;
/** 圣诞的名次存在這個活動鍵下（xmas-pick.ts 的 EVENT）。 */
const XMAS_AWARDS = "xmas2026";

const cardLang = (lang: string) => (["en", "ja", "ko"].includes(lang) ? lang : "zh");
const locale = (lang: string): Locale => (LOCALES.includes(lang as Locale) ? (lang as Locale) : "zh-Hant");
const text = (v: Localized, lang: string) => v[locale(lang)] ?? v["zh-Hant"] ?? Object.values(v)[0] ?? "";

const COLUMNS = `c.id, c.heat, c.talk_num AS talks, c.rating IS 'R' AS adult, c.tags,
  (SELECT COUNT(*) FROM member_favorites mf WHERE mf.card_id = c.id) AS favorites`;
type Row = { id: number; heat: number; talks: number; adult: number; tags: string; favorites: number; at: number; grp: number | null; rank: number | null };
const toItem = (r: Row): Item => ({
  id: r.id, heat: r.heat, favorites: r.favorites, talks: r.talks, adult: !!r.adult, tags: JSON.parse(r.tags) as string[],
  group: r.grp, rank: r.rank, publishedAt: r.at,
});

/** 整屆名單，含未放出的組與成人卡。CROSS JOIN 讓發布時間索引當外層迴圈，不掃整張 cards。 */
async function load(db: D1Database, event: CardEvent): Promise<Item[]> {
  if (event.entryMode === "window") {
    if (event.windowFrom === null || event.windowUntil === null) return [];
    const { results } = await db.prepare(`SELECT ${COLUMNS}, p.published_at AS at, NULL AS grp, a.rank AS rank
      FROM rank_publications p CROSS JOIN cards c ON c.id = p.card_id
      LEFT JOIN event_pick_awards a ON a.card_id = c.id AND a.event = ?3
      WHERE p.published_at >= ?1 AND p.published_at < ?2 AND ${PUBLIC_CARD}`).bind(event.windowFrom, event.windowUntil, XMAS_AWARDS).all<Row>();
    return results.map(toItem);
  }
  if (event.rehearsal) return [];
  const { results } = await db.prepare(`SELECT ${COLUMNS}, c.registered_at AS at, e.group_no AS grp, NULL AS rank
    FROM card_event_entries e CROSS JOIN cards c ON c.provider = e.provider AND c.source_role_id = e.source_role_id
    WHERE e.event_id = ? AND e.state = 'entered' AND e.group_no IS NOT NULL AND ${NOT_DELETED("e")} AND ${PUBLIC_CARD}`).bind(event.id).all<Row>();
  return results.map(toItem);
}

/** 這一刻讀者看得到的卡：成人門、報名制的組要已放出且不是演練。 */
async function visible(env: Env, event: CardEvent, v: Viewer, now: number, ctx?: Ctx): Promise<Item[]> {
  const { value } = await snapshot(env, ["card-event-roster-v1", event.id, event.revision, v.revision], 600, () => load(env.DB, event), ctx);
  const releaseOf = new Map(event.groups.map((g) => [g.no, g.releaseAt]));
  const released = (i: Item) => event.entryMode === "window" || (!event.rehearsal && i.group !== null && (releaseOf.get(i.group) ?? Infinity) <= now);
  return value.filter((i) => (v.allowNsfw || !i.adult) && released(i));
}

export async function eventSummaries(env: Env, revision: number, lang: string, allowNsfw: boolean, now: number, ctx?: Ctx): Promise<{ items: EventSummary[]; current: string | null }> {
  const events = (await listEvents(env.DB)).filter((e) => e.state !== "draft");
  const signups = events.filter((e) => e.entryMode === "signup").map((e) => e.id);
  // 報名人數不分讀者；60 秒快照，免得每次開列表都數一次報名列。
  const { value: entered } = await snapshot(env, ["card-event-entered-v1", signups], 60, async () => {
    const { results } = await env.DB.prepare(`SELECT e.event_id, COUNT(*) AS n FROM card_event_entries e
      WHERE e.event_id IN (SELECT value FROM json_each(?)) AND e.state = 'entered' AND ${NOT_DELETED("e")} GROUP BY e.event_id`)
      .bind(JSON.stringify(signups)).all<{ event_id: string; n: number }>();
    return Object.fromEntries(results.map((r) => [r.event_id, r.n]));
  }, ctx);
  const items = await Promise.all(events.map(async (e): Promise<EventSummary> => {
    const publicCards = (await visible(env, e, { revision, lang, allowNsfw }, now, ctx)).length;
    return {
      id: e.id, kind: e.kind, entryMode: e.entryMode, phase: eventPhase(e, now), title: text(e.title, lang), intro: text(e.intro, lang), bannerUrl: imageUrl(e.bannerKey),
      signupUntil: e.signupUntil, contentUntil: e.contentUntil, groups: e.groups,
      // 窗口制沒有報名這一步：進名單就是公開的卡，人數跟著成人門走。
      entered: e.entryMode === "window" ? publicCards : entered[e.id] ?? 0, publicCards, scoreDays: e.scoreDays, rehearsal: e.rehearsal,
    };
  }));
  return { items, current: (items.find((i) => i.publicCards > 0) ?? items[0])?.id ?? null };
}

const NO_RANK = 1e9;
const sorts: Record<EventSort, (a: Item, b: Item) => number> = {
  heat: (a, b) => b.heat - a.heat,
  favorites: (a, b) => b.favorites - a.favorites,
  talks: (a, b) => b.talks - a.talks,
  // 沒名次的排在有名次的後面，彼此按熱度
  rank: (a, b) => (a.rank ?? NO_RANK) - (b.rank ?? NO_RANK) || b.heat - a.heat,
};

export async function eventCards(
  env: Env, event: CardEvent, q: { sort?: EventSort; group?: number; tag?: string; offset: number; limit: number }, viewer: Viewer, ctx?: Ctx,
): Promise<{ items: { card: ReturnType<typeof toDiscoveryCard>; group: number | null; rank: number | null }[]; total: number; tags: string[]; ranked: boolean }> {
  const seen = await visible(env, event, viewer, Date.now(), ctx);
  const inGroup = q.group === undefined ? seen : seen.filter((i) => i.group === q.group);
  const tagsOf = (i: Item) => visibleCardTags(i.tags, viewer.allowNsfw);
  const counts = new Map<string, number>();
  for (const i of inGroup) for (const t of new Set(tagsOf(i))) counts.set(t, (counts.get(t) ?? 0) + 1);
  const tags = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_TAGS).map(([t]) => t);
  const matched = q.tag === undefined ? inGroup : inGroup.filter((i) => tagsOf(i).includes(q.tag!));
  // 預設排序看整組有沒有名次，不看選了哪個標籤：換標籤時預設不會在名次與熱度之間跳。也回給前端，它才知道現在是哪一種。
  const ranked = inGroup.some((i) => i.rank !== null);
  const sort = q.sort ?? (ranked ? "rank" : "heat");
  matched.sort((a, b) => sorts[sort](a, b) || b.publishedAt - a.publishedAt || b.id - a.id);
  const page = matched.slice(q.offset, q.offset + q.limit);
  const lang = cardLang(viewer.lang);
  const ids = page.map((i) => String(i.id));
  const { value: cards } = await snapshot(env, ["card-event-cards-v1", viewer.revision, lang, viewer.allowNsfw, ids], 600, async () => {
    const rows = await decorateCardRows(env.DB, await listCardRowsByIds(env.DB, ids));
    return rows.map((r) => { const card = toDiscoveryCard(r, lang); return { ...card, tags: visibleCardTags(card.tags, viewer.allowNsfw) }; });
  }, ctx);
  const byId = new Map(cards.map((c) => [c.id, c]));
  return { items: page.flatMap((i) => { const card = byId.get(String(i.id)); return card ? [{ card, group: i.group, rank: i.rank }] : []; }), total: matched.length, tags, ranked };
}
