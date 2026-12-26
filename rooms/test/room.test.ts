/** 房間服務跑跟本機假房間同一套一致性測試，再加上只有正式服務才有的行為。 */
import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { roomCreateArgs } from "../../stage/src/common/room";
import type { RoomTicket } from "../../stage/src/common/room-socket";
import { RoomEngine } from "../../stage/src/common/room-engine";
import { alarmOf, drained, harness, stubOf, wait } from "./harness";
import { MARK } from "./worker";
import entrance from "../src/index";
import { newRoomCode, type Env } from "../src/room";
import { signTicket } from "../src/ticket";

it("沒開過的邀請碼：進不去，也不會留下任何資料", async () => {
  const stub = stubOf("BBBBBBBBBB");
  expect(await stub.enter("BBBBBBBBBB", "1", { accountKey: "x", name: "x", avatarUrl: "" }, { join: { spectator: false } })).toEqual({ ok: false, code: "ROOM_UNAVAILABLE", ended: true });
  expect(await runInDurableObject(stub, (_o, state) => state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray())).toEqual([]);
});

it("入場券只能用一次；沒有入場券連不上", async () => {
  const made = await (await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account: "a", name: "A", create: { capacity: 2 } }) })).json<RoomTicket>();
  const dial = (ticket: string) => SELF.fetch(made.url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `room.v1, ${ticket}` } });
  expect((await dial("nope")).status).toBe(404);
  const ok = await dial(made.ticket);
  expect(ok.status).toBe(101);
  ok.webSocket!.accept();
  expect((await dial(made.ticket)).status).toBe(404);
  ok.webSocket!.close();
});

it("假的、過期的、別間的入場券在門口就擋掉，不會叫醒房間", async () => {
  const open = async (account: string) => (await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account, name: "A", create: { capacity: 2 } }) })).json<RoomTicket>();
  const [made, other] = [await open("a"), await open("b")];
  const dial = (ticket: string) => SELF.fetch(made.url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `room.v1, ${ticket}` } });
  let asked = 0;
  await runInDurableObject(stubOf(made.code), (o) => { const room = o as unknown as { fetch(r: Request): Promise<Response> }; const real = room.fetch.bind(o); room.fetch = (r) => { asked += 1; return real(r); }; });
  const [exp, nonce, sig] = made.ticket.split(".");
  for (const bad of ["nope", other.ticket, `${exp}.${nonce}x.${sig}`, `${(parseInt(exp, 36) + 60_000).toString(36)}.${nonce}.${sig}`, `${exp}.${nonce}.`, ""]) expect((await dial(bad)).status).toBe(404);
  vi.setSystemTime(Date.now() + 31_000);
  expect((await dial(made.ticket)).status).toBe(404);
  expect(asked).toBe(0);
});

it("同一張憑證連太多次：在門口就擋，不叫醒房間，記一筆；假的憑證不占次數", async () => {
  const code = "FFFFFFFFFF";
  const secret = "test-only";
  let woken = 0; const keys: string[] = []; const points: string[][] = [];
  const env = {
    ROOM_TICKET_SECRET: secret,
    ROOMS: { idFromName: (name: string) => name, get: () => ({ fetch: async () => { woken += 1; return new Response(null, { status: 404 }); } }) },
    ROOM_DIALS: { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: keys.filter((k) => k === key).length <= 10 }; } },
    ROOM_EVENTS: { writeDataPoint: (p: { blobs: string[] }) => { points.push(p.blobs); } },
  } as unknown as Env;
  const [spent, other] = [await signTicket(secret, code, Date.now() + 86_400_000), await signTicket(secret, code, Date.now() + 86_400_000)];
  const dial = async (ticket: string) => (await entrance.fetch!(new Request(`https://rooms.test/r/${code}`, { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `room.v1, ${ticket}` } }) as never, env)).status;
  await dial(`${spent}x`);
  const seen = []; for (let i = 0; i < 12; i += 1) seen.push(await dial(spent));
  expect([seen, woken, keys.length, points]).toEqual([[...Array(10).fill(404), 429, 429], 10, 12, [["dial", "limited"], ["dial", "limited"]]]);
  expect([await dial(other), woken]).toEqual([404, 11]);
});

const idOf = (code: string) => (env as unknown as Env).ROOMS.idFromName(code).toString();
/** 等到成立，最多 10 秒。不用 vi.waitFor：它每等一次就把測試的時鐘往前推，配額會跟著補回來。 */
const until = async (ok: () => boolean) => { for (let i = 0; i < 2_000 && !ok(); i += 1) await wait(5); };

