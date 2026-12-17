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

it.each(["sandbox", "classic"] as const)("runs independent game review for a %s card", async pageMode => {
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
  const pending = async (who = "reviewer", query = "lang=en") => (await (await call("/v1/review/games?" + query, who))
    .json<{items:{cardId:string;versionId:string;generation:string;reviewId:string;howToPlay?:string}[]}>()).items;
  const verdict = (row: {cardId:string;versionId:string;generation:string}, action: string, who = "reviewer", reason: string | null = "fixture trial") =>
    call("/v1/review/games/" + row.cardId, who, { action, versionId: row.versionId, generation: row.generation,
      ...(reason === null ? {} : { reason }) });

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
  const ordinaryApprove = async (reviewId: string, generation: string) => {
    const response = await call(`/v1/review/${reviewId}/stamp`, "reviewer", { verdict: "approve", note: "", generation });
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
  expect(await pending("observer")).toEqual([]);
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
  expect((await verdict(initial, "confirm", "agent")).status).toBe(403);
  expect((await call("/v1/review/games", "agent")).status).toBe(403);
  expect((await call("/v1/review/queue", "author")).status).toBe(403);
  if (adult) {
    expect(await pending()).toEqual([]);
    expect(await (await call("/v1/review/queue?refreshCounts=1", "reviewer")).json()).toMatchObject({ counts: { games: 0 } });
    expect(await (await call("/v1/review/queue", "observer")).json()).toMatchObject({ counts: { games: 1 } });
    expect(await (await call("/v1/review/games/"+initial.cardId,"reviewer")).json()).toEqual({items:[]});
    expect((await verdict(initial, "confirm")).status).toBe(403);
    await makeAdultReviewer(4702);
  }
  await env.DB.prepare("UPDATE card_numbers SET cover_author_sensitive=1 WHERE num=?").bind(initial.cardId).run();
  expect((await pending())[0]).toMatchObject({
    versionId: initial.versionId, name: "Fixture game review", cover: "https://assets.arkolink.com/bg.png",
    coverSensitive: true, zone: "zh", gameTags, cardState: "inReview", claim: "none",
  });
  await env.DB.prepare("UPDATE card_numbers SET cover_author_sensitive=0 WHERE num=?").bind(initial.cardId).run();
  expect(await (await call("/v1/review/queue?refreshCounts=1", "reviewer")).json()).toMatchObject({ counts: { games: 1 } });
  expect(await pending("reviewer", "limit=0")).toEqual([]);
  expect((await pending())[0]?.howToPlay).toBeUndefined();
  expect((await verdict(initial, "confirm")).status).toBe(409);
  const firstClaim = await claim(initial.reviewId);
  await env.DB.prepare("UPDATE card_game_reviews SET how_to_play=? WHERE version_id=?").bind(legacySteps, initial.versionId).run();
  expect((await pending())[0]).toMatchObject({ claim: "mine" });
  expect((await pending("observer"))[0]).toMatchObject({ claim: "other" });
  const unclaimed = await (await call("/v1/review/games/"+initial.cardId, "observer")).json<{items:unknown[]}>();
  expect(unclaimed.items[0]).toMatchObject({ readable: false, reviewId: initial.reviewId });
  expect(unclaimed.items[0]).not.toHaveProperty("gameTags");
  expect(unclaimed.items[0]).not.toHaveProperty("howToPlay");
  const claimed = await (await call("/v1/review/games/"+initial.cardId, "reviewer")).json<{items: unknown[]}>();
  expect(claimed.items[0]).toMatchObject({ readable: true, reviewId: initial.reviewId, promoImages, gameTags });
  expect(claimed.items[0]).not.toHaveProperty("howToPlay");
  const ordinaryDetail = await call(`/v1/review/${initial.reviewId}/detail`, "reviewer");
  expect(ordinaryDetail.status).toBe(200);
  expect((await ordinaryDetail.json<{ detail: unknown }>()).detail).not.toHaveProperty("gameHowToPlay");
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });
  expect((await verdict(initial!, "confirm", "reviewer", adult ? "   " : null)).status).toBe(200);
  await expectAuthorState("confirmed", initial.versionId);
  expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });
  await ordinaryApprove(initial!.reviewId,firstClaim);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  await submit(operation);
  expect(await pending()).toEqual([]);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  expect(await env.DB.prepare("SELECT public_role FROM hosting_versions WHERE version_id=?")
    .bind(initial!.versionId).first<string>("public_role")).not.toContain(legacySteps);

  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await submit();
  const [update] = await pending();
  expect(update?.versionId).not.toBe(initial?.versionId);
  await expectAuthorState("pending", update!.versionId);
  expect((await verdict(initial!, "confirm")).status).toBe(409);
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  const secondClaim = await claim(update!.reviewId);
  expect((await verdict(update!, "deny", "reviewer", null)).status).toBe(400);
  expect((await verdict(update!, "deny", "reviewer", "   ")).status).toBe(400);
  const refused = await verdict(update!, "deny");
  expect(refused.status).toBe(200);
  await expectAuthorState("denied", update!.versionId, "fixture trial");
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  if (adult) {
    await ordinaryApprove(update!.reviewId, secondClaim);
    expect(await gameMarker()).toEqual({ is_game: 0, game_engine: null });
  } else {
    const rejected = await call(`/v1/review/${update!.reviewId}/stamp`, "reviewer", {
      verdict: "reject", reasons: ["other"], note: "Ordinary card rejection.", generation: secondClaim,
    });
    expect(rejected.status, await rejected.clone().text()).toBe(200);
    expect(await rejected.json()).toMatchObject({ status: "rejected" });
    await expectAuthorState("denied", update!.versionId, "fixture trial");
    expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  }

  expect((await call("/v1/cards/game-review/edit", "author", {})).status).toBe(200);
  await submit();
  const [latest] = await pending();
  const thirdClaim = await claim(latest!.reviewId);
  await ordinaryApprove(latest!.reviewId,thirdClaim);
  expect(await pending()).toEqual(expect.arrayContaining([
    expect.objectContaining({ versionId: latest!.versionId, cardState: "public", claim: "none" }),
  ]));
  if (!adult) {
    await env.DB.prepare("UPDATE cards SET board_hidden=1 WHERE id=?").bind(latest!.cardId).run();
    expect(await pending()).toEqual(expect.arrayContaining([
      expect.objectContaining({ versionId: latest!.versionId, cardState: "notPublic" }),
    ]));
    const hidden = await call("/v1/review/games/" + latest!.cardId, "observer");
    const { items } = await hidden.json<{items: unknown[]}>();
    expect(items[0]).toMatchObject({ versionId: latest!.versionId, readable: false });
    expect(items[0]).not.toHaveProperty("howToPlay");
    expect(items[0]).not.toHaveProperty("promoImages");
    await env.DB.prepare("UPDATE cards SET board_hidden=0 WHERE id=?").bind(latest!.cardId).run();
    await env.DB.prepare("UPDATE cards SET approved_version_id=? WHERE id=?").bind(initial.versionId, latest!.cardId).run();
    expect(await pending()).toEqual(expect.arrayContaining([
      expect.objectContaining({ versionId: latest!.versionId, cardState: "notPublic" }),
    ]));
    await env.DB.prepare("UPDATE cards SET approved_version_id=? WHERE id=?").bind(latest!.versionId, latest!.cardId).run();
  }
  expect((await call(`/v1/review/${latest!.reviewId}/detail`, "observer")).status).toBe(410);
  const approvedReview = await call("/v1/review/games/" + latest!.cardId, "observer");
  expect(approvedReview.status).toBe(200);
  expect((await call("/v1/review/games/" + latest!.cardId, "author")).status).toBe(403);
  const approvedItems = (await approvedReview.json<{items:unknown[]}>()).items;
  expect(approvedItems[0]).toMatchObject({ versionId: latest!.versionId, status: "pending", readable: true, promoImages, gameTags });
  expect(approvedItems[0]).not.toHaveProperty("howToPlay");
  expect((await verdict(latest!, "confirm", "observer")).status).toBe(200);
  expect(await (await call("/v1/review/queue?refreshCounts=1", "reviewer")).json()).toMatchObject({ counts: { games: 0 } });
  expect(await gameMarker()).toEqual({ is_game: 1, game_engine: engine });
  if (!adult) {
    const gameBoard = await call("/v1/cards?game=1&zone=all", "author");
    expect(gameBoard.status).toBe(200);
    expect((await gameBoard.json<{items:unknown[]}>()).items)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: latest!.cardId, isGame: true })]));
    const cardPage = await call(`/v1/cards/${latest!.cardId}?view=0`, "player");
    expect(cardPage.status).toBe(200);
    expect(await cardPage.json()).toMatchObject({
      isGame: true, promoImages,
      gameTagVotes: expect.arrayContaining(gameTags.map(id => expect.objectContaining({ id, author: true }))),
    });
    upstream.fetchArchiveCount = async () => 1;
    const vote = await SELF.fetch(`https://c.test/v1/cards/${latest!.cardId}/game-tags/19`, {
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
  expect((await verdict(latest!, "confirm")).status).toBe(409);
  expect(await env.DB.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE subject_kind='game_review'").first("c")).toBe(3);
  if (!adult) {
    const removal = crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO reviewer_card_deletions
      (removal_id,card_id,provider,source_role_id,reviewer_id,reason,previous_blocked,state,updated_at)
      VALUES(?,?,'arkolink','game-review','fixture','fixture',0,'hiding',?)`)
      .bind(removal, latest!.cardId, Date.now()).run();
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
  const queue = await (await call("/v1/review/games?lang=en", "reviewer")).json<{ items: { cardId: string; versionId: string; generation: string; reviewId: string }[] }>();
  const item = queue.items.find(entry => entry.versionId === versionId);
  expect(item).toBeTruthy();
  const claimed = await call(`/v1/review/${item!.reviewId}/claim`, "reviewer", {});
  expect(claimed.status).toBe(200);
  const { generation: reviewGen } = await claimed.json<{ generation: string }>();
  expect((await call(`/v1/review/${item!.reviewId}/stamp`, "reviewer", { verdict: "approve", note: "", generation: reviewGen })).status).toBe(200);
  expect((await call(`/v1/review/games/${item!.cardId}`, "reviewer", { action: "confirm", versionId, generation: item!.generation, reason: "godot verified" })).status).toBe(200);
  expect(await env.DB.prepare("SELECT is_game, game_engine FROM cards WHERE source_role_id='godot-review'").first()).toEqual({ is_game: 1, game_engine: "godot" });
});
