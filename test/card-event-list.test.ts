import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";
import { DAY_MS } from "../shared/card-events";
import { XMAS_2026 } from "../shared/xmas-2026";
import worker from "../src/index";
import { snapshotCache } from "../src/snapshot-cache";
import { bearer, eventsGate, identities, makeMember, resetDb, restoreUpstream } from "./helpers";

// 公開名單：主動報名聖誕的卡、報名制放出後的卡；成人卡、標籤、數量只給開了成人開關的人。
const START = Date.parse(XMAS_2026.pick.publish.start), END = Date.parse(XMAS_2026.pick.publish.end);
const VIEWER = 11001;
let generation = 0;

beforeEach(async () => {
  await resetDb();
  vi.spyOn(Date, "now").mockReturnValue(START + DAY_MS);
  snapshotCache.namespace = `card-event-list-${++generation}-${Date.now()}`;
  identities({ viewer: VIEWER });
  await makeMember(VIEWER);
  await env.DB.prepare("UPDATE members SET show_nsfw=1, age_verified_at=1, adult_consent_version=?, country_region='TW' WHERE id=?")
    .bind(ADULT_CONSENT_VERSION, `member-${VIEWER}`).run();
  await eventsGate("on");
});
afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

type Opts = { ordinary?: boolean; heat?: number; talks?: number; rating?: string; tags?: string[]; author?: number; name?: string; hidden?: number };
/** 直接寫一張公開卡；publishedAt 同時是首次公開時間。 */
async function card(id: number, publishedAt: number, o: Opts = {}) {
  await env.DB.prepare("INSERT INTO cards(id,source_role_id,author_num_id,author_name,names,summaries,tags,registered_at,last_synced_at,status,provider,rating,heat,talk_num,board_hidden) VALUES(?,?,?,?,?,'{}',?,?,1,'approved','arkolink',?,?,?,?)")
    .bind(id, `list-${id}`, o.author ?? 12001, `作者${id}`, JSON.stringify({ zh: o.name ?? `卡${id}` }), JSON.stringify(o.tags ?? []), publishedAt, o.rating ?? "G", o.heat ?? 0, o.talks ?? 0, o.hidden ?? 0).run();
  await env.DB.prepare("INSERT INTO rank_publications(card_id,published_at,captured_at) VALUES(?,?,?)").bind(id, publishedAt, publishedAt).run();
  if (publishedAt >= START && !o.ordinary) await enter("xmas-2026", id, 1);
}
const favorite = (cardId: number, n: number) => env.DB.batch(Array.from({ length: n }, (_, i) =>
  env.DB.prepare("INSERT INTO member_favorites(member_id,card_id,created_at) VALUES(?,?,?)").bind(`fan-${cardId}-${i}`, String(cardId), 1)));
const fans = async (cardId: number, n: number) => {
  await env.DB.batch(Array.from({ length: n }, (_, i) => env.DB.prepare("INSERT OR IGNORE INTO members(id,handle,created_at) VALUES(?,?,0)").bind(`fan-${cardId}-${i}`, `fan${cardId}x${i}`)));
  await favorite(cardId, n);
};

async function get(path: string, adult = false) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request("https://e.test/v1/card-events" + path + (adult ? (path.includes("?") ? "&" : "?") + "nsfw=1" : ""), { headers: adult ? bearer("viewer") : {} }), env, ctx);
  await waitOnExecutionContext(ctx);
  return { status: res.status, headers: res.headers, text: await res.clone().text(), json: (await res.json().catch(() => null)) as any };
}
const ids = (r: { json: any }) => r.json.items.map((i: any) => i.card.id);
const XMAS = "/xmas-2026/cards";

