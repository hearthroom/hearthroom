/**
 * 一間房間。規則全在 room-engine.ts（跟本機假房間同一份）；這裡只做落盤、連線與鬧鐘。
 *
 * 會休眠：沒有人說話時物件離開記憶體、連線還在，也不計時長。所以記憶體裡的東西隨時會不見，
 * 醒來時從資料表與連線附帶的小資料重建。唯一不落盤的是限流配額，休眠過就等於重新算，影響很小。
 */
import { DurableObject } from "cloudflare:workers";
import { ROOM_FRAME_MAX, roomCreateArgs, roomError, type ClientFrame, type ServerFrame } from "../../stage/src/common/room";
import { RoomEngine, roomAccountOf, roomEvidence, type RoomEvidenceResult, type RoomEntry, type StoredMessage, type RoomOutput, type RoomPerson, type RoomPreview, type RoomMembership, type RoomSnapshot, type RoomTrace, type RoomWrite } from "../../stage/src/common/room-engine";
import type { RoomTextRulesSnapshot } from "../../stage/src/common/room-text";
import { ROOM_CLOSE, ROOM_PROTOCOL, type ResumeFrame } from "../../stage/src/common/room-socket";
import { createRoomTelemetryReporter, type RoomMarkEvent, type RoomTelemetryReporter, type SiteTelemetryBinding } from "./room-telemetry";
import { signTicket } from "./ticket";

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  /** 簽入場券用；沒設就誰都連不上。 */
  ROOM_TICKET_SECRET?: string;
  /** "on" 才能開新房間（含再來一局）；沒設就當關。關掉不影響進行中的房間，也還能加入。主站另有自己的開關。 */
  ROOMS_OPEN?: string;
  /** 計數用；沒綁就不記。只寫事件名與結果，不寫房間、成員與內容。 */
  ROOM_EVENTS?: AnalyticsEngineDataset;
  /** 同一張憑證一分鐘最多連幾次；沒綁就不擋。已經作廢的憑證簽名還是對的，沒有這道就能一直叫醒房間。 */
  ROOM_DIALS?: RateLimit;
  /** 主站收告警用的計數；沒綁就不送。 */
  SITE_TELEMETRY?: SiteTelemetryBinding;
}
/** text：網站目前的文字規則。 */
export type EnterRequest = { text?: RoomTextRulesSnapshot | null } & ({ /** 卡片給的原樣，這裡自己驗。 */ create: unknown; /** 先前幾間移出過的帳號鍵；從上一間開過來的才有。 */ barred?: string[]; /** 從哪一間開過來的（房間編號）。 */ from?: string } | { join: { spectator: boolean; /** 重連時帶上次拿到的 page。 */ resume?: number } });
export type EnterResult = { ok: true; ticket: string; page: number } | { ok: false; code: string; data?: Record<string, unknown> };
/** code 是 null：可以開，但要主站帶新的邀請碼與版本再叫一次。 */
export type NextResult = { ok: true; code: string | null } | { ok: false; code: string; data?: Record<string, unknown> };
/** renewed：頁面說過收到新的續連憑證了。since：在那之前就先要的整間內容，從哪一則接著補；沒要過就沒有。 */
type Attachment = { conn: string; member: string; ready: boolean; at: number; renewed: boolean; since?: number };

/** 入場券多久內要用掉。 */
const TICKET_MS = 30_000;
/** 頁面每 5 秒 ping 一次（不會叫醒物件）；這麼久沒有 ping 就當作連線已死。背景分頁的計時器最慢一分鐘一次。 */
const SILENT_MS = { visible: 12_000, hidden: 90_000 };
/** 多久查一次死掉的連線。沒人動作時查得少：每查一次都會把休眠中的房間叫醒。 */
const SWEEP_MS = { active: 10_000, idle: 30_000 };

const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 16);
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** 邀請碼：32 個字取 10 位，猜不到。 */
export const newRoomCode = () => [...crypto.getRandomValues(new Uint8Array(10))].map((n) => CODE_CHARS[n % 32]).join("");
const MUTES_MAX = 1000;
/**
 * 同一個人的訊息在這段時間內讓房間出錯這麼多次，就先擋住他，從最後一次起算同樣長的時間。
 * 這段時間內還有別人也出錯，多半是儲存或程式的問題，誰都不擋。
 */