describe("續連憑證", () => {
  const post = async <T,>(path: string, body: object) => (await SELF.fetch(`http://rooms.test/dev/${path}`, { method: "POST", body: JSON.stringify(body) })).json<T>();
  const start = async () => {
    const made = await post<RoomTicket>("enter", { account: "a", name: "A", create: { capacity: 3 } });
    const dial = async (ticket: string, url = made.url) => {
      const res = await SELF.fetch(url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `room.v1, ${ticket}` } });
      if (!res.webSocket) return { status: res.status, frames: [] as Array<{ t: string; ticket?: string; id?: string }>, ws: null, code: 0, resume: "" };
      const at = { status: res.status, frames: [] as Array<{ t: string; ticket?: string; id?: string }>, ws: res.webSocket, code: 0, resume: "" };
      at.ws.addEventListener("message", (e) => { if (String(e.data).startsWith(MARK)) return; const f = JSON.parse(String(e.data)); at.frames.push(f); if (f.t === "resume") at.resume = f.ticket; });
      at.ws.addEventListener("close", (e) => { at.code = e.code; });
      at.ws.accept();
      await until(() => !!at.resume || !!at.code);
      return at;
    };
    type Line = Awaited<ReturnType<typeof dial>>;
    /** 送出並等到回覆，或這條線被收掉。 */
    const say = async (at: Line, frame: { t: string; id: string; [field: string]: unknown }) => { at.ws!.send(JSON.stringify(frame)); await until(() => !!at.code || at.frames.some((f) => f.t === "re" && f.id === frame.id)); };
    /** 頁面收到憑證後會說自己在前景。這兩則都沒有回覆，後面跟一個有回覆的，等到就代表前面的處理完了。 */
    const greet = async (at: Line) => { for (const frame of [{ t: "hello", since: 0 }, { t: "page", hidden: false }]) at.ws!.send(JSON.stringify(frame)); await say(at, { t: "list", id: "fence", after: 0, limit: 1 }); };
    const saved = () => runInDurableObject(stubOf(made.code), (_o, state) => state.storage.sql.exec<{ ticket: string }>("SELECT ticket FROM tickets").toArray().map((r) => r.ticket));
    return { made, dial, say, greet, saved };
  };

  it("主站停掉也接得回，房間休眠過也一樣；內容一則不少", async () => {
    const rooms = harness();
    const [a, b] = [rooms.person("A"), rooms.person("B")];
    const { code } = await a.sdk.room.create({ capacity: 2 });
    await b.sdk.room.join({ code }); await rooms.settle();
    rooms.site("B", false);
    for (const text of ["one", "two", "three"]) {
      b.disconnect(); await rooms.settle();
      await a.sdk.room.send({ text }); await rooms.settle();
      await evictDurableObject(stubOf(code));
      b.connect(); await rooms.settle();
      expect(b.sdk.room.connection()).toBe("online");
    }
    expect((await b.sdk.room.messages()).items.map((m) => m.text)).toEqual(["one", "two", "three"]);
  });

  it("用一次換一張；新的還沒收到之前，剛用的那張還能用；一個人最多留兩張", async () => {
    const { made, dial, greet, saved } = await start();
    const one = await dial(made.ticket); await greet(one);
    expect(one.resume).not.toBe("");
    // 接上了，但頁面還沒說收到新的就又斷
    const lost = await dial(one.resume); lost.ws!.close();
    const two = await dial(one.resume);
    expect([lost.status, two.status, (await saved()).length]).toEqual([101, 101, 2]);
    expect(new Set([one.resume, lost.resume, two.resume]).size).toBe(3);
    await greet(two);
    expect(await saved()).toEqual([two.resume]);
    for (const old of [made.ticket, one.resume, lost.resume]) expect((await dial(old)).status).toBe(404);
  });

  it("偽造的、別間的、過期的、被移出或離開的人、房間結束後，都進不去", async () => {
    const { made, dial, greet, say } = await start();
    const host = await dial(made.ticket); await greet(host);
    const join = async (account: string) => { const at = await dial((await post<RoomTicket>("enter", { account, name: account, code: made.code })).ticket); await greet(at); return at; };
    const other = await start(); const far = await other.dial(other.made.ticket);
    const [exp, nonce, sig] = host.resume.split(".");
    for (const bad of [far.resume, `${(parseInt(exp, 36) + 60_000).toString(36)}.${nonce}.${sig}`, `${exp}.${"0".repeat(32)}.${sig}`]) expect((await dial(bad)).status).toBe(404);
    const [b, c] = [await join("b"), await join("c")];
    const [, bId] = await runInDurableObject(stubOf(made.code), (_o, state) => state.storage.sql.exec<{ json: string }>("SELECT json FROM members").toArray().map((r) => JSON.parse(r.json) as { id: string; joinedAt: number }).sort((x, y) => x.joinedAt - y.joinedAt).map((m) => m.id));
    await say(host, { t: "room", id: "x1", act: "remove", to: bId });
    await say(c, { t: "room", id: "x2", act: "leave" });
    await until(() => !!b.code && !!c.code);
    expect([b.code, c.code]).toEqual([4002, 4002]);
    expect([(await dial(b.resume)).status, (await dial(c.resume)).status]).toEqual([404, 404]);
    await say(host, { t: "room", id: "x3", act: "end" });
    expect((await dial(host.resume)).status).toBe(404);
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect((await dial(far.resume, other.made.url)).status).toBe(404);
  });

  it("不說「收到新憑證了」就什麼都拿不到、做不了；同一張一直拿來用，半分鐘後就進不去", async () => {
    const { made, dial, greet, saved } = await start();
    const one = await dial(made.ticket); await greet(one);
    const logged = () => runInDurableObject(stubOf(made.code), (_o, state) => state.storage.sql.exec("SELECT seq FROM log").toArray().length);
    for (let i = 0; i < 5; i += 1) {
      const again = await dial(one.resume);
      for (const frame of [{ t: "hello", since: 0 }, { t: "send", id: `s${i}`, term: 0, to: "everyone", keep: true, text: "replayed" }, { t: "list", id: `l${i}`, after: 0, limit: 10 }]) again.ws!.send(JSON.stringify(frame));
      await drained(again.ws!);
      expect([again.status, again.frames.map((f) => f.t), await logged()]).toEqual([101, ["resume"], 0]);
      vi.setSystemTime(Date.now() + 6_500);
    }
    expect((await dial(one.resume)).status).toBe(404);
    expect(await saved()).not.toContain(one.resume);
  });

  it("先要整間內容、之後才說收到新憑證：內容在那之後才給，中間房間休眠過也一樣", async () => {
    const { made, dial } = await start();
    const one = await dial(made.ticket);
    one.ws!.send(JSON.stringify({ t: "hello", since: 0 })); await drained(one.ws!);
    expect(one.frames.map((f) => f.t)).toEqual(["resume"]);
    await evictDurableObject(stubOf(made.code));
    one.ws!.send(JSON.stringify({ t: "page", hidden: false })); await drained(one.ws!);
    expect(one.frames.filter((f) => f.t === "sync").length).toBe(1);
  });

  it("還沒說收到就一直送的，一樣算配額、會被收線", async () => {
    const { made, dial } = await start();
    const one = await dial(made.ticket);
    for (let i = 0; i < 300; i += 1) one.ws!.send(JSON.stringify({ t: "list", id: `x${i}` }));
    await until(() => !!one.code);
    expect(one.code).toBe(4003);
  });

  it("離開、被移出、或在別的視窗重新打開之後，舊的憑證當場刪掉", async () => {
    const { made, dial, greet, say, saved } = await start();
    const host = await dial(made.ticket); await greet(host);
    const enter = async () => { const at = await dial((await post<RoomTicket>("enter", { account: "b", name: "b", code: made.code })).ticket); await greet(at); return at; };
    const b = await enter();
    const b2 = await enter();
    expect((await saved()).sort()).toEqual([host.resume, b2.resume].sort());
    await say(b2, { t: "room", id: "bye", act: "leave" });
    expect(await saved()).toEqual([host.resume]);
    expect(b.resume).not.toBe(b2.resume);
  });

  it("接上的途中房間剛好結束：回 404，不會出錯", async () => {
    const { made, dial, greet } = await start();
    const host = await dial(made.ticket); await greet(host);
    type Inside = { ctx: DurableObjectState; webSocketMessage(ws: WebSocket, message: string): Promise<void> };
    const room = await runInDurableObject(stubOf(made.code), (o) => o as unknown as Inside);
    const real = crypto.subtle.sign.bind(crypto.subtle);
    let ended = false;
    const spy = vi.spyOn(crypto.subtle, "sign").mockImplementation(async (...args: Parameters<typeof real>) => {
      const signed = await real(...args);
      // 簽新憑證要等一下：就在這時候結束
      if (!ended) { ended = true; await room.webSocketMessage(room.ctx.getWebSockets()[0], JSON.stringify({ t: "room", id: "end", act: "end" })); }
      return signed;
    });
    try { expect((await dial(host.resume)).status).toBe(404); } finally { spy.mockRestore(); }
    expect(ended).toBe(true);
  });

  it("用過的入場券、查不到的憑證，不算進「接回失敗」", async () => {
    const { made, dial, greet } = await start();
    const points: string[][] = [];
    await runInDurableObject(stubOf(made.code), (o) => { (o as unknown as { env: object }).env = { ...(o as unknown as { env: object }).env, ROOM_EVENTS: { writeDataPoint: (p: { blobs: string[] }) => { points.push(p.blobs); } } }; });
    const one = await dial(made.ticket); await greet(one);
    expect((await dial(made.ticket)).status).toBe(404);
    const two = await dial(one.resume); await greet(two);
    expect((await dial(one.resume)).status).toBe(404);
    expect(points).toEqual([["resume", "ok"]]);
  });

  it("舊視窗的憑證擠不掉新視窗；一直換的人會被擋下", async () => {
    const { made, dial, greet } = await start();
    const old = await dial(made.ticket); await greet(old);
    const fresh = await dial((await post<RoomTicket>("enter", { account: "a", name: "A", code: made.code })).ticket); await greet(fresh);
    await until(() => !!old.code);
    expect([old.code, (await dial(old.resume)).status, fresh.code]).toEqual([4001, 404, 0]);
    let at = fresh; let ok = 0;
    for (let i = 0; i < 30; i += 1) { const next = await dial(at.resume); if (next.status !== 101) break; ok += 1; at = next; }
    // 主控者一口氣的配額是 180，換一次算 10；前面進房與打招呼已經用掉一些
    expect(ok).toBeGreaterThan(10);
    expect(ok).toBeLessThan(18);
  });
});

