/**
 * 遊戲專區只對測試分組開（任務 2026-12-14-game-zone-frontend，test-group-design.md）：
 * 非成員與未登入的人打遊戲介面拿到跟撤下的介面一樣的 404，回應裡的遊戲欄位由伺服器拿掉，
 * 遊戲榜的參數對他們等於不存在，共用快取不會把成員版本交給別人；審核頁不受分組限制。
 */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { upsertCard } from "../src/cards";
import { carriesGameFields, featureOn, scrubGameFields } from "../src/feature-gates";
import worker from "../src/index";
import { bearer, gamesGate, makeMember, makeReviewer, resetDb, restoreUpstream, role, whoAmI } from "./helpers";

const MEMBER = 5101;
const OUTSIDER = 5102;
const REVIEWER = 5103;
let host = 0;

async function call(path: string, user?: number, origin = `https://gate-${host}.test`) {
  whoAmI(user ?? null);
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(origin + path, { headers: user ? bearer(String(user)) : {} }),
    { ...env, PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS: "180" }, ctx);
  const text = await response.text();
  await waitOnExecutionContext(ctx);
  return { status: response.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })(),
    cache: response.headers.get("Cache-Control"), length: response.headers.get("Content-Length") };
}

beforeEach(async () => {
  host += 1;
  await resetDb();
  await makeMember(OUTSIDER);
  await gamesGate("group", MEMBER);
  await upsertCard(env.DB, role({ roleId: "gate-game", name: "Gate game" }), 9101, { status: "approved" });
  await upsertCard(env.DB, role({ roleId: "gate-plain", name: "Gate plain" }), 9102, { status: "approved" });
  await env.DB.prepare("UPDATE cards SET is_game=1, game_engine='phaser' WHERE source_role_id='gate-game'").run();
});
afterEach(() => restoreUpstream());

describe("game APIs", () => {
  const paths = ["/v1/components", "/v1/components/official/pixel", "/v1/component-sources/official",
    "/v1/me/component-sources", "/v1/game-tags/counts", "/v1/component-reports"];

  it("answer non-members exactly like a retired API route", async () => {
    const retired = await call("/v1/components/sources/register");
    expect(retired.status).toBe(404);
    for (const path of paths) {
      for (const user of [undefined, OUTSIDER]) {
        const got = await call(path, user);
        expect({ path, user, status: got.status, body: got.json, cache: got.cache })
          .toEqual({ path, user, status: retired.status, body: retired.json, cache: retired.cache });
      }
    }
  });

  it("let group members through", async () => {
    expect((await call("/v1/components", MEMBER)).status).toBe(200);
  });

  it("open for everyone when the gate is on, and for nobody when it is off", async () => {
    await gamesGate("on");
    expect((await call("/v1/components")).status).toBe(200);
    await gamesGate("off");
    expect((await call("/v1/components", MEMBER)).status).toBe(404);
  });

  it("leave component screenshots alone: images cannot carry the sign-in", async () => {
    expect((await call("/v1/components/media/00000000-0000-4000-8000-000000000000/0")).json).toEqual({ error: "not_found" });
  });
});

describe("/v1/me/features", () => {
  it("names a feature only to people who have it", async () => {
    expect((await call("/v1/me/features")).json).toEqual({});
    expect((await call("/v1/me/features", OUTSIDER)).json).toEqual({});
    const member = await call("/v1/me/features", MEMBER);
    expect(member.json).toEqual({ games: true });
    expect(member.cache).toBe("private, no-store");
  });
});

describe("cards and boards", () => {
  const board = (params = "", user?: number) => call(`/v1/cards?zone=all&sort=new&lang=en${params}`, user);
  const gameItem = (got: { json: { items: { name: string; isGame: boolean }[] } }) => got.json.items.find(i => i.name === "Gate game");

  it("shows the game mark only to members, even after a member warmed the shared cache", async () => {
    const member = await board("", MEMBER);
    expect(gameItem(member)?.isGame).toBe(true);
    for (const user of [undefined, OUTSIDER]) {
      const other = await board("", user);
      expect(gameItem(other)?.isGame).toBe(false);
      expect(other.text).not.toContain('"isGame":true');
      expect(other.length === null || Number(other.length) === new TextEncoder().encode(other.text).length).toBe(true);
    }
  });

  it("treats game=1 from non-members as an unknown parameter, without poisoning the members' game board", async () => {
    const plain = await board("");
    const asked = await board("&game=1&gtag=19");
    expect(asked.json.items.map((i: { name: string }) => i.name)).toEqual(plain.json.items.map((i: { name: string }) => i.name));
    const games = await board("&game=1", MEMBER);
    expect(games.json.items.map((i: { name: string }) => i.name)).toEqual(["Gate game"]);
    const again = await board("&game=1");
    expect(again.json.items.map((i: { name: string }) => i.name)).toContain("Gate plain");
  });

  it("drops the game mark from a card page for non-members", async () => {
    const id = (await board("", MEMBER)).json.items.find((i: { name: string }) => i.name === "Gate game").id;
    expect((await call(`/v1/cards/${id}?view=0`, MEMBER)).json.isGame).toBe(true);
    for (const user of [undefined, OUTSIDER]) expect((await call(`/v1/cards/${id}?view=0`, user)).json.isGame).toBe(false);
  });
});

describe("review stays outside the group", () => {
  it("lets reviewers who are not members open the game review queue", async () => {
    await makeReviewer(REVIEWER);
    const got = await call("/v1/review/games", REVIEWER);
    expect(got.status).not.toBe(404);
  });
});

describe("fails closed", () => {
  it("treats an unreadable gate as off", async () => {
    const broken = { ...env, DB: { prepare() { throw new Error("d1 down"); } } as unknown as D1Database };
    const c = { env: broken, req: { header: (k: string) => (k === "Authorization" ? "Bearer 5101" : undefined), url: "https://x.test/v1/x", method: "GET" } };
    expect(await featureOn(c as never, "games")).toBe(false);
  });

  it("removes every member-only field and turns the game mark off", () => {
    const body = JSON.stringify({ id: "1", isGame: true, promoImages: ["a"], gameTagVotes: [], gameVote: { canVote: true },
      usedComponents: [{ id: "x" }], items: [{ isGame: true, author: { name: "n" } }] });
    expect(carriesGameFields(body)).toBe(true);
    expect(JSON.parse(scrubGameFields(body))).toEqual({ id: "1", isGame: false, items: [{ isGame: false, author: { name: "n" } }] });
    expect(carriesGameFields(JSON.stringify({ isGame: false }))).toBe(false);
  });
});
