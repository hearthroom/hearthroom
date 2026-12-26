import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import worker from "../src/index";
import { ROOM_API, ROOM_INVITE_PATH } from "../src/feature-gates";
import { roomAvatar, roomFace } from "../src/room-avatar";
import { createRoomEntryRoutes, newRoomCode, type RoomCardCheck, type RoomEntryDeps, type RoomStub } from "../src/room-entry";
import { HttpError, type Env } from "../src/types";
import { bearer, identities, makeMember, resetDb, restoreUpstream, roomsGate } from "./helpers";

const CODE = "ABCDEFGHJK", NEXT = "KJHGFEDCBA";
const card = { id: 7, name: "測試卡", coverUrl: null };
const fine: RoomCardCheck = { ok: true, card, version: "v1", extensions: [] };

/** 假的房間服務與卡片：記下被叫了什麼，回什麼由測試決定。 */
function setup(over: { room?: Partial<RoomStub>; check?: RoomCardCheck; capture?: () => Promise<never>; captured?: typeof card; hostPay?: boolean; roomSupported?: boolean } = {}) {
  const calls: Array<[string, ...unknown[]]> = [];
  const note = <A extends unknown[], R>(name: string, fn: (...a: A) => R) => (...a: A) => { calls.push([name, ...a]); return fn(...a); };
  const room: RoomStub = {
    membership: async () => null,
    preview: async () => ({ version: "v1", host: { name: "Host", avatarUrl: "" }, people: [{ name: "Host", avatarUrl: "" }], capacity: 4, full: false, spectatable: true }),
    enter: async () => ({ ok: true, ticket: "t.t.t", page: 1 }),
    next: async (_p, _o, opening) => ({ ok: true, code: opening?.code ?? null }),
    evidence: async () => ({ ok: false, code: "ROOM_NOT_FOUND" }), accountOf: async () => null, setMutes: async () => {},
    withdraw: async () => true, expel: async () => true, textRules: async () => true, aiRoster: async () => null, aiOpened: async () => true,
    ...over.room,
  };
  const stub = { enter: note("enter", room.enter), next: note("next", room.next), preview: note("preview", room.preview), membership: note("membership", room.membership) } as RoomStub;
  const deps: RoomEntryDeps = {
    rooms: () => ({ idFromName: (code) => ({ toString: () => `id-of-${code}` }), idFromString: (id) => ({ toString: () => id }), get: () => stub }),
    newCode: () => NEXT,
    cards: {
      capture: note("capture", async () => (over.capture ? over.capture() : { version: "v2", card: over.captured ?? card, hostPay: over.hostPay, roomSupported: over.roomSupported })),
      check: note("check", async () => over.check ?? fine),
      release: note("release", async () => {}),
      openAi: note("openAi", async () => true),
    },
  };
  const app = new Hono<{ Bindings: Env }>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: "internal" }, 500 as never)));
  app.route("/", createRoomEntryRoutes(deps));
  const call = async (path: string, token = "alice", body?: unknown, more: Partial<Env> = {}) => {
    const res = await app.request(`https://c.test/v1/rooms${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(token ? bearer(token) : {}), "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, { ...env, ROOMS_ORIGIN: "wss://rooms.{site}", ROOM_AVATAR_SECRET: "s", ROOM_ENTRY_LIMIT: undefined, ...more } as Env);
    return { status: res.status, body: await res.json() as Record<string, unknown>, headers: res.headers };
  };
  const names = () => calls.map(([n]) => n);
  return { call, calls, names };
}
let alice = "";
beforeEach(async () => { await resetDb(); await roomsGate("on"); identities({ alice: 51001, bob: 51002 }); alice = await makeMember(51001); });
afterEach(restoreUpstream);

const inside = { membership: async () => ({ roomId: `id-of-${CODE}`, memberId: "m_1", version: "v1", from: null }) };

describe("房間的主站入口", () => {
  it("邀請碼跟房間服務認得的是同一種", () => { for (let i = 0; i < 200; i += 1) expect(newRoomCode()).toMatch(/^[A-HJ-NP-Z2-9]{10}$/); });

  it("總開關關著時，每條路都像不存在，房間服務一次都不會被叫", async () => {
    await roomsGate("off");
    let asked = 0;
    const rooms = { idFromName: () => { asked += 1; return ""; }, get: () => { asked += 1; } };
    for (const [path, method] of [["", "POST"], [`/${CODE}/invite`, "GET"], [`/${CODE}/enter`, "POST"], [`/${CODE}/next`, "POST"], [`/${CODE}/ai`, "POST"]]) {
      expect(ROOM_API.test(`/v1/rooms${path}`)).toBe(true);
      const res = await worker.fetch(new Request(`https://c.test/v1/rooms${path}`, { method, headers: { ...bearer("alice"), "Content-Type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) }), { ...env, ROOMS: rooms, ROOMS_ORIGIN: "wss://rooms.test" } as never, { waitUntil() {}, passThroughOnException() {} } as never);
      expect(res.status).toBe(404);
    }
    expect(asked).toBe(0);
  });

  it("沒登入進不來；服務沒設好就說不能用；回應都不快取", async () => {
    const { call, names } = setup();
    for (const [path, body] of [["", { card: "7", options: {} }], [`/${CODE}/invite`, undefined], [`/${CODE}/enter`, {}], [`/${CODE}/next`, {}], [`/${CODE}/ai`, {}]] as const) {
      const out = await call(path, "", body);
      expect([out.status, out.headers.get("Cache-Control")]).toEqual([401, "private, no-store"]);
      expect((await call(path, "alice", body, { ROOMS_ORIGIN: undefined })).body).toEqual({ error: "NOT_SUPPORTED" });
      expect((await call(path, "alice", body, { ROOM_ENTRY_LIMIT: { limit: async () => ({ success: false }) } as never })).body).toEqual({ error: "RATE_LIMITED" });
    }
    expect(names()).toEqual([]);
  });

  it("開房：先存卡片再開，回連線要用的東西；不含房間編號與帳號", async () => {
    const { call, calls, names } = setup({ room: inside });
    const out = await call("", "alice", { card: "7", options: { capacity: 4 }, page: { roleId: "r1", junk: 1 } });
    expect([out.status, out.body]).toEqual([200, { code: NEXT, card: 7, ticket: "t.t.t", page: 1, version: "v2", url: `wss://rooms.sukisuki.ai/r/${NEXT}` }]);
    expect(names().slice(0, 2)).toEqual(["capture", "enter"]);
    expect(names()).not.toContain("release");
    expect(calls[0][2]).toMatchObject({ roomId: `id-of-${NEXT}`, card: { ref: "7" }, page: { roleId: "r1" } });
    expect(calls[1].slice(1)).toEqual([NEXT, "v2", { accountKey: alice, name: expect.any(String), avatarUrl: "", mutes: [], mutesRev: expect.any(Number), accountNumId: 51001 }, { create: { capacity: 4 }, text: expect.objectContaining({ version: expect.any(Number) }) }]);
    expect(await env.DB.prepare("SELECT room_code, card_id, card_name, room_member_id FROM member_recent_rooms WHERE member_id = ?").bind(alice).all().then((r) => r.results)).toEqual([{ room_code: NEXT, card_id: 7, card_name: "測試卡", room_member_id: "m_1" }]);
  });

  it("房間共同 AI：有宣告的卡開好房間、再來一局後才開局；沒宣告、沒開成、跟著去別人開好的都不叫", async () => {
    const asked = async (over: Parameters<typeof setup>[0], path: string, body: unknown) => { const s = setup(over); await s.call(path, "alice", body); return s.calls.filter(([n]) => n === "openAi").map(([, , roomId, , declared]) => [roomId, declared]); };
    const make = { card: "7", options: {} };
    expect(await asked({ hostPay: true }, "", make)).toEqual([[`id-of-${NEXT}`, true]]);
    expect(await asked({ hostPay: true }, `/${CODE}/next`, {})).toEqual([[`id-of-${NEXT}`, true]]);
    for (const path of ["", `/${CODE}/next`]) {
      expect(await asked({ roomSupported: true, hostPay: false }, path, path ? {} : make)).toEqual([[`id-of-${NEXT}`, true]]);
    }
    expect(await asked({ hostPay: false }, "", make)).toEqual([]);
    expect(await asked({ hostPay: true, room: { enter: async () => ({ ok: false, code: "INVALID_ARGS" }) } }, "", make)).toEqual([]);
    expect(await asked({ hostPay: true, room: { next: async (_p, _o, opening) => ({ ok: true, code: opening ? CODE : null }) } }, `/${CODE}/next`, {})).toEqual([]);
  });

  it("補開局：只有房裡的人能叫，用房間鎖住的那一版判斷", async () => {
    const outside = setup();
    expect(await outside.call(`/${CODE}/ai`, "alice", {})).toMatchObject({ status: 404, body: { error: "ROOM_UNAVAILABLE" } });
    expect(outside.names()).not.toContain("openAi");
    const member = setup({ room: inside });
    expect(await member.call(`/${CODE}/ai`, "alice", {})).toMatchObject({ status: 200, body: { opened: true } });
    expect(member.calls.at(-1)!.slice(2)).toEqual([`id-of-${CODE}`, expect.anything()]);
  });

  it("開不成就把存好的卡片放掉；卡片存不成就不開房", async () => {
    const refused = setup({ room: { enter: async () => ({ ok: false, code: "INVALID_ARGS" }) } });
    expect(await refused.call("", "alice", { card: "7", options: {} })).toMatchObject({ status: 400, body: { error: "INVALID_ARGS" } });
    expect(refused.names()).toEqual(["capture", "enter", "release"]);
    const broken = setup({ room: { enter: async () => { throw new Error("secret detail"); } } });
    expect(await broken.call("", "alice", { card: "7", options: {} })).toMatchObject({ status: 503, body: { error: "NETWORK" } });
    expect(broken.names()).toEqual(["capture", "enter", "release"]);
    const old = setup({ capture: async () => { throw new HttpError(409, "VERSION_MISMATCH", undefined, { version: "v9" }); } });
    expect(await old.call("", "alice", { card: "7", options: {} })).toMatchObject({ status: 409, body: { error: "VERSION_MISMATCH", version: "v9" } });
    expect(old.names()).toEqual(["capture"]);
  });

  it("邀請頁：看不到內容的幾種都不帶卡名與房裡的人", async () => {
    for (const [reason, kind] of [["gone", "unavailable"], ["adult", "adult"], ["region", "region"], ["closed", "card_closed"]] as const) {
      expect((await setup({ check: { ok: false, reason } }).call(`/${CODE}/invite`)).body).toEqual({ kind });
    }
    expect((await setup().call("/nope/invite")).body).toEqual({ kind: "unavailable" });
  });

  it("鎖了、被移出或沒有這間：不管是哪張卡，邀請頁與進房的回答都一樣", async () => {
    const shut = { preview: async () => null, enter: async () => ({ ok: false as const, code: "ROOM_UNAVAILABLE" }) };
    for (const check of [fine, ...(["gone", "adult", "region", "closed"] as const).map((reason) => ({ ok: false as const, reason })), { ok: false as const, reason: "extensions" as const, card, extensions: [] }]) {
      const { call, names } = setup({ check, room: shut });
      expect(await call(`/${CODE}/invite`)).toMatchObject({ status: 200, body: { kind: "unavailable" } });
      expect((await call(`/${CODE}/invite`)).body).toEqual({ kind: "unavailable" });
      expect(names()).not.toContain("check");
      const entered = await call(`/${CODE}/enter`, "alice", {});
      expect([entered.status, entered.body]).toEqual([404, { error: "ROOM_UNAVAILABLE" }]);
    }
  });

  it("邀請頁：進得去的給房主、成員與空位；有不能用的擴充照樣說是哪一個", async () => {
    expect((await setup().call(`/${CODE}/invite`)).body).toMatchObject({ kind: "open", cardName: "測試卡", hostName: "Host", memberCount: 1, seatsLeft: 3, canSpectate: true, extensions: [] });
    const extensions = [{ id: "e1", name: "擴充", usable: false, reason: "extension_unavailable" }];
    expect((await setup({ check: { ok: false, reason: "extensions", card, extensions } }).call(`/${CODE}/invite`)).body).toMatchObject({ kind: "open", extensions });
    const paying = { mode: "host", payers: [{ name: "Host", avatarUrl: "" }] };
    expect((await setup({ room: { preview: async () => ({ version: "v1", host: { name: "Host", avatarUrl: "" }, people: [], capacity: 4, full: false, spectatable: true, funding: paying }) } }).call(`/${CODE}/invite`)).body.funding).toEqual(paying);
    const full = { version: "v1", host: { name: "Host", avatarUrl: "" }, people: Array(4).fill({ name: "x", avatarUrl: "" }), capacity: 4, full: true, spectatable: false };
    expect((await setup({ room: { preview: async () => full } }).call(`/${CODE}/invite`)).body).toMatchObject({ seatsLeft: 0, canSpectate: false });
  });

  it("進房：用房間鎖住的版本；第一次進來才登記；房間說不行就照樣回", async () => {
    const first = setup();
    expect((await first.call(`/${CODE.toLowerCase()}/enter`, "alice", { spectator: true })).body).toEqual({ code: CODE, card: 7, ticket: "t.t.t", page: 1, version: "v1", url: `wss://rooms.sukisuki.ai/r/${CODE}` });
    expect(first.calls.find(([n]) => n === "enter")!.slice(1, 5)).toEqual([CODE, "v1", expect.objectContaining({ accountKey: alice }), { join: { spectator: true, resume: undefined }, text: expect.objectContaining({ version: expect.any(Number) }) }]);
    expect(first.calls.find(([n]) => n === "check")!.at(-1)).toBe(true);
    const back = setup({ room: inside });
    await env.DB.prepare("DELETE FROM member_recent_rooms").run();
    await back.call(`/${CODE}/enter`, "alice", { resume: 3 });
    expect(back.calls.find(([n]) => n === "check")!.at(-1)).toBe(false);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM member_recent_rooms").first("n")).toBe(0);
    expect(await setup({ room: { enter: async () => ({ ok: false, code: "ROOM_FULL" }) } }).call(`/${CODE}/enter`, "alice", {})).toMatchObject({ status: 409, body: { error: "ROOM_FULL" } });
    for (const bad of [{ spectator: 1 }, { resume: "x" }, []]) expect((await setup().call(`/${CODE}/enter`, "alice", bad)).body).toEqual({ error: "INVALID_ARGS" });
  });

  it("進房：資格不過就不會跟房間要入場券；房間結束了，原本的成員仍拿得到下一間", async () => {
    for (const reason of ["adult", "region", "closed"] as const) {
      const { call, names } = setup({ check: { ok: false, reason } });
      expect((await call(`/${CODE}/enter`, "alice", {})).body).toEqual({ error: "NOT_ALLOWED" });
      expect(names()).not.toContain("enter");
    }
    const gone = setup({ check: { ok: false, reason: "gone" }, room: { enter: async () => ({ ok: false, code: "ROOM_UNAVAILABLE", data: { next: NEXT } }) } });
    expect(await gone.call(`/${CODE}/enter`, "alice", {})).toMatchObject({ status: 404, body: { error: "ROOM_UNAVAILABLE", next: NEXT } });
    expect(gone.calls.find(([n]) => n === "enter")![2]).toBe("");
    // 查不到卡片的版本時，就算房間回了入場券也不給
    expect((await setup({ check: { ok: false, reason: "gone" } }).call(`/${CODE}/enter`, "alice", {})).body).toEqual({ error: "ROOM_UNAVAILABLE" });
  });

  it("被處分的人：不能開新的、加入新的、去下一間，看得到到什麼時候；已經在房裡的能回來", async () => {
    const until = Date.now() + 86_400_000;
    await env.DB.prepare("INSERT INTO room_mutes(member_id, duration, until, reason, by_member_id, created_at) VALUES (?, '1d', ?, 'abuse', 'mod1', 1)").bind(alice, until).run();
    const out = setup();
    for (const [path, body] of [["", { card: "7", options: {} }], [`/${CODE}/enter`, {}], [`/${CODE}/next`, {}]] as const) expect(await out.call(path, "alice", body)).toMatchObject({ status: 403, body: { error: "NOT_ALLOWED", until } });
    expect((await out.call(`/${CODE}/invite`)).body).toEqual({ kind: "restricted", until });
    expect(out.names().filter((n) => n !== "membership")).toEqual([]);
    expect((await setup({ room: inside }).call(`/${CODE}/enter`, "alice", {})).status).toBe(200);
  });

  it("去下一間：已經開過的直接給；要新開的先存卡片；別人先開好就跟著去並放掉剛存的", async () => {
    const known = setup({ room: { next: async () => ({ ok: true, code: CODE }) } });
    expect((await known.call(`/${CODE}/next`, "alice", {})).body).toEqual({ code: CODE });
    expect(known.names()).toEqual(["next"]);
    const fresh = setup();
    expect((await fresh.call(`/${CODE}/next`, "alice", { options: { capacity: 2 } })).body).toEqual({ code: NEXT });
    expect(fresh.names().filter((n) => n !== "membership")).toEqual(["next", "capture", "next"]);
    // 房主開的時候就在新的那間了，離開後要能檢舉、也要能被檢舉
    const came = () => env.DB.prepare("SELECT room_code, card_id FROM member_recent_rooms WHERE member_id = ?").bind(alice).all().then((r) => r.results);
    expect(await came()).toEqual([{ room_code: NEXT, card_id: 7 }]);
    await env.DB.prepare("DELETE FROM member_recent_rooms").run();
    expect(fresh.calls[1][2]).toMatchObject({ roomId: `id-of-${NEXT}`, card: { sameAs: `id-of-${CODE}` } });
    expect(fresh.calls[2].slice(2)).toEqual([{ capacity: 2 }, { code: NEXT, version: "v2" }]);
    const raced = setup({ room: { next: async (_p, _o, opening) => ({ ok: true, code: opening ? CODE : null }) } });
    expect((await raced.call(`/${CODE}/next`, "alice", {})).body).toEqual({ code: CODE });
    expect(raced.names()).toEqual(["next", "capture", "next", "release"]);
    expect(await came()).toEqual([]);
    const denied = setup({ room: { next: async () => ({ ok: false, code: "NOT_ALLOWED" }) } });
    expect((await denied.call(`/${CODE}/next`, "alice", {})).body).toEqual({ error: "NOT_ALLOWED" });
    expect(denied.names()).toEqual(["next"]);
  });
});

