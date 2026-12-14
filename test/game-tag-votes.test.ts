import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { upsertCard } from "../src/cards";
import { refreshGameTagFilters, refreshGameVoterStatuses } from "../src/game-votes";
import { adultGameTagIds, gameTagById } from "../shared/game-tag-catalog";
import worker from "../src/index";
import { upstream } from "../src/upstream";
import { bearer, gamesGate, identities, makeMember, resetDb, restoreUpstream, role } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); restoreUpstream(); });

it("requires play, deduplicates votes, and returns the member's own vote below the display threshold", async () => {
  await resetDb();
  await gamesGate("on");
  identities({ first: 4921, second: 4922, third: 4923, unplayed: 4924 });
  for (const id of [4921, 4922, 4923, 4924]) await makeMember(id);
  upstream.fetchArchiveCount = async (_env, token) => token.includes("unplayed") ? 0 : 1;
  const roleId = "tag-vote-demo";
  await upsertCard(env.DB, role({ roleId, authorNumId: 4930 }), 101, { status: "approved" });
  const id = (await env.DB.prepare("SELECT id FROM cards WHERE source_role_id=?").bind(roleId).first<number>("id"))!;
  const version = "tags-v1";
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,state,created_at)
      VALUES (?,'game-test','fixture','op',?,'arkolink',?,'approved',1)`).bind(version, roleId, id),
    env.DB.prepare(`INSERT INTO card_game_reviews(version_id,card_id,engine,how_to_play,status,generation,created_at,author_tags,promo_images)
      VALUES (?,?,'none','','confirmed','test',1,'[492]','["https://media.example/promo.webp"]')`).bind(version, id),
    env.DB.prepare("UPDATE cards SET approved_version_id=? WHERE id=?").bind(version, id),
  ]);
  const api = async (method: string, path: string, actor?: string) => {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new Request("https://game-tags.test" + path, { method,
      headers: actor ? bearer(actor) : undefined }), env, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  };
  const vote = `/v1/cards/${id}/game-tags/19`;
  expect((await api("PUT", vote)).status).toBe(401);
  expect(await (await api("PUT", vote, "unplayed")).json()).toEqual({ error: "game_vote_not_played" });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await api("PUT", vote, "first");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ gameTagVotes: [{ id: 19, votes: 1, author: false, mine: true },
      { id: 492, votes: 0, author: true, mine: false }], gameVote: { canVote: true, limit: 5 } });
  }
  const detail = `/v1/cards/${id}?view=0`;
  expect(await (await api("GET", detail)).json()).toMatchObject({ gameTagVotes: [{ id: 492 }], promoImages: ["https://media.example/promo.webp"] });
  expect((await api("PUT", `/v1/cards/${id}/game-tags/${adultGameTagIds[0]}`, "first")).status).toBe(400);
  expect((await api("PUT", vote, "second")).status).toBe(200);
  expect((await api("PUT", vote, "third")).status).toBe(200);
  expect(await (await api("GET", detail)).json()).toMatchObject({ gameTagVotes: [{ id: 19, votes: 3 }, { id: 492 }] });
  const board = `/v1/cards?game=1&zone=all&gtag=19&gtag=492`;
  expect(await (await api("GET", board)).json()).toMatchObject({ items: [] });
  const now = Date.now();
  expect(await refreshGameTagFilters(env.DB, now)).toBe(0);
  await expect(refreshGameVoterStatuses({ ...env, HOSTING_SERVICE_KEY: undefined }, now)).rejects.toThrow("game_voter_status_unavailable");
  let suspended = false;
  const policy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(new URL(String(url)).pathname).toBe("/open/v1/hosting/account-status/batch");
    expect(new Headers(init?.headers).get("X-Hosting-Key")).toBe("fake-hosting-key");
    const { accountNumIds } = JSON.parse(String(init?.body)) as { accountNumIds: number[] };
    expect(accountNumIds).toEqual([4921, 4922, 4923]);
    return Response.json({ items: accountNumIds.map(accountNumId => ({ accountNumId, active: !suspended || accountNumId !== 4923 })) });
  });
  const proofEnv = { ...env, HOSTING_SERVICE_KEY: "fake-hosting-key" };
  expect(await refreshGameVoterStatuses(proofEnv, now)).toBe(3);
  expect(await refreshGameTagFilters(env.DB, now)).toBe(1);
  expect(await (await api("GET", board)).json()).toMatchObject({ items: [{ id: String(id), gameTags: [19, 492] }] });
  expect(await (await api("GET", "/v1/game-tags/counts")).json()).toMatchObject({ counts: { "19": 1, "492": 1 } });
  await env.DB.prepare("INSERT INTO card_game_tags_dirty(card_id,queued_at) VALUES(?,?)").bind(id, now).run();
  expect(await refreshGameTagFilters(env.DB, now + 600_001)).toBe(1);
  suspended = true;
  expect(await refreshGameVoterStatuses(proofEnv, now + 600_001)).toBe(3);
  expect(policy).toHaveBeenCalledTimes(2);
  expect(await refreshGameTagFilters(env.DB, now + 600_001)).toBe(1);
  expect(await (await api("GET", board)).json()).toMatchObject({ items: [] });
  expect(await (await api("GET", detail)).json()).toMatchObject({ gameTagVotes: [{ id: 492 }] });
  expect((await api("PUT", vote, "third")).status).toBe(403);
  suspended = false;
  expect(await refreshGameVoterStatuses(proofEnv, now + 1_200_002)).toBe(3);
  expect(await refreshGameTagFilters(env.DB, now + 1_200_002)).toBe(1);
  expect(await (await api("GET", board)).json()).toMatchObject({ items: [{ id: String(id), gameTags: [19, 492] }] });
  expect((await api("DELETE", vote, "third")).status).toBe(200);
  expect(await (await api("GET", detail)).json()).toMatchObject({ gameTagVotes: [{ id: 492 }] });
  const extras = [...gameTagById.values()].filter(tag => !tag.adult && tag.id !== 19).slice(0, 5);
  for (const tag of extras.slice(0,4)) expect((await api("PUT", `/v1/cards/${id}/game-tags/${tag.id}`, "first")).status).toBe(200);
  expect((await api("PUT", `/v1/cards/${id}/game-tags/${extras[4]!.id}`, "first")).status).toBe(409);
});
