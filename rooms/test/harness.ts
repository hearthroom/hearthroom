/** 房間服務的測試工具：真的 Durable Object、真的資料表、真的 WebSocket。import 就會接上每條測試前後的準備與收尾。 */
import { env, runDurableObjectAlarm, runInDurableObject, SELF, evictDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, vi, type describe, type expect, type it } from "vitest";
import { createRoomApi, roomError, type ClientFrame, type RoomEventName, type RoomPort } from "../../stage/src/common/room";
import { createRoomSocket, type RoomTicket, type RoomWebSocketClass } from "../../stage/src/common/room-socket";
import type { LocalPerson, LocalPersonOptions, LocalRooms, LocalRoomsOptions } from "../../stage/src/common/room-local";
import { LocalRoomAsks, type LocalRoomAiLimits } from "../../stage/src/common/room-ai-local";
import type { RoomEngine } from "../../stage/src/common/room-engine";
import type { RoomHarness, TestPerson } from "../../stage/src/common/__tests__/room-conformance";
import type { Env, PayFrame } from "../src/room";
import { fakeBilling } from "./billing-fake";
import { FAR, MARK, outside } from "./worker";

const rooms = (env as unknown as Env).ROOMS;
export const stubOf = (code: string) => rooms.get(rooms.idFromName(code));
export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 鬧鐘什麼時候響，照測試的時鐘；沒設是 null。 */
export const alarmOf = async (code: string) => { const at = await runInDurableObject(stubOf(code), (_o, state) => state.storage.getAlarm()); return at === null ? null : at - FAR; };

let marks = 0;
/** 這條連線之前送出的都處理完、對方送來的也都收到了；線斷了也算。回連線的編號。 */
export const drained = (ws: WebSocket): Promise<string> => new Promise((resolve) => {
  const mark = `${MARK}${++marks}`;
  const done = (conn: string) => { ws.removeEventListener("message", heard); ws.removeEventListener("close", closed); resolve(conn); };
  const heard = (e: MessageEvent) => { if (typeof e.data === "string" && e.data.startsWith(`${mark}|`)) done(e.data.slice(mark.length + 1)); };
  const closed = () => done("");
  ws.addEventListener("message", heard); ws.addEventListener("close", closed);
  try { ws.send(mark); } catch { closed(); }
});

