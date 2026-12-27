/**
 * 遊戲專區只對測試分組開（任務 2026-12-14-game-zone-frontend，test-group-design.md）：
 * 非成員與未登入的人打遊戲介面拿到跟撤下的介面一樣的 404，回應裡的遊戲欄位由伺服器拿掉，
 * 遊戲榜的參數對他們等於不存在，共用快取不會把成員版本交給別人；審核頁不受分組限制。
 */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { upsertCard } from "../src/cards";
import { GAME_API, carriesGameFields, featureOn, scrubGameFields } from "../src/feature-gates";
import worker from "../src/index";
import { upstream } from "../src/upstream";
import { appAdmins, bearer, eventsGate, gamesGate, makeMember, makeReviewer, microphoneGate, resetDb, restoreUpstream, role, roomAiGate, roomsGate, whoAmI } from "./helpers";
import type { Env } from "../src/types";

const MEMBER = 5101;
const OUTSIDER = 5102;
const REVIEWER = 5103;
let host = 0;

async function call(path: string, user?: number, method = "GET", more: Partial<Env> = {}) {
  whoAmI(user ?? null);
  const ctx = createExecutionContext();
  const headers: Record<string, string> = { ...(user ? bearer(String(user)) : {}), ...(method === "GET" ? {} : { "Content-Type": "application/json" }) };
  const response = await worker.fetch(new Request(`https://gate-${host}.test${path}`, { method, headers, body: method === "GET" ? undefined : "{}" }),
    { ...env, PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS: "180", ...more }, ctx);
  const text = await response.text();
  await waitOnExecutionContext(ctx);
  return { status: response.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })(),
    cache: response.headers.get("Cache-Control"), length: response.headers.get("Content-Length"), type: response.headers.get("Content-Type") };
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
  const paths = ["/v1/game-tags/counts", "/v1/me/cards/gate-game/game-review"];

  it("answer non-members exactly like an API route that does not exist", async () => {
    const same = (got: Awaited<ReturnType<typeof call>>) => ({ status: got.status, body: got.json, cache: got.cache, type: got.type });
    // 讀取對照一條撤下的非遊戲介面；寫入對照一條不存在的路
    for (const [method, baseline] of [["GET", "/v1/moderation/workshop-appeals"], ["POST", "/v1/zz-no-such-route"]] as const) {
      const nowhere = same(await call(baseline, OUTSIDER, method));
      expect(nowhere.status).toBe(404);
      for (const path of method === "GET" ? paths : ["/v1/me/cards/gate-game/game-review", "/v1/game-tags/counts"]) {
        for (const user of [undefined, OUTSIDER]) expect({ path, user, ...same(await call(path, user, method)) }).toEqual({ path, user, ...nowhere });
      }
    }
  });

  it("let a member in through a linked account too", async () => {
    await makeMember(5104);
    await env.DB.prepare("INSERT INTO member_connections (provider, external_id, owner_member_id, linked_at) VALUES ('arkolink', '5104', ?, 1)")
      .bind(await env.DB.prepare("SELECT member_id FROM member_identities WHERE external_id='5101'").first("member_id")).run();
    expect((await call("/v1/game-tags/counts", 5104)).status).toBe(200);
  });

  it("cover every game route the Worker serves", () => {
    const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const routes = new Set<string>();
    for (const text of Object.values(sources)) {
      for (const [, path] of text.matchAll(/["'`](\/v1\/[^"'`\s]*(?:game|component)[^"'`\s]*)["'`]/gi)) routes.add(path!);
    }
    // 組件庫開給所有人（任務 2026-12-24-component-library-entry）：開著的路徑一條一條列，多出來的就要先決定歸哪邊
    const open = [...routes].filter((path) => !path.startsWith("/v1/review/") && !GAME_API.test(path.replace(/:[A-Za-z]+/g, "x")));
    expect(routes.size).toBeGreaterThan(5);
    expect(open.sort()).toEqual(["/v1/component-reports", "/v1/component-sources/:kind", "/v1/components",
      "/v1/components/:source/:name", "/v1/components/media/${row.review_id}/${index}",
      "/v1/components/media/${row.review_id}/0", "/v1/components/media/:reviewId/:index", "/v1/me/component-sources"]);
  });

  it("let group members through", async () => {
    expect((await call("/v1/game-tags/counts", MEMBER)).status).toBe(200);
  });

  it("open for everyone when the gate is on, and for nobody when it is off", async () => {
    await gamesGate("on");
    expect((await call("/v1/game-tags/counts")).status).toBe(200);
    await gamesGate("off");
    expect((await call("/v1/game-tags/counts", MEMBER)).status).toBe(404);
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

  it("offers shared room AI only where rooms and its own switch are open and the billing server is connected", async () => {
    const billed = { ROOM_BILLING_URL: "https://billing.test", ROOM_BILLING_SECRET: "k" } as unknown as Partial<Env>;
    await roomAiGate("on");
    expect((await call("/v1/me/features", MEMBER, "GET", billed)).json).toEqual({ games: true });
    await roomsGate("on");
    expect((await call("/v1/me/features", MEMBER)).json).toEqual({ games: true, rooms: true });
    expect((await call("/v1/me/features", MEMBER, "GET", { ...billed, ROOM_BILLING_SECRET: undefined })).json).toEqual({ games: true, rooms: true });
    expect((await call("/v1/me/features", MEMBER, "GET", billed)).json).toEqual({ games: true, rooms: true, roomAi: true });
    await roomAiGate("group", MEMBER);
    expect((await call("/v1/me/features", MEMBER, "GET", billed)).json).toMatchObject({ roomAi: true });
    for (const close of [() => roomAiGate("group", REVIEWER), () => roomAiGate("off")]) {
      await close();
      // 開關的名字也不給沒有的人
      expect((await call("/v1/me/features", MEMBER, "GET", billed)).json).toEqual({ games: true, rooms: true });
    }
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
    upstream.fetchArchiveCount = async () => 0;
    const id = (await board("", MEMBER)).json.items.find((i: { name: string }) => i.name === "Gate game").id;
    expect((await call(`/v1/cards/${id}?view=0`, MEMBER)).json.isGame).toBe(true);
    for (const user of [undefined, OUTSIDER]) expect((await call(`/v1/cards/${id}?view=0`, user)).json.isGame).toBe(false);
  });

  it("gives non-members a game card shaped exactly like any other card", async () => {
    const items = (await board("", MEMBER)).json.items as { name: string; id: string }[];
    const [gameId, plainId] = ["Gate game", "Gate plain"].map((name) => items.find((i) => i.name === name)!.id);
    for (const user of [undefined, OUTSIDER]) {
      const listed = (await board("", user)).json.items as Record<string, unknown>[];
      const keys = (name: string) => Object.keys(listed.find((i) => i.name === name)!).sort();
      expect(keys("Gate game")).toEqual(keys("Gate plain"));
      const detail = async (id: string) => Object.keys((await call(`/v1/cards/${id}?view=0`, user)).json).sort();
      expect(await detail(gameId!)).toEqual(await detail(plainId!));
    }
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
    expect(JSON.parse(scrubGameFields(body))).toEqual({ id: "1", isGame: false, usedComponents: [{ id: "x" }],
      items: [{ isGame: false, author: { name: "n" } }] });
    expect(carriesGameFields(JSON.stringify({ isGame: false }))).toBe(false);
  });
});

