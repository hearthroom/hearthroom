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

type PageMode = "sandbox" | "classic";

async function setupGameReviewFixture(pageMode: PageMode) {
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
  const state = { eligible: true, publicEligibility: undefined as boolean | undefined };
  upstream.fetchRole = async (...args) => {
    const stored = frozenFixtureRoles.get(args[1]);
    if (stored) return { ...stored, gameEligible: state.publicEligibility };
    return { ...await ordinary(...args), gameProjection: state.eligible
      ? { eligible: state.eligible, engine, components: [], promoImages, gameTags }
      : { eligible: state.eligible, components: [] } };
  };
  const call = (path: string, name: string, payload?: unknown) => SELF.fetch("https://c.test" + path, {
    method: payload === undefined ? "GET" : "POST",
    headers: { ...bearer(name), ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const submit = async (operationId = crypto.randomUUID()) => {
    const response = await call("/v1/cards", "author", { roleId: "game-review", ...ratingBody(adult), operationId });
    expect([200, 201], await response.clone().text()).toContain(response.status);
    return response;
  };
  // Look up the submitted version by its returned versionId rather than ORDER BY created_at
  // so back-to-back submissions never pick the wrong row if the host clock steps backwards.
  const submitGameVersion = async (operationId = crypto.randomUUID()) => {
    const { versionId } = await (await submit(operationId)).json<{ versionId: string }>();
    return (await env.DB.prepare(`SELECT CAST(g.card_id AS TEXT) AS cardId,g.version_id AS versionId,g.generation,
      v.submission_id AS reviewId FROM card_game_reviews g JOIN hosting_versions v ON v.version_id=g.version_id
      WHERE g.version_id=?`).bind(versionId)
      .first<{ cardId: string; versionId: string; generation: string; reviewId: string }>())!;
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
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json<{ generation: string }>()).generation;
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
    expect(response.status, await response.clone().text()).toBe(200);
  };
  return {
    legacySteps, promoImages, gameTags, engine, adult, state,
    call, submit, submitGameVersion, gameMarker, queueGame, detailGame,
    claim, readOwnGameReview, expectAuthorState, stamp, ordinaryApprove,
  };
}

it.each(["sandbox", "classic"] as const)("tracks draft submission, withdrawal, and re-seal for a %s game", async pageMode => {
  const f = await setupGameReviewFixture(pageMode);
  const originalDraft = await (await f.submit()).json<{ versionId: string }>();
  await f.expectAuthorState("pending", originalDraft.versionId);
  expect(await env.DB.prepare("SELECT promo_images,how_to_play FROM card_game_reviews WHERE version_id=?")
    .bind(originalDraft.versionId).first()).toEqual({ promo_images: JSON.stringify(f.promoImages), how_to_play: "" });
  expect((await f.call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await f.expectAuthorState("none", null);

  // Simulate the Provider's sealed projection with the game declaration withdrawn.
  f.state.eligible = false;
  const withdrawn = await (await f.submit()).json<{ versionId: string }>();
  await f.expectAuthorState("none", null);
  expect(await env.DB.prepare("SELECT promo_images FROM card_game_reviews WHERE version_id=?")
    .bind(withdrawn.versionId).first()).toBeNull();
  expect((await f.call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);

  // A fresh eligible seal carries the Provider's restored photo order.
  f.state.eligible = true;
  const restored = await f.submitGameVersion();
  expect(restored.versionId).not.toBe(originalDraft.versionId);
  await f.expectAuthorState("pending", restored.versionId);
});

it.each(["sandbox", "classic"] as const)("queues, drops/restores, validates skips, and approves a %s game submission", async pageMode => {
  const f = await setupGameReviewFixture(pageMode);
  const operation = crypto.randomUUID();
  const initial = await f.submitGameVersion(operation);
  await f.expectAuthorState("pending", initial.versionId);
  expect((await f.readOwnGameReview("agent")).status).toBe(404);
  expect((await f.readOwnGameReview("observer")).status).toBe(404);
  if (!f.adult) {
    await gamesGate("group", 4703, 4705);
    expect((await f.readOwnGameReview()).status).toBe(404);
    await gamesGate("group", 4701, 4703, 4705);
  }
  // The separate game queue is gone. A game submission is a mark on the card submission.
  expect((await f.call("/v1/review/games", "reviewer")).status).toBe(404);
  expect((await f.call("/v1/review/games/" + initial.cardId, "reviewer")).status).toBe(404);
  expect((await f.call("/v1/review/games/" + initial.cardId, "reviewer", { action: "confirm" })).status).toBe(404);
  if (f.adult) await makeAdultReviewer(4702);
  const queue = await (await f.call("/v1/review/queue?refreshCounts=1", "reviewer")).json<{ counts: Record<string, unknown> }>();
  expect(queue.counts).not.toHaveProperty("games");
  expect(await f.queueGame(initial.reviewId)).toEqual({ tags: f.gameTags });
  // A dropped game submission keeps its mark so whoever restores it knows what it is.
  expect((await f.call(`/v1/review/${initial.reviewId}/drop`, "reviewer", {})).status).toBe(200);
  const dropped = await (await f.call("/v1/review/dropped", "reviewer")).json<{ items: { id: string; game: boolean }[] }>();
  expect(dropped.items).toEqual([expect.objectContaining({ id: initial.reviewId, game: true })]);
  expect((await f.call(`/v1/review/${initial.reviewId}/restore`, "reviewer", {})).status).toBe(200);
  const firstClaim = await f.claim(initial.reviewId);
  await env.DB.prepare("UPDATE card_game_reviews SET how_to_play=? WHERE version_id=?").bind(f.legacySteps, initial.versionId).run();
  const firstDetail = await f.detailGame(initial.reviewId);
  expect(firstDetail.game).toEqual({ status: "pending", tags: f.gameTags });
  expect(firstDetail.promoImages).toEqual(f.promoImages);
  expect(firstDetail).not.toHaveProperty("gameHowToPlay");
  expect(await f.gameMarker()).toEqual({ is_game: 0, game_engine: null });

  // Skipping the game needs an approval and a reason the author can read.
  expect((await f.stamp(initial.reviewId, { verdict: "reject", reasons: ["other"], note: "No.", generation: firstClaim, gameSkipReason: "Not a game." })).status).toBe(400);
  expect((await f.stamp(initial.reviewId, { verdict: "approve", note: "", generation: firstClaim, gameSkipReason: "   " })).status).toBe(400);
  expect((await f.stamp(initial.reviewId, { verdict: "approve", note: "", generation: firstClaim, gameSkipReason: 7 })).status).toBe(400);
  expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(initial.reviewId).first("status")).toBe("pending");

  // One approval publishes the card and lists it as a game.
  await f.ordinaryApprove(initial.reviewId, firstClaim);
  expect(await f.gameMarker()).toEqual({ is_game: 1, game_engine: f.engine });
  await f.expectAuthorState("confirmed", initial.versionId);
  expect(await env.DB.prepare("SELECT public_role FROM hosting_versions WHERE version_id=?")
    .bind(initial.versionId).first<string>("public_role")).not.toContain(f.legacySteps);
  await f.submit(operation);
  expect(await f.gameMarker()).toEqual({ is_game: 1, game_engine: f.engine });
  expect(await env.DB.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE subject_kind='game_review'").first("c")).toBe(0);
});

it.each(["sandbox", "classic"] as const)("approves an updated %s card while leaving it out of Games, then relists on a later approval", async pageMode => {
  const f = await setupGameReviewFixture(pageMode);
  if (f.adult) await makeAdultReviewer(4702);
  const initial = await f.submitGameVersion();
  await f.ordinaryApprove(initial.reviewId, await f.claim(initial.reviewId));

  // An update can pass as a card while the reviewer leaves it out of Games.
  expect((await f.call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  const update = await f.submitGameVersion();
  await f.expectAuthorState("pending", update.versionId);
  expect(await f.queueGame(update.reviewId)).toEqual({ tags: f.gameTags });
  const secondClaim = await f.claim(update.reviewId);
  await f.ordinaryApprove(update.reviewId, secondClaim, { gameSkipReason: "  Plays as a chat story.  " });
  await f.expectAuthorState("denied", update.versionId, "Plays as a chat story.");
  // The decided submission keeps its game mark and shows the reason the author got.
  expect((await f.detailGame(update.reviewId)).game).toEqual({ status: "denied", tags: f.gameTags, reason: "Plays as a chat story." });
  expect(await f.gameMarker()).toEqual({ is_game: 0, game_engine: null });
  expect(await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(update.reviewId).first("status")).toBe("approved");
  // Only the reviewer's skip writes a game decision record.
  expect(await env.DB.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE subject_kind='game_review'").first("c")).toBe(1);

  // A subsequent eligible update approved without skipping relists the card as a game (is_game 0 -> 1).
  expect((await f.call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  const relisted = await f.submitGameVersion();
  await f.ordinaryApprove(relisted.reviewId, await f.claim(relisted.reviewId));
  await f.expectAuthorState("confirmed", relisted.versionId);
  expect(await f.gameMarker()).toEqual({ is_game: 1, game_engine: f.engine });
  expect(await env.DB.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE subject_kind='game_review'").first("c")).toBe(1);
});

it.each(["sandbox", "classic"] as const)("ends a pending %s game update on rejection and rejects skip on a plain card", async pageMode => {
  const f = await setupGameReviewFixture(pageMode);
  if (f.adult) await makeAdultReviewer(4702);

  // Publish an ordinary (non-game) approved version first so the rejection below exercises
  // rejecting an update on an already-published card (not a first-time submission).
  f.state.eligible = false;
  const { versionId: baseVersion } = await (await f.submit()).json<{ versionId: string }>();
  const baseReview = (await env.DB.prepare("SELECT submission_id FROM hosting_versions WHERE version_id=?").bind(baseVersion).first<string>("submission_id"))!;
  await f.ordinaryApprove(baseReview, await f.claim(baseReview));
  expect(await f.gameMarker()).toEqual({ is_game: 0, game_engine: null });

  // A rejected card update ends its pending game submission without a game verdict.
  f.state.eligible = true;
  expect((await f.call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  const rejected = await f.submitGameVersion();
  const thirdClaim = await f.claim(rejected.reviewId);
  const refused = await f.stamp(rejected.reviewId, { verdict: "reject", reasons: ["other"], note: "Ordinary card rejection.", generation: thirdClaim });
  expect(refused.status, await refused.clone().text()).toBe(200);
  await f.expectAuthorState("none", null);
  expect(await f.gameMarker()).toEqual({ is_game: 0, game_engine: null });

  // An ordinary card has no game to leave out.
  f.state.eligible = false;
  expect((await f.call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  const { versionId: plainVersion } = await (await f.submit()).json<{ versionId: string }>();
  const plain = (await env.DB.prepare("SELECT submission_id FROM hosting_versions WHERE version_id=?").bind(plainVersion).first<string>("submission_id"))!;
  expect(await f.queueGame(plain)).toBeNull();
  const plainClaim = await f.claim(plain);
  expect((await f.detailGame(plain)).game).toBeUndefined();
  const skipWithoutGame = await f.stamp(plain, { verdict: "approve", note: "", generation: plainClaim, gameSkipReason: "Not a game." });
  expect(skipWithoutGame.status, await skipWithoutGame.clone().text()).toBe(409);
  expect(await skipWithoutGame.json()).toMatchObject({ error: "game_submission_changed" });
  expect((await f.stamp(plain, { verdict: "reject", reasons: ["other"], note: "Ordinary card rejection.", generation: plainClaim })).status).toBe(200);
  expect(await env.DB.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE subject_kind='game_review'").first("c")).toBe(0);
});

it.each(["sandbox", "classic"] as const)("lists an approved %s game, supports tag votes, syncs eligibility, and hides on removal", async pageMode => {
  const f = await setupGameReviewFixture(pageMode);
  if (f.adult) await makeAdultReviewer(4702);
  const latest = await f.submitGameVersion();
  await f.ordinaryApprove(latest.reviewId, await f.claim(latest.reviewId));
  await f.expectAuthorState("confirmed", latest.versionId);
  expect(await f.gameMarker()).toEqual({ is_game: 1, game_engine: f.engine });
  const decided = await f.detailGame(latest.reviewId);
  expect(decided.game).toEqual({ status: "confirmed", tags: f.gameTags });
  if (!f.adult) {
    const gameBoard = await f.call("/v1/cards?game=1&zone=all", "author");
    expect(gameBoard.status).toBe(200);
    expect((await gameBoard.json<{ items: unknown[] }>()).items)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: latest.cardId, isGame: true })]));
    upstream.fetchArchiveCount = async () => 1;
    const cardPage = await f.call(`/v1/cards/${latest.cardId}?view=0`, "player");
    expect(cardPage.status).toBe(200);
    expect(await cardPage.json()).toMatchObject({
      isGame: true, promoImages: f.promoImages,
      gameTagVotes: expect.arrayContaining(f.gameTags.map(id => expect.objectContaining({ id, author: true }))),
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
  expect(await f.gameMarker()).toEqual({ is_game: 1, game_engine: f.engine });
  f.state.publicEligibility = false;
  await syncBatch(env);
  expect(await f.gameMarker()).toEqual({ is_game: 0, game_engine: null });
  await f.expectAuthorState("none", null);
  expect(await env.DB.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE subject_kind='game_review'").first("c")).toBe(0);
  if (!f.adult) {
    const removal = crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO reviewer_card_deletions
      (removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at)
      VALUES(?,?,'arkolink','game-review','fixture','fixture',0,'hiding',?)`)
      .bind(removal, latest.cardId, Date.now()).run();
    expect((await f.readOwnGameReview()).status).toBe(404);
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
