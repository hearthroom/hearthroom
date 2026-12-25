/** 房間服務跑跟本機假房間同一套一致性測試，再加上只有正式服務才有的行為。 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { roomCreateArgs } from "../../stage/src/common/room";
import type { RoomTicket } from "../../stage/src/common/room-socket";
import { roomConformance } from "../../stage/src/common/__tests__/room-conformance";
import { RoomEngine } from "../../stage/src/common/room-engine";
import { harness, stubOf, wait } from "./harness";

roomConformance({ describe, expect, it } as never, "Durable Object", () => harness());

it("沒開過的邀請碼：進不去，也不會留下任何資料", async () => {
  const stub = stubOf("BBBBBBBBBB");
  expect(await stub.enter("BBBBBBBBBB", "1", { accountKey: "x", name: "x", avatarUrl: "" }, { join: { spectator: false } })).toEqual({ ok: false, code: "ROOM_UNAVAILABLE" });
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

it("看不懂或太大的內容：不算有人在動，太多就收線；太大的直接收線", async () => {
  const made = await (await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account: "a", name: "A", create: { capacity: 2 } }) })).json<RoomTicket>();
  const dial = async (ticket: string) => {
    const ws = (await SELF.fetch(made.url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `room.v1, ${ticket}` } })).webSocket!;
    const closed = new Promise<number>((resolve) => { ws.addEventListener("close", (e) => resolve(e.code)); });
    ws.accept();
    return { ws, closed };
  };
  const one = await dial(made.ticket);
  one.ws.send("{"); one.ws.send("{}"); one.ws.send(new Uint8Array(10)); await wait(30);
  expect(await runInDurableObject(stubOf(made.code), (o) => (o as unknown as { activeAt: number }).activeAt)).toBe(0);
  for (let i = 0; i < 300; i += 1) one.ws.send(i % 2 ? "{" : new Uint8Array(10));
  expect(await one.closed).toBe(4003);
  vi.setSystemTime(Date.now() + 20_000);
  const again = await (await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account: "a", name: "A", code: made.code }) })).json<RoomTicket>();
  const two = await dial(again.ticket);
  two.ws.send(JSON.stringify({ t: "list", id: "x", pad: "x".repeat(1_500_000) }));
  expect(await two.closed).toBe(4003);
});

it("房間結束就刪掉全部內容；開過下一間的只留入口與原本的成員，一天後也刪掉", async () => {
  const tables = (code: string) => runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray().map((r) => r.name));
  const alarm = (code: string) => runInDurableObject(stubOf(code), (_o, state) => state.storage.getAlarm());
  for (const onward of [false, true]) {
    const rooms = harness();
    const [a, b] = [rooms.person("A"), rooms.person("B")];
    const { code } = await a.sdk.room.create({ capacity: 2 });
    await b.sdk.room.join({ code }); await a.sdk.room.data.set("secret", "x"); await a.sdk.room.send({ text: "hello" }); await rooms.settle();
    if (onward) { await a.sdk.room.next(); await rooms.settle(); }
    await (onward ? b : a).sdk.room.end(); await rooms.settle();
    expect(await tables(code)).toEqual(onward ? ["trace"] : []);
    if (!onward) { expect(await alarm(code)).toBe(null); continue; }
    const [row] = await runInDurableObject(stubOf(code), (_o, state) => state.storage.sql.exec<{ json: string }>("SELECT json FROM trace").toArray());
    expect(Object.keys(JSON.parse(row.json))).toEqual(["next", "members", "until"]);
    vi.setSystemTime((await alarm(code))! + 1);
    await runDurableObjectAlarm(stubOf(code));
    expect(await tables(code)).toEqual([]);
  }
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
  host.ws.send(JSON.stringify({ t: "hello", since: 0 })); await wait(30);
  const big = await dial(await enter({ account: "b", name: "B", code: made.code }));
  big.ws.send("x".repeat(1_500_000)); await wait(50);
  expect([host.code, big.code]).toEqual([0, 4003]);
  const again = await dial(await enter({ account: "c", name: "C", code: made.code }));
  again.ws.send(JSON.stringify({ t: "hello", since: 0 })); await wait(30);
  await evictDurableObject(stubOf(made.code));
  again.ws.send(JSON.stringify({ t: "hello", since: 0 })); await wait(50);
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
      const next = await runInDurableObject(stubOf(code), (_o, state) => state.storage.getAlarm());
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
  await wait(50);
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