it("開關關掉：開不了新房間與下一間；原本的房間照玩、還能加入，已經開好的下一間照樣去得了", async () => {
  const rooms = harness();
  const [a, b, c, d] = ["A", "B", "C", "D"].map((n) => rooms.person(n));
  const { code } = await a.sdk.room.create({ capacity: 3 });
  const other = await c.sdk.room.create({ capacity: 3 });
  await d.sdk.room.join({ code: other.code });
  const { code: ready } = await c.sdk.room.next(); await rooms.settle();
  const off = (at: string) => runInDurableObject(stubOf(at), (o) => { Object.defineProperty(o, "open", { value: false }); });
  for (const at of [code, other.code, "DDDDDDDDDD"]) await off(at);
  expect(await stubOf("DDDDDDDDDD").enter("DDDDDDDDDD", "1", { accountKey: "x", name: "X", avatarUrl: "" }, { create: roomCreateArgs({ capacity: 2 }) })).toEqual({ ok: false, code: "NOT_SUPPORTED" });
  await b.sdk.room.join({ code }); await rooms.settle();
  await expect(a.sdk.room.next()).rejects.toMatchObject({ code: "NOT_SUPPORTED" });
  await a.sdk.room.send({ text: "still playing" }); await rooms.settle();
  expect([a.sdk.room.info()!.next, (await b.sdk.room.messages()).items.map((m) => m.text)]).toEqual([null, ["still playing"]]);
  expect((await d.sdk.room.next()).code).toBe(ready);
});

it("下一間用主站給的卡片版本與名字，不沿用這一間的；頁面自己從連線送的開不出來", async () => {
  const rooms = harness();
  const a = rooms.person("A");
  const { code } = await a.sdk.room.create({ capacity: 2 }); await rooms.settle();
  const made = await stubOf(code).next({ accountKey: "account-1-A", name: "A\u0007 renamed", avatarUrl: "" }, null, { code: newRoomCode(), version: "7" });
  expect(made.ok).toBe(true);
  expect(await stubOf((made as { code: string }).code).preview("someone")).toMatchObject({ version: "7", host: { name: "A renamed" }, capacity: 2 });
  expect(await stubOf(code).next({ accountKey: "stranger", name: "S", avatarUrl: "" }, null, { code: newRoomCode(), version: "7" })).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
});

