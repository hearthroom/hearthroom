import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { upstream } from "../src/upstream";
import { appAdmins, bearer, recordD1, identities, makeMember, makeReviewer, resetDb, restoreUpstream } from "./helpers";

beforeEach(resetDb);
afterEach(restoreUpstream);

const path = "/v1/me/header-summary";
async function request(path: string, headers: HeadersInit = {}, overrides = {}) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request("https://sukisuki.ai" + path, { headers }), { ...env, ...overrides }, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

it("uses one member resolution, preserves both legacy summaries and records the locale and reward device", async () => {
  identities({ reviewer: 77001, other: 77002 });
  const authentication = vi.fn(upstream.fetchMe);
  upstream.fetchMe = authentication;
  upstream.fetchCommunityStatus = async () => ({ admin: true, featuredUsed: 3, featuredQuota: 6 });
  const member = await makeReviewer(77001);
  const other = await makeMember(77002);
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,read_at)
    VALUES ('mine',?1,'enforcement_notice','/me',?3,NULL),
           ('read',?1,'enforcement_notice','/me',?3,?3),
           ('other',?2,'enforcement_notice','/me',?3,NULL)`).bind(member, other, now).run();

  const headers = { ...bearer("reviewer"), "X-Device-Token": "fixture-device-001" };
  const merged = await request(path + "?lang=ja", headers);
  expect(merged.status).toBe(200);
  expect(merged.headers.get("Cache-Control")).toBe("private, no-store");
  expect(authentication).toHaveBeenCalledTimes(1);
  const body = await merged.json();
  expect(body).toMatchObject({ review: { reviewer: true, blogWriter: true }, notifications: { unread: 1 } });
  expect(await env.DB.prepare("SELECT locale FROM members WHERE id=?").bind(member).first("locale")).toBe("ja");
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM reward_devices WHERE member_id=?").bind(member).first("n")).toBe(1);

  const review = await request("/v1/review/me", headers);
  const notifications = await request("/v1/me/community/notifications/summary?lang=ja", headers);
  expect(body).toEqual({ review: await review.json(), notifications: await notifications.json() });
});

it("requires authentication and keeps a partial success private", async () => {
  expect((await request(path)).status).toBe(401);
  identities({ reviewer: 77001 });
  const member=await makeReviewer(77001);
  upstream.fetchCommunityStatus = async () => ({ admin: true, featuredUsed: 0, featuredQuota: 6 });
  const db = {
    prepare(sql: string) {
      if (sql.includes("SELECT COUNT(*) AS unread FROM community_notifications")) throw Error("unread unavailable");
      return env.DB.prepare(sql);
    },
    batch: env.DB.batch.bind(env.DB),
  };
  const writeDataPoint = vi.fn();
  const response = await request(path+'?lang=ko', {...bearer("reviewer"),"X-Device-Token":"partial-fixture-77001"}, { DB: db, EVENTS: { writeDataPoint } });
  expect(await env.DB.prepare('SELECT locale FROM members WHERE id=?').bind(member).first('locale')).toBe('ko');
  expect(await env.DB.prepare('SELECT COUNT(*) FROM reward_devices WHERE member_id=?').bind(member).first('COUNT(*)')).toBe(1);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toMatchObject({ review: { reviewer: true }, notifications: null });
  expect(writeDataPoint.mock.calls.some(([point]) => point.blobs[0] === "header_summary" && point.blobs[11] === "partial")).toBe(true);
});

it("returns unread counts when the optional Provider reviewer hint reaches its deadline", async () => {
  identities({ reviewer: 77001 });
  await makeReviewer(77001);
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const shorten = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => originalTimeout(ms === 5_000 ? 25 : ms));
  const aborted = vi.fn();
  upstream.fetchCommunityStatus = async (_env, _token, _provider, signal) => {
    return new Promise((_, reject) => {
      if (!signal) return reject(new Error("Expected a polling deadline"));
      const onAbort = () => {
        aborted();
        reject(signal.reason);
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
  };
  try {
    const response = await request(path, bearer("reviewer"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ review: { reviewer: true, featured: null }, notifications: { unread: 0 } });
    expect(aborted).toHaveBeenCalledTimes(1);
  } finally {
    shorten.mockRestore();
  }
});

it.each([true,false])("keeps the D1 reason when both header branches fail (joined only: %s)", async joinedOnly => {
  identities({ reviewer: 77001 });
  await makeReviewer(77001);
  const db = {
    prepare(sql: string) {
      if (joinedOnly && sql.includes("AS reviewer") && sql.includes("AS unread")) throw Error("D1_ERROR: database admission failed (7429)");
      if (sql.includes("SELECT role FROM reviewers")) throw Error("review unavailable");
      if (joinedOnly && sql.includes("SELECT COUNT(*) AS unread")) throw Error("unread unavailable");
      if (sql.includes("SELECT COUNT(*) AS unread")) throw Error("D1_ERROR: database admission failed (7429)");
      return env.DB.prepare(sql);
    },
    batch: env.DB.batch.bind(env.DB),
  };
  const writeDataPoint = vi.fn();
  const response = await request(path, bearer("reviewer"), { DB: db, EVENTS: { writeDataPoint } });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({error: "header_summary_unavailable"});
  expect(writeDataPoint.mock.calls[0][0].blobs[13]).toBe("d1_overloaded");
  expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='route_5xx' AND operation=? AND outcome='d1_overloaded'")
    .bind(path).first("value")).toBe(1);
});

it("keeps hourly device touches per member and device and skips unchanged locale writes", async () => {
  identities({ reader: 77004 });
  const member = await makeMember(77004);
  const {db, queries} = recordD1(env.DB);
  const poll = async (token: string, lang = "en") => {
    queries.length = 0;
    const r = await request("/v1/me/community/notifications/summary?lang=" + lang,
      {...bearer("reader"), "X-Device-Token":token}, {DB:db});
    expect(r.status).toBe(200);
  };
  const token = "device-fixture-100";
  await poll(token);
  await poll(token);
  expect(queries.filter(q => /UPDATE members SET locale|(?:UPDATE|INSERT OR IGNORE INTO) reward_devices/.test(q))).toEqual([]);
  expect(queries.filter(q => /reward_devices/.test(q))).toHaveLength(1);
  expect(queries.find(q => q.includes("reward_devices"))).toContain("country_region");
  await poll("device-fixture-200", "ja");
  expect(await env.DB.prepare("SELECT locale FROM members WHERE id=?").bind(member).first("locale")).toBe("ja");
  expect(await env.DB.prepare("SELECT COUNT(*) FROM reward_devices WHERE member_id=?").bind(member).first("COUNT(*)")).toBe(2);
  await env.DB.prepare("UPDATE reward_devices SET last_seen=last_seen-3600000").run();
  await poll(token, "invalid");
  expect(queries.filter(q => /UPDATE reward_devices/.test(q))).toHaveLength(1);
  expect(await env.DB.prepare("SELECT locale FROM members WHERE id=?").bind(member).first("locale")).toBe("ja");
});

it('reads a regular member’s role, region, unread count and reward device in one statement',async()=>{
  identities({ reader: 77102 });
  appAdmins(); // The blog-writer hint also checks ordinary members with the provider.
  using outbound = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
  const member=await makeMember(77102);
  const headers={...bearer('reader'),'X-Device-Token':'header-fixture-77102'};
  const {db,queries}=recordD1(env.DB);
  await env.DB.prepare("INSERT INTO community_notifications(event_key,member_id,kind,path,created_at) VALUES ('hot',?,'enforcement_notice','/me',?)").bind(member,Date.now()).run();
  const review=await (await request('/v1/review/me',headers)).json();
  const notifications=await (await request('/v1/me/community/notifications/summary',headers)).json();
  expect(notifications).toEqual({unread:1});
  expect(await (await request(path,headers,{DB:db})).json()).toEqual({review,notifications});
  const summary=queries.filter(q=>/FROM reviewers|FROM community_notifications|FROM reward_devices/.test(q));
  expect(summary).toHaveLength(1);
  expect(summary[0]).toContain('country_region');
  expect(outbound).not.toHaveBeenCalled();
});

it('keeps regional and test-account exclusions in the joined header count',async()=>{
  identities({ reader: 77103 });
  appAdmins();
  using outbound = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
  const member=await makeMember(77103);
  const actor=await makeMember(77104);
  await env.DB.prepare("UPDATE members SET country_region='CN' WHERE id=?").bind(member).run();
  await env.DB.prepare("UPDATE members SET account_class='test',test_generation=1 WHERE id=?").bind(actor).run();
  await env.DB.prepare(`INSERT INTO cards(id,provider,source_role_id,author_num_id,registered_at,last_synced_at,status,rating)
    VALUES (101992,'arkolink','region-filter',77105,1,1,'approved','R')`).run();
  await env.DB.prepare(`INSERT INTO community_notifications(event_key,member_id,actor_id,card_id,kind,path,created_at)
    VALUES('normal',?1,NULL,NULL,'enforcement_notice','/me',?3),
          ('adult',?1,NULL,101992,'enforcement_notice','/me',?3),
          ('test',?1,?2,NULL,'enforcement_notice','/me',?3)`).bind(member,actor,Date.now()).run();
  for(const [region,unread] of [['CN',1],['TW',2]] as const){
    await env.DB.prepare('UPDATE members SET country_region=? WHERE id=?').bind(region,member).run();
    const headers=bearer('reader');
    expect(await (await request(path,headers)).json()).toMatchObject({notifications:{unread}});
    expect(await (await request('/v1/me/community/notifications/summary',headers)).json()).toEqual({unread});
  }
  expect(outbound).not.toHaveBeenCalled();
});
