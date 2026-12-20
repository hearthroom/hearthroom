import { SELF, env } from "cloudflare:test";
import { afterEach, expect, it } from "vitest";
import { syncBatch } from "../src/index";
import { projectRole, upstream } from "../src/upstream";
import { bearer, gamesGate, identities, makeAgent, makeReviewer, makeAdultReviewer, ratingBody, resetDb, restoreUpstream, reviewUpstream, rolesOnMainSite } from "./helpers";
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
  expect(projectRole({ isGame: true, engine: "godot", components: [] }, true).gameProjection?.engine).toBe("godot");
  expect(projectRole({ isGame: true, engine: "phaser", components }).gameProjection).toBeUndefined();
});

it.each(["sandbox", "classic"] as const)("reviews a %s game submission as part of the card review", async pageMode => {
  await resetDb();
  legacyPolicyFixture();
  identities({ author: 4701, reviewer: 4702, agent: 4703, observer: 4704, player: 4705 });
  await gamesGate("group", 4701, 4703, 4705);
  await makeReviewer(4702);
  await makeAgent(4703);
  await makeAdultReviewer(4704);
  rolesOnMainSite({ roleId: "game-review", authorNumId: 4701, nameEn: "Fixture game review" });
  const legacySteps = "Legacy reviewer instructions";
  reviewUpstream(() => ({ ...(pageMode === "classic" ? { gameHowToPlay: legacySteps } : {}), authorAsset: { pageMode, rules: [] } }));
  const ordinary = upstream.fetchRole;
  const promoImages = ["https://media.example/game/first.webp", "https://media.example/game/second.png"];
  const gameTags = [492, 19];
  const engine = pageMode === "classic" ? "none" : "phaser";
  const adult = pageMode === "sandbox";
  let eligible = true;
  let publicEligibility: boolean | undefined;
  upstream.fetchRole = async (...args) => {
    const stored = frozenFixtureRoles.get(args[1]);
    if (stored) return { ...stored, gameEligible: publicEligibility };
    return { ...await ordinary(...args), gameProjection: eligible
      ? { eligible, engine, components: [], promoImages, gameTags }
      : { eligible, components: [] } };
  };
  const call = (path: string, name: string, payload?: unknown) => SELF.fetch("https://c.test" + path, {
    method: payload === undefined ? "GET" : "POST",
    headers: { ...bearer(name), ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const submit = async (operationId = crypto.randomUUID()) => {
    const response = await call("/v1/cards", "author", { roleId: "game-review", ...ratingBody(adult), operationId });
    expect([200,201], await response.clone().text()).toContain(response.status);
    return response;
  };
  const gameMarker = () => env.DB.prepare("SELECT is_game,game_engine FROM cards WHERE source_role_id='game-review'").first();
  const queueGame = async (reviewId: string, who = "reviewer") => {
    const response = await call("/v1/review/queue?lang=en", who);
    expect(response.status, await response.clone().text()).toBe(200);
    const { items } = await response.json<{ items: { id: string; game: unknown }[] }>();
    return items.find(item => item.id === reviewId)?.game;
  };
  const detailGame = async (reviewId: string, who = "reviewer") => {
    const response = await call(`/v1/review/${reviewId}/detail`, who);
    expect(response.status, await response.clone().text()).toBe(200);
    const { detail } = await response.json<{ detail: { game?: unknown; promoImages?: string[]; gameHowToPlay?: string } }>();
    return detail;
  };

  const claim = async (reviewId: string) => {
    const response = await call(`/v1/review/${reviewId}/claim`, "reviewer", {});
    expect(response.status,await response.clone().text()).toBe(200);
    return (await response.json<{generation:string}>()).generation;
  };
  const readOwnGameReview = async (name = "author") => call("/v1/me/cards/game-review/game-review", name);
  const expectAuthorState = async (status: string, versionId: string | null, reason: string | null = null) => {
    const response = await readOwnGameReview();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status, versionId, reason });
  };
  const stamp = (reviewId: string, payload: Record<string, unknown>) => call(`/v1/review/${reviewId}/stamp`, "reviewer", payload);
  const ordinaryApprove = async (reviewId: string, generation: string, extra: Record<string, unknown> = {}) => {
    const response = await stamp(reviewId, { verdict: "approve", note: "", generation, ...extra });
    expect(response.status,await response.clone().text()).toBe(200);
  };
  const originalDraft = await (await submit()).json<{versionId: string}>();
  await expectAuthorState("pending", originalDraft.versionId);
  expect(await env.DB.prepare("SELECT promo_images,how_to_play FROM card_game_reviews WHERE version_id=?")
    .bind(originalDraft.versionId).first()).toEqual({ promo_images: JSON.stringify(promoImages), how_to_play: "" });
  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await expectAuthorState("none", null);

  // Simulate the Provider's sealed projection with the game declaration withdrawn.
  eligible = false;
  const withdrawn = await (await submit()).json<{versionId: string}>();
  await expectAuthorState("none", null);
  expect(await env.DB.prepare("SELECT promo_images FROM card_game_reviews WHERE version_id=?")
    .bind(withdrawn.versionId).first()).toBeNull();
  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);

  // A fresh eligible seal carries the Provider's restored photo order.
  eligible = true;
  const operation = crypto.randomUUID();
  await submit(operation);
  const initial = (await env.DB.prepare(`SELECT CAST(g.card_id AS TEXT) AS cardId,g.version_id AS versionId,g.generation,
    v.submission_id AS reviewId FROM card_game_reviews g JOIN hosting_versions v ON v.version_id=g.version_id
    ORDER BY v.created_at DESC,v.rowid DESC LIMIT 1`)
    .first<{cardId:string;versionId:string;generation:string;reviewId:string}>())!;
  expect(initial.versionId).not.toBe(originalDraft.versionId);
  await expectAuthorState("pending", initial.versionId);
  expect((await readOwnGameReview("agent")).status).toBe(404);
  expect((await readOwnGameReview("observer")).status).toBe(404);
  if (!adult) {
    await gamesGate("group", 4703, 4705);
    expect((await readOwnGameReview()).status).toBe(404);
    await gamesGate("group", 4701, 4703, 4705);
  }
  // The separate game queue is gone. A game submission is a mark on the card submission.
  expect((await call("/v1/review/games", "reviewer")).status).toBe(404);
  expect((await call("/v1/review/games/" + initial.cardId, "reviewer")).status).toBe(404);
  expect((await call("/v1/review/games/" + initial.cardId, "reviewer", { action: "confirm" })).status).toBe(404);
  if (adult) await makeAdultReviewer(4702);
  const queue = await (await call("/v1/review/queue?refreshCounts=1", "reviewer")).json<{ counts: Record<string, unknown> }>();
  expect(queue.counts).not.toHaveProperty("games");
  expect(await queueGame(initial.reviewId)).toEqual({ tags: gameTags });
  // A dropped game submission keeps its mark so whoever restores it knows what it is.
  expect((await call(`/v1/review/${initial.reviewId}/drop`, "reviewer", {})).status).toBe(200);
  const dropped = await (await call("/v1/review/dropped", "reviewer")).json<{ items: { id: string; game: boolean }[] }>();
  expect(dropped.items).toEqual([expect.objectContaining({ id: initial.reviewId, game: true })]);
  expect((await call(`/v1/review/${initial.reviewId}/restore`, "reviewer", {})).status).toBe(200);
  const firstClaim = await claim(initial.reviewId);
  await env.DB.prepare("UPDATE card_game_reviews SET how_to_play=? WHERE version_id=?").bind(legacySteps, initial.versionId).run();
  const firstDetail = await detailGame(initial.reviewId);
  expect(firstDetail.game).toEqual({ status: "pending", tags: gameTags });
  expect(firstDetail.promoImages).toEqual(promoImages);
  expect(firstDetail).not.toHaveProperty("gameHowToPlay");
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });

  // Skipping the game needs an approval and a reason the author can read.
  expect((await stamp(initial.reviewId, { verdict: "reject", reasons: ["other"], note: "No.", generation: firstClaim, gameSkipReason: "Not a game." })).status).toBe(400);
  expect((await stamp(initial.reviewId, { verdict: "approve", note: "", generation: firstClaim, gameSkipReason: "   " })).status).toBe(400);
  expect((await stamp(initial.reviewId, { verdict: "approve", note: "", generation: firstClaim, gameSkipReason: 7 })).status).toBe(400);
  expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(initial.reviewId).first("status")).toBe("pending");

  // One approval publishes the card and lists it as a game.
  await ordinaryApprove(initial.reviewId, firstClaim);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  await expectAuthorState("confirmed", initial.versionId);
  expect(await env.DB.prepare("SELECT public_role FROM hosting_versions WHERE version_id=?")
    .bind(initial.versionId).first<string>("public_role")).not.toContain(legacySteps);
  await submit(operation);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });

  // An update can pass as a card while the reviewer leaves it out of Games.
  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await submit();
  const update = (await env.DB.prepare(`SELECT g.version_id AS versionId,v.submission_id AS reviewId FROM card_game_reviews g
    JOIN hosting_versions v ON v.version_id=g.version_id ORDER BY v.created_at DESC,v.rowid DESC LIMIT 1`)
    .first<{versionId:string;reviewId:string}>())!;
  await expectAuthorState("pending", update.versionId);
  expect(await queueGame(update.reviewId)).toEqual({ tags: gameTags });
  const secondClaim = await claim(update.reviewId);
  await ordinaryApprove(update.reviewId, secondClaim, { gameSkipReason: "  Plays as a chat story.  " });
  await expectAuthorState("denied", update.versionId, "Plays as a chat story.");
  // The decided submission keeps its game mark and shows the reason the author got.
  expect((await detailGame(update.reviewId)).game).toEqual({ status: "denied", tags: gameTags, reason: "Plays as a chat story." });
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });
  expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(update.reviewId).first("status")).toBe("approved");

  // A rejected card ends its pending game submission without a game verdict.
  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await submit();
  const rejected = (await env.DB.prepare(`SELECT g.version_id AS versionId,v.submission_id AS reviewId FROM card_game_reviews g
    JOIN hosting_versions v ON v.version_id=g.version_id ORDER BY v.created_at DESC,v.rowid DESC LIMIT 1`)
    .first<{versionId:string;reviewId:string}>())!;
  const thirdClaim = await claim(rejected.reviewId);
  const refused = await stamp(rejected.reviewId, { verdict: "reject", reasons: ["other"], note: "Ordinary card rejection.", generation: thirdClaim });
  expect(refused.status, await refused.clone().text()).toBe(200);
  await expectAuthorState("none", null);
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });

  // An ordinary card has no game to leave out.
  eligible = false;
  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await submit();
  const plain = (await env.DB.prepare(`SELECT id FROM review_submissions ORDER BY submitted_at DESC,rowid DESC LIMIT 1`).first<string>("id"))!;
  expect(await queueGame(plain)).toBeNull();
  const plainClaim = await claim(plain);
  expect((await detailGame(plain)).game).toBeUndefined();
  const skipWithoutGame = await stamp(plain, { verdict: "approve", note: "", generation: plainClaim, gameSkipReason: "Not a game." });
  expect(skipWithoutGame.status, await skipWithoutGame.clone().text()).toBe(409);
  expect(await skipWithoutGame.json()).toMatchObject({ error: "game_submission_changed" });
  expect((await stamp(plain, { verdict: "reject", reasons: ["other"], note: "Ordinary card rejection.", generation: plainClaim })).status).toBe(200);
  eligible = true;

  // The approval itself lists the game, whichever path writes it.
  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await submit();
  const latest = (await env.DB.prepare(`SELECT CAST(g.card_id AS TEXT) AS cardId,g.version_id AS versionId,v.submission_id AS reviewId
    FROM card_game_reviews g JOIN hosting_versions v ON v.version_id=g.version_id ORDER BY v.created_at DESC,v.rowid DESC LIMIT 1`)
    .first<{cardId:string;versionId:string;reviewId:string}>())!;
  const fourthClaim = await claim(latest.reviewId);
  await ordinaryApprove(latest.reviewId, fourthClaim);
  await expectAuthorState("confirmed", latest.versionId);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  const decided = await detailGame(latest.reviewId);
  expect(decided.game).toEqual({ status: "confirmed", tags: gameTags });
  if (!adult) {
    const gameBoard = await call("/v1/cards?game=1&zone=all", "author");
    expect(gameBoard.status).toBe(200);
    expect((await gameBoard.json<{items:unknown[]}>()).items)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: latest.cardId, isGame: true })]));
    upstream.fetchArchiveCount = async () => 1;
    const cardPage = await call(`/v1/cards/${latest.cardId}?view=0`, "player");
    expect(cardPage.status).toBe(200);
    expect(await cardPage.json()).toMatchObject({
      isGame: true, promoImages,
      gameTagVotes: expect.arrayContaining(gameTags.map(id => expect.objectContaining({ id, author: true }))),
    });
    const vote = await SELF.fetch(`https://c.test/v1/cards/${latest.cardId}/game-tags/19`, {
      method: "PUT", headers: bearer("player"),
    });
    expect(vote.status).toBe(200);
    expect(await vote.json()).toMatchObject({
      gameTagVotes: expect.arrayContaining([expect.objectContaining({ id: 19, author: true, mine: true })]),
    });
  }
  await syncBatch(env);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  publicEligibility = false;
  await syncBatch(env);
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });
  await expectAuthorState("none", null);
  // Only the reviewer's skip writes a game decision record.
  expect(await env.DB.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE subject_kind='game_review'").first("c")).toBe(1);
  if (!adult) {
    const removal = crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO reviewer_card_deletions
      (removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at)
      VALUES(?,?,'arkolink','game-review','fixture','fixture',0,'hiding',?)`)
      .bind(removal, latest.cardId, Date.now()).run();
    expect((await readOwnGameReview()).status).toBe(404);
  }
});

it("persists and projects engine='godot' through card_game_reviews in D1", async () => {
  await resetDb();
  legacyPolicyFixture();
  identities({ author: 4711, reviewer: 4712 });
  await gamesGate("on");
  await makeReviewer(4712);
  rolesOnMainSite({ roleId: "godot-review", authorNumId: 4711, nameEn: "Godot Starter" });
  reviewUpstream(() => ({ authorAsset: { pageMode: "sandbox", rules: [] } }));
  const ordinary = upstream.fetchRole;
  upstream.fetchRole = async (...args) => {
    const stored = frozenFixtureRoles.get(args[1]);
    if (stored) return stored;
    return { ...await ordinary(...args), gameProjection: { eligible: true, engine: "godot", components: [], gameTags: [19] } };
  };
  const call = (path: string, name: string, payload?: unknown) => SELF.fetch("https://c.test" + path, {
    method: payload === undefined ? "GET" : "POST",
    headers: { ...bearer(name), ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const submitted = await call("/v1/cards", "author", { roleId: "godot-review", ...ratingBody(false), operationId: crypto.randomUUID() });
  expect([200, 201], await submitted.clone().text()).toContain(submitted.status);
  const { versionId } = await submitted.json<{ versionId: string }>();
  const row = await env.DB.prepare("SELECT card_id, engine, status, generation FROM card_game_reviews WHERE version_id=?").bind(versionId).first<{ card_id: number; engine: string; status: string; generation: string }>();
  expect(row).toMatchObject({ engine: "godot", status: "pending" });
  // The game rides on the card submission: approving the card lists the godot game, no separate confirm.
  const reviewId = await env.DB.prepare("SELECT submission_id FROM hosting_versions WHERE version_id=?").bind(versionId).first<string>("submission_id");
  const queue = await (await call("/v1/review/queue?lang=en", "reviewer")).json<{ items: { id: string; game?: { tags: number[] } }[] }>();
  expect(queue.items.find(entry => entry.id === reviewId)?.game).toEqual({ tags: [19] });
  const claimed = await call(`/v1/review/${reviewId}/claim`, "reviewer", {});
  expect(claimed.status).toBe(200);
  const { generation: reviewGen } = await claimed.json<{ generation: string }>();
  expect((await call(`/v1/review/${reviewId}/stamp`, "reviewer", { verdict: "approve", note: "", generation: reviewGen })).status).toBe(200);
  expect(await env.DB.prepare("SELECT engine, status FROM card_game_reviews WHERE version_id=?").bind(versionId).first()).toEqual({ engine: "godot", status: "confirmed" });
  expect(await env.DB.prepare("SELECT is_game, game_engine FROM cards WHERE source_role_id='godot-review'").first()).toEqual({ is_game: 1, game_engine: "godot" });
});