it("開房參數由房間服務自己驗：不對就不開，也不留下資料", async () => {
  const code = "GGGGGGGGGG";
  const who = { accountKey: "a", name: "A", avatarUrl: "" };
  for (const create of [undefined, null, {}, { capacity: 0 }, { capacity: 4, lead: "x" }, { capacity: "4" }]) {
    expect(await stubOf(code).enter(code, "1", who, { create } as never)).toMatchObject({ ok: false, code: "INVALID_ARGS" });
  }
  expect(await runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray())).toEqual([]);
  expect((await stubOf(code).enter(code, "1", who, { create: { capacity: 2 } })).ok).toBe(true);
});

it("主站問他在不在房裡：只有現在在房裡的人有答案；房間編號不是邀請碼，也不會送到頁面", async () => {
  const rooms = harness();
  const a = rooms.person("A"), b = rooms.person("B");
  await a.sdk.room.create({ capacity: 3 });
  const code = a.sdk.room.info()!.code;
  await b.sdk.room.join({ code }); await rooms.settle();
  const [ka, kb] = ["account-1-A", "account-2-B"];
  const mine = await stubOf(code).membership(ka);
  // 主站拿邀請碼就算得出編號，也能憑編號叫到這間房；反過來推不出邀請碼
  expect(mine).toEqual({ roomId: idOf(code), memberId: a.sdk.room.info()!.self, version: "1", from: null, sleeping: false, played: false });
  expect(await stubOf(code).membership(kb)).toEqual({ ...mine, memberId: b.sdk.room.info()!.self });
  expect([await stubOf(code).membership("stranger"), await stubOf("HHHHHHHHHH").membership(ka)]).toEqual([null, null]);
  const pass = await (await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account: "c", name: "C", code }) })).json<RoomTicket>();
  const ws = (await SELF.fetch(pass.url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `room.v1, ${pass.ticket}` } })).webSocket!;
  const got: string[] = [];
  ws.accept(); ws.addEventListener("message", (e) => { got.push(String(e.data)); });
  for (const frame of [{ t: "page", hidden: false }, { t: "hello", since: 0 }]) ws.send(JSON.stringify(frame));
  await until(() => got.some((f) => f.includes('"t":"sync"')));
  expect(got.some((f) => f.includes('"t":"sync"'))).toBe(true);
  expect(JSON.stringify([pass, got])).not.toContain(mine!.roomId);
  ws.close();
  await b.sdk.room.leave(); await rooms.settle();
  expect([await stubOf(code).membership(kb), await stubOf(code).membership(ka)]).toEqual([null, mine]);
  const next = await stubOf(code).next({ accountKey: ka, name: "A", avatarUrl: "" }, null, { code: newRoomCode(), version: "2" });
  const after = await stubOf((next as { code: string }).code).membership(ka);
  expect(after).toEqual({ memberId: expect.any(String), roomId: idOf((next as { code: string }).code), version: "2", from: mine!.roomId, sleeping: false, played: false });
});

it("去下一間分兩步：先問，要新開的才由主站帶新的邀請碼與版本來開；已經開過的直接給，不用再存一次卡片", async () => {
  const rooms = harness();
  const a = rooms.person("A"), b = rooms.person("B");
  await a.sdk.room.create({ capacity: 3 });
  const code = a.sdk.room.info()!.code;
  await b.sdk.room.join({ code }); await rooms.settle();
  const [host, guest] = [{ accountKey: "account-1-A", name: "A", avatarUrl: "" }, { accountKey: "account-2-B", name: "B", avatarUrl: "" }];
  const fresh = newRoomCode();
  expect(await stubOf(code).next(host, null, null)).toEqual({ ok: true, code: null });
  expect(await stubOf(code).next(guest, null, null)).toEqual({ ok: false, code: "NOT_ALLOWED" });
  expect(await stubOf(code).next(host, { capacity: 0 }, null)).toMatchObject({ ok: false, code: "INVALID_ARGS" });
  expect(await stubOf(code).membership("account-1-A")).toMatchObject({ version: "1" });
  expect(await stubOf(fresh).membership("account-1-A")).toBe(null);
  expect(await stubOf(code).next(guest, null, { code: fresh, version: "2" })).toEqual({ ok: false, code: "NOT_ALLOWED" });
  expect(await stubOf(code).next(host, null, { code: fresh, version: "2" })).toEqual({ ok: true, code: fresh });
  expect(await stubOf(fresh).membership("account-1-A")).toMatchObject({ roomId: idOf(fresh), version: "2", from: idOf(code) });
  expect(await stubOf(code).next(guest, null, null)).toEqual({ ok: true, code: fresh });
  expect(await stubOf(code).next(host, null, { code: newRoomCode(), version: "3" })).toEqual({ ok: true, code: fresh });
});

it("計數只有事件名與結果，沒有房間、成員、帳號與憑證", async () => {
  const code = "EEEEEEEEEE";
  const points: unknown[] = [];
  await runInDurableObject(stubOf(code), (o) => { (o as unknown as { env: object }).env = { ...(o as unknown as { env: object }).env, ROOM_EVENTS: { writeDataPoint: (p: unknown) => { points.push(p); } } }; });
  const who = { accountKey: "account-secret", name: "Secret", avatarUrl: "" };
  await stubOf(code).enter(code, "1", who, { create: roomCreateArgs({ capacity: 2 }) });
  await stubOf(code).enter(code, "2", who, { join: { spectator: false } });
  await stubOf(code).next(who, null, { code: newRoomCode(), version: "1" });
  expect(points).toEqual([["enter", "created"], ["enter", "VERSION_MISMATCH"], ["next", "NETWORK"]].map((blobs) => ({ indexes: [blobs[0]], blobs, doubles: [1] })));
});

