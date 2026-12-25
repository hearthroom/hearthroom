/** 房間服務跑跟本機假房間同一套一致性測試：真的 Durable Object、真的資料表、真的 WebSocket。 */
import { env, runDurableObjectAlarm, runInDurableObject, SELF, evictDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoomApi, roomCreateArgs, roomError, type RoomEventName } from "../../stage/src/common/room";
import { createRoomSocket, type RoomTicket, type RoomWebSocketClass } from "../../stage/src/common/room-socket";
import type { LocalPerson, LocalPersonOptions } from "../../stage/src/common/room-local";
import { roomConformance, type RoomHarness } from "../../stage/src/common/__tests__/room-conformance";
import type { Env } from "../src/room";

const rooms = (env as unknown as Env).ROOMS;
const stubOf = (code: string) => rooms.get(rooms.idFromName(code));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 測試環境裡沒有對外網路：WebSocket 從 SELF 開。 */
function socketClass(up: () => boolean, live: Set<{ close(): void }>, touched: () => void) {
  return class {
    readyState = 0;
    onopen: (() => void) | null = null; onmessage: ((e: { data: unknown }) => void) | null = null; onclose: ((e: { code: number }) => void) | null = null; onerror = null;
    private ws: WebSocket | null = null;
    private done = false;
    constructor(url: string, protocols: string[]) {
      void (async () => {
        const res = up() ? await SELF.fetch(url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": protocols.join(", ") } }) : null;
        if (!res?.webSocket) return this.finish(1006);
        this.ws = res.webSocket;
        this.ws.addEventListener("message", (e) => { touched(); this.onmessage?.({ data: e.data }); });
        this.ws.addEventListener("close", (e) => this.finish(e.code));
        this.readyState = 1; live.add(this);
        this.ws.accept(); touched(); this.onopen?.();
      })();
    }
    private finish(code: number) { if (this.done) return; this.done = true; this.readyState = 3; live.delete(this); touched(); this.onclose?.({ code }); }
    send(data: string) { touched(); this.ws!.send(data); }
    close() { try { this.ws?.close(1000); } catch { /* 已經關了 */ } this.finish(1000); }
  } satisfies RoomWebSocketClass;
}

const stops: Array<() => void> = [];
function harness(evict = false): RoomHarness {
  const codes = new Set<string>();
  const current = new Map<string, string>();
  const mutes = new Map<string, string[]>();
  const keys = new Map<string, string>();
  let last = Date.now();
  const real = performance.now.bind(performance);
  let quietFrom = real();
  const touched = () => { quietFrom = real(); };
  let waiting = 0;
  let people = 0;

  const person = (name: string, account: string, opts: LocalPersonOptions): LocalPerson => {
    keys.set(name, account);
    const panels: LocalPerson["panels"] = [];
    let networkUp = true, gone = false, reconnecting = false;
    const live = new Set<{ close(): void }>();
    const listeners = new Map<string, Array<(p: never) => void>>();
    const socket = createRoomSocket({
      pending: () => (opts.invite ? "invite" : current.has(account) ? "rejoin" : null),
      link: (code) => `https://local.test/play?room=${code}`,
      panel: (panel, memberId) => { panels.push({ panel, memberId }); return true; },
      retryMs: [3],
      WebSocket: socketClass(() => networkUp, live, touched),
      async enter(request, resume) {
        if (!networkUp) throw roomError("NETWORK");
        waiting += 1;
        try {
          const target = "create" in request ? undefined : request.join.code ?? opts.invite ?? current.get(account) ?? "AAAAAAAAAA";
          const res = await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account, name, version: opts.version, resume, mutes: mutes.get(account), ..."create" in request ? { create: request.create } : { code: target, spectator: request.join.spectator } }) });
          const body = await res.json<RoomTicket & { code: string; data?: Record<string, unknown> }>();
          if (res.status !== 200) throw roomError(body.code as never, undefined, body.data);
          codes.add(body.code); current.set(account, body.code); opts = { ...opts, invite: undefined };
          return body;
        } finally { waiting -= 1; touched(); }
      },
    });
    stops.push(() => socket.stop());
    const port = { ...socket, close() { reconnecting = false; socket.close(); }, open: (request: Parameters<typeof socket.open>[0], sink: Parameters<typeof socket.open>[1], admitted: () => Promise<void>) => {
      let joined: string | undefined;
      return socket.open(request, {
        frame: (f) => { if (f.t === "end") { reconnecting = false; if (current.get(account) === joined) current.delete(account); } touched(); sink.frame(f); },
        connection: (state) => { reconnecting = state === "reconnecting"; touched(); sink.connection(state); },
      }, async () => { joined = current.get(account); await admitted(); });
    } };
    const api = createRoomApi(port, (event, payload) => { if (!gone) for (const fn of listeners.get(event) ?? []) (fn as (p: unknown) => void)(payload); });
    busy.push(() => networkUp && reconnecting && !gone);
    return {
      name,
      sdk: { room: api, on(event: RoomEventName, fn: never) { listeners.set(event, [...(listeners.get(event) ?? []), fn]); }, capabilities: () => ({ rooms: true }) } as LocalPerson["sdk"],
      panels,
      mute(others) { mutes.set(account, others.map((p) => keys.get(p.name)!)); waiting += 1; void stubOf(current.get(account)!).setMutes(account, mutes.get(account)!).finally(() => { waiting -= 1; touched(); }); },
      preview: (code) => stubOf(code).preview(account),
      disconnect() { networkUp = false; for (const ws of [...live]) ws.close(); },
      connect() { networkUp = true; touched(); },
      hide: (hidden) => socket.hidden(hidden),
      reload() { gone = true; socket.stop(); return person(name, account, { version: opts.version }); },
      window: (more = {}) => person(name, account, { version: opts.version, ...more }),
    };
  };
  const busy: Array<() => boolean> = [];
  const settle = async () => {
    touched();
    while (real() - quietFrom < 25 || waiting || busy.some((b) => b())) await wait(5);
    if (evict) for (const code of codes) await evictDurableObject(stubOf(code)).catch(() => {});
  };
  return {
    person: (name, opts = {}) => person(name, `account-${++people}-${name}`, { ...opts }),
    settle,
    async advance(ms) {
      await settle();
      last = Math.max(last, Date.now()) + ms;
      vi.setSystemTime(last);
      for (const code of codes) for (;;) {
        const at = await runInDurableObject(stubOf(code), (_o, state) => state.storage.getAlarm());
        if (at === null || at > Date.now() || !(await runDurableObjectAlarm(stubOf(code)))) break;
      }
    },
  };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }); });
afterEach(async () => { for (const stop of stops.splice(0)) stop(); await wait(20); vi.useRealTimers(); });

roomConformance({ describe, expect, it } as never, "Durable Object", () => harness());
roomConformance({ describe, expect, it } as never, "Durable Object，每一步之後都從記憶體趕出去", () => harness(true));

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