/** 直接寫一屆報名制（非演練），各組放出時間由呼叫端給。 */
async function signup(id: string, releases: number[], o: { rehearsal?: number; state?: string; signupFrom?: number } = {}) {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO card_events(id,kind,entry_mode,state,rehearsal,title,signup_from,signup_until,content_until,per_author,score_days,created_at,updated_at)
      VALUES(?,'contest','signup',?,?,'{"zh-Hant":"盃","en":"Cup"}',?,?,?,1,28,0,0)`).bind(id, o.state ?? "open", o.rehearsal ?? 0, o.signupFrom ?? 1, 2, 3),
    ...releases.map((at, i) => env.DB.prepare("INSERT INTO card_event_groups(event_id,no,release_at) VALUES(?,?,?)").bind(id, i + 1, at)),
  ]);
}
const enter = (eventId: string, cardId: number, group: number | null, state = "entered") =>
  env.DB.prepare("INSERT INTO card_event_entries(event_id,provider,source_role_id,member_id,state,group_no,entered_at,updated_at) VALUES(?,'arkolink',?,?,?,?,1,1)")
    .bind(eventId, `list-${cardId}`, "member-12001", state, group).run();

it("Christmas lists only active entries, never ordinary cards published during the event", async () => {
  await card(100001, START - 1);
  await card(100002, START);
  await card(100003, END - 1);
  await card(100004, START + 1, { ordinary: true });
  await card(100005, START + 1);
  await env.DB.prepare("UPDATE card_event_entries SET state='withdrawn' WHERE source_role_id='list-100005'").run();
  const r = await get(XMAS);
  expect(r.status).toBe(200);
  expect(r.headers.get("Cache-Control")).toBe("private, no-store");
  expect(ids(r).sort()).toEqual(["100002", "100003"]);
  expect(r.json.total).toBe(2);
});

it("merges selected editions before filtering and pagination, respecting draft and release boundaries", async () => {
  await signup("cup-a", [START, START + 3 * DAY_MS]);
  await signup("draft", [START], { state: "draft" });
  await card(100001, START, { heat: 1, talks: 99 });
  await card(100002, START, { ordinary: true, heat: 20 });
  await card(100003, START, { ordinary: true, heat: 30 });
  await card(100004, START, { ordinary: true, heat: 40, rating: "R" });
  for (const id of [100002, 100003, 100004]) await enter("cup-a", id, id === 100003 ? 2 : 1);
  const path = "/xmas-2026%2Ccup-a/cards";
  expect(ids(await get(path))).toEqual(["100002", "100001"]);
  expect(ids(await get(path + "?sort=talks&offset=1"))).toEqual(["100002"]);
  expect(ids(await get(path, true))).toEqual(["100004", "100002", "100001"]);
  expect((await get(path)).json).toMatchObject({ total: 2, ranked: false, items: [{rank:null, group:null}, {rank:null, group:null}] });
  expect((await get("/cup-a,draft/cards")).status).toBe(404);
  expect((await get("/cup-a,no-such-id/cards")).status).toBe(404);
});

it("sorts by heat, favorites and talks", async () => {
  await card(100001, START + 1, { heat: 10, talks: 5 });
  await card(100002, START + 2, { heat: 30, talks: 1 });
  await card(100003, START + 3, { heat: 20, talks: 9 });
  await fans(100001, 3);
  await fans(100003, 1);
  expect(ids(await get(`${XMAS}?sort=heat`))).toEqual(["100002", "100003", "100001"]);
  expect(ids(await get(`${XMAS}?sort=favorites`))).toEqual(["100001", "100003", "100002"]);
  expect(ids(await get(`${XMAS}?sort=talks`))).toEqual(["100003", "100001", "100002"]);
  // 沒有名次時預設熱度
  expect(ids(await get(XMAS))).toEqual(["100002", "100003", "100001"]);
});

it("settled ranks come from the Christmas awards", async () => {
  await card(100001, START + 1, { heat: 50 });
  await card(100002, START + 2, { heat: 10 });
  await card(100003, START + 3, { heat: 30 });
  expect((await get(XMAS)).json.items.map((i: any) => i.rank)).toEqual([null, null, null]);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO event_award_releases(event,revision,digest,receipt,released_by,released_at) VALUES('xmas-2026',1,'d','r','m',1)"),
    env.DB.prepare("INSERT INTO event_pick_awards(id,event,card_id,rank,member_id,account_no,awarded_at) VALUES('a1','xmas-2026',100002,1,NULL,1,1),('a2','xmas-2026',100003,2,NULL,1,1)"),
  ]);
  snapshotCache.namespace += "-b";
  const r = await get(XMAS);
  // 有名次的在前；沒名次的排在後面，按熱度
  expect(ids(r)).toEqual(["100002", "100003", "100001"]);
  expect(r.json.items.map((i: any) => i.rank)).toEqual([1, 2, null]);
  expect(ids(await get(`${XMAS}?sort=heat`))).toEqual(["100001", "100003", "100002"]);
});

it("choosing a tag never flips the default order between rank and heat", async () => {
  await card(100001, START + 1, { heat: 50, tags: ["劇情"] });
  await card(100002, START + 2, { heat: 10, tags: ["校園"] });
  await card(100003, START + 3, { heat: 30, tags: ["校園", "劇情"] });
  expect((await get(XMAS)).json.ranked).toBe(false);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO event_award_releases(event,revision,digest,receipt,released_by,released_at) VALUES('xmas-2026',1,'d','r','m',1)"),
    env.DB.prepare("INSERT INTO event_pick_awards(id,event,card_id,rank,member_id,account_no,awarded_at) VALUES('a1','xmas-2026',100002,1,NULL,1,1)"),
  ]);
  snapshotCache.namespace += "-b";
  // ranked 說的是整屆（整組）有沒有名次，不看選了哪個標籤、怎麼排：前端靠它知道預設是哪一種排序
  for (const q of ["", "?sort=heat", "?tag=story", "?tag=school"]) expect((await get(XMAS + q)).json.ranked).toBe(true);
  expect(ids(await get(`${XMAS}?tag=school`))).toEqual(["100002", "100003"]);
  expect(ids(await get(`${XMAS}?tag=story`))).toEqual(["100001", "100003"]);
});

it("adult cards, tags and counts stay hidden without the adult switch", async () => {
  await card(100001, START + 1, { heat: 5, tags: ["校園"] });
  await card(100002, START + 2, { heat: 9, rating: "R", tags: ["校園", "Loli"] });
  await card(100003, START + 3, { heat: 1, tags: ["Loli", "劇情"] });
  const general = await get(XMAS);
  expect(ids(general)).toEqual(["100001", "100003"]);
  expect(general.json.total).toBe(2);
  expect(general.json.tags.sort()).toEqual(["school", "story"]);
  expect(general.json.items.flatMap((i: any) => i.card.tags)).not.toContain("Loli");
  // 成人類型挑不出任何卡，連有這個標籤的全年齡卡也不行（不然數量就說出來了）
  for (const tag of ["loli", "Loli"]) expect((await get(`${XMAS}?tag=${tag}`)).json).toMatchObject({ items: [], total: 0 });
  expect((await get("")).json.items.find((e: any) => e.id === "xmas-2026").publicCards).toBe(2);
  const adult = await get(XMAS, true);
  expect(ids(adult)).toEqual(["100002", "100001", "100003"]);
  expect(adult.json.tags).toEqual(["loli", "school", "story"]);
  expect(ids(await get(`${XMAS}?tag=loli`, true))).toEqual(["100002", "100003"]);
  expect((await get("", true)).json.items.find((e: any) => e.id === "xmas-2026").publicCards).toBe(3);
});

it("two spellings of one category are one tag that finds both cards; other words are not offered", async () => {
  await card(100001, START + 1, { heat: 9, tags: ["剧情", "作者自己的字"] });
  await card(100002, START + 2, { heat: 5, tags: ["劇情", "Story", "校園"] });
  await card(100003, START + 3, { heat: 1, tags: ["校园"] });
  await card(100004, START + 4, { heat: 0, tags: ["ストーリー"] });
  const r = await get(XMAS);
  expect(r.json.tags).toEqual(["story", "school"]); // 由多到少；同一張卡寫兩種只算一次
  expect(ids(await get(`${XMAS}?tag=story`))).toEqual(["100001", "100002", "100004"]);
  // 名字不是鍵：網址只認目錄的鍵
  for (const tag of ["劇情", "作者自己的字"]) expect((await get(`${XMAS}?tag=${encodeURIComponent(tag)}`)).json).toMatchObject({ items: [], total: 0 });
});

it("an edition says when it starts, and the list says when to look again", async () => {
  const now = Date.now();
  await signup("cup-e", [now + 9 * DAY_MS, now + 16 * DAY_MS], { signupFrom: now + 3_600_000 });
  await env.DB.prepare("UPDATE card_events SET signup_until=?, content_until=? WHERE id='cup-e'").bind(now + 5 * DAY_MS, now + 6 * DAY_MS).run();
  const r = await get("");
  const byId = Object.fromEntries(r.json.items.map((e: any) => [e.id, e]));
  expect(byId["cup-e"]).toMatchObject({ phase: "upcoming", startsAt: now + 3_600_000 });
  expect(byId["xmas-2026"].startsAt).toBe(Date.parse("2026-12-20T04:00:00+08:00"));
  expect(r.json.now).toBeGreaterThanOrEqual(now);
  expect(r.json.nextAt).toBe(Math.min(...[START, now + 3_600_000].filter((at) => at > r.json.now)));
});

it("a delisted card disappears at once", async () => {
  await card(100001, START + 1, { heat: 5 });
  await card(100002, START + 2, { heat: 9 });
  await card(100003, START + 3, { heat: 1 });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO event_award_releases(event,revision,digest,receipt,released_by,released_at) VALUES('xmas-2026',1,'d','r','m',1)"),
    env.DB.prepare("INSERT INTO event_pick_awards(id,event,card_id,rank,member_id,account_no,awarded_at) VALUES('a1','xmas-2026',100002,1,NULL,1,1),('a2','xmas-2026',100001,2,NULL,1,1),('a3','xmas-2026',100003,3,NULL,1,1)"),
  ]);
  expect((await get(XMAS)).json.items.map((i: any) => i.rank)).toEqual([1, 2, 3]);
  await env.DB.batch([env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=100002"), env.DB.prepare("UPDATE moderation_clock SET revision=revision+1 WHERE id=1")]);
  const r = await get(XMAS);
  expect(ids(r)).toEqual(["100001", "100003"]);
  expect(r.json.items.map((i: any) => i.rank)).toEqual([2, 3]);
});

it("nothing about a sign-up event leaks before release", async () => {
  const later = Date.now() + 5 * DAY_MS;
  await signup("cup-a", [later, later + 7 * DAY_MS], { rehearsal: 1 });
  await card(100001, START - DAY_MS, { name: "秘密卡名", author: 12009 });
  await enter("cup-a", 100001, 1);
  const list = await get("");
  const cup = list.json.items.find((e: any) => e.id === "cup-a");
  expect(cup).toMatchObject({ entered: 1, publicCards: 0, rehearsal: true });
  const roster = await get("/cup-a/cards");
  expect(roster.json).toMatchObject({ items: [], total: 0 });
  for (const text of [list.text, roster.text]) for (const secret of ["秘密卡名", "作者100001", "list-100001", "12009"]) expect(text).not.toContain(secret);
});

it("a sign-up event lists only released groups of non-rehearsal events", async () => {
  const now = Date.now();
  await signup("cup-b", [now - DAY_MS, now + 5 * DAY_MS]);
  for (const [n, group] of [[100001, 1], [100002, 2], [100003, 1], [100004, null]] as const) { await card(n, START - DAY_MS, { heat: n }); await enter("cup-b", n, group); }
  await card(100005, START - DAY_MS); await enter("cup-b", 100005, 1, "withdrawn");
  await makeMember(12001);
  await card(100006, START - DAY_MS); await enter("cup-b", 100006, 1);
  await env.DB.prepare("INSERT INTO author_card_deletions(member_id,source_role_id,recovery_credits,state,updated_at) VALUES('member-12001','list-100006',0,'pending',1)").run();
  const r = await get("/cup-b/cards");
  expect(ids(r)).toEqual(["100003", "100001"]);
  expect(r.json.items.map((i: any) => i.group)).toEqual([1, 1]);
  expect(ids(await get("/cup-b/cards?group=2")).length).toBe(0);
  expect(ids(await get("/cup-b/cards?group=1"))).toEqual(["100003", "100001"]);
  // 4 張進了名單（含未放出一組、沒分組一張），entered 不含已退出與已刪除
  expect((await get("")).json.items.find((e: any) => e.id === "cup-b")).toMatchObject({ entered: 4, publicCards: 2 });
  // 演練不管卡公不公開都是空
  await env.DB.prepare("UPDATE card_events SET rehearsal=1, revision=revision+1 WHERE id='cup-b'").run();
  expect((await get("/cup-b/cards")).json.total).toBe(0);
});

it("the default edition has cards", async () => {
  await card(100001, START + 1);
  await signup("cup-c", [Date.now() + DAY_MS], { rehearsal: 1, signupFrom: START + 100 * DAY_MS });
  const r = await get("");
  expect(r.json.items.map((e: any) => e.id)).toEqual(["cup-c", "xmas-2026"]);
  expect(r.json.current).toBe("xmas-2026");
  const xmas = r.json.items.find((e: any) => e.id === "xmas-2026");
  expect(xmas).toMatchObject({ kind: "activity", entryMode: "signup", publicCards: 1, entered: 1, rehearsal: false });
  // 聖誕沒有卡時取最新的非草稿屆次
  await env.DB.prepare("UPDATE cards SET board_hidden=1").run();
  await env.DB.prepare("UPDATE moderation_clock SET revision=revision+1 WHERE id=1").run();
  expect((await get("")).json.current).toBe("cup-c");
});

it("drafts are invisible", async () => {
  await signup("cup-d", [Date.now() + DAY_MS], { state: "draft", signupFrom: START + 200 * DAY_MS });
  const r = await get("");
  expect(r.json.items.map((e: any) => e.id)).toEqual(["xmas-2026"]);
  expect((await get("/cup-d/cards")).status).toBe(404);
  expect((await get("/nope/cards")).status).toBe(404);
  expect(r.json.current).toBe("xmas-2026");
});

it("tag filter and paging agree on the total", async () => {
  for (let i = 0; i < 25; i++) await card(100001 + i, START + i, { heat: i, tags: ["校園"] });
  await card(100100, START + 99, { heat: 1000, tags: ["劇情"] });
  const first = await get(`${XMAS}?tag=school`);
  expect(first.json.items).toHaveLength(24);
  expect(first.json.total).toBe(25);
  const second = await get(`${XMAS}?tag=school&offset=24`);
  expect(second.json.items).toHaveLength(1);
  expect(second.json.total).toBe(25);
  expect((await get(`${XMAS}?offset=500`)).json).toMatchObject({ items: [], total: 26 });
  expect((await get(`${XMAS}?tag=不存在`)).json).toMatchObject({ items: [], total: 0 });
});

it("validates query input and breaks ties by publication then id", async () => {
  for (const q of ["sort=new", "offset=-1", "offset=x", "offset=1.5", "group=-1", "group=a"]) {
    const r = await get(`${XMAS}?${q}`);
    expect([r.status, r.json.error]).toEqual([400, "event_query_invalid"]);
  }
  await card(100001, START + 5, { heat: 7 });
  await card(100002, START + 9, { heat: 7 });
  await card(100003, START + 9, { heat: 7 });
  expect(ids(await get(`${XMAS}?sort=heat`))).toEqual(["100003", "100002", "100001"]);
});

it("non-members get the same 404 as a missing route", async () => {
  await eventsGate("off");
  const a = await get(""), b = await get(XMAS);
  expect([a.status, b.status]).toEqual([404, 404]);
});