it("會變成告警的事也送一份給主站；沒綁主站、或主站壞了，房間照常", async () => {
  await runInDurableObject(stubOf("FFFFFFFFFF"), async (o, ctx) => {
    const made = (site: unknown) => new (o.constructor as new (ctx: DurableObjectState, env: object) => object)(ctx, { ...(o as unknown as { env: object }).env, SITE_TELEMETRY: site }) as unknown as { mark(event: string, outcome: string): void };
    const sent: unknown[] = [];
    const room = made({ recordRoomSignals: async (events: unknown[]) => { sent.push(...events); } });
    room.mark("resume", "refused"); room.mark("enter", "created"); room.mark("message", "room_unhealthy"); room.mark("lead", "paused");
    expect(sent).toEqual([{ event: "resume", outcome: "refused", count: 1 }, { event: "message", outcome: "room_unhealthy", count: 1 }, { event: "lead", outcome: "paused", count: 1 }]);
    for (const site of [undefined, {}, { recordRoomSignals: () => { throw new Error("down"); } }]) expect(() => made(site).mark("resume", "refused")).not.toThrow();
  });
});

it("看不懂或太大的內容：不算有人在動，太多就收線；太大的直接收線", async () => {
  const made = await (await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account: "a", name: "A", create: { capacity: 2 } }) })).json<RoomTicket>();
  const dial = async (ticket: string) => {
    const ws = (await SELF.fetch(made.url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `room.v1, ${ticket}` } })).webSocket!;
    const closed = new Promise<number>((resolve) => { ws.addEventListener("close", (e) => resolve(e.code)); });
    ws.accept();
    return { ws, closed };
  };
  const one = await dial(made.ticket);
  one.ws.send("{"); one.ws.send("{}"); one.ws.send(new Uint8Array(10)); await drained(one.ws);
  expect(await runInDurableObject(stubOf(made.code), (o) => (o as unknown as { activeAt: number }).activeAt)).toBe(0);
  for (let i = 0; i < 300; i += 1) one.ws.send(i % 2 ? "{" : new Uint8Array(10));
  expect(await one.closed).toBe(4003);
  vi.setSystemTime(Date.now() + 20_000);
  const again = await (await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account: "a", name: "A", code: made.code }) })).json<RoomTicket>();
  const two = await dial(again.ticket);
  two.ws.send(JSON.stringify({ t: "list", id: "x", pad: "x".repeat(1_500_000) }));
  expect(await two.closed).toBe(4003);
});

it("房間結束就刪掉內容；說過的文字與下一間的入口多留一天，之後也刪掉", async () => {
  const tables = (code: string) => runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray().map((r) => r.name));
  for (const [onward, talked] of [[false, false], [false, true], [true, false]]) {
    const rooms = harness();
    const [a, b] = [rooms.person("A"), rooms.person("B")];
    const { code } = await a.sdk.room.create({ capacity: 2 });
    await b.sdk.room.join({ code }); await a.sdk.room.data.set("secret", "x"); await a.sdk.room.send({ data: { hidden: 1 } }); if (talked) await a.sdk.room.send({ text: "hello", data: { hidden: 1 } }); await rooms.settle();
    if (onward) { await a.sdk.room.next(); await rooms.settle(); }
    await (onward ? b : a).sdk.room.end(); await rooms.settle();
    expect(await tables(code)).toEqual(onward || talked ? ["log", "trace"] : []);
    if (!onward && !talked) { expect(await alarmOf(code)).toBe(null); continue; }
    const [row] = await runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ json: string }>("SELECT json FROM trace").toArray());
    expect(Object.keys(JSON.parse(row.json)).sort()).toEqual(["endedAt", "lead", "next", "people", "until", "version"]);
    const log = await runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ json: string }>("SELECT json FROM log").toArray());
    expect(log.map((r) => [JSON.parse(r.json).text, r.json.includes("hidden")])).toEqual(talked ? [["hello", false]] : []);
    vi.setSystemTime((await alarmOf(code))! + 1);
    await runDurableObjectAlarm(stubOf(code));
    expect(await tables(code)).toEqual([]);
  }
});

it("檢舉：只有待過的人拿得到，而且只有他當時看得到的文字；房間結束後一天內也行", async () => {
  const rooms = harness();
  const [a, b, c, d] = ["A", "B", "C", "D"].map((n) => rooms.person(n));
  const { code } = await a.sdk.room.create({ capacity: 4 });
  for (const p of [b, c, d]) await p.sdk.room.join({ code });
  await rooms.settle();
  const id = (p: typeof a) => p.sdk.room.info()!.self;
  const [who, whom] = [id(b), id(c)];
  await b.sdk.room.send({ text: "one" }); await b.sdk.room.send({ text: "whisper", to: [id(a)] }); await b.sdk.room.send({ data: { move: 1 } }); await rooms.settle();
  vi.setSystemTime(Date.now() + 10); await d.sdk.room.leave(); vi.setSystemTime(Date.now() + 10);
  await b.sdk.room.send({ text: "two" }); await rooms.settle();
  const keys = await runInDurableObject(stubOf(code), (_o, state) => Object.fromEntries(state.storage.sql.exec<{ json: string }>("SELECT json FROM members").toArray().map((r) => { const m = JSON.parse(r.json); return [m.name, m.accountKey]; }))) as Record<string, string>;
  const said = async (reporter: string, target = who) => { const r = await stubOf(code).evidence(keys[reporter] ?? reporter, target, null); return r.ok ? [r.evidence.target, r.evidence.endedAt !== null, r.evidence.messages.map((m) => m.text)] : r.code; };
  for (const ended of [false, true]) {
    if (ended) { await a.sdk.room.end(); await rooms.settle(); }
    expect(await said("A")).toEqual([keys.B, ended, ["one", "whisper", "two"]]);
    expect(await said("C")).toEqual([keys.B, ended, ["one", "two"]]);
    expect(await said("D")).toEqual([keys.B, ended, ["one"]]);
    expect(await said("C", whom)).toEqual([keys.C, ended, []]);
    expect([await said("nobody"), await said("A", "m_none")]).toEqual(["NOT_PARTICIPANT", "TARGET_NOT_FOUND"]);
    expect([await stubOf(code).accountOf(keys.A, who), await stubOf(code).accountOf("nobody", who), await stubOf(code).accountOf(keys.A, "m_none")]).toEqual([keys.B, null, null]);
  }
  vi.setSystemTime(Date.now() + 24 * 3_600_000 + 1);
  expect([await said("A"), await stubOf(code).accountOf(keys.A, who)]).toEqual(["ROOM_NOT_FOUND", null]);
});

