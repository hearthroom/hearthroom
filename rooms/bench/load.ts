/**
 * 本機量測：真的 WebSocket 連到本機的房間服務。數字不含真實網路的往返，也不是正式環境的速度。
 *   node load.mjs http://127.0.0.1:8799 <項目…>    項目：fanout board idle wolf reset many
 */
import { createRoomApi, roomError, type RoomEventName } from "../../stage/src/common/room";
import { createRoomSocket, type RoomTicket } from "../../stage/src/common/room-socket";
import type { LocalPerson } from "../../stage/src/common/room-local";
import { board } from "../../stage/src/common/__tests__/room-samples/board";
import { werewolf, type View } from "../../stage/src/common/__tests__/room-samples/werewolf";

const base = process.argv[2]!;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const at = (list: number[], q: number) => { const s = [...list].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))]! * 10) / 10 : null; };
const traffic = { in: 0, out: 0, inBytes: 0, outBytes: 0 };
class Counted extends WebSocket {
  constructor(url: string, protocols: string[]) { super(url, protocols); this.addEventListener("message", (e) => { traffic.out += 1; traffic.outBytes += String(e.data).length; }); sockets.add(this); this.addEventListener("close", () => sockets.delete(this)); }
  /** 真的斷訊：兩個方向都沒有東西，也關不掉。 */
  muted = false;
  close() { if (!this.muted) super.close(); }
  send(data: string) { if (this.muted) return; traffic.in += 1; traffic.inBytes += data.length; super.send(data); }
}
const sockets = new Set<WebSocket>();
type Person = LocalPerson["sdk"] & { code: string; raw(data: string): void; mute(): void; stop(): void };
function person(name: string): Person {
  const listeners = new Map<string, Array<(p: never) => void>>();
  let mine: WebSocket | null = null;
  const self = { code: "" } as Person;
  const socket = createRoomSocket({
    pending: () => null, link: () => null, panel: () => false, next: async () => { throw new Error("not measured"); },
    WebSocket: class extends Counted { constructor(u: string, p: string[]) { super(u, p); mine = this; } } as never,
    async enter(request, resume) {
      if ((mine as Counted | null)?.muted) await new Promise(() => {});
      const res = await fetch(`${base}/dev/enter`, { method: "POST", body: JSON.stringify({ account: name, name, resume, ..."create" in request ? { create: request.create } : { code: request.join.code } }) }).catch(() => { throw roomError("NETWORK"); });
      const body = await res.json() as RoomTicket;
      if (!res.ok) throw roomError(body.code as never);
      self.code = body.code;
      return body;
    },
  });
  const room = createRoomApi(socket, (event, payload) => { for (const fn of listeners.get(event) ?? []) (fn as (p: unknown) => void)(payload); });
  return Object.assign(self, { room, on: (event: RoomEventName, fn: never) => { listeners.set(event, [...(listeners.get(event) ?? []), fn]); }, capabilities: () => ({ rooms: true as const }), raw: (d: string) => mine!.send(d), mute: () => { (mine as Counted).muted = true; }, stop: () => socket.stop() }) as Person;
}
let made = 0;
async function seated(n: number) {
  const run = ++made;
  const people = Array.from({ length: n }, (_, i) => person(`r${run}-p${i}`));
  const { code } = await people[0]!.room.create({ capacity: n });
  await Promise.all(people.slice(1).map((p) => p.room.join({ code })));
  await wait(50);
  return { people, code, stats: async () => (await fetch(`${base}/dev/stats?code=${code}`)).json() as Promise<Record<string, number>> };
}
const minus = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(Object.keys(a).map((k) => [k, Math.round((a[k]! - b[k]!) * 10) / 10]));

