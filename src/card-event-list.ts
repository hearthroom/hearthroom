import { eventPhase, nextBoundary, type EntryMode, type EventKind, type EventPhase } from "../shared/card-events";
import { XMAS_2026 } from "../shared/xmas-2026";
import { ADULT_TAG_KEYS, TAG_CATALOG, tagNamesFor, visibleCardTags } from "../shared/tag-catalog";
import { imageUrl, LOCALES, type Locale, type Localized } from "./blog";
import { listEvents, NOT_DELETED, type CardEvent } from "./card-events";
import { decorateCardRows, listCardRowsByIds, toDiscoveryCard } from "./cards";
import { snapshot } from "./snapshot-cache";
import type { Env } from "./types";
import { awardsReview, PUBLIC_CARD } from "./event-awards";

/**
 * 賽事公開名單：只存一份不分讀者的快照（含成人卡與旗標），讀取時再依讀者的成人開關與各組放出時間過濾。
 * 所以「放出了沒有」不能烤進快照（它活 10 分鐘），成人卡、標籤與數量也都在讀取時才決定。
 */
export type EventSort = "heat" | "favorites" | "talks" | "rank";
export interface EventSummary {
  id: string; kind: EventKind; entryMode: EntryMode; phase: EventPhase; title: string; intro: string; bannerUrl: string | null;
  /** 報名制是開始報名、窗口制是開始收卡 */
  startsAt: number | null; signupUntil: number | null; contentUntil: number | null; contentResumeAt?: number | null; groups: { no: number; releaseAt: number }[];
  entered: number; publicCards: number; scoreDays: number; rehearsal: boolean;
  /** 結算了、名次還在核對；公布後就沒有這個欄位。 */
  awardsReview?: { expectedAt: number | null };
}
type Item = { id: number; heat: number; favorites: number; talks: number; adult: boolean; tags: string[]; group: number | null; rank: number | null; publishedAt: number };
type Viewer = { revision: number; lang: string; allowNsfw: boolean };
type Ctx = Pick<ExecutionContext, "waitUntil">;

/** 作者用哪一種語言寫的都算同一個類型；目錄外的字不是類型（shared/tag-catalog）。 */
const KEY_OF = new Map(TAG_CATALOG.flatMap((e) => Object.values(e.names).map((name) => [name, e.key] as const)));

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
    const { results } = await db.prepare(`SELECT ${COLUMNS}, p.published_at AS at, NULL AS grp, NULL AS rank
      FROM rank_publications p CROSS JOIN cards c ON c.id = p.card_id
      WHERE p.published_at >= ?1 AND p.published_at < ?2 AND ${PUBLIC_CARD}`).bind(event.windowFrom, event.windowUntil).all<Row>();
    return results.map(toItem);
  }
  if (event.rehearsal) return [];
  const { results } = await db.prepare(`SELECT ${COLUMNS}, c.registered_at AS at, e.group_no AS grp, a.rank AS rank
    FROM card_event_entries e CROSS JOIN cards c ON c.provider = e.provider AND c.source_role_id = e.source_role_id
    LEFT JOIN event_pick_awards a ON a.card_id=c.id AND a.event=e.event_id
    WHERE e.event_id = ? AND e.state = 'entered' AND e.group_no IS NOT NULL AND ${NOT_DELETED("e")} AND ${PUBLIC_CARD}`).bind(event.id).all<Row>();
  return results.map(toItem);
}

/** 這一刻讀者看得到的卡：成人門、報名制的組要已放出且不是演練。 */
async function visible(env: Env, event: CardEvent, v: Viewer, now: number, ctx?: Ctx): Promise<Item[]> {
  const { value } = await snapshot(env, ["card-event-roster-v2", event.id, event.revision, v.revision, event.groups.filter(g => g.releaseAt <= now).length], 600, () => load(env.DB, event), ctx);
  const releaseOf = new Map(event.groups.map((g) => [g.no, g.releaseAt]));
  const released = (i: Item) => event.entryMode === "window" || (!event.rehearsal && i.group !== null && (releaseOf.get(i.group) ?? Infinity) <= now);
  return value.filter((i) => (v.allowNsfw || !i.adult) && released(i));
}

