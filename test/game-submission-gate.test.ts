import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { upstream } from "../src/upstream";
import { bearer, gamesGate, identities, makeReviewer, ratingBody, resetDb, restoreUpstream, reviewUpstream, rolesOnMainSite } from "./helpers";
import { legacyPolicyFixture } from "./work-policy-fixture";
import { frozenFixtureRoles } from "./hosted-fixture";

const AUTHOR = 4801, REVIEWER = 4802, OTHER = 4803;
const ROLE = "game-gate";
const promoImages = ["https://media.example/game/first.webp"];
const component = { id: "official/pixel", version: "1.0.0", source: "github:fixture/repo", commit: "a".repeat(40), manifestSha256: "b".repeat(64) };
let declaresGame = true;

const call = (path: string, name: string, payload?: unknown) => SELF.fetch("https://c.test" + path, {
  method: payload === undefined ? "GET" : "POST",
  headers: { ...bearer(name), ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
  ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
});
type Submitted = { versionId: string; submissionId: string; notice?: { code: string; message: string } };
async function submit(lang = "en"): Promise<Submitted> {
  const res = await call(`/v1/cards?lang=${lang}`, "author", { roleId: ROLE, ...ratingBody(false), operationId: crypto.randomUUID() });
  expect([200, 201], await res.clone().text()).toContain(res.status);
  return res.json<Submitted>();
}
async function approve(submissionId: string) {
  const claim = await call(`/v1/review/${submissionId}/claim`, "reviewer", {});
  expect(claim.status, await claim.clone().text()).toBe(200);
  const { generation } = await claim.json<{ generation: string }>();
  const res = await call(`/v1/review/${submissionId}/stamp`, "reviewer", { verdict: "approve", note: "", generation });
  expect(res.status, await res.clone().text()).toBe(200);
}
const edit = async () => expect((await call(`/v1/cards/${ROLE}/edit`, "author", {})).status).toBe(200);
const card = () => env.DB.prepare("SELECT status,is_game,game_engine,approved_version_id AS version FROM cards WHERE source_role_id=?").bind(ROLE)
  .first<{ status: string; is_game: number; game_engine: string | null; version: string | null }>();
const gameRow = (versionId: string) => env.DB.prepare("SELECT status FROM card_game_reviews WHERE version_id=?").bind(versionId).first<string>("status");

afterEach(() => restoreUpstream());
beforeEach(async () => {
  await resetDb();
  legacyPolicyFixture();
  identities({ author: AUTHOR, reviewer: REVIEWER });
  await makeReviewer(REVIEWER);
  rolesOnMainSite({ roleId: ROLE, authorNumId: AUTHOR, nameEn: "Gate fixture" });
  reviewUpstream(() => ({ authorAsset: { pageMode: "classic", rules: [] } }));
  declaresGame = true;
  const ordinary = upstream.fetchRole;
  upstream.fetchRole = async (...args) => frozenFixtureRoles.get(args[1]) ?? {
    ...await ordinary(...args),
    gameProjection: { eligible: declaresGame, ...(declaresGame ? { engine: "phaser" as const, promoImages, gameTags: [492] } : {}), components: [component] },
  };
});

describe("a card marked as a game", () => {
  it("from an author without the game zone is reviewed and published as an ordinary card, and the author is told", async () => {
    await gamesGate("group", OTHER);
    const sent = await submit();
    expect(sent.notice).toEqual({ code: "submitted_as_ordinary_card", message: expect.stringContaining("game settings") });
    expect(sent.notice!.message).not.toMatch(/list|test|group|beta/i);
    expect(await gameRow(sent.versionId)).toBeNull();
    // The components the card declares are still recorded.
    expect(await env.DB.prepare("SELECT id FROM card_component_declarations WHERE version_id=?").bind(sent.versionId).first("id")).toBe(component.id);
    await approve(sent.submissionId);
    expect(await card()).toMatchObject({ status: "approved", is_game: 0, game_engine: null, version: sent.versionId });
  });

  it("is told in the language the author asked for", async () => {
    await gamesGate("group", OTHER);
    expect((await submit("zh-Hant")).notice?.message).toContain("一般卡");
  });

  it("from an author with the game zone still becomes a game, with no notice", async () => {
    await gamesGate("group", AUTHOR);
    const sent = await submit();
    expect(sent).not.toHaveProperty("notice");
    expect(await gameRow(sent.versionId)).toBe("pending");
    await approve(sent.submissionId);
    expect(await card()).toMatchObject({ is_game: 1, game_engine: "phaser" });
  });

  it("becomes a game for every author once the game zone is open to everyone", async () => {
    await gamesGate("on");
    const sent = await submit();
    expect(sent).not.toHaveProperty("notice");
    await approve(sent.submissionId);
    expect(await card()).toMatchObject({ is_game: 1 });
  });

  it("keeps its place when its author, no longer in the game zone, publishes an update", async () => {
    await gamesGate("group", AUTHOR);
    await approve((await submit()).submissionId);
    await gamesGate("group", OTHER);
    await edit();
    const update = await submit();
    expect(update).not.toHaveProperty("notice");
    expect(await gameRow(update.versionId)).toBe("pending");
    await approve(update.submissionId);
    expect(await card()).toMatchObject({ is_game: 1, game_engine: "phaser", version: update.versionId });
  });

  it("does not become a game on approval when the author has lost the game zone since submitting", async () => {
    await gamesGate("group", AUTHOR);
    const sent = await submit();
    await gamesGate("group", OTHER);
    await approve(sent.submissionId);
    expect(await card()).toMatchObject({ status: "approved", is_game: 0, game_engine: null });
    expect(await gameRow(sent.versionId)).toBe("none");
  });

  it("says nothing about games to an ordinary card", async () => {
    await gamesGate("group", OTHER);
    declaresGame = false;
    expect(await submit()).not.toHaveProperty("notice");
  });
});
