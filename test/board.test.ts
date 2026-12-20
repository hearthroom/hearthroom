import { SELF, createScheduledController, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureCardNumber } from "../src/cards";
import { hanziGlob } from "../src/search-text";
import { hashSession } from "../src/session-read";
import { ownedHistory } from "../src/owned-history";
const fixtureLabels = new Map<string,string>();
import worker from "../src/index";
import { buildSearchBody, buildSearchName, buildSearchText } from "../src/upstream";
import { HttpError } from "../src/types";
import type { Env } from "../src/types";
import { upstream } from "../src/upstream";
import { ADULT_CONSENT_VERSION } from "../shared/adult-consent";
import { bearer, identities, mainSiteDown, makeDiscoveryReader, makeMember, myRolesOnUpstream, recordD1, resetDb, restoreUpstream, role, rolesOnMainSite, testHandle, whoAmI } from "./helpers";

/** 直接寫庫，才能精確控制註冊時間與趨勢窗口。 */
async function seed(f: {
  id: string;
  roleId?: string;
  zone?: "zh" | "en" | "ja" | "ko" | "all";
  welcome?: string;
  authorName?: string;
  authorNumId?: number;
  name?: string;
  nameEn?: string;
  nameJa?: string;
  desc?: string;
  tags?: string[];
  talkNum?: number;
  talkPrev?: number;
  followNum?: number;
  registeredAt?: number;
  heat?: number;
}) {
  const r = role({
    roleId: f.roleId ?? `role-${f.id}`,
    zone: f.zone,
    welcome: f.welcome,
    authorNumId: f.authorNumId,
    authorName: f.authorName,
    name: f.name,
    nameEn: f.nameEn,
    nameJa: f.nameJa,
    desc: f.desc,
    tags: f.tags,
    talkNum: f.talkNum,
    followNum: f.followNum,
  });
  const num = await ensureCardNumber(env.DB,"arkolink",r.roleId);
  fixtureLabels.set(String(num), f.id);
  await env.DB.prepare(
    `INSERT INTO cards (id, source_role_id, zone, author_num_id, author_name, author_avatar, names, summaries,
       background_url, slug, tags, talk_num, follow_num, talk_num_prev, search_name, search_text, search_body,
       registered_at, last_synced_at, provider)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'arkolink')`,
  )
    .bind(
      num, r.roleId, r.zone, r.authorNumId, r.authorName, r.authorAvatar,
      JSON.stringify(r.names), JSON.stringify(r.summaries), r.backgroundUrl, r.slug,
      JSON.stringify(r.tags), r.talkNum, r.followNum, f.talkPrev ?? r.talkNum,
      buildSearchName(r), buildSearchText(r), buildSearchBody(r), f.registeredAt ?? Date.now(), 0,
    )
    .run();
  await env.DB.prepare("UPDATE cards SET provider='arkolink',approved_hosted_role_id=?,heat=? WHERE id=?").bind(r.roleId,f.heat ?? 0,num).run();
}

const list = async (query = "") => {
  const res = await SELF.fetch(`https://c.test/v1/cards${query}`);
  return { status: res.status, body: (await res.json()) as { items: any[]; total: number | null; hasNext: boolean } };
};
const ids = (b: { items: any[] }) => b.items.map((i) => fixtureLabels.get(i.id));

beforeEach(async () => {
  await resetDb();
  fixtureLabels.clear();
  rolesOnMainSite();
});
afterEach(restoreUpstream);

it("switches the public catalog plan without reusing verified pages or candidates on rollback", async () => {
  await seed({ id: "visible" });
  // A registered copy would outrank the source if the public predicate omitted it.
  await seed({ id: "copy", heat: 99 });
  const author = await makeMember(4011);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES('original',?,'arkolink','role-visible',1)").bind(author),
    env.DB.prepare("INSERT INTO work_copies(work_id,provider,external_id,role_id,updated_at) VALUES('original','arkolink',4011,'role-copy',1)"),
  ]);
  const read = async (host = "indexed-catalog.test") => {
    const { db, queries } = recordD1(env.DB);
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`https://${host}/v1/cards?zone=zh&sort=hot`), {
      ...env, DB: db, PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS: "180",
    }, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    expect(ids(await res.json() as { items: unknown[] })).toEqual(["visible"]);
    return { queries: queries.join(" "), timing: res.headers.get("Server-Timing") };
  };
  expect((await read()).queries).toContain("idx_cards_zone_heat");
  expect((await read()).timing).toContain("verified-cache");
  await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('indexed_catalog','true',1)").run();
  try {
    expect((await read()).queries).toContain("idx_cards_listed_heat");
    expect((await read()).timing).toContain("verified-cache");
    // Warm a second origin only on the new plan. Rollback must miss both layers.
    expect((await read("rollback.test")).queries).toContain("idx_cards_listed_heat");
    expect((await read("rollback.test")).timing).toContain("verified-cache");
  } finally {
    await env.DB.prepare("DELETE FROM community_settings WHERE key='indexed_catalog'").run();
  }
  expect((await read()).timing).toContain("verified-cache");
  expect((await read("rollback.test")).queries).toContain("idx_cards_zone_heat");
});