export async function eventSummaries(env: Env, revision: number, lang: string, allowNsfw: boolean, now: number, ctx?: Ctx): Promise<{ items: EventSummary[]; current: string | null; now: number; nextAt: number | null }> {
  const events = (await listEvents(env.DB)).filter((e) => e.state !== "draft");
  // 開賽時可能還在逐張確認發布。先查佇列，避免讀到空名單後直到活動結束都不再更新。
  const releasing = await env.DB.prepare("SELECT 1 FROM card_event_release_queue WHERE release_at<=? LIMIT 1").bind(now).first();
  const signups = events.filter((e) => e.entryMode === "signup").map((e) => e.id);
  // 報名人數不分讀者；60 秒快照，免得每次開列表都數一次報名列。
  const { value: entered } = await snapshot(env, ["card-event-entered-v1", signups, revision], 60, async () => {
    const { results } = await env.DB.prepare(`SELECT e.event_id, COUNT(*) AS n FROM card_event_entries e
      WHERE e.event_id IN (SELECT value FROM json_each(?)) AND e.state = 'entered' AND ${NOT_DELETED("e")} GROUP BY e.event_id`)
      .bind(JSON.stringify(signups)).all<{ event_id: string; n: number }>();
    return Object.fromEntries(results.map((r) => [r.event_id, r.n]));
  }, ctx);
  const items = await Promise.all(events.map(async (e): Promise<EventSummary> => {
    const [list, review] = await Promise.all([visible(env, e, { revision, lang, allowNsfw }, now, ctx), awardsReview(env.DB, e, now)]), publicCards = list.length;
    return {
      id: e.id, kind: e.kind, entryMode: e.entryMode, phase: eventPhase(e, now), title: text(e.title, lang), intro: text(e.intro, lang), bannerUrl: imageUrl(e.bannerKey),
      startsAt: e.entryMode === "window" ? e.windowFrom : e.signupFrom, signupUntil: e.signupUntil, contentUntil: e.contentUntil, contentResumeAt: e.contentResumeAt, groups: e.groups,
      // 窗口制沒有報名這一步：進名單就是公開的卡，人數跟著成人門走。
      entered: e.entryMode === "window" ? publicCards : entered[e.id] ?? 0, publicCards, scoreDays: e.scoreDays, rehearsal: e.rehearsal,
      ...(review ? { awardsReview: review } : {}),
    };
  }));
  // 階段照伺服器的 now 算；前端拿同一個 now 看「已放出幾組」，到 nextAt 再來讀一次
  const next = events.map((e) => nextBoundary(e, now)).filter((t) => t !== null);
  if (releasing) next.push(now + 30_000);
  // 到了結算時間，活動頁要換成「名次核對中」
  const settle = Date.parse(XMAS_2026.pick.settle);
  if (settle > now && events.some((e) => e.id === XMAS_2026.pick.eventId)) next.push(settle);
  return { items, current: (items.find((i) => i.publicCards > 0) ?? items[0])?.id ?? null, now, nextAt: next.length ? Math.min(...next) : null };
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
  env: Env, events: CardEvent[], q: { sort?: EventSort; group?: number; tag?: string; offset: number; limit: number }, viewer: Viewer, ctx?: Ctx,
): Promise<{ items: { card: ReturnType<typeof toDiscoveryCard>; group: number | null; rank: number | null }[]; total: number; tags: string[]; ranked: boolean }> {
  // 每屆先套用放出時間與讀者權限，再合併去重、排序和分頁。不同屆的組號與名次不能混用。
  const now = Date.now();
  const lists = await Promise.all(events.map(e => visible(env, e, viewer, now, ctx)));
  const seen = lists.length === 1 ? lists[0]! : Array.from(
    new Map(lists.flat().map(i => [i.id, i])).values(), i => ({ ...i, group: null, rank: null }),
  );
  const inGroup = q.group === undefined ? seen : seen.filter((i) => i.group === q.group);
  // 標籤照榜單的類型目錄算，回的、收的都是鍵；沒開成人內容的人看不到成人類型，拿鍵來問也是空的
  const allowed = (key: string) => viewer.allowNsfw || !ADULT_TAG_KEYS.has(key);
  const counts = new Map<string, number>();
  for (const i of inGroup) for (const k of new Set(i.tags.map((t) => KEY_OF.get(t)))) if (k && allowed(k)) counts.set(k, (counts.get(k) ?? 0) + 1);
  const tags = TAG_CATALOG.map((e) => e.key).filter((k) => counts.has(k)).sort((a, b) => counts.get(b)! - counts.get(a)!);
  const names = q.tag === undefined ? null : (allowed(q.tag) && tagNamesFor(q.tag)) || [];
  const matched = names ? inGroup.filter((i) => i.tags.some((t) => names.includes(t))) : inGroup;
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
