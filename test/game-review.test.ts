import { SELF, env } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { syncBatch } from "../src/index";
import { projectRole, upstream } from "../src/upstream";
import { bearer, identities, makeAgent, makeReviewer, makeAdultReviewer, ratingBody, resetDb, restoreUpstream, reviewUpstream, rolesOnMainSite } from "./helpers";
import { legacyPolicyFixture } from "./work-policy-fixture";
import { frozenFixtureRoles } from "./hosted-fixture";

afterEach(() => restoreUpstream());

it("keeps ordered promo images and valid Steam IDs in the author projection only", () => {
  const promoImages = ["https://media.example/second.webp", "https://media.example/first.png"];
  const source = { isGame: true, engine: "phaser", promoImages, gameTags: [492, 19] };
  expect(projectRole(source, true).gameProjection).toMatchObject({ promoImages, gameTags: [492, 19] });
  expect(projectRole(source).gameProjection).toBeUndefined();
  expect(projectRole({ ...source, promoImages: [...promoImages, "javascript:alert(1)"], gameTags: [492, -1] }, true)
    .gameProjection).toMatchObject({ promoImages: [], gameTags: [] });
});

it("retains every schema-valid component declaration from the authenticated sealed version", () => {
  const commit = "a".repeat(40), manifestSha256 = "b".repeat(64);
  const components = Array.from({ length: 205 }, (_, index) => ({
    id: "game/demo-" + index, version: "1.0.0+" + "metadata".repeat(20), source: "github:fixture/repo", commit, manifestSha256,
  }));
  expect(projectRole({ isGame: true, engine: "phaser", components }, true).gameProjection?.components).toEqual(components);
  expect(projectRole({ isGame: true, engine: "phaser", components }).gameProjection).toBeUndefined();
});

it("keeps game review separate from card approval, rejects stale game verdicts, and clears a published version that loses eligibility", async () => {
  await resetDb();
  legacyPolicyFixture();
  identities({ author: 4701, reviewer: 4702, agent: 4703 });
  await makeReviewer(4702);
  await makeAgent(4703);
  rolesOnMainSite({ roleId: "game-review", authorNumId: 4701 });
  reviewUpstream(() => ({ gameHowToPlay: "Choose an action." }));
  const ordinary = upstream.fetchRole;
  const promoImages = ["https://media.example/game/first.webp", "https://media.example/game/second.png"];
  let eligible = true;
  let publicEligibility: boolean | undefined;
  upstream.fetchRole = async (...args) => {
    const stored = frozenFixtureRoles.get(args[1]);
    if (stored) return { ...stored, gameEligible: publicEligibility };
    return { ...await ordinary(...args), gameProjection: { eligible, engine: "phaser", components: [], promoImages } };
  };
  const call = (path: string, name: string, payload?: unknown) => SELF.fetch("https://c.test" + path, {
    method: payload === undefined ? "GET" : "POST",
    headers: { ...bearer(name), ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const submit = async (operationId = crypto.randomUUID()) => {
    const response = await call("/v1/cards", "author", { roleId: "game-review", ...ratingBody(true), operationId });
    expect([200,201], await response.clone().text()).toContain(response.status);
    return response;
  };
  const gameMarker = () => env.DB.prepare("SELECT is_game,game_engine FROM cards WHERE source_role_id='game-review'").first();
  const pending = async () => (await (await call("/v1/review/games", "reviewer"))
    .json<{items:{cardId:string;versionId:string;generation:string;reviewId:string;howToPlay?:string}[]}>()).items;
  const verdict = (row: {cardId:string;versionId:string;generation:string}, action: string, who = "reviewer") =>
    call("/v1/review/games/" + row.cardId, who, { action, versionId: row.versionId, generation: row.generation, reason: "fixture trial" });

  const claim = async (reviewId: string) => {
    const response = await call(`/v1/review/${reviewId}/claim`, "reviewer", {});
    expect(response.status,await response.clone().text()).toBe(200);
    return (await response.json<{generation:string}>()).generation;
  };
  const ordinaryApprove = async (reviewId: string, generation: string) => {
    const response = await call(`/v1/review/${reviewId}/stamp`, "reviewer", { verdict: "approve", note: "", generation });
    expect(response.status,await response.clone().text()).toBe(200);
  };
  const operation = crypto.randomUUID();
  await submit(operation);
  const initial = (await env.DB.prepare(`SELECT CAST(g.card_id AS TEXT) AS cardId,g.version_id AS versionId,g.generation,
    v.submission_id AS reviewId FROM card_game_reviews g JOIN hosting_versions v ON v.version_id=g.version_id`)
    .first<{cardId:string;versionId:string;generation:string;reviewId:string}>())!;
  expect((await verdict(initial, "confirm", "agent")).status).toBe(403);
  expect(await pending()).toEqual([]);
  expect(await (await call("/v1/review/games/"+initial.cardId,"reviewer")).json()).toEqual({items:[]});
  expect((await verdict(initial, "confirm")).status).toBe(403);
  await makeAdultReviewer(4702);
  expect((await pending())[0]?.versionId).toBe(initial.versionId);
  expect((await pending())[0]?.howToPlay).toBeUndefined();
  expect((await verdict(initial, "confirm")).status).toBe(409);
  const firstClaim = await claim(initial.reviewId);
  expect((await (await call("/v1/review/games/"+initial.cardId,"reviewer")).json<{items:{howToPlay:string}[]}>()).items[0])
    .toMatchObject({ howToPlay: "Choose an action.", promoImages });
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });
  expect((await verdict(initial!, "confirm")).status).toBe(200);
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });
  await ordinaryApprove(initial!.reviewId,firstClaim);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: "phaser" });
  await submit(operation);
  expect(await pending()).toEqual([]);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: "phaser" });
  expect(await env.DB.prepare("SELECT public_role FROM hosting_versions WHERE version_id=?")
    .bind(initial!.versionId).first<string>("public_role")).not.toContain("Choose an action.");

  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await submit();
  const [update] = await pending();
  expect(update?.versionId).not.toBe(initial?.versionId);
  expect((await verdict(initial!, "confirm")).status).toBe(409);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: "phaser" });
  const secondClaim = await claim(update!.reviewId);
  const refused = await verdict(update!, "deny");
  expect(refused.status).toBe(200);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: "phaser" });
  await ordinaryApprove(update!.reviewId,secondClaim);
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });

  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await submit();
  const [latest] = await pending();
  const thirdClaim = await claim(latest!.reviewId);
  expect((await verdict(latest!, "confirm")).status).toBe(200);
  await ordinaryApprove(latest!.reviewId,thirdClaim);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: "phaser" });
  await syncBatch(env);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: "phaser" });
  publicEligibility = false;
  await syncBatch(env);
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });
  expect((await verdict(latest!, "confirm")).status).toBe(409);
  expect(await env.DB.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE subject_kind='game_review'").first("c")).toBe(3);
});