it("封鎖名單帶版次：比手上舊的不收，不管從哪一條路來", async () => {
  const rooms = harness();
  const [a, b] = [rooms.person("A"), rooms.person("B")];
  const { code } = await a.sdk.room.create({ capacity: 2 });
  await b.sdk.room.join({ code }); await rooms.settle();
  const key = async (name: string) => runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ json: string }>("SELECT json FROM members").toArray().map((r) => JSON.parse(r.json)).find((m) => m.name === name).accountKey as string);
  const [ka, kb] = [await key("A"), await key("B")];
  const muted = async () => { await rooms.settle(); return a.sdk.room.members().find((m) => m.name === "B")!.muted; };
  const person = { accountKey: ka, name: "A", avatarUrl: "" };
  await stubOf(code).setMutes(ka, [kb], 3); expect(await muted()).toBe(true);
  await stubOf(code).setMutes(ka, [], 2); expect(await muted()).toBe(true);
  const version = (await stubOf(code).membership(ka))!.version;
  await stubOf(code).enter(code, version, { ...person, mutes: [], mutesRev: 1 }, { join: { spectator: false, resume: 1 } }); expect(await muted()).toBe(true);
  await stubOf(code).setMutes(ka, [], 4); expect(await muted()).toBe(false);
});

it("文字規則：主站進房時帶來，版號舊的不收；休眠醒來與下一間都還在，詞表不會送到頁面", async () => {
  const rooms = harness();
  const [a, b] = [rooms.person("A"), rooms.person("B")];
  const { code } = await a.sdk.room.create({ capacity: 2 });
  await b.sdk.room.join({ code }); await rooms.settle();
  const heard: string[] = []; b.sdk.on("room:change", (p) => { heard.push(JSON.stringify(p)); });
  const key = await runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ json: string }>("SELECT json FROM members").toArray().map((r) => JSON.parse(r.json)).find((m) => m.name === "A").accountKey as string);
  const { version } = (await stubOf(code).membership(key))!;
  const give = (v: number, words: string[], maxExternalLinks: number) => stubOf(code).enter(code, version, { accountKey: key, name: "A", avatarUrl: "" }, { join: { spectator: false, resume: 1 }, text: { version: v, digest: "d", rules: { enabled: true, words, ownHosts: [], maxExternalLinks, memberRate: null, leadRate: null, repeat: null, blockInvisible: true } } });
  const send = (who: typeof a, text: string) => who.sdk.room.send({ text }).then(() => "ok", (e) => e.data ?? e.code);
  await give(3, ["badword"], 0); await give(2, [], 5); await rooms.settle();
  expect(b.sdk.room.limits()).toMatchObject({ maxExternalLinks: 0, textPerWindow: null });
  expect(heard.join()).not.toContain("badword");
  expect(await send(b, "a BadWord b")).toEqual({ reason: "words" });
  await evictDurableObject(stubOf(code));
  expect(await send(b, "badword")).toEqual({ reason: "words" });
  await a.sdk.room.next(); await rooms.settle();
  expect(await send(a, "badword")).toEqual({ reason: "words" });
  expect(await send(a, "fine")).toBe("ok");
});

it("停權：當下移出，進不回來；其他人照玩；不存在的房間回 false，也不會留下東西", async () => {
  const rooms = harness();
  const [a, b] = [rooms.person("A"), rooms.person("B")];
  const { code } = await a.sdk.room.create({ capacity: 3 });
  await b.sdk.room.join({ code }); await rooms.settle();
  const ends: unknown[] = []; a.sdk.on("room:end", (p) => { ends.push(p); });
  const keyOf = (name: string) => runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ json: string }>("SELECT json FROM members").toArray().map((r) => JSON.parse(r.json)).find((m) => m.name === name).accountKey as string);
  expect(await stubOf(code).expel(await keyOf("A"))).toBe(true); await rooms.settle();
  expect(ends).toEqual([{ reason: "removed" }]);
  await expect(a.sdk.room.join({ code })).rejects.toMatchObject({ code: "ROOM_UNAVAILABLE" });
  await b.sdk.room.send({ text: "still here" });
  expect(b.sdk.room.info()!.host).toBe(b.sdk.room.info()!.self);
  const none = stubOf("ZZZZZZZZZZ");
  expect([await none.withdraw(), await none.expel("x")]).toEqual([false, false]);
  expect(await runInDurableObject(none, (_o, state) => state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray())).toEqual([]);
});

it("一條連線一接上就送太大的內容，或剛醒來就重複要整間：只收掉他自己，別人不斷線", async () => {
  const enter = async (body: object) => (await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify(body) })).json<RoomTicket & { code: string }>();
  const dial = async (made: RoomTicket) => {
    const ws = (await SELF.fetch(made.url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `room.v1, ${made.ticket}` } })).webSocket!;
    const at = { ws, code: 0 };
    ws.addEventListener("close", (e) => { at.code = e.code; });
    ws.accept();
    return at;
  };
  const made = await enter({ account: "a", name: "A", create: { capacity: 3 } });
  const host = await dial(made);
  host.ws.send(JSON.stringify({ t: "hello", since: 0 })); host.ws.send(JSON.stringify({ t: "page", hidden: false })); await drained(host.ws);
  const big = await dial(await enter({ account: "b", name: "B", code: made.code }));
  big.ws.send("x".repeat(1_500_000)); await until(() => !!big.code);
  expect([host.code, big.code]).toEqual([0, 4003]);
  const again = await dial(await enter({ account: "c", name: "C", code: made.code }));
  again.ws.send(JSON.stringify({ t: "hello", since: 0 })); again.ws.send(JSON.stringify({ t: "page", hidden: false })); await drained(again.ws);
  await evictDurableObject(stubOf(made.code));
  again.ws.send(JSON.stringify({ t: "hello", since: 0 })); await until(() => !!again.code);
  expect([host.code, again.code]).toEqual([0, 4003]);
});