describe("房間裡的名字與頭像", () => {
  const key = "abcdefgh/01234567-89ab-cdef-0123-456789abcdef.webp";
  const secret = { ...env, ROOM_AVATAR_SECRET: "s" } as Env;
  it("看不出是站上的誰：頭像網址不含代稱，暱稱等於代稱時換成通用的", async () => {
    await env.DB.prepare("UPDATE members SET handle='abcdefgh', display_name='abcdefgh', avatar_key=?1, avatar_url='/v1/avatars/'||?1 WHERE id=?2").bind(key, alice).run();
    const one = await roomFace(secret, alice, "room-1");
    expect(one).toEqual({ name: expect.stringMatching(/^Player \d{4}$/), avatarUrl: expect.stringMatching(/^\/v1\/room-avatars\/[A-Za-z0-9_-]+$/) });
    // 同一間房固定不變（變了會通知大家，等於說他剛回來）；換一間就不同，不能拿來認人
    expect(await roomFace(secret, alice, "room-1")).toEqual(one);
    expect((await roomFace(secret, alice, "room-2")).avatarUrl).not.toBe(one.avatarUrl);
    expect((await roomFace(secret, alice, "room-2")).name).not.toBe(one.name);
    expect(await roomFace({ ...env, ROOM_AVATAR_SECRET: undefined } as Env, alice, "room-1")).toEqual({ name: "Player", avatarUrl: "" });
    await env.AVATARS!.put(key, new Uint8Array([1, 2, 3]));
    const served = await roomAvatar(secret, { waitUntil() {} }, `https://c.test${one.avatarUrl}`, one.avatarUrl.split("/").at(-1)!);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    for (const bad of ["x", "A".repeat(80), `${one.avatarUrl.split("/").at(-1)!.slice(0, -2)}AA`]) await expect(roomAvatar(secret, { waitUntil() {} }, "https://c.test/x", bad)).rejects.toThrow("avatar not found");
    await env.DB.prepare("UPDATE members SET display_name='小明', avatar_key='', avatar_url='https://img.example/u/51001.png' WHERE id=?").bind(alice).run();
    expect(await roomFace(secret, alice, "room-1")).toEqual({ name: "小明", avatarUrl: "" });
  });
});