const FAULTS = { max: 3, ms: 10 * 60_000 };
/** 變動沒有存成。房間裡的狀態要從存下來的重建；blameless：不是這個人造成的（別間房叫不動）。 */
class Unsaved extends Error { constructor(readonly reason: unknown, readonly blameless = false) { super("not saved"); } }
/** 這是不是一個帶著入場券的連線請求。 */
export const ticketOf = (request: Request): string | null => {
  const [protocol, ticket] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((s) => s.trim());
  return request.headers.get("Upgrade") === "websocket" && protocol === ROOM_PROTOCOL && ticket ? ticket : null;
};
const RESERVED = /[\u0000-\u001f]/g;
const tidy = ({ accountKey, name, avatarUrl, mutes, mutesRev }: RoomPerson): RoomPerson => ({ accountKey, name: name.replace(RESERVED, "").slice(0, 40), avatarUrl, mutes: mutes?.slice(0, MUTES_MAX), mutesRev });

export class Room extends DurableObject<Env> {
  private engine: RoomEngine | null = null;
  /** 剛從資料表重建、還沒跟實際的連線對過帳。 */
  private stale = false;
  /** 上一次有人送東西的時間。休眠過就忘了，剛好等於「沒人動作」。 */
  private activeAt = 0;

  private readonly telemetry: RoomTelemetryReporter;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.telemetry = createRoomTelemetryReporter(env.SITE_TELEMETRY, { waitUntil: (p) => ctx.waitUntil(p) });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.load();
  }

  private mark(event: RoomMarkEvent, outcome: string) {
    this.env.ROOM_EVENTS?.writeDataPoint({ indexes: [event], blobs: [event, outcome], doubles: [1] });
    this.telemetry.record(event, outcome);
  }
  private get open() { return this.env.ROOMS_OPEN === "on"; }

  protected exec<T extends Record<string, SqlStorageValue>>(query: string, ...args: SqlStorageValue[]): T[] { return this.ctx.storage.sql.exec<T>(query, ...args).toArray(); }

  /** tickets 放兩種：進房的入場券（conn 是 NULL，用了就刪），與每條連線發一張的續連憑證（conn 是發給哪一條）。 */
  private tables() {
    this.exec("CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)");
    this.exec("CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, json TEXT NOT NULL) WITHOUT ROWID");
    this.exec("CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, json TEXT NOT NULL) WITHOUT ROWID");
    this.exec("CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY, json TEXT NOT NULL)");
    this.exec("CREATE TABLE IF NOT EXISTS tickets (ticket TEXT PRIMARY KEY, member TEXT NOT NULL, page INTEGER NOT NULL, expires INTEGER NOT NULL, conn TEXT) WITHOUT ROWID");
    this.exec("CREATE TABLE IF NOT EXISTS faults (member TEXT PRIMARY KEY, count INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID");
  }

  /** 從存下來的內容重建。沒有資料表＝從沒開過，或已經結束刪除；不為了讀而建表，亂猜邀請碼不會留下東西。 */
  private load() {
    if (!this.exec("SELECT 1 FROM sqlite_master WHERE name = 'meta'").length) return;
    const meta = this.exec<{ json: string }>("SELECT json FROM meta")[0];
    if (!meta) return;
    const rows = <T>(query: string) => this.exec<{ json: string }>(query).map((r) => JSON.parse(r.json) as T);
    const snapshot = { meta: JSON.parse(meta.json), members: rows("SELECT json FROM members"), entries: rows("SELECT json FROM entries"), log: rows("SELECT json FROM log ORDER BY seq") } as RoomSnapshot;
    this.engine = new RoomEngine(snapshot, id, newRoomCode);
    this.engine.restore(this.sockets().map(([, a]) => ({ id: a.conn, member: a.member, ready: a.ready })));
    this.stale = true;
  }

  /** 上一間要把人帶過來之前先問：還在嗎、他進得來嗎。 */
  async entry(accountKey: string, spectator: boolean): Promise<RoomEntry> { return this.engine?.entry(accountKey, spectator) ?? "gone"; }
  /** 這一間已經結束，但開好的下一間還在、他又是原本的成員，就告訴他入口。別間還是這一間結束的，對其他人都一樣。問不到就不帶入口。 */
  private async unavailable(accountKey: string) {
    const trace = this.trace();
    const found = trace?.next && Date.now() < trace.until && trace.people.some((p) => !p.removed && p.accountKey === accountKey) && (await this.stub(trace.next).entry(accountKey, false).catch(() => "gone" as const)) !== "gone";
    return roomError("ROOM_UNAVAILABLE", undefined, found ? { next: trace.next } : undefined);
  }
  private trace(): RoomTrace | null {
    if (!this.exec("SELECT 1 FROM sqlite_master WHERE name = 'trace'").length) return null;
    const row = this.exec<{ json: string }>("SELECT json FROM trace")[0];
    return row ? JSON.parse(row.json) as RoomTrace : null;
  }

  /** 每個入口先叫：醒來後的第一件事是對帳。 */
  private async wake(): Promise<void> {
    if (!this.stale || !this.engine) return;
    this.stale = false;
    await this.apply(this.engine.reconcile(Date.now()));
  }

  private sockets(): Array<[WebSocket, Attachment]> {
    return this.ctx.getWebSockets().map((ws) => [ws, ws.deserializeAttachment() as Attachment | null] as const)
      .filter((x): x is [WebSocket, Attachment] => !!x[1] && x[0].readyState === WebSocket.OPEN);
  }

  /** 主站驗過身分、卡片與地區之後才叫。回一次性的入場券，憑它開連線。 */
  async enter(code: string, version: string, person: RoomPerson, request: EnterRequest): Promise<EnterResult> {
    const result = await this.admit(code, version, person, request);
    this.mark("enter", result.ok ? "create" in request ? "created" : request.join.resume !== undefined ? "returned" : "joined" : result.code);
    return result;
  }
  private async admit(code: string, version: string, person: RoomPerson, request: EnterRequest): Promise<EnterResult> {
    if ("create" in request && !this.open) return { ok: false, code: "NOT_SUPPORTED" };
    // 要等的先做完：動到房間狀態之後、存檔之前不能讓別的事件插進來
    const ticket = await signTicket(this.env.ROOM_TICKET_SECRET, code, Date.now() + TICKET_MS);
    await this.wake();
    try {
      const now = Date.now();
      const who = tidy(person);
      let memberId: string;
      let page = 1;
      let out: RoomOutput;
      if ("create" in request) {
        if (this.engine || this.trace()) return { ok: false, code: "CONFLICT" };
        const options = roomCreateArgs(request.create);
        this.tables();
        const made = RoomEngine.create(code, version, who, options, id, newRoomCode, now, request.barred, request.from, request.text);
        this.engine = made.engine; memberId = made.memberId; out = made.out;
      } else {
        if (this.engine && request.text) await this.apply(this.engine.textRules(request.text, now));
        if (!this.engine) throw await this.unavailable(who.accountKey);
        const known = this.engine.memberOf(who.accountKey);
        if (known && this.blocked(known)) throw roomError("RATE_LIMITED");
        let admitted: ReturnType<RoomEngine["admit"]>;
        try { admitted = this.engine.admit(who, request.join.spectator, version, now, request.join.resume); }
        catch (e) { if (typeof (e as { code?: unknown }).code !== "string") this.rebuild(); throw e; }
        memberId = admitted.memberId; page = admitted.page; out = admitted.out;
      }
      await this.apply(out, () => {
        this.exec("DELETE FROM tickets WHERE expires < ?1 OR (member = ?2 AND conn IS NOT NULL AND page < ?3)", now, memberId, page);
        this.exec("INSERT INTO tickets (ticket, member, page, expires) VALUES (?, ?, ?, ?)", ticket, memberId, page, now + TICKET_MS);
      });
      return { ok: true, ticket, page };
    } catch (e) {
      const err = e as { code?: string; data?: Record<string, unknown> };
      if (typeof err.code !== "string") throw e;
      return { ok: false, code: err.code, ...(err.data ? { data: err.data } : {}) };
    }
  }

  /**
   * 去下一間：回它的邀請碼，還沒有就開一間。主站重新驗過這個人的資格才叫；options 是 null 就沿用這一間的設定。
   * 分兩步：opening 先給 null 問能不能開，要新開的主站才去存卡片，再帶新的邀請碼與版本來。已經開過的第一步就給。
   * 頁面自己送的不算數，所以開房一定經過主站。
   */
  async next(person: RoomPerson, options: unknown, opening: { code: string; version: string } | null): Promise<NextResult> {
    await this.wake();
    let result: NextResult;
    try { result = { ok: true, code: await this.onward(tidy(person), options, opening) }; }
    catch (e) {
      const { code, data } = e instanceof Unsaved ? { code: "NETWORK", data: undefined } : e as { code?: string; data?: Record<string, unknown> };
      // 沒做成：記憶體可能改到一半，從存下來的重建；重建不了才重啟整間
      if (e instanceof Unsaved || typeof code !== "string") try { this.rebuild(); } catch (cause) { this.restart(cause); }
      if (typeof code !== "string") throw e;
      result = { ok: false, code, ...(data ? { data } : {}) };
    }
    this.mark("next", result.ok ? "ok" : result.code);
    return result;
  }
  private async onward(person: RoomPerson, options: unknown, opening: { code: string; version: string } | null): Promise<string | null> {
    if (!this.engine) throw await this.unavailable(person.accountKey);
    const asked = this.engine.nextToCheck(person.accountKey, Date.now());
    // 期間擋住其他事件，跟開下一間一樣；問不到就當作進得去，讓進房那一步去判斷
    if (asked) this.engine.nextChecked(asked, await this.ctx.blockConcurrencyWhile(() => this.stub(asked.code).entry(asked.accountKey, asked.spectator).catch(() => "open" as const)));
    const now = Date.now();
    const made = this.engine.next(person, opening, options ?? undefined, now, this.open);
    this.activeAt = now;
    await this.commit(made.out);
    if ("error" in made) throw roomError(made.error);
    return made.code;
  }

  /**
   * 主站在驗資格、給房間快照之前問：他現在在不在這間房裡。
   * roomId 是這個物件自己的編號：主站拿邀請碼就算得出來，也能憑它叫到這間房；推不出邀請碼，也不能拿來連線。
   */
  async membership(accountKey: string): Promise<RoomMembership & { roomId: string } | null> {
    const found = this.engine?.membership(accountKey);
    return found ? { roomId: this.ctx.id.toString(), ...found } : null;
  }

  /** 進房前的平台頁面用。進不去的一律 null。 */
  async preview(accountKey: string): Promise<RoomPreview | null> { return this.engine?.preview(accountKey) ?? null; }

  /** 結束後保留的期限內才有。 */
  private kept(): RoomTrace | null { const trace = this.trace(); return trace && Date.now() < trace.until ? trace : null; }
  /** 檢舉：只有待過這間房的人，拿得到他自己看得到的那一段文字。結束後保留的期限內也行。 */
  async evidence(reporterKey: string, targetId: string, anchor: number | null): Promise<RoomEvidenceResult | { ok: false; code: "ROOM_NOT_FOUND" }> {
    if (this.engine) return this.engine.evidence(reporterKey, targetId, anchor);
    const kept = this.kept();
    if (!kept) return { ok: false, code: "ROOM_NOT_FOUND" };
    return roomEvidence(kept, this.exec<{ json: string }>("SELECT json FROM log ORDER BY seq").map((r) => JSON.parse(r.json) as StoredMessage), reporterKey, targetId, anchor);
  }
  /** 封鎖：把房內的成員代號換成帳號鍵。 */
  async accountOf(requesterKey: string, memberId: string): Promise<string | null> {
    if (this.engine) return this.engine.accountOf(requesterKey, memberId);
    const kept = this.kept();
    return kept && roomAccountOf(kept, requesterKey, memberId);
  }

  /** 他封鎖或解除封鎖了人；rev 是名單的版次。 */
  async setMutes(accountKey: string, mutes: string[], rev?: number): Promise<void> {
    await this.wake();
    if (this.engine) await this.apply(this.engine.setMutes(accountKey, mutes.slice(0, MUTES_MAX), Date.now(), rev));
  }

  /** 這張卡不能再玩了：留時間給房裡的人存檔再結束。重複叫沒關係。回 false 表示這間已經不在了。 */
  async withdraw(): Promise<boolean> { return this.manage((engine, now) => engine.withdraw(now)); }
  /** 帳號被平台停權：當下移出。 */
  async expel(accountKey: string): Promise<boolean> { return this.manage((engine, now) => engine.expel(accountKey, now)); }
  /** 文字規則改了。 */
  async textRules(rules: RoomTextRulesSnapshot): Promise<boolean> { return this.manage((engine, now) => engine.textRules(rules, now)); }
  private async manage(act: (engine: RoomEngine, now: number) => RoomOutput): Promise<boolean> {
    await this.wake();
    if (this.engine) await this.apply(act(this.engine, Date.now()));
    return !!this.engine;
  }

  async fetch(request: Request): Promise<Response> {
    const ticket = ticketOf(request);
    if (!ticket || !this.engine || !this.exec("SELECT 1 FROM tickets WHERE ticket = ?", ticket).length) return new Response(null, { status: 404 });
    // 要等的先做完：從查到憑證到存檔之間，不能讓別的事件插進來
    const fresh = await signTicket(this.env.ROOM_TICKET_SECRET, /[^/]*$/.exec(new URL(request.url).pathname)![0], this.engine.endsAt);
    await this.wake();
    // 等的時候房間可能剛好結束，資料表已經刪了
    if (!this.engine) return new Response(null, { status: 404 });
    const now = Date.now();
    const row = this.exec<{ member: string; page: number; expires: number; conn: string | null }>("SELECT member, page, expires, conn FROM tickets WHERE ticket = ?", ticket)[0];
    if (row && (row.conn === null || row.expires < now)) this.exec("DELETE FROM tickets WHERE ticket = ?", ticket);
    const usable = !!row && row.expires >= now && !this.blocked(row.member) && (row.conn === null || this.engine.resumable(row.member, row.page, now));
    if (row && row.conn !== null) this.mark("resume", usable ? "ok" : "refused");
    if (!usable) return new Response(null, { status: 404 });
    const { 0: client, 1: server } = new WebSocketPair();
    const conn = id();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ conn, member: row.member, ready: false, at: now, renewed: false } satisfies Attachment);
    const out = this.engine!.attach(row.member, conn, row.page, now);
    const kept = !out.closes.some((c) => c.conn === conn);
    // 剛用的這一張先留著，等頁面說收到新的才作廢：連上了卻在收到新的之前又斷，才不會兩張都沒有。
    // 但最多再半分鐘，而且說收到之前什麼都不給、也不處理（見 webSocketMessage）：故意不說的人，一張也換不到更多
    await this.apply(out, kept ? () => {
      this.exec("DELETE FROM tickets WHERE member = ? AND conn IS NOT NULL AND ticket <> ?", row.member, ticket);
      this.exec("UPDATE tickets SET expires = MIN(expires, ?) WHERE ticket = ?", now + TICKET_MS, ticket);
      this.exec("INSERT INTO tickets (ticket, member, page, expires, conn) VALUES (?, ?, ?, ?, ?)", fresh, row.member, row.page, this.engine!.endsAt, conn);
    } : undefined);
    if (kept) server.send(JSON.stringify({ t: "resume", ticket: fresh } satisfies ResumeFrame));
    return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": ROOM_PROTOCOL } });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.wake();
    const at = ws.deserializeAttachment() as Attachment | null;
    if (!at || !this.engine) return;
    const now = Date.now();
    const size = typeof message === "string" ? message.length : message.byteLength;
    // 看不懂或太大的不解析，但照樣交給引擎算配額，太多就收線
    let frame: ClientFrame | undefined;
    if (typeof message === "string" && size <= ROOM_FRAME_MAX) try { frame = JSON.parse(message); } catch { /* 看不懂 */ }
    // 還沒說收到新的續連憑證之前：只記下他要整間的內容（給的時候才算配額），其他的不處理，但照樣算配額
    if (!at.renewed && frame?.t !== "page") {
      if (frame?.t === "hello" && at.since === undefined) { ws.serializeAttachment({ ...at, since: Number.isSafeInteger(frame.since) ? frame.since : 0 } satisfies Attachment); return; }
      frame = undefined;
    }
    if (at.renewed || !frame) { await this.take(ws, at, frame, now, size); return; }
    // 先記下來再做事：等存檔的時候，後面的訊息可能已經到了
    const { since, ...rest } = at;
    const ready = { ...rest, renewed: true } satisfies Attachment;
    ws.serializeAttachment(ready);
    if (await this.take(ws, ready, frame, now, size) && since !== undefined) await this.take(ws, ready, { t: "hello", since }, now, 0);
  }
  /** 交給引擎、存檔、送出。回這條線還在不在。 */
  private async take(ws: WebSocket, at: Attachment, frame: ClientFrame | undefined, now: number, size: number): Promise<boolean> {
    let out: RoomOutput;
    try {
      out = this.engine!.receive(at.conn, frame, now, size);
    } catch (e) { await this.undo(ws, at, frame, new Unsaved(e)); return false; }
    // 沒有引起任何變化或回覆的不算有人在動，才不會讓一直送垃圾的連線把房間撐著不睡
    if (out.sends.length || out.writes.length) this.activeAt = now;
    if (frame?.t === "hello" && !at.ready) ws.serializeAttachment({ ...at, ready: true });
    // 頁面收到新的續連憑證後才會說自己在不在前景：到這裡，用過的那一張才作廢
    const renewed = frame?.t === "page" ? () => { this.exec("DELETE FROM tickets WHERE member = ? AND conn IS NOT NULL AND conn <> ?", at.member, at.conn); } : undefined;
    try { await this.commit(out, renewed); } catch (e) { if (!(e instanceof Unsaved)) throw e; await this.undo(ws, at, frame, e); return false; }
    return !!this.engine && !out.closes.some((c) => c.conn === at.conn);
  }

  /**
   * 一則訊息沒有處理成：記憶體可能改到一半，但什麼都還沒存、也還沒送，所以從存下來的重建就回到那則之前，
   * 跟休眠醒來一樣，大家的連線都不用斷。照樣回覆，頁面才不會接回後又送一次同一則。
   * 他造成的就收掉他的線並記一次；重建不了才重啟整間。
   */
  private async undo(ws: WebSocket, at: Attachment, frame: ClientFrame | undefined, failure: Unsaved): Promise<void> {
    const now = Date.now();
    try {
      this.rebuild();
      const id = (frame as { id?: unknown } | null | undefined)?.id;
      if (typeof id === "string") try { ws.send(JSON.stringify({ t: "re", id, ok: false, code: "NETWORK" } satisfies ServerFrame)); } catch { /* 已經斷了 */ }
      if (failure.blameless) return;
      this.exec(`INSERT INTO faults (member, count, at) VALUES (?1, 1, ?2)
        ON CONFLICT (member) DO UPDATE SET count = CASE WHEN at > ?3 THEN count + 1 ELSE 1 END, at = ?2`, at.member, now, now - FAULTS.ms);
    } catch (e) { return this.restart(e); }
    // 只記是哪一種錯、在哪一行；錯誤訊息可能帶著玩家的內容，不記
    const { name, message, stack } = failure.reason instanceof Error ? failure.reason : { name: typeof failure.reason, message: "", stack: "" };
    const event = this.unhealthy(at.member, now) ? "room_unhealthy" : "room_message_failed";
    this.mark("message", event);
    console.error(JSON.stringify({ event, error: name, at: (stack ?? "").replace(message, "").split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 4).map((l) => l.trim()) }));
    const out = this.engine!.detach(at.conn, now);
    ws.serializeAttachment(null);
    ws.close(ROOM_CLOSE.flood, "flood");
    await this.apply(out);
  }
  /** 丟掉記憶體裡的，從存下來的重建；連線與用掉的配額照舊。 */
  private rebuild() {
    const before = this.engine;
    this.load();
    if (before) this.engine!.takeOverBuckets(before);
  }
  /** 他一再讓房間出錯，這段時間先不讓他連進來。 */
  private blocked(member: string): boolean {
    const row = this.exec<{ count: number; at: number }>("SELECT count, at FROM faults WHERE member = ?", member)[0];
    return !!row && row.count >= FAULTS.max && Date.now() < row.at + FAULTS.ms && !this.unhealthy(member, row.at);
  }
  /** 他出錯的前後，還有別人也出錯。 */
  private unhealthy(member: string, at: number): boolean { return this.exec("SELECT 1 FROM faults WHERE member <> ? AND at > ? AND at < ? LIMIT 1", member, at - FAULTS.ms, at + FAULTS.ms).length > 0; }

  async webSocketClose(ws: WebSocket): Promise<void> { await this.gone(ws); }
  async webSocketError(ws: WebSocket): Promise<void> { await this.gone(ws); }
  private async gone(ws: WebSocket) {
    await this.wake();
    const at = ws.deserializeAttachment() as Attachment | null;
    if (at && this.engine) await this.apply(this.engine.detach(at.conn, Date.now()));
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    if (!this.engine) {
      const until = this.trace()?.until ?? 0;
      if (until <= now) await this.ctx.storage.deleteAll(); else await this.setAlarm(until);
      return;
    }
    await this.wake();
    // 行動網路斷掉時常常收不到關閉通知：太久沒有 ping 的連線自己收掉
    for (const [ws, at] of this.sockets()) {
      const heard = this.heardAt(ws, at);
      if (now - heard > SILENT_MS[this.engine.isHidden(at.member) ? "hidden" : "visible"]) { ws.close(1001); await this.apply(this.engine.detach(at.conn, now, heard)); }
    }
    await this.apply(this.engine.tick(now));
  }
  /** 最後一次聽到這條連線；還沒 ping 過的從連上那一刻算。 */
  protected heardAt(ws: WebSocket, at: Attachment): number { return this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? at.at; }

  protected setAlarm(at: number): Promise<void> { return this.ctx.storage.setAlarm(at); }
  protected alarmTime(): Promise<number | null> { return this.ctx.storage.getAlarm(); }

  private stub(code: string) { return this.env.ROOMS.get(this.env.ROOMS.idFromName(code)); }
  /** 記憶體裡的可能跟存下來的不一樣了：丟掉重建，頁面會自己接回來。 */
  private restart(cause: unknown): never { this.ctx.abort("room state could not be saved"); throw cause; }
  /**
   * 開下一間：先開好才記下來。期間擋住這一間的其他事件，送出的順序才不會亂。
   * 開不成就整件事不算，按的人看到網路錯誤可以再按；多開的空房間會自己過期。
   */
  private async spawn({ code, version, person, options, barred, text }: NonNullable<RoomOutput["spawn"]>): Promise<void> {
    const made = await this.ctx.blockConcurrencyWhile(() => this.stub(code).enter(code, version, person, { create: options, barred, from: this.ctx.id.toString(), text }).catch(() => null));
    if (!made?.ok) throw new Unsaved(null, true);
  }

  /** 上一間的房主移出了這個人。這一間已經沒了就不用做。 */
  async bar(accountKey: string, by: string): Promise<void> {
    await this.wake();
    if (this.engine) await this.apply(this.engine.bar(accountKey, by, Date.now()));
  }

  /** 平台自己的動作（進房、斷線、鬧鐘）：沒存成就重啟整間。 */
  private async apply(out: RoomOutput, also?: () => void): Promise<void> {
    try { await this.commit(out, also); } catch (e) { if (e instanceof Unsaved) this.restart(e.reason ?? e); throw e; }
  }

  /** 先落盤、再送出、最後收線。寫入是同一個交易，做到一半不會留下半套；沒存成就丟 Unsaved，什麼都還沒送。 */
  private async commit(out: RoomOutput, also?: () => void): Promise<void> {
    if (out.spawn) await this.spawn(out.spawn);
    const { bar } = out;
    // 跟開下一間一樣：下一間沒移出成就整件事不算，按的人看到網路錯誤可以再按，不會以為移出了
    if (bar && !(await this.ctx.blockConcurrencyWhile(() => this.stub(bar.code).bar(bar.accountKey, bar.by).then(() => true, () => false)))) throw new Unsaved(null, true);
    const destroyed = out.writes.find((w) => w.t === "destroy");
    if (!destroyed && (out.writes.length || also)) try { this.ctx.storage.transactionSync(() => { for (const w of out.writes) this.write(w); also?.(); }); } catch (e) { throw new Unsaved(e); }
    if (out.leadPaused) this.mark("lead", "paused");
    if (out.textBlocked) this.mark("text", out.textBlocked);
    const byConn = new Map(this.sockets().map(([ws, a]) => [a.conn, ws]));
    for (const { conn, frame } of out.sends) try { byConn.get(conn)?.send(JSON.stringify(frame)); } catch { /* 已經斷了，等關閉通知 */ }
    for (const { conn, reason } of out.closes) {
      const ws = byConn.get(conn);
      // 先拿掉附帶的資料：對方遲遲不回應關閉時，醒來重建也不會把它當成有效的連線
      ws?.serializeAttachment(null);
      ws?.close(ROOM_CLOSE[reason], reason);
    }
    if (destroyed) {
      this.engine = null;
      const { trace } = destroyed;
      // 沒有要留的就一次全刪，鬧鐘也一起；刪的時候執行環境不會放別的事件進來
      if (!trace.next && !this.exec("SELECT 1 FROM log WHERE json_extract(json, '$.text') IS NOT NULL LIMIT 1").length) { await this.ctx.storage.deleteAll(); return; }
      // 只留說過的文字（檢舉要用）與下一間的入口；卡片資料、憑證與其他的都刪掉
      try { this.ctx.storage.transactionSync(() => {
        this.exec("DELETE FROM log WHERE json_extract(json, '$.text') IS NULL");
        this.exec("UPDATE log SET json = json_remove(json, '$.data') WHERE json_extract(json, '$.data') IS NOT NULL");
        for (const table of ["meta", "members", "entries", "tickets", "faults"]) this.exec(`DROP TABLE ${table}`);
        this.exec("CREATE TABLE trace (json TEXT NOT NULL)");
        this.exec("INSERT INTO trace (json) VALUES (?)", JSON.stringify(trace));
      }); } catch (e) { this.restart(e); }
      await this.setAlarm(trace.until);
      return;
    }
    if (out.alarmAt === null) return;
    const now = Date.now();
    const next = this.engine?.connections().length ? Math.min(out.alarmAt, now + (now - this.activeAt < SWEEP_MS.idle ? SWEEP_MS.active : SWEEP_MS.idle)) : out.alarmAt;
    const current = await this.alarmTime();
    // 只往前調：設鬧鐘算一次寫入，每則訊息都設會白花錢；早醒一次只是多看一眼
    if (current === null || current > next || current < now) await this.setAlarm(next);
  }

  private write(w: RoomWrite) {
    if (w.t === "meta") this.exec("INSERT INTO meta (id, json) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json", JSON.stringify(w.meta));
    else if (w.t === "member") {
      // 人不在房裡了，他的憑證就沒用了
      if (w.member.state !== "in") this.exec("DELETE FROM tickets WHERE member = ?", w.member.id);
      this.exec("INSERT INTO members (id, json) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json", w.member.id, JSON.stringify(w.member));
    }
    else if (w.t === "entry") this.exec("INSERT INTO entries (key, json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json", w.entry.key, JSON.stringify(w.entry));
    else if (w.t === "entry.remove") this.exec("DELETE FROM entries WHERE key = ?", w.key);
    else if (w.t === "message") this.exec("INSERT INTO log (seq, json) VALUES (?, ?)", w.message.seq, JSON.stringify(w.message));
    else if (w.t === "message.remove") this.exec("DELETE FROM log WHERE seq = ?", w.seq);
  }
}