describe("處理一則訊息時出錯", () => {
  const links = (code: string) => runInDurableObject(stubOf(code), (o) => Object.fromEntries((o as unknown as { engine: RoomEngine }).engine.connections().map((c) => [c.member, c.id])));
  const setup = async () => {
    const rooms = harness();
    const [a, b] = [rooms.person("A"), rooms.person("B")];
    const { code } = await a.sdk.room.create({ capacity: 3 });
    await b.sdk.room.join({ code }); await rooms.settle();
    return { rooms, a, b, code, host: a.sdk.room.info()!.self, bad: b.sdk.room.info()!.self };
  };
  /** 處理到一半（狀態已經改了）才丟例外。 */
  const breaks = () => {
    const real = RoomEngine.prototype.receive;
    return vi.spyOn(RoomEngine.prototype, "receive").mockImplementation(function (this: RoomEngine, ...args) {
      const out = real.apply(this, args);
      if ((args[1] as { text?: string } | undefined)?.text === "boom") throw new TypeError("unexpected");
      return out;
    });
  };

  it("程式出錯：只斷送的那個人，別人的連線不動；做到一半的不算，他接回後照常", async () => {
    const { rooms, a, b, code, host, bad } = await setup();
    const before = await links(code);
    const spy = breaks();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(b.sdk.room.send({ text: "boom" })).rejects.toMatchObject({ code: "NETWORK" });
    await rooms.settle();
    spy.mockRestore();
    const lines = logged.mock.calls.map((c) => String(c[0]));
    logged.mockRestore();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "room_message_failed", error: "TypeError" });
    for (const secret of ["boom", "unexpected", code, host, bad]) expect(lines[0]).not.toContain(secret);
    expect((await links(code))[host]).toBe(before[host]);
    await b.sdk.room.send({ text: "fine" }); await rooms.settle();
    for (const p of [a, b]) expect((await p.sdk.room.messages()).items.map((m) => m.text)).toEqual(["fine"]);
  });

  it("那一則存不進去：一樣只斷送的那個人", async () => {
    const { rooms, a, b, code, host } = await setup();
    const before = await links(code);
    await runInDurableObject(stubOf(code), (o) => {
      const room = o as unknown as { write(w: { t: string }): void };
      const real = room.write.bind(room);
      room.write = (w) => { if (w.t === "message") throw new Error("too big"); real(w); };
    });
    await expect(b.sdk.room.send({ text: "x" })).rejects.toMatchObject({ code: "NETWORK" });
    await rooms.settle();
    expect((await links(code))[host]).toBe(before[host]);
    expect((await a.sdk.room.messages()).items).toEqual([]);
    expect(a.sdk.room.members().map((m) => m.presence)).toEqual(["online", "online"]);
  });

  it("同一個人連續三次：十分鐘內進不來，房間休眠過也記得；別人不受影響，時間到就能回來", async () => {
    const { rooms, a, b, code, host } = await setup();
    const before = await links(code);
    const spy = breaks();
    for (let i = 0; i < 3; i += 1) { await expect(b.sdk.room.send({ text: "boom" })).rejects.toMatchObject({ code: "NETWORK" }); if (i < 2) await rooms.settle(); }
    spy.mockRestore();
    b.disconnect(); await rooms.settle(); b.connect();
    await evictDurableObject(stubOf(code));
    await expect(b.window().sdk.room.join({ code })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await a.sdk.room.send({ text: "still here" });
    await rooms.person("C").sdk.room.join({ code });
    expect((await links(code))[host]).toBe(before[host]);
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    await b.window().sdk.room.join({ code });
  });

  it("不只一個人出錯：當作房間異常，誰都不擋，已經擋下的也放行；另外記成房間異常", async () => {
    const { rooms, a, b, code } = await setup();
    const spy = breaks();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = async (p: typeof a, times: number) => { for (let i = 0; i < times; i += 1) { await expect(p.sdk.room.send({ text: "boom" })).rejects.toMatchObject({ code: "NETWORK" }); if (i < times - 1) await rooms.settle(); } };
    await boom(b, 3); b.disconnect(); await rooms.settle(); b.connect();
    await expect(b.window().sdk.room.join({ code })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await boom(a, 3); await rooms.settle();
    spy.mockRestore();
    const events = logged.mock.calls.map((c) => (JSON.parse(String(c[0])) as { event: string }).event);
    logged.mockRestore();
    expect(events).toEqual([...Array(3).fill("room_message_failed"), ...Array(3).fill("room_unhealthy")]);
    const back = b.window();
    await back.sdk.room.join({ code }); await rooms.settle();
    await a.sdk.room.send({ text: "fine" }); await rooms.settle();
    expect((await back.sdk.room.messages()).items.map((m) => m.text)).toEqual(["fine"]);
  });

  it("進房時程式出錯：那個人進不來，做到一半的不留下，別人不斷線", async () => {
    const { rooms, a, code } = await setup();
    const before = await links(code);
    const real = RoomEngine.prototype.admit;
    const spy = vi.spyOn(RoomEngine.prototype, "admit").mockImplementation(function (this: RoomEngine, ...args) { real.apply(this, args); throw new TypeError("unexpected"); });
    const failed = await runInDurableObject(stubOf(code), (o) => (o as unknown as { enter(...args: unknown[]): Promise<unknown> }).enter(code, "1", { accountKey: "x", name: "X", avatarUrl: "" }, { join: { spectator: false } }).then(() => "ok", (e: Error) => e.name));
    expect(failed).toBe("TypeError");
    spy.mockRestore();
    expect((await a.preview(code))!.people.map((p) => p.name)).toEqual(["A", "B"]);
    await rooms.settle();
    expect(await links(code)).toEqual(before);
  });

  it("開不成下一間：按的人收到網路錯誤，誰都不斷線，再按一次就好", async () => {
    const { rooms, a, code } = await setup();
    const before = await links(code);
    await runInDurableObject(stubOf(code), (o) => { (o as unknown as { stub(): unknown }).stub = () => ({ enter: () => Promise.reject(new Error("unreachable")) }); });
    await expect(a.sdk.room.next()).rejects.toMatchObject({ code: "NETWORK" });
    await rooms.settle();
    expect(await links(code)).toEqual(before);
    expect(a.sdk.room.info()!.next).toBeFalsy();
    await runInDurableObject(stubOf(code), (o) => { delete (o as unknown as { stub?: unknown }).stub; });
    expect((await a.sdk.room.next()).code).not.toBe(code);
  });
});