interface Line { code: string; ws: WebSocket; close(): void }
/** 測試環境裡沒有對外網路：WebSocket 從 SELF 開。hungUp：頁面這邊先掛斷的，房間要過一下才知道。 */
function socketClass(up: () => boolean, live: Set<Line>, hungUp: (code: string, conn: string) => void, touched: () => void) {
  return class {
    readyState = 0;
    onopen: (() => void) | null = null; onmessage: ((e: { data: unknown }) => void) | null = null; onclose: ((e: { code: number }) => void) | null = null; onerror = null;
    private ws: WebSocket | null = null;
    private line: Line | null = null;
    private conn = "";
    private done = false;
    constructor(url: string, protocols: string[]) {
      void (async () => {
        // 真的 WebSocket 不會在建構途中就回報結果
        await Promise.resolve();
        const res = up() ? await SELF.fetch(url.replace(/^ws/, "http"), { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": protocols.join(", ") } }) : null;
        if (!res?.webSocket) return this.finish(1006);
        const ws = this.ws = res.webSocket;
        // 知道自己的編號之後才算接上；之前就到的先留著，順序不變
        let early: unknown[] | null = [];
        let cut: number | null = null;
        const hear = (data: unknown) => { if (this.done || (typeof data === "string" && data.startsWith(MARK))) return; touched(); this.onmessage?.({ data }); };
        ws.addEventListener("message", (e) => { if (early) early.push(e.data); else hear(e.data); });
        ws.addEventListener("close", (e) => { if (early) cut = e.code; else this.finish(e.code); });
        ws.accept();
        this.conn = await drained(ws);
        if (this.done || !up()) return this.close();
        this.readyState = 1; this.line = { code: /[^/]*$/.exec(new URL(url).pathname)![0], ws, close: () => this.close() }; live.add(this.line);
        touched(); this.onopen?.();
        const waiting = early; early = null;
        for (const data of waiting) hear(data);
        // 一接上就被收線的：頁面一樣先知道接上了，才知道斷了
        if (cut !== null) this.finish(cut);
      })();
    }
    private finish(code: number) { if (this.done) return; this.done = true; this.readyState = 3; if (this.line) live.delete(this.line); /* 斷網時一直重撥不算有動靜 */ if (this.ws) touched(); this.onclose?.({ code }); }
    /** 跟瀏覽器一樣：對方已經收線、頁面還不知道的時候，送出的直接不見，不會丟錯。 */
    send(data: string) { touched(); try { this.ws!.send(data); } catch { /* 正在關 */ } }
    close() {
      if (this.done) return;
      if (this.conn) hungUp(this.line?.code ?? "", this.conn);
      try { this.ws?.close(1000); } catch { /* 已經關了 */ }
      this.finish(1000);
    }
  } satisfies RoomWebSocketClass;
}

/**
 * 一致性測試分幾個檔案跑，這裡挑出第 n 份（從 0 數起）。每一份都照順序輪流拿，合起來就是全部，不會漏也不會重複。
 * 同一個檔案裡開過的連線會一直留在同一個執行環境裡，每一步越跑越慢；全放一起時，最後幾條慢到電腦一忙就逾時。
 */
export const part = (n: number, of: number, run: { describe: typeof describe; expect: typeof expect; it: typeof it }) => {
  let i = 0;
  return { ...run, it: ((name: string, fn: () => Promise<void>) => { if (i++ % of === n) run.it(name, fn); }) as typeof it };
};

const stops: Array<() => void> = [];
/** 這條測試開過的房間。 */
const used = new Set<string>();
type Person = Omit<LocalPerson, "tap" | "reload" | "window"> & Pick<TestPerson, "tap"> & { reload(): Person; window(options?: LocalPersonOptions): Person };
export function harness(evict = false, ai?: LocalRoomsOptions["ai"], ask?: LocalRoomsOptions["ask"], keepDays = 0): Omit<RoomHarness, "person"> & Pick<LocalRooms, "ai"> & { person(name: string, options?: LocalPersonOptions): Person; billing: ReturnType<typeof fakeBilling> | null; /** 平台頁面收到的支付通知；跟正式的一樣不往卡片送。 */ pays: Array<{ name: string } & PayFrame>; /** 這個人連不連得到主站；房間服務不受影響。 */ site(name: string, up: boolean): void; /** 計數：主站 /dev/enter 被叫了幾次。 */ enterCalls: () => number } {
  const codes = new Set<string>();
  const current = new Map<string, string>();
  const mutes = new Map<string, string[]>();
  const keys = new Map<string, string>();
  const sites = new Map<string, (up: boolean) => void>();
  let last = Date.now();
  /** 有任何動靜就加一：來回確認了一趟都沒變，才是真的都做完了。 */
  let moves = 0;
  const touched = () => { moves += 1; };
  /** 大家現在接著的線，與頁面先掛斷、房間可能還沒處理到的線。 */
  const lines: Array<Set<Line>> = [];
  const gone: Array<{ code: string; conn: string }> = [];
  let waiting = 0;
  const names = new Map<number, string>();
  const pays: Array<{ name: string } & PayFrame> = [];
  const billing = ai ? fakeBilling(ai, touched, (num) => names.get(num) ?? "") : null;
  if (billing) stops.push(() => billing.stop());
  const roomIdOf = (code: string) => rooms.idFromName(code).toString();
  /** 主站做的：建好房間馬上開局。 */
  const openAi = async (code: string) => { if (!billing) return; const stub = stubOf(code); const asked = await stub.aiRoster(); if (asked) await stub.aiOpened(billing.open(asked.roster, asked.keepDays ?? 0)); };
  let people = 0;
  /** 本人提問直接叫計費伺服器，不經過房間服務；這裡用同一個假的。 */
  const asks: LocalRooms["ai"]["asks"] = [];
  const asking = new Map<string, LocalRoomAsks>();
  let enterCount = 0;

  const person = (name: string, account: string, opts: LocalPersonOptions, num: number): Person => {
    keys.set(name, account);
    const panels: LocalPerson["panels"] = [];
    let networkUp = true, siteUp = true, closed = false, reconnecting = false;
    const live = new Set<Line>();
    lines.push(live);
    const listeners = new Map<string, Array<(p: never) => void>>();
    const socket = createRoomSocket({
      pending: () => (opts.invite ? "invite" : current.has(account) ? "rejoin" : null),
      link: (code) => `https://local.test/play?room=${code}`,
      panel: (panel, memberId) => { panels.push({ panel, memberId }); return true; },
      retryMs: [3],
      async next(code, options) {
        if (!networkUp || !siteUp) throw roomError("NETWORK");
        waiting += 1;
        try {
          const res = await SELF.fetch("http://rooms.test/dev/next", { method: "POST", body: JSON.stringify({ account, name, version: opts.version, mutes: mutes.get(account), code, options, ...(keepDays > 0 ? { keepDays } : {}) }) });
          const body = await res.json<{ code: string; data?: Record<string, unknown> }>();
          if (res.status !== 200) throw roomError(body.code as never, undefined, body.data);
          const fresh = !codes.has(body.code);
          codes.add(body.code); used.add(body.code);
          if (fresh) await openAi(body.code);
          return { code: body.code };
        } finally { waiting -= 1; touched(); }
      },
      WebSocket: socketClass(() => networkUp, live, (code, conn) => { gone.push({ code, conn }); }, touched),
      async enter(request, resume) {
        if (!networkUp || !siteUp) throw roomError("NETWORK");
        waiting += 1;
        try {
          const target = "create" in request ? undefined : request.join.code ?? opts.invite ?? current.get(account) ?? "AAAAAAAAAA";
          enterCount += 1;
          const res = await SELF.fetch("http://rooms.test/dev/enter", { method: "POST", body: JSON.stringify({ account, accountNumId: num, name, version: opts.version, resume, mutes: mutes.get(account), ..."create" in request ? { create: request.create, ...(keepDays > 0 ? { keepDays } : {}) } : { code: target, spectator: request.join.spectator } }) });
          const body = await res.json<RoomTicket & { code: string; data?: Record<string, unknown> }>();
          if (res.status !== 200) throw roomError(body.code as never, undefined, body.data);
          codes.add(body.code); used.add(body.code); current.set(account, body.code); opts = { ...opts, invite: undefined };
          if ("create" in request) await openAi(body.code);
          return body;
        } finally { waiting -= 1; touched(); }
      },
    });
    stops.push(() => socket.stop());
    sites.set(name, (up) => { siteUp = up; });
    /** 這一刻有沒有一次還沒用掉的點擊；正式的由沙箱宿主看瀏覽器。 */
    let tapped = false;
    const port: RoomPort = { ...socket, ai: () => !!ai, asks: () => !!ask, askOwn: async (call, line) => {
      const code = current.get(account)!, mine = { ...line, tapped }; tapped = false;
      if (!asking.has(code)) asking.set(code, new LocalRoomAsks(ask!, (record) => { asks.push(record); }));
      return asking.get(code)!.ask(account, name, call, mine);
    }, post(frame: ClientFrame) {
      const { tap: _claimed, ...rest } = frame as ClientFrame & { tap?: boolean };
      const asks = (rest.t === "send" && rest.redo) || (rest.t === "ai" && rest.act === "run" && typeof rest.call.retry === "string");
      if (asks) { socket.post({ ...rest, tap: tapped } as ClientFrame); tapped = false; } else socket.post(rest as ClientFrame);
    }, close() { reconnecting = false; socket.close(); }, open: (request: Parameters<typeof socket.open>[0], sink: Parameters<typeof socket.open>[1], admitted: () => Promise<void>) => {
      let joined: string | undefined;
      return socket.open(request, {
        frame: (f) => { if (f.t === "sync") reconnecting = false; if (f.t === "end") { reconnecting = false; if (current.get(account) === joined) current.delete(account); } touched(); const pay = f as unknown as PayFrame; if (pay.t === "pay") pays.push({ name, ...pay }); else sink.frame(f); },
        // 連上了還要等到整間的內容才算接好：電腦忙的時候中間會隔很久
        connection: (state) => { reconnecting = state !== "replaced"; touched(); sink.connection(state); },
      }, async () => { joined = current.get(account); await admitted(); });
    } };
    const api = createRoomApi(port, (event, payload) => { if (!closed) for (const fn of listeners.get(event) ?? []) (fn as (p: unknown) => void)(payload); });
    busy.push(() => networkUp && reconnecting && !closed);
    return {
      name,
      sdk: { room: api, on(event: RoomEventName, fn: never) { listeners.set(event, [...(listeners.get(event) ?? []), fn]); }, capabilities: () => ({ rooms: true, ...(ai ? { roomAi: true } : {}), ...(ask ? { roomAsk: true } : {}) }) } as LocalPerson["sdk"],
      panels,
      async tap<T = void>(act?: () => T): Promise<Awaited<T>> { port.post({ t: "touch" }); tapped = true; let done: T; try { done = act?.() as T; } finally { tapped = false; } return await done; },
      mute(others) { mutes.set(account, others.map((p) => keys.get(p.name)!)); waiting += 1; void stubOf(current.get(account)!).setMutes(account, mutes.get(account)!).finally(() => { waiting -= 1; touched(); }); },
      preview: (code) => stubOf(code).preview(account),
      disconnect() { networkUp = false; for (const ws of [...live]) ws.close(); },
      connect() { networkUp = true; touched(); },
      hide: (hidden) => socket.hidden(hidden),
      reload() { closed = true; socket.stop(); return person(name, account, { version: opts.version }, num); },
      window: (more = {}) => person(name, account, { version: opts.version, ...more }, num),
    };
  };
  const busy: Array<() => boolean> = [];
  /** 房間還把這條線當成接著的。 */
  const attached = async (code: string, conn: string) => await runInDurableObject(stubOf(code), (o) => (o as unknown as { engine: RoomEngine | null }).engine?.connections().some((c) => c.id === conn)) ?? false;
  const round = () => Promise.all(lines.flatMap((live) => [...live]).map((line) => drained(line.ws)));
  /** 等到每一則都送到、處理完、該收的人也收到，不靠猜要等多久：第一趟確認房間都處理了，第二趟確認大家都收到。 */
  const settle = async () => {
    for (;;) {
      while (waiting || billing?.busy() || busy.some((b) => b())) await wait(1);
      const before = moves;
      for (const { code, conn } of gone.splice(0)) while (code && await attached(code, conn)) await wait(1);
      await round(); await round();
      await wait(0);
      if (moves === before && !waiting && !billing?.busy() && !gone.length && !busy.some((b) => b())) break;
    }
    if (evict) for (const code of codes) await evictDurableObject(stubOf(code)).catch(() => {});
  };
  return {
    site: (name, up) => sites.get(name)!(up),
    enterCalls: () => enterCount,
    person: (name, opts = {}) => { const num = 10_000 + ++people; names.set(num, name); return person(name, `account-${people}-${name}`, { ...opts }, num); },
    billing, pays,
    ai: {
      setStatus: (code, status) => billing!.setStatus(roomIdOf(code), status),
      setPayer(code, who) { waiting += 1; void stubOf(code).membership(keys.get(who.name)!).then((m) => { billing!.setPayer(roomIdOf(code), m!.memberId); }).finally(() => { waiting -= 1; touched(); }); },
      limits: (more: Partial<LocalRoomAiLimits>) => { Object.assign(billing!.limits, more); },
      refuse(code, times = 1) { for (let i = 0; i < times; i += 1) billing!.refusals.push(code); },
      calls: billing?.calls ?? [],
      asks,
    },
    settle,
    async withdraw(code) { await stubOf(code).withdraw(); },
    async advance(ms) {
      await settle();
      last = Math.max(last, Date.now()) + ms;
      vi.setSystemTime(last);
      for (const code of codes) for (;;) {
        const at = await alarmOf(code);
        if (at === null || at > Date.now() || !(await runDurableObjectAlarm(stubOf(code)))) break;
      }
    },
  };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }); outside.gate = async () => true; });
afterEach(async () => { 
  for (const stop of stops.splice(0)) stop();
  await wait(20);
  for (const code of used) await runInDurableObject(stubOf(code), (_o, state) => state.storage.deleteAlarm());
  used.clear();
  outside.gate = null;
  vi.useRealTimers();
});