it.each([['day', 1], ['week', 7], ['month', 30]] as const)(
  "restores six full hours of public %s exposure and expires cards across warm caches",
  async (sort, days) => {
    const hour = 3600_000;
    const duration = days * 24 * hour;
    const outageStart = Date.parse("2026-12-08T13:34:55+08:00");
    const outageEnd = Date.parse("2026-12-08T15:00:00+08:00");
    const started = outageEnd + 3 * hour;
    using now = vi.spyOn(Date, "now").mockReturnValue(started);
    for (const [id, published] of [
      ["before", outageStart - duration - 1],
      ["moderated", outageStart - duration - hour],
      ["expired", outageStart - duration + hour],
      ["still-live", started - duration + hour],
      ["after", outageEnd],
    ] as const) {
      await seed({id, registeredAt:published, heat:100});
      await env.DB.prepare("INSERT INTO rank_publications SELECT id,registered_at,registered_at FROM cards WHERE source_role_id=?").bind(`role-${id}`).run();
    }
    await env.DB.prepare(`INSERT INTO moderation_events
      (id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id)
      VALUES('prior-credit','arkolink','role-moderated','qa','compensate','fixture','','',?,'test')`).bind(outageStart-1).run();
    await env.DB.prepare(`INSERT INTO moderation_compensation(event_id,provider,source_role_id,board,milliseconds)
      VALUES('prior-credit','arkolink','role-moderated',?,?)`).bind(sort,2*hour).run();
    const normal = {...env, PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:"180", PUBLIC_CANDIDATE_PROJECTION_ACTIVE:true};
    const extended = {...normal, RANK_OUTAGE_EXPOSURE_ENABLED:"true"};
    let timing: string | null = null;
    const board = async (binding:Env) => {
      const ctx=createExecutionContext();
      const response=await worker.fetch(new Request(`https://dec-outage-${sort}.test/v1/cards?sort=${sort}`),binding,ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      timing=response.headers.get("Server-Timing");
      return ids(await response.json() as {items:unknown[]});
    };
    expect(await board(normal)).toEqual(["after","still-live"]);
    expect(await board(extended)).toEqual(["after","still-live","expired","moderated"]);
    expect(await board(extended)).toEqual(["after","still-live","expired","moderated"]);
    expect(timing).toContain("verified-cache");
    const unavailable = new Proxy(env.DB, {get(target, key) {
      if (key === "withSession") return undefined;
      if (key === "prepare") return (sql: string) => {
        if (sql.includes("FROM moderation_clock")) throw new Error("D1_ERROR: database admission failed (7429)");
        return target.prepare(sql);
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    }});
    const overload = () => worker.fetch(new Request(`https://dec-outage-${sort}.test/v1/cards?sort=${sort}`),
      {...extended, DB: unavailable}, createExecutionContext());
    now.mockReturnValue(started + 6 * hour - 5_000);
    expect(await board(extended)).toContain("expired");
    now.mockReturnValue(started + 6 * hour - 1);
    const fallback = await overload();
    expect(fallback.status).toBe(200);
    expect(ids(await fallback.json() as {items:unknown[]})).toContain("expired");
    now.mockReturnValue(started + 6 * hour);
    const expiredFallback = await overload();
    expect(expiredFallback.status).toBeGreaterThanOrEqual(500);
    await expiredFallback.body?.cancel();
    expect(await board(extended)).toEqual(["after","still-live"]);
    now.mockReturnValue(started + 7 * hour);
    expect(await board(extended)).toEqual(["after"]);
    // Keep the second incident's clock at its actual activation after jumping forward.
    await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('dec9_rank_outage_exposure_started','{}',?)")
      .bind(Date.parse("2026-12-09T18:00:00+08:00")).run();
    now.mockReturnValue(outageEnd + duration + 8*hour);
    expect(await board(extended)).toEqual([]);
    const recovered = await worker.fetch(new Request(`https://dec-outage-${sort}.test/v1/cards?sort=${sort}`),extended,createExecutionContext());
    expect(recovered.headers.get("Server-Timing")).toContain("verified-cache");
    await recovered.body?.cancel();
    expect(await env.DB.prepare("SELECT value,updated_at FROM community_settings WHERE key='dec8_rank_outage_exposure_started'").first()).toEqual({value:JSON.stringify({[sort]:2*hour}),updated_at:started});
    expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation='exposure' AND outcome='success'").first("value")).toBe(1);
  },
);

it.each([['day', 1], ['week', 7], ['month', 30]] as const)(
  "extends the %s board again for cards still in the first outage's window",
  async (sort, days) => {
    const hour = 3_600_000;
    const duration = days * 24 * hour;
    const secondStart = Date.parse("2026-12-09T15:00:00+08:00");
    const secondEnd = Date.parse("2026-12-09T15:38:05.338+08:00");
    const activation = secondEnd + 2 * hour;
    using now = vi.spyOn(Date, "now").mockReturnValue(activation);
    for (const [id, published] of [
      ["outside", secondStart - duration - 6 * hour],
      ["restored", secondStart - duration - 5 * hour],
      ["stacked", secondStart - duration - 2 * hour],
      ["new-outage", secondEnd - 1],
      ["after", secondEnd],
    ] as const) {
      await seed({id, registeredAt:published, heat:100});
      await env.DB.prepare("INSERT INTO rank_publications SELECT id,registered_at,registered_at FROM cards WHERE source_role_id=?").bind(`role-${id}`).run();
    }
    await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('dec8_rank_outage_exposure_started','{}',?)")
      .bind(Date.parse("2026-12-08T19:45:50+08:00")).run();
    const binding = {...env, RANK_OUTAGE_EXPOSURE_ENABLED:"true", PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS:"180", PUBLIC_CANDIDATE_PROJECTION_ACTIVE:true};
    const board = async () => {
      const ctx = createExecutionContext();
      const response = await worker.fetch(new Request(`https://stacked-outage-${sort}.test/v1/cards?sort=${sort}`), binding, ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      return ids(await response.json() as {items:unknown[]});
    };
    expect(await board()).toEqual(["after", "new-outage", "stacked", "restored"]);
    expect(await board()).toContain("restored");
    now.mockReturnValue(activation + hour);
    expect(await board()).toEqual(["after", "new-outage", "stacked"]);
    now.mockReturnValue(secondStart + 5 * hour);
    expect(await board()).toEqual(["after", "new-outage"]);
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='dec9_rank_outage_exposure_started'").first("updated_at")).toBe(activation);
  },
);

it("extends public day exposure only for cards eligible at outage start, including across the previous day", async () => {
  const local = (time: string) => Date.parse(`${time}+08:00`);
  const now = vi.spyOn(Date, "now").mockReturnValue(local("2026-11-21T02:00:00"));
  try {
    const affected = local("2026-11-20T00:30:00");
    const previous = local("2026-11-19T23:59:00");
    const next = local("2026-11-21T00:00:00");
    const moderated = local("2026-11-20T21:00:00");
    const leftEdge = local("2026-11-19T21:20:00");
    const after = local("2026-11-20T21:20:00")+1;
    for (const [id, registeredAt, publishedAt] of [
      ["outage", affected, affected],
      ["outage-original", previous, affected],
      ["previous", previous, previous],
      ["left-edge", leftEdge, leftEdge],
      ["expired", leftEdge-1, leftEdge-1],
      ["next", next, next],
      ["moderated", moderated, moderated],
      ["after", after, after],
    ] as const) {
      await seed({ id, registeredAt });
      await env.DB.prepare("INSERT INTO rank_publications SELECT id,?,? FROM cards WHERE source_role_id=?").bind(publishedAt,publishedAt,`role-${id}`).run();
    }
    await env.DB.prepare("INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) VALUES('fixture-compensation','arkolink','role-moderated','moderator','compensation','fixture','{}','{}',?,'one')").bind(now()).run();
    await env.DB.prepare("INSERT INTO moderation_compensation VALUES('fixture-compensation','arkolink','role-moderated','day',7200000)").run();
    const configured = {...env, NOV_20_DAILY_RANK_EXTENSION_MINUTES:"360"};
    async function board(binding: Env, query = "sort=day") {
      const ctx = createExecutionContext();
      const response = await worker.fetch(new Request(`https://outage-board.test/v1/cards?${query}`),binding,ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      const body = await response.json() as {items: {id: string}[]};
      return {cards: ids(body).sort(), cache:response.headers.get("X-Cache")};
    }
    expect(await board(env)).toEqual({cards:["after","moderated","next"], cache:"miss"});
    const compensated = ["after","left-edge","moderated","next","outage","outage-original","previous"];
    expect(await board(configured)).toEqual({cards:compensated, cache:"miss"});
    expect(await board(configured)).toEqual({cards:compensated, cache:"hit"});
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov19_rank_outage_exposure_started'").first("updated_at")).toBe(now());
    expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation='exposure' AND outcome='success'").first("value")).toBe(1);
    expect((await board(configured,"sort=day&period=week")).cards).toEqual(["after","expired","left-edge","moderated","next","outage","outage-original","previous"]);
    now.mockReturnValue(local("2026-11-21T06:30:00")+1);
    expect((await board(configured)).cards).toEqual(["after","left-edge","moderated","next","previous"]);
    now.mockReturnValue(local("2026-11-21T08:00:00")-1);
    expect((await board(configured)).cards).toEqual(["after","left-edge","moderated","next","previous"]);
    now.mockReturnValue(local("2026-11-21T08:00:00"));
    expect((await board(configured)).cards).toEqual(["after","moderated","next"]);
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov19_rank_outage_exposure_started'").first("updated_at")).toBe(local("2026-11-21T02:00:00"));
    now.mockReturnValue(local("2026-11-22T04:59:00"));
    expect(await board(configured)).toEqual({cards:["moderated","outage","outage-original"],cache:"miss"});
    now.mockReturnValue(local("2026-11-22T05:01:00"));
    expect(await board(configured)).toEqual({cards:["outage","outage-original"],cache:"hit"});
    now.mockReturnValue(local("2026-11-22T10:59:00"));
    expect(await board(configured)).toEqual({cards:[],cache:"miss"});
  } finally {
    now.mockRestore();
  }
});

it("re-exposes Nov 20 cards whose exposure ended or lost time before the Nov 21 deploy for their exact owed time", async () => {
  const local = (time: string) => Date.parse(`${time}+08:00`);
  const deployAt = local("2026-11-21T12:27:09");
  const nov19Started = local("2026-11-21T12:27:11") + 904;
  await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('nov19_rank_outage_exposure_started','true',?)").bind(nov19Started).run();
  const startedAt = local("2026-11-22T00:30:00");
  const now = vi.spyOn(Date, "now").mockReturnValue(startedAt);
  try {
    const expiredCard = local("2026-11-20T02:35:38");
    const edgeBefore = local("2026-11-20T06:27:09") - 1;
    const partialLong = local("2026-11-20T11:05:46"); // owed 1h 21m 23s
    const partialShort = local("2026-11-20T11:19:30"); // owed 1h 07m 39s
    const edgeAtDeploy = local("2026-11-20T12:27:09"); // normalExpiry === deployAt, owed 0
    const fullAtDeploy = local("2026-11-20T14:16:00"); // already got full 6h
    const moderatedBase = local("2026-11-20T09:00:00");
    const nov19 = local("2026-11-19T23:59:00");
    const afterOutage = local("2026-11-20T21:20:00") + 1;
    const nov21 = local("2026-11-21T00:00:00");
    const fresh = local("2026-11-22T00:10:00");
    for (const [id, publishedAt, rating] of [
      ["expired-clean", expiredCard, "PG15"],
      ["expired-adult", expiredCard, "R"],
      ["edge-before", edgeBefore, "G"],
      ["partial-long", partialLong, "R"],
      ["partial-short", partialShort, "G"],
      ["edge-at-deploy", edgeAtDeploy, "G"],
      ["full-at-deploy", fullAtDeploy, "G"],
      ["moderated-partial", moderatedBase, "G"],
      ["moderated-full", moderatedBase, "G"],
      ["nov19", nov19, "G"],
      ["after-outage", afterOutage, "G"],
      ["nov21", nov21, "G"],
      ["fresh", fresh, "G"],
    ] as const) {
      await seed({ id, registeredAt: publishedAt });
      await env.DB.prepare("UPDATE cards SET rating=? WHERE source_role_id=?").bind(rating, `role-${id}`).run();
      await env.DB.prepare("INSERT INTO rank_publications SELECT id,?,? FROM cards WHERE source_role_id=?").bind(publishedAt, publishedAt, `role-${id}`).run();
    }
    // 2h moderation compensation pushes normalExpiry to 11:00:00 (owed 1h 27m 09s); 4h pushes it to 13:00:00 (owed 0).
    await env.DB.prepare("INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) VALUES('fixture-mc-partial','arkolink','role-moderated-partial','moderator','compensation','fixture','{}','{}',?,'one')").bind(deployAt).run();
    await env.DB.prepare("INSERT INTO moderation_compensation VALUES('fixture-mc-partial','arkolink','role-moderated-partial','day',?)").bind(2 * 3600_000).run();
    await env.DB.prepare("INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id) VALUES('fixture-mc-full','arkolink','role-moderated-full','moderator','compensation','fixture','{}','{}',?,'two')").bind(deployAt).run();
    await env.DB.prepare("INSERT INTO moderation_compensation VALUES('fixture-mc-full','arkolink','role-moderated-full','day',?)").bind(4 * 3600_000).run();
    const adultMember = await makeMember(20001);
    await env.DB.prepare("UPDATE members SET show_nsfw=1, age_verified_at=?, adult_consent_version=?, country_region='TW' WHERE id=?").bind(deployAt, ADULT_CONSENT_VERSION, adultMember).run();
    whoAmI(20001);
    const configured = { ...env, NOV_20_DAILY_RANK_EXTENSION_MINUTES: "360" };
    async function board(binding: Env, query = "sort=day", headers?: HeadersInit) {
      const ctx = createExecutionContext();
      const response = await worker.fetch(new Request(`https://reexpose-board.test/v1/cards?${query}`, headers ? { headers } : undefined), binding, ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      const body = await response.json() as { items: { id: string }[] };
      return { cards: ids(body).sort(), cache: response.headers.get("X-Cache") };
    }

    // Disabled extension or non-day period does not activate re-exposure.
    expect(await board(env)).toEqual({ cards: ["fresh"], cache: "miss" });
    expect((await board(configured, "sort=day&period=week")).cards).toContain("nov19");
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov20_rank_outage_reexposure_started'").first()).toBeNull();

    // First public daily-board request activates the shared re-exposure window for both full-6h and partial-missed cards.
    const expectedCleanInitial = ["edge-before", "expired-clean", "fresh", "moderated-partial", "partial-short"];
    const expectedAllInitial = ["edge-before", "expired-adult", "expired-clean", "fresh", "moderated-partial", "partial-long", "partial-short"];
    expect(await board(configured)).toEqual({ cards: expectedCleanInitial, cache: "miss" });
    expect(await board(configured)).toEqual({ cards: expectedCleanInitial, cache: "hit" });
    expect(await board(configured, "sort=day&nsfw=1", bearer("adult-viewer"))).toEqual({ cards: expectedAllInitial, cache: "miss" });
    expect(await board(configured, "sort=day&nsfw=1", bearer("adult-viewer"))).toEqual({ cards: expectedAllInitial, cache: "hit" });
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov20_rank_outage_reexposure_started'").first("updated_at")).toBe(startedAt);
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov20_rank_outage_partial_reexposure_started'").first("updated_at")).toBe(startedAt);
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov19_rank_outage_exposure_started'").first("updated_at")).toBe(nov19Started);
    expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation='exposure' AND outcome='success'").first("value")).toBe(2);

    // Partial cards expire at their exact owed duration even on a warm cache hit.
    const shortOwed = deployAt - (partialShort + 86_400_000);
    now.mockReturnValue(startedAt + shortOwed - 1);
    expect((await board(configured)).cards).toEqual(expectedCleanInitial);
    expect((await board(configured, "sort=day&nsfw=1", bearer("adult-viewer"))).cards).toEqual(expectedAllInitial);

    now.mockReturnValue(startedAt + shortOwed);
    expect(await board(configured)).toEqual({ cards: ["edge-before", "expired-clean", "fresh", "moderated-partial"], cache: "hit" });
    expect(await board(configured, "sort=day&nsfw=1", bearer("adult-viewer"))).toEqual({
      cards: ["edge-before", "expired-adult", "expired-clean", "fresh", "moderated-partial", "partial-long"],
      cache: "hit",
    });

    const longOwed = deployAt - (partialLong + 86_400_000);
    now.mockReturnValue(startedAt + longOwed);
    expect((await board(configured, "sort=day&nsfw=1", bearer("adult-viewer"))).cards).toEqual([
      "edge-before", "expired-adult", "expired-clean", "fresh", "moderated-partial",
    ]);

    const moderatedOwed = deployAt - (moderatedBase + 2 * 3600_000 + 86_400_000);
    now.mockReturnValue(startedAt + moderatedOwed);
    expect((await board(configured)).cards).toEqual(["edge-before", "expired-clean", "fresh"]);

    // Full-6h cards remain active 1ms before 6h expiry and drop immediately at 6h.
    now.mockReturnValue(local("2026-11-22T06:30:00") - 1);
    expect((await board(configured)).cards).toEqual(["edge-before", "expired-clean", "fresh"]);
    expect((await board(configured, "sort=day&nsfw=1", bearer("adult-viewer"))).cards).toEqual(["edge-before", "expired-adult", "expired-clean", "fresh"]);
    now.mockReturnValue(local("2026-11-22T06:30:00"));
    expect(await board(configured)).toEqual({ cards: ["fresh"], cache: "miss" });
    expect(await board(configured, "sort=day&nsfw=1", bearer("adult-viewer"))).toEqual({ cards: ["fresh"], cache: "miss" });
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov20_rank_outage_reexposure_started'").first("updated_at")).toBe(startedAt);
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov20_rank_outage_partial_reexposure_started'").first("updated_at")).toBe(startedAt);
    expect(await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='rank_settlement' AND operation='exposure' AND outcome='success'").first("value")).toBe(2);
  } finally {
    now.mockRestore();
  }
});

it("starts partial Nov 20 re-exposure on its own clock when full-6h re-exposure deployed in an earlier release", async () => {
  const local = (time: string) => Date.parse(`${time}+08:00`);
  const deployAt = local("2026-11-21T12:27:09");
  const fullStartedAt = local("2026-11-22T09:50:00");
  const partialDeployAt = local("2026-11-22T11:30:00"); // 100 min after full-6h started (> max 81m partial gap)
  await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('nov19_rank_outage_exposure_started','true',?)").bind(local("2026-11-21T12:27:11")).run();
  await env.DB.prepare("INSERT INTO community_settings(key,value,updated_at) VALUES('nov20_rank_outage_reexposure_started','true',?)").bind(fullStartedAt).run();
  const now = vi.spyOn(Date, "now").mockReturnValue(partialDeployAt);
  try {
    const expiredCard = local("2026-11-20T02:35:38");
    const partialLong = local("2026-11-20T11:05:46"); // owed 81m 23s
    const partialShort = local("2026-11-20T11:19:30"); // owed 67m 39s
    const fresh = local("2026-11-22T10:00:00");
    for (const [id, publishedAt] of [
      ["expired-26", expiredCard],
      ["partial-long", partialLong],
      ["partial-short", partialShort],
      ["fresh", fresh],
    ] as const) {
      await seed({ id, registeredAt: publishedAt });
      await env.DB.prepare("INSERT INTO rank_publications SELECT id,?,? FROM cards WHERE source_role_id=?").bind(publishedAt, publishedAt, `role-${id}`).run();
    }
    const configured = { ...env, NOV_20_DAILY_RANK_EXTENSION_MINUTES: "360" };
    async function board() {
      const ctx = createExecutionContext();
      const response = await worker.fetch(new Request("https://two-train-board.test/v1/cards?sort=day"), configured, ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      return { cards: ids(await response.json() as { items: { id: string }[] }).sort(), cache: response.headers.get("X-Cache") };
    }

    // Both partial cards get their full owed gap starting at 11:30, while full-6h stays anchored at 09:50.
    expect(await board()).toEqual({ cards: ["expired-26", "fresh", "partial-long", "partial-short"], cache: "miss" });
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov20_rank_outage_reexposure_started'").first("updated_at")).toBe(fullStartedAt);
    expect(await env.DB.prepare("SELECT updated_at FROM community_settings WHERE key='nov20_rank_outage_partial_reexposure_started'").first("updated_at")).toBe(partialDeployAt);

    const shortOwed = deployAt - (partialShort + 86_400_000);
    const longOwed = deployAt - (partialLong + 86_400_000);
    now.mockReturnValue(partialDeployAt + shortOwed - 1);
    expect((await board()).cards).toEqual(["expired-26", "fresh", "partial-long", "partial-short"]);
    now.mockReturnValue(partialDeployAt + shortOwed);
    expect(await board()).toEqual({ cards: ["expired-26", "fresh", "partial-long"], cache: "hit" });
    now.mockReturnValue(partialDeployAt + longOwed);
    expect((await board()).cards).toEqual(["expired-26", "fresh"]);

    // Full-6h card still expires at 09:50 + 6h = 15:50 (not extended to 11:30 + 6h).
    now.mockReturnValue(fullStartedAt + 6 * 3600_000);
    expect((await board()).cards).toEqual(["fresh"]);
  } finally {
    now.mockRestore();
  }
});

describe("搜尋樣式上限", () => {
  it("GLOB 保留字面特殊字元，50 bytes 可命中，超限不做前綴搜尋", async () => {
    for (const q of ["a".repeat(12), "1234567890", "[*?]-^", "船".repeat(16)]) {
      const pattern = hanziGlob(q);
      expect(pattern).not.toBeNull();
      expect(await env.DB.prepare("SELECT ? GLOB ? AS hit").bind(q, pattern).first()).toMatchObject({ hit: 1 });
    }
    expect(hanziGlob("a".repeat(13))).toBeNull();
    expect(hanziGlob("船".repeat(17))).toBeNull();
  });
  it("D1 的 LIKE／GLOB 樣式上限是 50 UTF-8 bytes", async () => {
    for (const operator of ["LIKE", "GLOB"]) {
      const match = (pattern: string) => env.DB.prepare(`SELECT ? ${operator} ? AS hit`).bind(pattern, pattern).first();
      expect(await match("x".repeat(50))).toMatchObject({ hit: 1 });
      await expect(match("x".repeat(51))).rejects.toThrow("pattern too complex");
      expect(await match("字".repeat(16))).toMatchObject({ hit: 1 });
      await expect(match("字".repeat(17))).rejects.toThrow("pattern too complex");
    }
  });
  it.each(["authors", "tags", "cards", "suggest"])("原重現詞在 /v1/%s 回 200", async (endpoint) => {
    const q = "QA NO MATCH 7654321";
    await seed({ id: "pattern", authorName: q, name: q, tags: [q] });
    const res = await SELF.fetch(`https://c.test/v1/${endpoint}?zone=zh&limit=20&offset=0&q=${encodeURIComponent(q)}`);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    expect(endpoint === "suggest" ? body.tags : body.items).toHaveLength(1);
  });

  it.each(["authors", "tags", "fandoms", "cards", "suggest"])("超長樣式在 /v1/%s 回空結果", async (endpoint) => {
    // 短詞使卡片搜尋也走 LIKE；資料必須存在，才會實際求值樣式。
    await seed({ id: "pattern", authorName: "Someone", tags: ["something"] });
    await env.DB.prepare("UPDATE cards SET fandom='something',fandom_key='something'").run();
    const q = "a " + "x".repeat(1000);
    const res = await SELF.fetch(`https://c.test/v1/${endpoint}?q=${encodeURIComponent(q)}`);
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    if (endpoint === "suggest") expect(body).toEqual({ tags: [], fandoms: [], cards: [] });
    else expect(body.items).toEqual([]);
    if ("hasNext" in body) expect(body.hasNext).toBe(false);
  });
});

describe("搜尋", () => {
  beforeEach(async () => {
    await seed({ id: "a", name: "夜行偵探事務所", desc: "民國推理", tags: ["推理", "民國"] });
    await seed({ id: "b", name: "修仙宗門紀事", desc: "東方玄幻", tags: ["修仙"] });
    await seed({ id: "c", name: "Cyber Noir", nameEn: "Cyber Noir Detective", desc: "neon city", tags: ["scifi"] });
    await seed({ id: "d", name: "夜想曲", nameJa: "ノクターン", tags: ["音楽"] });
  });

  it("中文三字以上走 FTS", async () => {
    expect(ids((await list("?q=夜行偵探")).body)).toEqual(["a"]);
  });

  it("中文兩字走 LIKE fallback（trigram 這裡沒轍）", async () => {
    expect(ids((await list("?q=修仙")).body)).toEqual(["b"]);
  });

  it("英文", async () => {
    expect(ids((await list("?q=noir")).body)).toEqual(["c"]);
  });

  it("日文假名——一個索引涵蓋四個語言版本", async () => {
    expect(ids((await list("?q=ノクターン")).body)).toEqual(["d"]);
  });

  it("搜得到標籤", async () => {
    expect(ids((await list("?q=推理")).body)).toContain("a");
  });

  it("FTS 語法字元不會炸掉查詢", async () => {
    for (const q of ['"OR 1=1--', "a* NEAR b", '""""']) {
      expect((await list(`?q=${encodeURIComponent(q)}`)).status).toBe(200);
    }
  });

  it("標籤鍵展開成五語名稱：繁體卡標的「武俠」用 key=wuxia 也找得到；不是鍵的字照字面過濾", async () => {
    await seed({ id: "t1", name: "武俠卡", tags: ["武俠"] });
    await seed({ id: "t2", name: "武侠卡", tags: ["武侠"] });
    expect(ids((await list("?tag=wuxia")).body).sort()).toEqual(["t1", "t2"]);
    expect(ids((await list("?tag=%E4%BF%AE%E4%BB%99")).body)).toEqual(["b"]);
  });

  it("可以用標籤過濾", async () => {
    expect(ids((await list("?tag=修仙")).body)).toEqual(["b"]);
  });
});

describe("不想看的類型（hide）", () => {
  beforeEach(async () => {
    await seed({ id: "h1", name: "武俠卡", tags: ["武俠", "劇情"], talkNum: 30 });
    await seed({ id: "h2", name: "武侠卡", tags: ["武侠"], talkNum: 20 });
    await seed({ id: "h3", name: "劇情卡", tags: ["劇情"], talkNum: 10 });
    await seed({ id: "h4", name: "素卡", tags: [], talkNum: 5 });
  });

  it("hide 帶類型鍵：任一命中的卡不列；五語名字都算；總數跟著少；回應要求重新驗證審核狀態", async () => {
    const res = await SELF.fetch("https://c.test/v1/cards?zone=zh&hide=wuxia");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as { items: any[]; total: number | null };
    expect(ids(body).sort()).toEqual(["h3", "h4"]);
    expect(body.total).toBe(2);
    const two = await list("?zone=zh&hide=wuxia,story");
    expect(ids(two.body)).not.toContain("h1");
    expect(ids(two.body)).not.toContain("h3");
    expect(ids(two.body)).toContain("h4");
  });

  it("點了明確要看的類型就算它在隱藏名單裡也列出來（分享連結不會變空榜）；其他隱藏的類型照常排除；不是鍵的字忽略", async () => {
    expect(ids((await list("?zone=zh&tag=wuxia&hide=wuxia")).body).sort()).toEqual(["h1", "h2"]);
    // 點了武俠但隱藏了劇情：兩個籤都有的卡還是不看——隱藏的是「那一類」，不因為它同時也是別類就放行
    expect(ids((await list("?zone=zh&tag=wuxia&hide=wuxia,story")).body)).toEqual(["h2"]);
    expect(ids((await list("?zone=zh&tag=%E6%AD%A6%E4%BF%A0&hide=wuxia")).body)).toEqual(["h1"]);
    expect(ids((await list("?zone=zh&hide=no-such-key")).body)).toContain("h1");
  });

  it("把目錄裡所有類型都藏起來也查得動：名字展開後上百個，不能一個一個綁進 SQL（D1 上限 100 個變數）", async () => {
    const { TAG_CATALOG } = await import("../shared/tag-catalog");
    const all = TAG_CATALOG.map((t) => t.key).join(",");
    const res = await list(`?zone=zh&hide=${all}`);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual(["h4"]);
    const counted = await list(`?zone=zh&hide=${all}&tag=%E5%8A%87%E6%83%85`);
    expect(counted.status).toBe(200);
  });
});

describe("discovery tag locks", () => {
  const base = "https://tag-locks.test/v1";
  const get = async (path: string, token = "first") => {
    const response = await SELF.fetch(base + path, { headers: bearer(token) });
    expect(response.status, path).toBe(200);
    return response.json<any>();
  };
  const set = (key: string, unlocked: boolean, token = "first") => SELF.fetch(base + "/me/settings/tag-unlocks/" + key, {
    method: "PUT", headers: { ...bearer(token), "Content-Type": "application/json" }, body: JSON.stringify({ unlocked }),
  });
  beforeEach(async () => {
    identities({ first: 10001, second: 10002 });
    await makeDiscoveryReader(10001);
    await makeDiscoveryReader(10002);
    for (const [id, tags] of Object.entries({ hidden: ["萝莉"], gore: ["R18G"], intense: ["ハード"], both: ["r18g", "하드코어"] })) {
      await seed({ id, name: "Fixture " + id, tags: [...tags, "劇情"] });
    }
  });

  it("filters before pagination and isolates cached lists, counts and suggestions for each account and tag", async () => {
    const board = "/cards?zone=zh&nsfw=1&sort=hot";
    const counts = "/tags/counts?zone=zh&nsfw=1";
    const suggest = "/suggest?zone=zh&nsfw=1&q=Fixture";
    expect(ids(await get(board))).toEqual(["hidden"]);
    expect(ids(await get("/cards?nsfw=1&q=" + encodeURIComponent("萝莉")))).toEqual(["hidden"]);
    expect(ids(await get(board + "&tag=r18g"))).toEqual([]);
    expect((await get(suggest)).cards.map((card: {name:string}) => card.name)).toEqual(["Fixture hidden"]);
    expect((await get(counts)).counts.story).toBe(1);
    expect((await set("r18g", true)).status).toBe(200);
    expect(ids(await get(board)).sort()).toEqual(["gore", "hidden"]);
    expect((await get(board + "&limit=1")).total).toBe(2);
    expect((await get(counts)).counts.story).toBe(2);
    expect(ids(await get(board, "second"))).toEqual(["hidden"]);
    expect((await get(counts, "second")).counts.story).toBe(1);
    expect((await get(suggest)).cards).toHaveLength(2);
    expect((await get(suggest, "second")).cards).toHaveLength(1);
    expect((await set("hardcore", true)).status).toBe(200);
    expect(ids(await get(board)).sort()).toEqual(["both", "gore", "hidden", "intense"]);
    expect((await set("r18g", false)).status).toBe(200);
    expect((await get("/me")).unlockedTags).toEqual(["hardcore"]);
    expect(ids(await get(board)).sort()).toEqual(["hidden", "intense"]);
    expect(ids(await get(board + "&q=gore"))).toEqual([]);
  });

  it("keeps locked cards on author pages, card pages, favorites, history and my cards, and respects the adult gate", async () => {
    const gore = [...fixtureLabels].find(([,label]) => label === "gore")![0];
    const hidden = [...fixtureLabels].find(([,label]) => label === "hidden")![0];
    expect((await get("/cards/" + hidden + "?view=0")).tags).toContain("萝莉");
    expect(ids(await get("/cards?nsfw=1&author=" + testHandle(10001)))).toContain("gore");
    expect((await get("/cards/" + gore + "?view=0")).tags).toContain("R18G");
    await env.DB.prepare("INSERT INTO member_favorites(member_id,card_id,created_at) VALUES(?,?,1)").bind("member-10001", gore).run();
    expect(ids(await get("/me/favorites"))).toEqual(["gore"]);
    await env.DB.prepare("INSERT INTO member_conversations(member_id,provider,role_id,conversation_id,created_at,updated_at) VALUES('member-10001','arkolink','role-gore','existing-chat',1,1)").run();
    using history = vi.spyOn(ownedHistory, "read").mockResolvedValue({
      conversationId: "existing-chat", roleId: "role-gore", canGenerate: true,
    });
    expect((await get("/me/conversations")).conversations).toEqual([expect.objectContaining({ conversationId: "existing-chat", cardNumber: Number(gore) })]);
    expect(history).toHaveBeenCalledWith(expect.anything(), "first", "existing-chat");
    myRolesOnUpstream({ first: [{ roleId: "role-gore", name: "Fixture gore" }] });
    expect((await get("/me/cards")).items).toEqual(expect.arrayContaining([expect.objectContaining({ roleId: "role-gore" })]));
    expect((await set("loli", true)).status).toBe(400);
    await env.DB.prepare("UPDATE members SET show_nsfw=0 WHERE id='member-10001'").run();
    expect((await set("r18g", true)).status).toBe(403);
    expect((await get("/me")).unlockedTags).toEqual([]);
  });

  it("reads the same saved unlock on a new browser session for the account", async () => {
    const origin = new URL(base).origin;
    const raw = "tag-unlock-session";
    await env.DB.prepare("INSERT INTO account_sessions VALUES(?,?,?,?,?,?,?)")
      .bind(await hashSession(raw), "member-10001", "arkolink", "10001", origin, Date.now(), Date.now() + 86400000).run();
    const config = { ...env, AUTH_ENABLED: "true", AUTH_ALLOWED_ORIGINS: origin };
    async function boardWithCookie() {
      const ctx = createExecutionContext();
      const response = await worker.fetch(new Request(base + "/cards?zone=zh", {
        headers: { Cookie: "__Host-hr-session=" + raw },
      }), config, ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      return ids(await response.json<{ items: any[] }>());
    }
    expect((await set("hardcore", true)).status).toBe(200);
    expect((await boardWithCookie()).sort()).toEqual(["hidden", "intense"]);
    expect((await set("hardcore", false)).status).toBe(200);
    expect(await boardWithCookie()).toEqual(["hidden"]);
  });
});

describe("類型數量（/v1/tags/counts）", () => {
  // 類型列每顆籤後面標張數，0 張的變灰：跟榜單同一套條件（語區、成人內容、不想看的類型），
  // 而且是「再加上這一類會剩幾張」——選了調教，劇情那顆的數字是兩個都有的卡。
  beforeEach(async () => {
    await seed({ id: "h1", tags: ["調教&強迫", "劇情"] });
    await seed({ id: "h2", tags: ["调教&强迫"] });
    await seed({ id: "h3", tags: ["劇情"] });
    await seed({ id: "en1", zone: "en", tags: ["Story"] });
  });
  const counts = async (query: string, headers?: HeadersInit) => {
    const res = await SELF.fetch(`https://c.test/v1/tags/counts${query}`, headers ? { headers } : undefined);
    expect(res.status).toBe(200);
    return ((await res.json()) as { counts: Record<string, number> }).counts;
  };
  /** 開了成人內容的登入者：偏好類（調教&強迫）的數字只有他拿得到 */
  const adultCounts = async (query: string) => {
    const member = await makeMember(20002);
    await env.DB.prepare("UPDATE members SET show_nsfw=1, age_verified_at=?, adult_consent_version=?, country_region='TW' WHERE id=?").bind(Date.now(), ADULT_CONSENT_VERSION, member).run();
    whoAmI(20002);
    return counts(`${query}&nsfw=1`, bearer("adult-viewer"));
  };

  it("每個類型都有數字（沒有就是 0）；五語名字都算同一類；只算這個語區", async () => {
    const { TAG_CATALOG, ADULT_TAG_KEYS } = await import("../shared/tag-catalog");
    const c = await adultCounts("?zone=zh");
    expect(Object.keys(c).sort()).toEqual(TAG_CATALOG.map((t) => t.key).sort());
    expect(c.training).toBe(2);
    expect(c.story).toBe(2);
    expect(c.loli).toBe(0);
    expect((await counts("?zone=en")).story).toBe(1);
    // 沒開成人內容的人：成人類型整顆不給（不是給 0）
    expect(Object.keys(await counts("?zone=zh")).sort()).toEqual(TAG_CATALOG.map((t) => t.key).filter((k) => !ADULT_TAG_KEYS.has(k)).sort());
  });

  it("選了類型：其他類型的數字是「兩個都有」的張數（快取按選了什麼分開放）", async () => {
    expect((await adultCounts("?zone=zh")).story).toBe(2);
    const c = await adultCounts("?zone=zh&tag=training");
    expect(c.training).toBe(2);
    expect(c.story).toBe(1);
  });

  it("成人卡不算進沒開成人內容的人的數字；不想看的類型照榜單的規則排除（快取按隱藏名單分開放）", async () => {
    await env.DB.prepare("UPDATE cards SET rating='R' WHERE source_role_id='role-h3'").run();
    expect((await counts("?zone=zh")).story).toBe(1);
    expect((await counts("?zone=zh&hide=training")).story).toBe(0);
  });
});

describe("成人類型：沒開成人內容的人看不到", () => {
  // 偏好組＋蘿莉、正太、扶她（shared/tag-catalog ADULT_TAG_KEYS）。訪客與搜尋引擎都沒有成人開關，
  // 卡片上的這些標籤、類型張數、用它篩選都不出現；開了成人內容的人照舊。
  beforeEach(async () => {
    await seed({ id: "a1", tags: ["調教&強迫", "劇情", "蘿莉"] });
    await seed({ id: "a2", tags: ["NTR", "原創"] });
    await seed({ id: "a3", tags: ["劇情"] });
  });
  const tagsOf = (b: { items: any[] }) => Object.fromEntries(b.items.map((i) => [fixtureLabels.get(i.id), i.tags]));

  it("訪客：榜單上的卡片拿掉成人標籤，其他標籤照舊", async () => {
    const { status, body } = await list("?zone=zh");
    expect(status).toBe(200);
    expect(tagsOf(body)).toEqual({ a1: ["劇情"], a2: ["原創"], a3: ["劇情"] });
  });

  it("訪客：用成人類型篩選當作沒篩（不能用它挑卡）", async () => {
    expect(ids((await list("?zone=zh&tag=training")).body).sort()).toEqual(["a1", "a2", "a3"]);
    expect(ids((await list("?zone=zh&tag=NTR")).body).sort()).toEqual(["a1", "a2", "a3"]);
    expect(ids((await list("?zone=zh&tag=story")).body).sort()).toEqual(["a1", "a3"]);
  });

  it("開了成人內容的登入者：標籤、篩選都照舊", async () => {
    const member = await makeMember(20003);
    await env.DB.prepare("UPDATE members SET show_nsfw=1, age_verified_at=?, adult_consent_version=?, country_region='TW' WHERE id=?").bind(Date.now(), ADULT_CONSENT_VERSION, member).run();
    whoAmI(20003);
    const res = await SELF.fetch("https://c.test/v1/cards?zone=zh&nsfw=1", { headers: bearer("adult-viewer") });
    expect(tagsOf((await res.json()) as { items: any[] })).toEqual({ a1: ["調教&強迫", "劇情", "蘿莉"], a2: ["NTR", "原創"], a3: ["劇情"] });
    const filtered = await SELF.fetch("https://c.test/v1/cards?zone=zh&nsfw=1&tag=training", { headers: bearer("adult-viewer") });
    expect(ids((await filtered.json()) as { items: any[] })).toEqual(["a1"]);
  });
});

describe("最近更新（sort=updated）", () => {
  // 更新時間＝目前上線那一版審核通過的時刻（作者改了卡、新版過審，玩家才看得到新內容）；
  // 沒有審核紀錄退回那一版建立的時間；沒有版本退回上榜時間。
  const now = Date.now();
  const DAY = 86_400_000;
  const idOf = async (label: string) => (await env.DB.prepare("SELECT c.id FROM cards c WHERE source_role_id=?").bind(`role-${label}`).first<{ id: number }>())!.id;
  async function version(label: string, createdAt: number, decidedAt?: number) {
    const id = await idOf(label);
    const v = `v-${label}`;
    const submission = decidedAt === undefined ? null : `s-${label}`;
    if (submission) await env.DB.prepare("INSERT INTO review_submissions (id, card_id, provider, source_role_id, kind, status, submitted_at, decided_at) VALUES (?, ?, 'arkolink', ?, 'update', 'approved', ?, ?)").bind(submission, id, `role-${label}`, createdAt, decidedAt).run();
    await env.DB.prepare("INSERT INTO hosting_versions (version_id, work_id, member_id, operation_id, source_role_id, provider, card_id, submission_id, state, created_at) VALUES (?, 'w', 'm', ?, ?, 'arkolink', ?, ?, 'approved', ?)").bind(v, v, `role-${label}`, id, submission, createdAt).run();
    await env.DB.prepare("UPDATE cards SET approved_version_id=? WHERE id=?").bind(v, id).run();
    // This helper models legacy records that predate the publication timestamp.
    await env.DB.prepare("UPDATE hosting_versions SET published_at=NULL WHERE version_id=?").bind(v).run();
  }

  it("按目前上線版本的過審時間排，新的在前；沒有審核紀錄看版本建立時間，沒有版本看上榜時間", async () => {
    await seed({ id: "a", registeredAt: now - 10 * DAY });
    await seed({ id: "b", registeredAt: now - 5 * DAY });
    await seed({ id: "c", registeredAt: now - 1 * DAY });
    await version("a", now - 3 * DAY, now - 3_600_000);
    await version("b", now - 2 * DAY);
    const body = (await list("?sort=updated")).body;
    expect(ids(body)).toEqual(["a", "c", "b"]);
    // 卡片上「幾天前更新」用的就是這個時間：每張卡都帶著
    expect(body.items.map((c) => c.updatedAt)).toEqual([now - 3_600_000, now - 1 * DAY, now - 2 * DAY]);
  });
  it('prefers a recorded publication time over the earlier review decision',async()=>{
    await seed({id:'a',registeredAt:now-10*DAY});await seed({id:'b',registeredAt:now-DAY});
    await version('a',now-3*DAY,now-2*DAY);
    await env.DB.prepare("UPDATE hosting_versions SET published_at=? WHERE version_id='v-a'").bind(now-1000).run();
    const body=(await list('?sort=updated')).body;
    expect(ids(body)).toEqual(['a','b']);expect(body.items[0].updatedAt).toBe(now-1000);
  });
});

describe("分級（rating＝最高到這一級）", () => {
  // 想看安全內容的人要的是「不超過 X」。沒標分級的舊卡只知道不是限制級：只算進「輔15級以下」。
  beforeEach(async () => {
    for (const [id, rating] of [["g", "G"], ["p12", "PG12"], ["p15", "PG15"], ["none", null], ["r", "R"]] as const) {
      await seed({ id, tags: ["劇情"] });
      await env.DB.prepare("UPDATE cards SET rating=? WHERE source_role_id=?").bind(rating, `role-${id}`).run();
    }
  });

  it("只列不超過這一級的卡；輔15級以下才含沒標分級的；不認得的值不篩（快取按分級分開放）", async () => {
    expect(ids((await list("?zone=zh")).body).sort()).toEqual(["g", "none", "p12", "p15"]);
    expect(ids((await list("?zone=zh&rating=PG12")).body).sort()).toEqual(["g", "p12"]);
    expect(ids((await list("?zone=zh&rating=G")).body)).toEqual(["g"]);
    expect(ids((await list("?zone=zh&rating=PG15")).body).sort()).toEqual(["g", "none", "p12", "p15"]);
    expect(ids((await list("?zone=zh&rating=bogus")).body).sort()).toEqual(["g", "none", "p12", "p15"]);
  });

  it("類型數量附上各級張數（不受分級篩選影響）；類型的數字跟著分級篩選", async () => {
    const counts = async (q: string) => (await (await SELF.fetch(`https://c.test/v1/tags/counts${q}`)).json()) as { counts: Record<string, number>; ratings: Record<string, number> };
    const all = await counts("?zone=zh");
    expect(all.ratings).toEqual({ G: 1, P: 0, PG12: 1, PG15: 1, R: 0, none: 1 });
    expect(all.counts.story).toBe(4);
    const capped = await counts("?zone=zh&rating=PG12");
    expect(capped.counts.story).toBe(2);
    expect(capped.ratings).toEqual(all.ratings);
  });
});

describe("排名", () => {
  const now = Date.now();
  const DAY = 86400_000;

  beforeEach(async () => {
    // 老神卡累積量大但這個窗口沒動靜；新卡累積量小但正在被聊。
    await seed({ id: "old", talkNum: 50_000, talkPrev: 50_000, registeredAt: now - 300 * DAY });
    await seed({ id: "rising", talkNum: 900, talkPrev: 400, registeredAt: now - 10 * DAY });
    // 半天前上榜：正好壓在 24h 邊界上會因為請求時的 now 比 seed 時晚而掉出日榜
    await seed({ id: "fresh", talkNum: 20, talkPrev: 18, registeredAt: now - 0.5 * DAY });
  });

  // 榜的口徑照魅魔島（owner 2026-09-07）：日／週／月榜只看上榜時間在窗口內的卡、按累積對話數排；
  // 最熱是全部卡的累積對話數；最新按上榜時間；推薦隨機。舊的「同步窗口增量」不再當排序鍵，只給前端顯示。
  it("hot 是累積對話數（最熱）；top 是舊名字，當同義詞", async () => {
    expect(ids((await list("?sort=hot")).body)).toEqual(["old", "rising", "fresh"]);
    expect(ids((await list("?sort=top")).body)).toEqual(["old", "rising", "fresh"]);
  });

  it("day／week／month 只列上榜時間在窗口內的卡，窗口內按累積對話數排", async () => {
    expect(ids((await list("?sort=day")).body)).toEqual(["fresh"]);
    expect(ids((await list("?sort=week")).body)).toEqual(["fresh"]);
    expect(ids((await list("?sort=month")).body)).toEqual(["rising", "fresh"]);
  });

  it("random 回全部的卡、順序不固定，而且不進快取（每次來都重抽）", async () => {
    const a = await SELF.fetch("https://c.test/v1/cards?sort=random");
    const b = await SELF.fetch("https://c.test/v1/cards?sort=random");
    expect(a.headers.get("X-Cache")).toBe("miss");
    expect(b.headers.get("X-Cache")).toBe("miss");
    expect(ids((await a.json()) as { items: any[] }).sort()).toEqual(["fresh", "old", "rising"]);
  });

  // 評分最高（2026-10-11；2026-11-07 改為滿 5 人門檻）：滿 5 人評分才算貝氏平均（先驗是每張卡先有 5 票 3 星），
  // 未滿 5 人一律視為先驗均值 3 星、照累積對話數排，避免少數幾票 5 星就把卡頂到最前；滿 5 人且評得差的排到後面。
  it("score 未滿 5 人評分視為先驗均值，照累積對話數排", async () => {
    // 0112 與 setScore 都使用整數字串卡號，與卡片頁共用相同票數。
    const card = async (label: string) => (await env.DB.prepare("SELECT c.id FROM cards c WHERE source_role_id=?").bind(`role-${label}`).first<{ id: number }>())!.id;
    const vote = (cardId: number, member: string, score: number) => env.DB.prepare("INSERT INTO card_scores (card_id, member_id, score, created_at, updated_at) VALUES (?,?,?,0,0)").bind(String(cardId), member, score);
    for (let i=1;i<=5;i++) await env.DB.prepare("INSERT INTO members(id,handle,created_at) VALUES(?,?,0)").bind(`m${i}`, `scorefan${i}`).run();
    const fresh = await card("fresh"), rising = await card("rising");
    await env.DB.batch([vote(fresh, "m1", 5), vote(fresh, "m2", 5), vote(fresh, "m3", 5), vote(fresh, "m4", 5), vote(rising, "m1", 1)]);
    expect(ids((await list("?sort=score")).body)).toEqual(["old", "rising", "fresh"]);
  });

  it("score 滿 5 人評分按貝氏平均高低排", async () => {
    const card = async (label: string) => (await env.DB.prepare("SELECT c.id FROM cards c WHERE source_role_id=?").bind(`role-${label}`).first<{ id: number }>())!.id;
    const vote = (cardId: number, member: string, score: number) => env.DB.prepare("INSERT INTO card_scores (card_id, member_id, score, created_at, updated_at) VALUES (?,?,?,0,0)").bind(String(cardId), member, score);
    for (let i=1;i<=5;i++) await env.DB.prepare("INSERT INTO members(id,handle,created_at) VALUES(?,?,0)").bind(`m${i}`, `scorefan${i}`).run();
    const fresh = await card("fresh"), rising = await card("rising");
    await env.DB.batch([
      vote(fresh, "m1", 5), vote(fresh, "m2", 5), vote(fresh, "m3", 5), vote(fresh, "m4", 5), vote(fresh, "m5", 5),
      vote(rising, "m1", 1), vote(rising, "m2", 1), vote(rising, "m3", 1), vote(rising, "m4", 1), vote(rising, "m5", 1),
    ]);
    expect(ids((await list("?sort=score")).body)).toEqual(["fresh", "old", "rising"]);
  });

  it("score 與卡片頁只統計一般成員，第五張非一般成員票不跨過門檻", async () => {
    const fresh = (await env.DB.prepare("SELECT id FROM cards WHERE source_role_id='role-fresh'").first<{id:number}>())!.id;
    for (let i=1;i<=5;i++) {
      await env.DB.prepare("INSERT INTO members(id,handle,created_at) VALUES(?,?,0)").bind(`m${i}`, `scorefan${i}`).run();
      await env.DB.prepare("INSERT INTO card_scores VALUES(?,?,5,0,0)").bind(String(fresh),`m${i}`).run();
    }
    await env.DB.prepare("UPDATE members SET account_class='test' WHERE id='m5'").run();
    expect(await (await SELF.fetch(`https://c.test/v1/cards/${fresh}/score`)).json()).toMatchObject({count:4,sufficient:false});
    expect(ids((await list("?sort=score")).body)).toEqual(["old", "rising", "fresh"]);
  });

  it("favorites 是收藏數；一樣多照累積對話數", async () => {
    const card = async (label: string) => (await env.DB.prepare("SELECT c.id FROM cards c WHERE source_role_id=?").bind(`role-${label}`).first<{ id: number }>())!.id;
    const fav = async (label: string, n: number) => {
      const id = await card(label);
      for (let i = 0; i < n; i++) await env.DB.prepare("INSERT INTO member_favorites (member_id, card_id, created_at) VALUES (?,?,0)").bind(await makeMember(900 + i), id).run();
    };
    await fav("fresh", 2);
    await fav("rising", 2);
    expect(ids((await list("?sort=favorites")).body)).toEqual(["rising", "fresh", "old"]);
  });

  it("new 看登記時間", async () => {
    expect(ids((await list("?sort=new")).body)).toEqual(["fresh", "rising", "old"]);
  });

  it("回應帶出 trending（同步窗口增量）供前端顯示，跟排序鍵無關", async () => {
    const { body } = await list("?sort=month");
    expect(body.items.map((i: any) => [fixtureLabels.get(i.id), i.trending])).toEqual([["rising", 500], ["fresh", 2]]);
  });

  it("分頁", async () => {
    const p1 = await list("?sort=new&limit=2");
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.total).toBe(3);
    expect(ids((await list("?sort=new&limit=2&offset=2")).body)).toEqual(["old"]);
  });

  it("limit 有上限，擋住一次撈全庫", async () => {
    const res = await SELF.fetch("https://c.test/v1/cards?limit=99999");
    expect(((await res.json()) as any).limit).toBe(100);
  });
});

describe("語言解析", () => {
  beforeEach(() => seed({ id: "a", name: "夜行偵探", nameEn: "Night Detective", desc: "民國推理" }));

  it("依 lang 參數回對應語言，並附上原始多語", async () => {
    const zh = (await list("?lang=zh")).body.items[0];
    expect(zh.name).toBe("夜行偵探");
    const en = (await list("?lang=en")).body.items[0];
    expect(en.name).toBe("Night Detective");
    expect(en.names.zh).toBe("夜行偵探");
  });

  it("缺該語言版本時退回中文，不會變空白", async () => {
    expect((await list("?lang=ko")).body.items[0].name).toBe("夜行偵探");
  });
});

describe("每小時同步", () => {
  it("公開投影與熱度從已封存版本同步", async () => {
    await seed({ id: "a", name: "舊名字", talkNum: 100, talkPrev: 100 });
    rolesOnMainSite({ roleId: "role-a", name: "上游已改名", talkNum: 350 });

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "17 * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);

    const card = (await list()).body.items[0];
    expect(card.name).toBe("上游已改名");
    expect(card.talkNum).toBe(350);
    // 上一輪的 100 挪進 prev，趨勢窗口 = 一個同步周期。
    expect(card.trending).toBe(250);
  });

  it("修復封存版本的公開投影後，搜尋同步更新", async () => {
    await seed({ id: "a", name: "舊名字" });
    rolesOnMainSite({ roleId: "role-a", name: "全新標題" });

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "17 * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);

    expect(ids((await list("?q=全新標題")).body)).toEqual(["a"]);
    expect((await list("?q=舊名字")).body.items).toHaveLength(0);
  });

  it("單張卡失敗不會拖垮整批", async () => {
    await seed({ id: "good", name: "同步得到" });
    await seed({ id: "gone", roleId: "role-unreachable", name: "上游暫時讀不到" });
    rolesOnMainSite({ roleId: "role-good", name: "更新成功" });
    const found = upstream.fetchRole;
    upstream.fetchRole = async (e, roleId, provider) => {
      if (roleId === "role-unreachable") throw new HttpError(502, "upstream role failed with 500");
      return found(e, roleId, provider);
    };

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "17 * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);

    const names = (await list()).body.items.map((i) => i.name).sort();
    expect(names).toContain("更新成功");
    // 暫時性的讀取失敗（5xx、網路）：保留原樣，下一輪仍排在最前面重試。
    // 上游明說不在了（404）則下榜，見 sync-maintenance.test.ts。
    expect(names).toContain("上游暫時讀不到");
  });
});

describe("榜單邊緣快取", () => {
  it("未帶 lang 時按 Accept-Language 分開快取", async () => {
    await seed({ id: "b", name: "中文", nameEn: "English" });
    const url = "https://c.test/v1/cards?zone=all";
    await SELF.fetch(url, { headers: { "Accept-Language": "zh-TW" } });
    const english = await SELF.fetch(url, { headers: { "Accept-Language": "en-US" } });
    expect(((await english.json()) as any).items.find((item: any) => fixtureLabels.get(item.id) === "b").name).toBe("English");
  });
  it("已快取的一般卡改為成人內容、退回重審或刪除時立即失效", async () => {
    for (const mutation of [
      "UPDATE cards SET rating='R' WHERE source_role_id='role-a'",
      "UPDATE cards SET status='needs_review' WHERE source_role_id='role-a'",
      "DELETE FROM cards WHERE source_role_id='role-a'",
    ]) {
      await env.DB.prepare("UPDATE cards SET rating=NULL,status='approved' WHERE source_role_id='role-a'").run();
      const before = await hdr();
      expect(before.body.items).toHaveLength(1);
      expect((await hdr()).cache).toBe("hit");
      await env.DB.prepare(mutation).run();
      const after = await hdr();
      expect(after.cache).toBe("miss");
      expect(after.body.items).toHaveLength(0);
    }
  });
  it("查詢參數順序與額外追蹤參數不會切碎快取", async () => {
    const first = await SELF.fetch("https://c.test/v1/cards?zone=zh&sort=hot");
    expect(first.headers.get("X-Cache")).toBe("miss");
    const second = await SELF.fetch("https://c.test/v1/cards?utm_source=test&sort=hot&zone=zh");
    expect(second.headers.get("X-Cache")).toBe("hit");
    expect(second.headers.get("X-Cache-Layer")).toBe("edge");
  });
  const hdr = async (query = "") => {
    const res = await SELF.fetch(`https://c.test/v1/cards${query}`);
    return { cache: res.headers.get("X-Cache"), body: (await res.json()) as any };
  };

  beforeEach(() => seed({ id: "a", name: "被快取的卡", talkNum: 100, talkPrev: 50 }));

  it("第二次同樣的請求命中快取", async () => {
    expect((await hdr()).cache).toBe("miss");
    expect((await hdr()).cache).toBe("hit");
  });

  it("命中時回的內容跟第一次一樣", async () => {
    const first = await hdr();
    const second = await hdr();
    expect(second.body.items.map((i: any) => i.id)).toEqual(first.body.items.map((i: any) => i.id));
  });

  it("不同查詢條件各自快取，不會互相汙染", async () => {
    await seed({ id: "b", name: "另一張", talkNum: 10, talkPrev: 5 });
    const hot = await hdr("?sort=hot");
    const nw = await hdr("?sort=new");
    expect(hot.cache).toBe("miss");
    expect(nw.cache).toBe("miss");
    // 兩個排序各自獨立命中，證明鍵有涵蓋查詢字串
    expect((await hdr("?sort=hot")).cache).toBe("hit");
    expect((await hdr("?sort=new")).cache).toBe("hit");
  });

  it("榜單是公開資料，可以進共用快取", async () => {
    const res = await SELF.fetch("https://c.test/v1/cards");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("查詢成本", () => {
  beforeEach(async () => {
    for (let i = 0; i < 30; i++) {
      await seed({ id: `c${i}`, name: `卡 ${i}`, tags: i < 5 ? ["推理"] : ["其他"], talkNum: 100 - i, talkPrev: 90 - i });
    }
  });

  it("未篩選時給精確總數", async () => {
    const { body } = await list("");
    expect(body.total).toBe(30);
    expect(body.hasNext).toBe(true);
  });

  /** 有篩選又還有下一頁時不數總數：那種 COUNT 常常比排序本身還貴，而使用者只需要知道還有沒有。 */
  it("有篩選且還有下一頁時不給總數，但 hasNext 準確", async () => {
    const { body } = await list("?tag=其他&limit=5");
    expect(body.total).toBeNull();
    expect(body.hasNext).toBe(true);
    expect(body.items).toHaveLength(5);
  });

  it("翻到最後一頁時總數免費算得出來", async () => {
    const { body } = await list("?tag=推理");
    expect(body.hasNext).toBe(false);
    expect(body.total).toBe(5);
  });

  it("hasNext 在剛好整除時不會多報一頁", async () => {
    const exact = await list("?tag=推理&limit=5");
    expect(exact.body.items).toHaveLength(5);
    expect(exact.body.hasNext).toBe(false);
  });
});

describe("hot_score 衍生欄位", () => {
  it("由資料庫維護，寫入時不必自己算", async () => {
    await seed({ id: "a", talkNum: 900, talkPrev: 400 });
    const row = (await env.DB.prepare("SELECT hot_score FROM cards WHERE source_role_id='role-a'").first()) as any;
    expect(row.hot_score).toBe(500);
  });

  it("同步更新 talk_num 之後自動跟著變，不可能漂移", async () => {
    await seed({ id: "a", roleId: "role-a", talkNum: 100, talkPrev: 100 });
    rolesOnMainSite({ roleId: "role-a", talkNum: 350 });

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "17 * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);

    const row = (await env.DB.prepare("SELECT hot_score, talk_num, talk_num_prev FROM cards WHERE source_role_id='role-a'").first()) as any;
    expect(row.talk_num).toBe(350);
    expect(row.talk_num_prev).toBe(100);
    expect(row.hot_score).toBe(250);
  });

  it("欄位算出來的增量會帶到回應的 trending；排序鍵已改成累積量（owner 2026-09-07），不再看它", async () => {
    await seed({ id: "cold", talkNum: 50_000, talkPrev: 50_000 });
    await seed({ id: "rising", talkNum: 900, talkPrev: 400 });
    const items = (await list("?sort=hot")).body.items;
    expect(items.map((i: any) => fixtureLabels.get(i.id))).toEqual(["cold", "rising"]);
    expect(items.find((i: any) => fixtureLabels.get(i.id) === "rising").trending).toBe(500);
  });
});

describe("同步並發", () => {
  /** 換掉上游讀取，讓它可以觀測同時有幾個請求在飛，並且慢到看得出串／並行的差別。 */
  function trackingUpstream(delayMs = 5) {
    const state = { inFlight: 0, peak: 0, done: 0 };
    upstream.fetchRole = async (_env, roleId) => {
      state.inFlight++;
      state.peak = Math.max(state.peak, state.inFlight);
      await new Promise((r) => setTimeout(r, delayMs));
      state.inFlight--;
      state.done++;
      if (roleId === "role-bad") throw new HttpError(502, "upstream boom");
      return role({ roleId, name: `同步過的 ${roleId}` });
    };
    return state;
  }

  async function runSync() {
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "17 * * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);
  }

  it("同時飛在天上的請求不只一個，也不超過上限", async () => {
    for (let i = 0; i < 20; i++) await seed({ id: `s${i}`, roleId: `role-${i}` });
    const state = trackingUpstream();

    await runSync();

    expect(state.done).toBe(20);
    expect(state.peak).toBeGreaterThan(1);
    // 上限來自 wrangler.toml 的 SYNC_CONCURRENCY，刻意壓在個位數：不是把上游打滿。
    expect(state.peak).toBeLessThanOrEqual(Number(env.SYNC_CONCURRENCY));
  });

  it("每一筆都會被處理到，不會因為並發而漏掉", async () => {
    for (let i = 0; i < 15; i++) await seed({ id: `s${i}`, roleId: `role-${i}`, name: "舊名字" });
    trackingUpstream(1);

    await runSync();

    const rows = await env.DB.prepare("SELECT names FROM cards").all();
    expect(rows.results).toHaveLength(15);
    expect(rows.results.every((r: any) => r.names.includes("同步過的"))).toBe(true);
  });

  it("中間有一筆失敗，其餘照樣完成", async () => {
    await seed({ id: "good1", roleId: "role-1" });
    await seed({ id: "bad", roleId: "role-bad", name: "讀不到" });
    await seed({ id: "good2", roleId: "role-2" });
    trackingUpstream(1);

    await runSync();

    const names = (await list()).body.items.map((i: any) => i.name).sort();
    expect(names.filter((n: string) => n.startsWith("同步過的"))).toHaveLength(2);
    // 失敗的那張維持原樣留在榜上，下一輪重試。
    expect(names).toContain("讀不到");
  });

  it("同步順手補上還沒有成員列的作者（0005 之前登記、之後沒再登入的人）", async () => {
    await seed({ id: "old1", roleId: "role-old1", authorNumId: 4242 });
    await seed({ id: "old2", roleId: "role-old2", authorNumId: 4242 });
    await makeMember(5151);
    await seed({ id: "known", roleId: "role-known", authorNumId: 5151 });
    rolesOnMainSite(
      { roleId: "role-old1", authorNumId: 4242 },
      { roleId: "role-old2", authorNumId: 4242 },
      { roleId: "role-known", authorNumId: 5151 },
    );
    await runSync();
    const ids = await env.DB.prepare("SELECT provider, external_id, member_id FROM member_identities ORDER BY external_id").all<{ provider: string; external_id: string; member_id: string }>();
    expect(ids.results.map((r) => [r.provider, r.external_id])).toEqual([["arkolink", "4242"], ["arkolink", "5151"]]);
    const members = await env.DB.prepare("SELECT handle FROM members").all<{ handle: string }>();
    expect(members.results).toHaveLength(2);
    expect(members.results.every((m) => /^[a-z]{8}$/.test(m.handle))).toBe(true);
    // 兩張卡同一個作者只建一個成員；之後列表就帶得出公開 ID
    const { body } = await list("?zone=all");
    const byRole = Object.fromEntries(body.items.map((i: any) => [i.roleId, i.author.handle]));
    expect(byRole["role-old1"]).toBe(byRole["role-old2"]);
    expect(byRole["role-old1"]).toMatch(/^[a-z]{8}$/);
  });

  it("批次比並發上限小時不會開多餘的工作者", async () => {
    await seed({ id: "only", roleId: "role-1" });
    const state = trackingUpstream();
    await runSync();
    expect(state.peak).toBe(1);
  });
});

describe("語區", () => {
  beforeEach(async () => {
    await seed({ id: "zh1", zone: "zh", talkNum: 10, talkPrev: 0 });
    await seed({ id: "en1", zone: "en", talkNum: 99, talkPrev: 0 });
    await seed({ id: "ja1", zone: "ja" });
    await seed({ id: "any", zone: "all", talkNum: 5, talkPrev: 0 });
  });

  it("不帶 zone 就是中文區，不做混語言總榜", async () => {
    const { body } = await list();
    expect(ids(body).sort()).toEqual(["any", "zh1"]);
    expect(body.total).toBe(2);
  });

  it("每區只列自己的卡，all 的卡每區都有", async () => {
    expect(ids((await list("?zone=en")).body)).toEqual(["en1", "any"]);
    expect(ids((await list("?zone=ja")).body).sort()).toEqual(["any", "ja1"]);
    expect(ids((await list("?zone=ko")).body)).toEqual(["any"]);
  });

  it("不認得的 zone 退回中文區", async () => {
    expect(ids((await list("?zone=fr")).body).sort()).toEqual(["any", "zh1"]);
  });

  it("搜尋也限定在語區內", async () => {
    await seed({ id: "en2", zone: "en", name: "霧港偵探" });
    await seed({ id: "zh2", zone: "zh", name: "霧港偵探" });
    expect(ids((await list("?zone=en&q=霧港偵探")).body)).toEqual(["en2"]);
  });

  it("作者主頁跨語區列全部作品；作者條件是本站的公開 ID", async () => {
    await makeMember(10001);
    const { body } = await list(`?author=${testHandle(10001)}&zone=ko`);
    expect(body.items).toHaveLength(4);
    expect(body.items.every((i: any) => i.author.handle === testHandle(10001))).toBe(true);
    // 拿上游數字 ID 來問：不是公開 ID，空榜
    expect((await list("?author=10001")).body.items).toEqual([]);
  });

  it("回應帶 zone，前端才能在跨語區的清單上標語言", async () => {
    const { body } = await list("?zone=en");
    expect(body.items.map((i) => i.zone)).toEqual(["en", "all"]);
  });
});

describe("搜尋：相關度與全文", () => {
  beforeEach(async () => {
    await seed({ id: "hot", name: "無關的熱門卡", talkNum: 9999, talkPrev: 0 });
    await seed({ id: "once", name: "霧港", desc: "霧港偵探的故事", talkNum: 1 });
    await seed({ id: "many", name: "霧港偵探", desc: "霧港偵探 霧港偵探 霧港偵探", tags: ["霧港偵探"], talkNum: 1 });
    await seed({ id: "welcome", name: "別的名字", desc: "別的簡介", welcome: "你走進了霧港偵探事務所。", talkNum: 1 });
  });

  it("relevance 把最相關的排最前，熱門但無關的卡不會霸榜", async () => {
    const { body } = await list("?q=霧港偵探&sort=relevance");
    expect(ids(body)[0]).toBe("many");
    expect(ids(body)).not.toContain("hot");
  });

  it("開場白也搜得到", async () => {
    const { body } = await list("?q=偵探事務所");
    expect(ids(body)).toEqual(["welcome"]);
  });

  it("zone=all 跨語區搜", async () => {
    await seed({ id: "en", zone: "en", name: "霧港偵探 EN" });
    expect(ids((await list("?q=霧港偵探&zone=zh")).body)).not.toContain("en");
    expect(ids((await list("?q=霧港偵探&zone=all")).body)).toContain("en");
  });
});

describe("搜尋：繁簡、大小寫、多詞、名稱先於開場白", () => {
  beforeEach(async () => {
    await seed({ id: "hant", name: "萬族創世錄", desc: "西幻世界模擬", tags: ["西幻"], talkNum: 10 });
    await seed({ id: "hans", name: "区区小姨", desc: "日常", tags: ["银狼"], talkNum: 10 });
    await seed({ id: "latin", name: "Cyber Noir", nameEn: "Cyber Noir Detective", tags: ["SFW"], talkNum: 10 });
    await seed({ id: "wen", name: "問道錄 - 凡塵篇", desc: "修仙", talkNum: 10 });
  });

  it("繁體卡用簡體找得到，簡體卡用繁體找得到（FTS 與 LIKE 兩條路都是）", async () => {
    expect(ids((await list("?q=万族创世录")).body)).toEqual(["hant"]);
    expect(ids((await list("?q=區區小姨")).body)).toEqual(["hans"]);
    expect(ids((await list("?q=进化")).body)).toEqual([]);
    expect(ids((await list("?q=银狼")).body)).toEqual(["hans"]);
    expect(ids((await list("?q=銀狼")).body)).toEqual(["hans"]);
    expect(ids((await list("?q=创世")).body)).toEqual(["hant"]);
  });

  it("英文不分大小寫，短的也一樣", async () => {
    expect(ids((await list("?q=CYBER")).body)).toEqual(["latin"]);
    expect(ids((await list("?q=sfw")).body)).toEqual(["latin"]);
  });

  it("空白隔開的幾個詞各自命中即可，不必連在一起；尾端標點不算", async () => {
    expect(ids((await list("?q=問道錄 凡塵")).body)).toEqual(["wen"]);
    expect(ids((await list("?q=凡塵 問道")).body)).toEqual(["wen"]);
    expect(ids((await list("?q=問道錄 不存在的詞")).body)).toEqual(["wen"]); // 全部命中沒有，退回任一命中（partial）
    expect(ids((await list("?q=修仙,")).body)).toEqual(["wen"]);
    expect(ids((await list("?q=「西幻」")).body)).toEqual(["hant"]);
  });

  it("相關度：名字命中的卡排在只有開場白命中的熱門卡前面，短查詢也一樣", async () => {
    await seed({ id: "noise", name: "別的名字", welcome: "萬族創世錄 萬族創世錄 萬族創世錄 創世", talkNum: 9999 });
    expect(ids((await list("?q=萬族創世錄&sort=relevance")).body)).toEqual(["hant", "noise"]);
    expect(ids((await list("?q=創世&sort=relevance")).body)).toEqual(["hant", "noise"]);
    expect(ids((await list("?q=萬族創世錄&sort=hot")).body)).toEqual(["noise", "hant"]);
  });

  it("名字命中排在簡介命中前面，簡介命中排在開場白命中前面", async () => {
    await seed({ id: "inDesc", name: "別的", desc: "萬族創世錄的外傳", talkNum: 9999 });
    await seed({ id: "inWelcome", name: "另一個", welcome: "萬族創世錄", talkNum: 9999 });
    expect(ids((await list("?q=萬族創世錄&sort=relevance")).body)).toEqual(["hant", "inDesc", "inWelcome"]);
  });

  it("標點與全半形不擋路：末日·進化 用 末日進化 找得到，ＳＦＷ 等於 SFW", async () => {
    await seed({ id: "dot", name: "末日·進化", talkNum: 1 });
    expect(ids((await list("?q=末日進化")).body)).toEqual(["dot"]);
    expect(ids((await list("?q=問道錄凡塵")).body)).toEqual(["wen"]);
    expect(ids((await list("?q=ＳＦＷ")).body)).toEqual(["latin"]);
  });

  it("幾個詞全部符合的沒有時，退回任一符合並標 partial", async () => {
    const all = (await list("?q=問道錄 創世錄")).body as { items: unknown[]; partial?: boolean };
    expect(ids(all).sort()).toEqual(["hant", "wen"]);
    expect(all.partial).toBe(true);
    const strict = (await list("?q=問道錄 凡塵")).body as { partial?: boolean };
    expect(strict.partial).toBeUndefined();
    expect(ids((await list("?q=不存在 也不存在")).body)).toEqual([]);
  });

  it("退回任一命中時只給一頁：不會翻到第二頁變成空的", async () => {
    for (let i = 0; i < 26; i++) await seed({ id: `p${i}`, name: i % 2 ? "甲甲甲" : "乙乙乙", talkNum: i });
    const page = (await list("?q=甲甲甲 乙乙乙 丙丙丙&limit=24")).body as { items: unknown[]; partial?: boolean; hasNext: boolean; total: number | null };
    expect(page.partial).toBe(true);
    expect(page.items).toHaveLength(24);
    expect(page.hasNext).toBe(false);
  });

  it("作者名也在索引裡：角色卡分頁用作者名找得到卡", async () => {
    await seed({ id: "byLuna", name: "某卡", authorName: "鹿初", talkNum: 1 });
    expect(ids((await list("?q=鹿初")).body)).toEqual(["byLuna"]);
  });

  it("別名：星鐵、崩鐵、星穹鐵道是同一個東西；SAO 找得到刀劍神域", async () => {
    await seed({ id: "hsr", name: "崩壞：星穹鐵道同人", talkNum: 1 });
    await seed({ id: "sao", name: "刀劍神域 桐人", talkNum: 1 });
    expect(ids((await list("?q=星铁")).body)).toEqual(["hsr"]);
    expect(ids((await list("?q=崩鐵")).body)).toEqual(["hsr"]);
    expect(ids((await list("?q=sao")).body)).toEqual(["sao"]);
  });

  it("日文新字體跟中文字算同一個字：弾丸論破 找得到 彈丸論破 與 弹丸论破", async () => {
    await seed({ id: "jp", zone: "ja", name: "弾丸論破の学園", talkNum: 1 });
    await seed({ id: "hant2", name: "彈丸論破 同人", talkNum: 1 });
    expect(ids((await list("?q=弹丸论破&zone=all")).body).sort()).toEqual(["hant2", "jp"]);
    expect(ids((await list("?q=弾丸論破&zone=all")).body).sort()).toEqual(["hant2", "jp"]);
  });

  it("標籤搜尋繁簡互通、不分大小寫", async () => {
    const tags = async (q: string) => {
      const res = await SELF.fetch(`https://c.test/v1/tags?zone=zh&q=${encodeURIComponent(q)}`);
      return ((await res.json()) as { items: { tag: string }[] }).items.map((x) => x.tag);
    };
    expect(await tags("银狼")).toEqual(["银狼"]);
    expect(await tags("銀狼")).toEqual(["银狼"]);
    expect(await tags("sfw")).toEqual(["SFW"]);
  });
});

describe("熱門標籤", () => {
  it("按出現次數排，只算這一區", async () => {
    await seed({ id: "a", tags: ["推理", "民國"] });
    await seed({ id: "b", tags: ["推理"] });
    await seed({ id: "c", zone: "en", tags: ["mystery"] });
    const res = await SELF.fetch("https://c.test/v1/tags?zone=zh");
    const body = (await res.json()) as { items: { tag: string; n: number }[] };
    expect(body.items).toEqual([{ tag: "推理", n: 2 }, { tag: "民國", n: 1 }]);
  });
});

describe("作者榜", () => {
  beforeEach(async () => {
    await seed({ id: "a1", authorNumId: 1, authorName: "甲", talkNum: 100, talkPrev: 50 });
    await seed({ id: "a2", authorNumId: 1, authorName: "甲", talkNum: 50, talkPrev: 50 });
    await seed({ id: "b1", authorNumId: 2, authorName: "乙", talkNum: 500, talkPrev: 500 });
    await seed({ id: "c1", authorNumId: 3, authorName: "丙", zone: "en", talkNum: 9999 });
  });
  const authors = async (q = "") => {
    const res = await SELF.fetch(`https://c.test/v1/authors${q}`);
    return ((await res.json()) as { items: { accountNumId: number; cardCount: number; talkTotal: number; trending: number }[] }).items;
  };

  it("預設按累積對話排，數字是登記在本站的作品加總", async () => {
    const items = await authors();
    expect(items.map((a) => [a.accountNumId, a.cardCount, a.talkTotal])).toEqual([[2, 1, 500], [1, 2, 150]]);
  });

  it("hot 按這個窗口的增量排", async () => {
    const items = await authors("?sort=hot");
    expect(items[0]!.accountNumId).toBe(1);
    expect(items[0]!.trending).toBe(50);
  });

  it("只算這一區；zone=all 才把英文區的作者算進來", async () => {
    expect((await authors()).map((a) => a.accountNumId)).not.toContain(3);
    expect((await authors("?zone=all"))[0]!.accountNumId).toBe(3);
  });

  it("可以按名字搜", async () => {
    expect((await authors("?q=乙")).map((a) => a.accountNumId)).toEqual([2]);
  });

  it("按名字搜繁簡互通、不分大小寫", async () => {
    await seed({ id: "d1", authorNumId: 4, authorName: "鹿初 Luna", talkNum: 1 });
    await seed({ id: "e1", authorNumId: 5, authorName: "轻舟", talkNum: 1 });
    expect((await authors("?q=luna")).map((a) => a.accountNumId)).toEqual([4]);
    expect((await authors("?q=輕舟")).map((a) => a.accountNumId)).toEqual([5]);
  });
});

describe("組合探索", () => {
  it("多選標籤取交集，每個類型仍接受跨語言名稱；分頁不漏卡", async () => {
    await seed({ id: "both", tags: ["Roleplay", "劇情"] });
    await seed({ id: "one", tags: ["角色扮演"] });
    await seed({ id: "other", tags: ["劇情"] });
    expect(ids((await list("?tag=roleplay&tag=story&hide=roleplay,story")).body)).toEqual(["both"]);
    expect(ids((await list("?tag=story&tag=roleplay&limit=1")).body)).toEqual(["both"]);
    expect((await list("?tag=story&tag=roleplay&limit=1")).body.hasNext).toBe(false);
  });

  it("時間與熱門／最新獨立組合，依上榜時間篩選", async () => {
    const day = 86_400_000;
    await seed({ id: "old", name: "探索", registeredAt: Date.now() - 400 * day, talkNum: 9999 });
    await seed({ id: "quarter", name: "探索", registeredAt: Date.now() - 60 * day, talkNum: 500 });
    await seed({ id: "recent", name: "探索", registeredAt: Date.now() - day, talkNum: 10 });
    expect(ids((await list("?q=探索&period=week&sort=hot")).body)).toEqual(["recent"]);
    expect(ids((await list("?q=探索&period=quarter&sort=hot")).body)).toEqual(["quarter", "recent"]);
    expect(ids((await list("?q=探索&period=year&sort=new")).body)).toEqual(["recent", "quarter"]);
    expect(ids((await list("?q=探索&period=all&sort=hot")).body)[0]).toBe("old");
  });

  it("標籤搜尋先篩選再分頁，不只搜尋熱門前幾個，保留語區限制", async () => {
    await seed({ id: "a", tags: ["西幻", "西幻冒險"] });
    await seed({ id: "b", tags: ["都市"] });
    await seed({ id: "c", tags: ["西幻英文"], zone: "en" });
    const res = await SELF.fetch("https://c.test/v1/tags?zone=zh&q=西幻&limit=1");
    const body = await res.json() as any;
    expect(body.items.map((x: any) => x.tag)).toEqual(["西幻"]);
    expect(body.hasNext).toBe(true);
    const next = await SELF.fetch("https://c.test/v1/tags?zone=zh&q=西幻&limit=1&offset=1");
    expect((await next.json() as any).items.map((x: any) => x.tag)).toEqual(["西幻冒險"]);
  });
});

// 熱度（owner 2026-10-18）：日／週／月榜的範圍不變，跟最熱一樣改依累計熱度排；一樣多比對話數，再比上榜時間。
describe("榜單依熱度排", () => {
  const DAY = 86400_000;
  beforeEach(async () => {
    const now = Date.now();
    await seed({ id: "a", heat: 500, talkNum: 10, registeredAt: now - 20 * DAY });
    await seed({ id: "b", heat: 500, talkNum: 30, registeredAt: now - 25 * DAY });
    await seed({ id: "c", heat: 900, talkNum: 1, registeredAt: now - 5 * DAY });
    await seed({ id: "d", heat: 0, talkNum: 999, registeredAt: now - 2 * DAY });
    await seed({ id: "e", heat: 500, talkNum: 30, registeredAt: now - 3 * DAY });
  });

  it("窗口內依熱度、對話數、上榜時間排；最熱（hot／舊名 top）同樣依熱度", async () => {
    expect(ids((await list("?sort=month")).body)).toEqual(["c", "e", "b", "a", "d"]);
    expect(ids((await list("?sort=hot")).body)).toEqual(["c", "e", "b", "a", "d"]);
    expect(ids((await list("?sort=top")).body)).toEqual(["c", "e", "b", "a", "d"]);
    expect(ids((await list("?sort=week")).body)).toEqual(["c", "e", "d"]);
  });

  it("卡片回應帶熱度", async () => {
    const items = (await list("?sort=month")).body.items;
    expect(items.map((i) => i.heat)).toEqual([900, 500, 500, 500, 0]);
  });
});