it("房間結束後問不到下一間：照樣回進不去，不帶入口", async () => {
  const rooms = harness();
  const [a, b] = [rooms.person("A"), rooms.person("B")];
  const { code } = await a.sdk.room.create({ capacity: 2 });
  await b.sdk.room.join({ code }); await rooms.settle();
  await a.sdk.room.next(); await rooms.settle();
  await b.sdk.room.end(); await rooms.settle();
  await runInDurableObject(stubOf(code), (o) => { (o as unknown as { stub(): unknown }).stub = () => ({ entry: () => Promise.reject(new Error("unreachable")) }); });
  const failed = await b.window().sdk.room.join({ code }).then(() => null, (e: { code: string; data?: unknown }) => [e.code, e.data]);
  expect(failed).toEqual(["ROOM_UNAVAILABLE", undefined]);
});

it("移出人時通知不到下一間：這一間也不算移出，再按一次才兩邊都移出", async () => {
  const rooms = harness();
  const [a, b] = [rooms.person("A"), rooms.person("B")];
  const { code: old } = await a.sdk.room.create({ capacity: 3 });
  await b.sdk.room.join({ code: old }); await rooms.settle();
  const target = b.sdk.room.info()!.self;
  b.disconnect(); await rooms.settle();
  const { code: next } = await a.sdk.room.next(); await rooms.settle();
  const back = a.window();
  await back.sdk.room.join({ code: old }); await rooms.settle();
  await runInDurableObject(stubOf(old), (o) => { (o as unknown as { stub(): unknown }).stub = () => ({ bar: () => Promise.reject(new Error("unreachable")) }); });
  await expect(back.sdk.room.remove(target)).rejects.toMatchObject({ code: "NETWORK" });
  await rooms.settle();
  expect(back.sdk.room.members().map((m) => m.name)).toEqual(["A", "B"]);
  expect((await b.preview(next))).not.toBe(null);
  await runInDurableObject(stubOf(old), (o) => { delete (o as unknown as { stub?: unknown }).stub; });
  await back.sdk.room.remove(target); await rooms.settle();
  expect([await b.preview(old), await b.preview(next)]).toEqual([null, null]);
});

it("沒有人動作時很少醒來：有人連著每小時最多 120 次，沒人連著就只等著結束", async () => {
  const rooms = harness();
  const people = ["A", "B", "C"].map((n) => rooms.person(n));
  const { code } = await people[0].sdk.room.create({ capacity: 3 });
  for (const p of people.slice(1)) await p.sdk.room.join({ code });
  await rooms.settle();
  // 照鬧鐘的時間一次一次往前撥，數一小時內響幾次；兩次之間至少隔多久也看，連續馬上再響就是空轉
  const hour = async () => {
    const end = Date.now() + 3_600_000;
    const at: number[] = [];
    for (;;) {
      const next = await alarmOf(code);
      if (next === null || next > end || at.length > 500) return at;
      at.push(next);
      vi.setSystemTime(Math.max(next, Date.now()));
      await runDurableObjectAlarm(stubOf(code));
    }
  };
  const gaps = (at: number[]) => at.slice(1).map((t, i) => t - at[i]);
  const idle = await hour();
  expect(idle.length).toBeGreaterThan(100);
  expect(idle.length).toBeLessThanOrEqual(125);
  expect(Math.min(...gaps(idle).slice(5))).toBeGreaterThanOrEqual(30_000);
  for (const p of people) p.disconnect();
  await rooms.settle();
  const empty = await hour();
  expect(empty.length).toBeLessThanOrEqual(6);
  expect(await people[0].preview(code)).toBe(null);
}, 20_000);

it("存不進去就整間重建：沒存成的內容不會留在記憶體裡，重建後還能用", async () => {
  const code = "CCCCCCCCCC";
  const who = { accountKey: "a", name: "A", avatarUrl: "" };
  const enter = () => stubOf(code).enter(code, "1", who, { join: { spectator: false } });
  expect((await stubOf(code).enter(code, "1", who, { create: roomCreateArgs({ capacity: 2 }) })).ok).toBe(true);
  await runInDurableObject(stubOf(code), (o) => { (o as unknown as { write(): void }).write = () => { throw new Error("disk full"); }; });
  await expect(stubOf(code).enter(code, "1", { ...who, accountKey: "b", name: "B" }, { join: { spectator: false } })).rejects.toThrow();
  expect((await enter()).ok).toBe(true);
  expect((await stubOf(code).preview("a"))!.people.map((p) => p.name)).toEqual(["A"]);
});