describe("card event APIs", () => {
  it("hides every card event API from people outside the group", async () => {
    await eventsGate("group", MEMBER);
    for (const path of ["/v1/card-events", "/v1/me/card-events/x", "/v1/review/card-events"]) {
      const nowhere = await call("/v1/moderation/workshop-appeals", OUTSIDER);
      const got = await call(path, OUTSIDER);
      expect([got.status, got.json, got.cache]).toEqual([404, nowhere.json, nowhere.cache]);
    }
  });
  it("serves the real review route to staff in the group and to nobody else", async () => {
    appAdmins();
    await makeReviewer(REVIEWER);
    await eventsGate("group", REVIEWER);
    expect(await call("/v1/review/card-events", REVIEWER)).toMatchObject({ status: 200, json: { canEdit: false } });
    // 同一個審核人，不在分組裡：跟不存在的路一模一樣（狀態、本體、快取標頭）
    await eventsGate("group", MEMBER);
    const same = (got: Awaited<ReturnType<typeof call>>) => ({ status: got.status, body: got.json, cache: got.cache });
    const getNowhere = same(await call("/v1/moderation/workshop-appeals", REVIEWER));
    expect(getNowhere.status).toBe(404);
    expect(same(await call("/v1/review/card-events", REVIEWER))).toEqual(getNowhere);
    expect(same(await call("/v1/review/card-events"))).toEqual(getNowhere);
    const postNowhere = same(await call("/v1/zz-no-such-route", REVIEWER, "POST"));
    expect(same(await call("/v1/review/card-events", REVIEWER, "POST"))).toEqual(postNowhere);
    await eventsGate("on");
    expect((await call("/v1/review/card-events", REVIEWER)).status).toBe(200);
  });
  it("keeps the two features independent", async () => {
    // beforeEach 已把 MEMBER 放進 game-preview；eventsGate 只能動 events-preview 的成員
    await eventsGate("group", OUTSIDER);
    expect((await call("/v1/me/features", OUTSIDER)).json).toEqual({ events: true });
    expect((await call("/v1/me/features", MEMBER)).json).toEqual({ games: true });
  });
});

describe("room APIs", () => {
  it("is nowhere while the gate is off", async () => {
    const nowhere = await call("/v1/moderation/workshop-appeals", OUTSIDER);
    for (const path of ["/v1/rooms/K7WM2QHX4T/card", "/v1/rooms/K7WM2QHX4T/invite"]) {
      const got = await call(path, OUTSIDER);
      expect([got.status, got.json]).toEqual([nowhere.status, nowhere.json]);
    }
  });
});

describe("microphone gate", () => {
  it("is off for everyone until it is opened, and never opens another feature", async () => {
    expect((await call("/v1/me/features")).json).toEqual({});
    await microphoneGate("on");
    expect((await call("/v1/me/features")).json).toEqual({ microphone: true });
    expect((await call("/v1/me/features", MEMBER)).json).toEqual({ games: true, microphone: true });
    await microphoneGate("off");
    expect((await call("/v1/me/features", OUTSIDER)).json).toEqual({});
  });
});