it("頭像的網址真的打得開，亂填的是 404", async () => {
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  const at = { ...env, ROOM_AVATAR_SECRET: "s" } as Env;
  const key = "hgfedcba/01234567-89ab-cdef-0123-456789abcdee.webp";
  await env.DB.prepare("UPDATE members SET handle='hgfedcba', avatar_key=? WHERE id=?").bind(key, alice).run();
  await env.AVATARS!.put(key, new Uint8Array([9]));
  const { avatarUrl } = await roomFace(at, alice, "room-1");
  expect((await worker.fetch(new Request(`https://c.test${avatarUrl}`), at as never, ctx)).status).toBe(200);
  expect((await worker.fetch(new Request("https://c.test/v1/room-avatars/nope"), at as never, ctx)).status).toBe(404);
});

it("在一張卡裡輸入別張卡的邀請碼：進不去，也沒有加入那一間", async () => {
  const { call, names } = setup();
  expect(await call(`/${CODE}/enter`, "alice", { card: 8 })).toMatchObject({ status: 404, body: { error: "ROOM_UNAVAILABLE" } });
  expect(names()).not.toContain("enter");
  for (const card of [7, "7"]) expect((await call(`/${CODE}/enter`, "alice", { card })).status).toBe(200);
});

it("作者測試自己的草稿：網頁認得的是角色編號，重新連上照樣進得去", async () => {
  const roleId = "0f0e0d0c-0000-4000-8000-00000000000a";
  const { call } = setup({ check: { ok: true, card: { id: 0, name: "Draft", coverUrl: null }, sourceRoleId: roleId, version: "v1", extensions: [] } });
  expect((await call(`/${CODE}/enter`, "alice", { card: roleId })).status).toBe(200);
  expect((await call(`/${CODE}/enter`, "alice", { card: roleId.replace("a", "b") })).body).toEqual({ error: "ROOM_UNAVAILABLE" });
  // 從邀請頁或登入回來時不知道是哪張卡，靠回來的這一個找到頁面
  expect((await call(`/${CODE}/enter`, "alice", {})).body).toMatchObject({ card: roleId });
  // 卡號 0 不是哪一張卡
  expect((await call(`/${CODE}/enter`, "alice", { card: 0 })).status).toBe(404);
  expect((await call(`/${CODE}/invite`)).body).not.toHaveProperty("sourceRoleId");
});

it("拿還沒登記的草稿開房：回來的是他拿來開的那一個，不是 0", async () => {
  const roleId = "0f0e0d0c-0000-4000-8000-00000000000a";
  const { call } = setup({ captured: { id: 0, name: "Draft", coverUrl: null } });
  expect((await call("", "alice", { card: roleId, options: { capacity: 2 } })).body).toMatchObject({ card: roleId });
});

it("邀請頁不讓搜尋引擎收", () => {
  for (const path of ["/r/ABCDEFGHJK", "/en/r/ABCDEFGHJK", "/zh-Hant/r/x/"]) expect(ROOM_INVITE_PATH.test(path)).toBe(true);
  for (const path of ["/r", "/resources", "/cards/r/x", "/r/a/b"]) expect(ROOM_INVITE_PATH.test(path)).toBe(false);
});