const jobs: Record<string, () => Promise<unknown>> = {
  /** 一個人說話、其他人收到：不保留與保留各量一次。 */
  async fanout() {
    const out = [];
    for (const n of [2, 6, 12, 32]) for (const keep of [false, true]) {
      const { people, stats } = await seated(n);
      const lags: number[] = [];
      for (const p of people.slice(1)) p.on("room:message", ((m: { data: number }) => lags.push(performance.now() - m.data)) as never);
      const before = await stats();
      for (let i = 0; i < 60; i += 1) { await people[0]!.room.send({ data: performance.now(), keep }); await wait(10); }
      await wait(50);
      out.push({ people: n, keep, received: lags.length, expected: 60 * (n - 1), p50: at(lags, 0.5), p95: at(lags, 0.95), max: at(lags, 1), ...minus(await stats(), before) });
      for (const p of people) p.stop();
    }
    return out;
  },
  /** 共用畫板：全部的人同時連續畫 6 秒。 */
  async board() {
    const out = [];
    for (const [n, gap] of [[2, 100], [6, 100], [12, 100], [32, 100], [12, 33]] as const) {
      const { people, stats } = await seated(n);
      const boards = people.map((p) => board(p, gap));
      const lags: number[] = [];
      for (const p of people.slice(1)) p.on("room:message", ((m: { at: number }) => lags.push(Date.now() - m.at)) as never);
      const before = await stats(), t0 = { ...traffic };
      let stop = false;
      await Promise.all([wait(6000).then(() => { stop = true; }), ...boards.map(async (b, i) => { for (let s = 0; !stop; s += 1) { b.down(`${i}-${s}`, 0, 0); for (let k = 0; k < 90 && !stop; k += 1) { b.move(k, k); await wait(16); } await b.up(); } })]);
      await wait(300);
      const same = new Set(boards.map((b) => JSON.stringify([...b.strokes().values()].filter((s) => s.done).map((s) => [s.id, s.points.length]).sort()))).size === 1;
      out.push({ people: n, gapMs: gap, everyoneSame: same, limited: boards.reduce((a, b) => a + b.limited(), 0), inPerSec: Math.round((traffic.in - t0.in) / 6), outPerSec: Math.round((traffic.out - t0.out) / 6), outKBperPersonPerSec: Math.round((traffic.outBytes - t0.outBytes) / 6 / n / 102.4) / 10, lagP50: at(lags, 0.5), lagP95: at(lags, 0.95), ...minus(await stats(), before) });
      for (const p of people) p.stop();
    }
    return out;
  },
  /** 閒置：連著不動，看有沒有休眠；再送一則，看連線與資料還在不在。 */
  async idle() {
    const { people, stats } = await seated(6);
    await people[0]!.room.data.set("kept", { n: 42 });
    await people[0]!.room.send({ text: "before" });
    const seen: string[] = [];
    let reconnects = 0;
    people[1]!.on("room:message", ((m: { text: string }) => seen.push(m.text)) as never);
    for (const p of people) p.on("room:change", ((c: { connection: string }) => { if (c.connection !== "online") reconnects += 1; }) as never);
    const start = await stats();
    await wait(4_000);
    const from = performance.now();
    await people[0]!.room.send({ text: "after sleep" });
    const wakeMs = Math.round((performance.now() - from) * 10) / 10;
    const once = await stats();
    await wait(50_000);
    const v = people[0]!.room.data.version("kept");
    await people[0]!.room.data.set("kept", { n: 43 }, { ifVersion: v });
    await wait(50);
    const history = (await people[2]!.room.messages()).items.map((m) => m.text);
    const end = await stats();
    for (const p of people) p.stop();
    return { after4s: minus(once, start), sendMs: wakeMs, after54s: minus(end, start), seen, history, data: people[1]!.room.data.get("kept"), reconnects };
  },
  /** 六位真人的狼人殺玩完一局（沒有思考時間）；聊天另外加算。 */
  async wolf() {
    const out = [];
    for (const n of [6, 12]) {
      const { people, stats } = await seated(n);
      const games = people.map((p) => werewolf(p, (ids) => ids));
      const ids = people.map((p) => p.room.info()!.self);
      const t0 = { ...traffic };
      await games[0]!.start(); await wait(60);
      let chats = 0;
      for (let step = 0; step < 30; step += 1) {
        const views = games.map((g) => g.view() as View);
        if (views[0]!.phase === "over") break;
        const alive = views[0]!.alive;
        const target = views[0]!.phase === "night" ? alive[alive.length - 1]! : alive.find((id) => !views[0]!.pack.includes(id))!;
        for (const id of alive) {
          const i = ids.indexOf(id), v = games[i]!.view() as View;
          if (v.phase === "day") { await people[i]!.room.send({ text: "我覺得三號昨天說的話跟前天對不上，今天先投他，其他人怎麼看？" }); chats += 1; }
          if (v.phase === "day" || v.role !== "villager") await games[i]!.act(target);
        }
        await wait(80);
      }
      const v = games[0]!.view() as View;
      out.push({ people: n, winner: v.winner, rounds: v.round, chats, in: traffic.in - t0.in, out: traffic.out - t0.out, outKB: Math.round((traffic.outBytes - t0.outBytes) / 1024), ...await stats() });
      for (const p of people) p.stop();
    }
    return out;
  },
  /** 發版會重置物件；單一房間當掉。看其他房間有沒有感覺、這一間多久接回來。 */
  async reset() {
    const a = await seated(6), b = await seated(6);
    let bBroken = 0;
    for (const p of b.people) p.on("room:change", ((c: { connection: string }) => { if (c.connection !== "online") bBroken += 1; }) as never);
    const out: Record<string, unknown> = {};
    for (const how of ["crash", "reset"]) {
      await a.people[0]!.room.data.set("s", how);
      const back: number[] = [], bLags: number[] = [];
      const from = performance.now();
      const done = a.people.map((p) => new Promise<void>((resolve) => { let lost = false; p.on("room:change", ((c: { connection: string }) => { if (c.connection === "reconnecting") lost = true; else if (lost && c.connection === "online") { lost = false; back.push(performance.now() - from); resolve(); } }) as never); }));
      a.people[1]!.raw(how);
      for (let i = 0; i < 20; i += 1) { const t = performance.now(); await b.people[0]!.room.send({ data: i }); bLags.push(performance.now() - t); await wait(20); }
      await Promise.race([Promise.all(done), wait(6000)]);
      await wait(100);
      out[how] = { lostAndBack: back.length, backP50: at(back, 0.5), backMax: at(back, 1), dataAfter: a.people[2]!.room.data.get("s"), otherRoomP95: at(bLags, 0.95), otherRoomBroken: bBroken };
    }
    for (const p of [...a.people, ...b.people]) p.stop();
    return out;
  },
  /** 無聲斷線：主控者忽然沒了訊號，沒有關閉通知。看多久換人。一位在說話、一位都沒人說話。 */
  async silent() {
    const run = async (talk: boolean) => {
      const { people } = await seated(3);
      const from = performance.now();
      const moved = new Promise<number>((resolve) => people[1]!.on("room:lead", (() => resolve(performance.now() - from)) as never));
      people[0]!.mute();
      const timer = talk ? setInterval(() => { void people[2]!.room.send({ text: "?" }).catch(() => {}); }, 3000) : undefined;
      const ms = await Promise.race([moved, wait(58_000).then(() => null)]);
      clearInterval(timer);
      for (const p of people) p.stop();
      return ms === null ? null : Math.round(ms / 100) / 10;
    };
    const [talking, quiet] = await Promise.all([run(true), run(false)]);
    return { leadMovedAfterSeconds: { talking, quiet } };
  },
  /** 很多房間同時在：開房時間、同時說話的延遲。 */
  async many() {
    const from = performance.now();
    const rooms: Awaited<ReturnType<typeof seated>>[] = [];
    for (let i = 0; i < 20; i += 1) rooms.push(...await Promise.all(Array.from({ length: 10 }, () => seated(2))));
    const openMs = Math.round(performance.now() - from);
    const lags: number[] = [];
    await Promise.all(rooms.map(async (r) => { for (let i = 0; i < 10; i += 1) { const t = performance.now(); await r.people[0]!.room.send({ data: i }); lags.push(performance.now() - t); await wait(200 + Math.random() * 100); } }));
    for (const r of rooms) for (const p of r.people) p.stop();
    return { rooms: rooms.length, connections: rooms.length * 2, openMs, sends: lags.length, p50: at(lags, 0.5), p95: at(lags, 0.95), max: at(lags, 1) };
  },
};
for (const name of process.argv.slice(3)) console.log(JSON.stringify({ [name]: await jobs[name]!() }, null, 1));
process.exit(0);
