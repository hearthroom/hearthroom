/**
 * 一間房間。規則全在 room-engine.ts（跟本機假房間同一份）；這裡只做落盤、連線與鬧鐘。
 *
 * 會休眠：沒有人說話時物件離開記憶體、連線還在，也不計時長。所以記憶體裡的東西隨時會不見，
 * 醒來時從資料表與連線附帶的小資料重建。唯一不落盤的是限流配額，休眠過就等於重新算，影響很小。
 */
import { DurableObject } from "cloudflare:workers";
import { ROOM_FRAME_MAX, roomCreateArgs, roomError, type ClientFrame, type ServerFrame } from "../../stage/src/common/room";
import { ROOM_SESSION_MAX_MS, RoomEngine, roomAccountOf, roomEvidence, type RoomEvidenceResult, type RoomEntry, type StoredMessage, type RoomOutput, type RoomPerson, type RoomPreview, type RoomMembership, type RoomSnapshot, type RoomTrace, type RoomWrite } from "../../stage/src/common/room-engine";
import type { RoomTextRulesSnapshot } from "../../stage/src/common/room-text";
import { ROOM_CLOSE, ROOM_PROTOCOL, type ResumeFrame } from "../../stage/src/common/room-socket";
import type { RoomAiOrder } from "../../stage/src/common/room-ai-rules";
import { callAnswer, callBody, fundingOf, isNotOpened, isStale, noticeOf, payOf, wireRoster, type BillingReply, type RoomPay, type WireRoster } from "./billing";
import { signBody, SIGNATURE } from "../../shared/harbor-signature";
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
  /** 主站的內部入口：收告警用的計數，也從這裡問房間共同 AI 的開關。沒綁就不送計數，開關當作關。 */
  SITE_TELEMETRY?: SiteTelemetryBinding;
  /** 計費伺服器的 …/open/v1/hosting/rooms；與下一個都設了才會送。沒設就沒有房間共同 AI。 */
  BILLING_URL?: string;
  /** 簽我們送出去的。 */
  BILLING_SECRET?: string;
  /** 驗對方送來的；逗號隔開，換密鑰時新舊並存。沒設就不收。 */
  BILLING_INBOUND_SECRETS?: string;
}
/** accountNumId：付費用的帳號編號，只在伺服器之間用；引擎不經手，不會出現在給頁面的任何東西裡。 */
export type Entrant = RoomPerson & { accountNumId?: number };
/** text：網站目前的文字規則。keepDays 只能由主站依開關注入，絕不單憑卡片選項啟用。 */
export type EnterRequest = { text?: RoomTextRulesSnapshot | null } & ({ /** 卡片給的原樣，這裡自己驗。 */ create: unknown; /** 主站核准的保留天數（1..90）；未設或 0 為一般房。 */ keepDays?: number; /** 先前幾間移出過的帳號鍵；從上一間開過來的才有。 */ barred?: string[]; /** 從哪一間開過來的（房間編號）。 */ from?: string } | { join: { spectator: boolean; /** 重連時帶上次拿到的 page。 */ resume?: number } });
/** ended：僅當房間真的已結束／不存在時為 true，供主站安全標記結束與釋放快照（被移出或上鎖回 ROOM_UNAVAILABLE 時不設）。 */
export type EnterResult =
  | { ok: true; ticket: string; page: number; keepDays?: number; activeAccountKeys?: string[]; removedAccountKeys?: string[] }
  | { ok: false; code: string; data?: Record<string, unknown>; ended?: true };
/** code 是 null：可以開，但要主站帶新的邀請碼與版本再叫一次。 */
export type NextResult = { ok: true; code: string | null } | { ok: false; code: string; data?: Record<string, unknown> };
/** renewed：頁面說過收到新的續連憑證了。since：在那之前就先要的整間內容，從哪一則接著補；沒要過就沒有。 */
type Attachment = { conn: string; member: string; ready: boolean; at: number; renewed: boolean; since?: number };

/** 計費伺服器多久沒回就當沒送到。 */
const BILLING_MS = 15_000;
/** 名單沒送成，隔多久再送；一直失敗就越隔越久。第一個數字也是「送到一半房間重啟」時多久後補送。 */
const ROSTER_RETRY_MS = [30_000, 60_000, 120_000, 300_000];

/** 入場券多久內要用掉。 */
const TICKET_MS = 30_000;
/** 頁面每 5 秒 ping 一次（不會叫醒物件）；這麼久沒有 ping 就當作連線已死。背景分頁的計時器最慢一分鐘一次。 */
const SILENT_MS = { visible: 12_000, hidden: 90_000 };
/** 多久查一次死掉的連線。沒人動作時查得少：每查一次都會把休眠中的房間叫醒。 */
const SWEEP_MS = { active: 10_000, idle: 30_000 };
/** 開了共同 AI 的房間最慢多久問一次站方的開關：主站那邊最多記 5 秒，加起來要在 30 秒內。 */
const GATE_SWEEP_MS = 20_000;
/** 主站多久沒回就不等了；剛確認過開著的等得短一點，玩家才不會覺得卡住。 */
const GATE_MS = { sure: 1_500, unsure: 3_000 };
/** 主站沒回時，多久以內確認過的「開」還算數。從問的那一刻算，加上主站最多記的 5 秒，不能超過 30 秒。 */
const GATE_TRUST_MS = 24_000;
/** 不等之後，晚到的答案最多再聽多久。 */
const GATE_LATE_MS = 10_000;
/** 有一次沒問到，多久後再問。 */
const GATE_RETRY_MS = 5_000;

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
/**
 * 支付狀態變了。只給平台頁面：卡片的橋接不認得這一種，到不了卡片手上。
 * roomId 是付款畫面向計費伺服器說「哪一間」用的，推不出邀請碼，也不能拿來進房；revision 變了就重讀。
 */
export interface PayFrame { t: "pay"; roomId: string; revision: number }
const RESERVED = /[\u0000-\u001f]/g;
const tidy = ({ accountKey, name, avatarUrl, mutes, mutesRev }: RoomPerson): RoomPerson => ({ accountKey, name: name.replace(RESERVED, "").slice(0, 40), avatarUrl, mutes: mutes?.slice(0, MUTES_MAX), mutesRev });

export class Room extends DurableObject<Env> {
  private engine: RoomEngine | null = null;
  /** 剛從資料表重建、還沒跟實際的連線對過帳。 */
  private stale = false;
  /** 上一次有人送東西的時間。休眠過就忘了，剛好等於「沒人動作」。 */
  private activeAt = 0;
  /**
   * 站方開關的最後一次明確答案，asked 是問出去的時間：比它早問、比它晚到的不算。
   * openAt 是那一次「開」的 asked，關了就是 0；房間會睡著，所以也存一份。
   */
  private site: { asked: number; openAt: number; saved: number; told: "open" | "closed" | "unreachable" | null; unsure: boolean } | null = null;
  private sweeping = false;
  /** 成員代號 → 付費用的帳號編號。 */
  private accounts = new Map<string, number>();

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
    this.aiTables();
    this.exec("CREATE TABLE IF NOT EXISTS faults (member TEXT PRIMARY KEY, count INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID");
  }

  /** calls：AI 的呼叫紀錄；accounts：帳號編號；roster：還沒送成的那一份名單，只留最新的；pay：誰在支付，主站來開局才有。 */
  private aiTables() {
    this.exec("CREATE TABLE IF NOT EXISTS pay (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)");
    this.exec("CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, json TEXT NOT NULL) WITHOUT ROWID");
    this.exec("CREATE TABLE IF NOT EXISTS accounts (member TEXT PRIMARY KEY, num INTEGER NOT NULL) WITHOUT ROWID");
    this.exec("CREATE TABLE IF NOT EXISTS roster (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, tries INTEGER NOT NULL, due INTEGER NOT NULL)");
  }

  /** 從存下來的內容重建。沒有資料表＝從沒開過，或已經結束刪除；不為了讀而建表，亂猜邀請碼不會留下東西。 */
  private load() {
    if (!this.has("meta")) return;
    const meta = this.exec<{ json: string }>("SELECT json FROM meta")[0];
    if (!meta) return;
    // 有房間共同 AI 之前就開著的房間
    if (!this.has("pay")) this.aiTables();
    this.accounts = new Map(this.exec<{ member: string; num: number }>("SELECT member, num FROM accounts").map((r) => [r.member, r.num]));
    const rows = <T>(query: string) => this.exec<{ json: string }>(query).map((r) => JSON.parse(r.json) as T);
    const snapshot = { meta: JSON.parse(meta.json), members: rows("SELECT json FROM members"), entries: rows("SELECT json FROM entries"), log: rows("SELECT json FROM log ORDER BY seq"), calls: rows("SELECT json FROM calls") } as RoomSnapshot;
    this.engine = new RoomEngine(snapshot, id, newRoomCode);
    this.engine.restore(this.sockets().map(([, a]) => ({ id: a.conn, member: a.member, ready: a.ready })));
    this.stale = true;
  }

  private has(table: string): boolean { return this.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table).length > 0; }

  /** 上一間要把人帶過來之前先問：還在嗎、他進得來嗎。 */
  async entry(accountKey: string, spectator: boolean): Promise<RoomEntry> { return this.engine?.entry(accountKey, spectator) ?? "gone"; }
  /** 這一間已經結束，但開好的下一間還在、他又是原本的成員，就告訴他入口。別間還是這一間結束的，對其他人都一樣。問不到就不帶入口。 */
  private async unavailable(accountKey: string) {
    const trace = this.trace();
    const found = trace?.next && Date.now() < trace.until && trace.people.some((p) => !p.removed && p.accountKey === accountKey) && (await this.stub(trace.next).entry(accountKey, false).catch(() => "gone" as const)) !== "gone";
    return roomError("ROOM_UNAVAILABLE", undefined, found ? { next: trace.next } : undefined);
  }
  private trace(): RoomTrace | null {
    if (!this.has("trace")) return null;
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
  async enter(code: string, version: string, person: Entrant, request: EnterRequest): Promise<EnterResult> {
    const result = await this.admit(code, version, person, request);
    this.mark("enter", result.ok ? "create" in request ? "created" : request.join.resume !== undefined ? "returned" : "joined" : result.code);
    return result;
  }
  private async admit(code: string, version: string, person: Entrant, request: EnterRequest): Promise<EnterResult> {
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
        const keepDays = typeof request.keepDays === "number" && Number.isSafeInteger(request.keepDays) && request.keepDays >= 1 && request.keepDays <= 90 ? request.keepDays : 0;
        this.tables();
        const made = RoomEngine.create(code, version, who, options, id, newRoomCode, now, request.barred, request.from, request.text, keepDays);
        this.engine = made.engine; memberId = made.memberId; out = made.out;
      } else {
        if (this.engine && request.text) await this.apply(this.engine.textRules(request.text, now));
        if (!this.engine) {
          const gone = await this.unavailable(who.accountKey);
          const err = gone as unknown as { code: string; data?: Record<string, unknown> };
          return { ok: false, code: err.code, ...(err.data ? { data: err.data } : {}), ended: true };
        }
        const known = this.engine.memberOf(who.accountKey);
        if (known && this.blocked(known)) throw roomError("RATE_LIMITED");
        let admitted: ReturnType<RoomEngine["admit"]>;
        try { admitted = this.engine.admit(who, request.join.spectator, version, now, request.join.resume); }
        catch (e) { if (typeof (e as { code?: unknown }).code !== "string") this.rebuild(); throw e; }
        memberId = admitted.memberId; page = admitted.page; out = admitted.out;
      }
      const { accountNumId: num } = person;
      const paying = Number.isSafeInteger(num) && this.accounts.get(memberId) !== num;
      if (paying) this.accounts.set(memberId, num!);
      await this.apply(out, () => {
        if (paying) this.exec("INSERT INTO accounts (member, num) VALUES (?, ?) ON CONFLICT (member) DO UPDATE SET num = excluded.num", memberId, num!);
        this.exec("DELETE FROM tickets WHERE expires < ?1 OR (member = ?2 AND conn IS NOT NULL AND page < ?3)", now, memberId, page);
        this.exec("INSERT INTO tickets (ticket, member, page, expires) VALUES (?, ?, ?, ?)", ticket, memberId, page, now + TICKET_MS);
      });
      const keys = this.engine.participantKeys();
      return {
        ok: true, ticket, page,
        ...(this.engine.keepDays > 0 ? { keepDays: this.engine.keepDays } : {}),
        activeAccountKeys: keys.active,
        removedAccountKeys: keys.removed,
      };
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
  async next(person: RoomPerson, options: unknown, opening: { code: string; version: string; keepDays?: number } | null): Promise<NextResult> {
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
  private async onward(person: RoomPerson, options: unknown, opening: { code: string; version: string; keepDays?: number } | null): Promise<string | null> {
    if (!this.engine) throw await this.unavailable(person.accountKey);
    const asked = this.engine.nextToCheck(person.accountKey, Date.now());
    // 期間擋住其他事件，跟開下一間一樣；問不到就當作進得去，讓進房那一步去判斷
    if (asked) this.engine.nextChecked(asked, await this.ctx.blockConcurrencyWhile(() => this.stub(asked.code).entry(asked.accountKey, asked.spectator).catch(() => "open" as const)));
    const now = Date.now();
    const made = this.engine.next(person, opening, options ?? undefined, now, this.open);
    this.activeAt = now;
    await this.commit(made.out, undefined, opening?.keepDays ?? 0);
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

  /** 進房前的平台頁面用。進不去的一律 null；站方關掉房間 AI 時不顯示支付者。 */
  async preview(accountKey: string): Promise<RoomPreview & { funding: { mode: string; payers: Array<{ name: string; avatarUrl: string }> } | null } | null> {
    const seen = this.engine?.preview(accountKey);
    if (!seen) return null;
    if (this.engine!.aiShut) return { ...seen, funding: null };
    const { mode, payers } = this.pay() ?? { mode: null, payers: [] };
    const faces = payers.flatMap((id) => this.engine!.face(id) ?? []);
    return { ...seen, funding: mode && faces.length ? { mode, payers: faces } : null };
  }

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

  // ── 房間共同 AI：跟計費伺服器往來 ──

  private pay(): RoomPay | null { const row = this.exec<{ json: string }>("SELECT json FROM pay")[0]; return row ? JSON.parse(row.json) as RoomPay : null; }
  /** 記下新的支付狀態並告訴每一頁；舊的不管。 */
  private paid(next: RoomPay | undefined) {
    const known = this.engine && next ? this.pay() : null;
    if (!next || !this.engine || (known && next.revision <= known.revision)) return;
    this.exec("INSERT INTO pay (id, json) VALUES (1, ?1) ON CONFLICT (id) DO UPDATE SET json = ?1", JSON.stringify(next));
    for (const [ws, at] of this.sockets()) if (at.ready) this.tellPay(ws);
  }
  private tellPay(ws: WebSocket) {
    const pay = this.pay();
    if (pay) try { ws.send(JSON.stringify({ t: "pay", roomId: this.ctx.id.toString(), revision: pay.revision } satisfies PayFrame)); } catch { /* 已經斷了 */ }
  }
  private get billed() { return !!(this.env.BILLING_URL && this.env.BILLING_SECRET); }
  /** 這間房原開房者的站內帳號鍵（分組開關一律看這一位）；房間不存在或原開房者紀錄已清除是 null。 */
  async aiHostKey(): Promise<string | null> {
    await this.wake();
    return this.engine?.creatorAccountKey ?? null;
  }
  /** 主站開局要附的：名單，與房主的帳號編號（保留房另附 keepDays）。這間房不在、不知道房主是誰、或這裡沒接計費伺服器是 null。 */
  async aiRoster(): Promise<{ host: number; roster: WireRoster; keepDays?: number } | null> {
    await this.wake();
    const host = this.accounts.get(this.engine?.host ?? "");
    if (!this.engine || !this.billed || host === undefined) return null;
    const { roster, out } = this.engine.aiRoster(Date.now());
    await this.apply(out);
    // 開局前就先告訴頁面：萬一沒開成，付款畫面才有辦法請主站補開
    this.paid({ revision: 0, mode: null, payers: [] });
    return {
      host,
      roster: wireRoster(this.ctx.id.toString(), roster, this.accounts),
      ...(this.engine.keepDays > 0 ? { keepDays: this.engine.keepDays } : {}),
    };
  }
  /** 主站開局成功後，把計費伺服器的回應原樣交過來。 */
  async aiOpened(reply: Record<string, unknown>): Promise<boolean> { return this.funded(reply); }
  private async funded(body: Record<string, unknown>): Promise<boolean> {
    const funding = fundingOf(body);
    await this.wake();
    if (!funding || !this.engine) return false;
    await this.apply(this.engine.aiFunding(funding, Date.now()));
    this.paid(payOf(body));
    return true;
  }
  /** 計費伺服器送來的，簽章已經在門口驗過。存好才回；欄位不對是 null。 */
  async billing(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const notice = noticeOf(body);
    if (!notice) return null;
    // 以後新增的種類，還沒跟上之前先收下
    if (notice === "unknown") return {};
    await this.wake();
    const { engine } = this;
    if (!engine) return notice.action === "hold" ? { held: false } : notice.action === "result" || notice.action === "progress" ? { ended: true } : {};
    const now = Date.now();
    switch (notice.action) {
      case "funding": await this.apply(engine.aiFunding(notice.funding, now)); this.paid(payOf(body)); return {};
      case "hold": { const { held, out } = engine.aiHold(notice.callId, now); await this.apply(out); return { held }; }
      case "progress": { const { running, out } = engine.aiProgress(notice.callId, notice.text, now, notice.attemptId, notice.to); await this.apply(out); return running ? {} : { ended: true }; }
      case "release": await this.apply(engine.aiRelease(notice.callId, now)); return {};
      case "result": {
        const { stored, out } = engine.aiResult(notice.report, now);
        await this.apply(out);
        this.mark("ai", stored ? `result_${["complete", "interrupted", "stopped"].includes(notice.report.status) ? notice.report.status : "failed"}` : "result_mismatch");
        return { stored };
      }
    }
  }

  /** 引擎要送的：名單只留最後一份，其他照順序。 */
  private outgoing(out: RoomOutput) {
    const orders: Array<Exclude<RoomAiOrder, { act: "members" }>> = [];
    let roster: WireRoster | null = null;
    if (this.billed) for (const order of out.ai ?? []) if (order.act === "members") roster = wireRoster(this.ctx.id.toString(), order.roster, this.accounts); else orders.push(order);
    return { orders, roster };
  }
  /** 不等結果，房間照常處理其他事；自己接住所有錯誤。 */
  protected background(work: Promise<void>): void {
    this.ctx.waitUntil(work.catch((e: unknown) => { this.mark("roster", "error"); console.error(JSON.stringify({ event: "room_billing_failed", error: e instanceof Error ? e.name : typeof e })); }));
  }
  protected post(url: string, init: RequestInit): Promise<Response> { return fetch(url, init); }
  private async ask(path: "members" | "call" | "stop", body: object): Promise<BillingReply> {
    const raw = JSON.stringify({ action: path, ...body });
    try {
      const response = await this.post(`${this.env.BILLING_URL!.replace(/\/$/, "")}/${path}`, { method: "POST", headers: { "Content-Type": "application/json", [SIGNATURE]: await signBody(this.env.BILLING_SECRET!, raw, Date.now()) }, body: raw, signal: AbortSignal.timeout(BILLING_MS) });
      const answer: unknown = await response.json().catch(() => null);
      return { status: response.status, body: answer && typeof answer === "object" ? answer as Record<string, unknown> : {} };
    } catch { return { status: 0, body: {} }; }
  }
  /** 附名單的請求：名單太舊就換新的版次再送一次。房間結束了、或已經換了主控者是 null：舊主控者的不能用新的任期送出去。 */
  private async withRoster(path: "call" | "stop", order: Exclude<RoomAiOrder, { act: "members" }>, body: (roster: WireRoster) => object): Promise<BillingReply | null> {
    let { roster } = order;
    for (let again = false; ; again = true) {
      if (this.engine?.leaderTerm !== order.roster.leaderTerm) return null;
      const reply = await this.ask(path, body(wireRoster(this.ctx.id.toString(), roster, this.accounts)));
      if (again || !isStale(reply)) return reply;
      this.mark("roster", "stale");
      await this.wake();
      if (!this.engine) return null;
      const fresh = this.engine.aiRoster(Date.now());
      await this.apply(fresh.out);
      ({ roster } = fresh);
    }
  }
  protected askGate(people: string[]): Promise<unknown> { const site = this.env.SITE_TELEMETRY; return site?.roomAiOpen ? Promise.resolve(site.roomAiOpen(people)) : Promise.reject(new Error("no site")); }
  /** 問一次主站。答案不管多晚到都算數，除非已經有更晚問的答案；沒有明確說開或關是 null。分組開關一律只查原開房者一人。 */
  private async askSite(): Promise<boolean | null> {
    if (!this.engine) return null;
    const asked = Date.now();
    const hostKey = this.engine.creatorAccountKey;
    let answer: unknown = null;
    if (!hostKey) {
      // 原開房者紀錄已不存在（例如帳號刪除）：直接當作沒開，不送空名單去問主站
      answer = false;
    } else {
      try { answer = await this.askGate([hostKey]); } catch { /* 問不到 */ }
    }
    if (typeof answer !== "boolean") return null;
    const site = this.site!;
    if (asked < site.asked) return site.openAt > 0;
    site.asked = asked;
    site.openAt = answer ? asked : 0;
    site.unsure = false;
    // 不用每次都寫：少記幾秒只會早一點停，不會晚停。說關一定要記
    if (answer ? asked - site.saved >= GATE_RETRY_MS : site.saved > 0) { site.saved = site.openAt; await this.ctx.storage.put("aiOpenAt", site.openAt); }
    await this.siteSays(answer ? "open" : "closed");
    return answer;
  }
  private trusted(): boolean { const at = this.site?.openAt ?? 0; return at > 0 && Date.now() - at <= GATE_TRUST_MS; }
  private async siteSays(told: "open" | "closed" | "unreachable"): Promise<void> {
    await this.wake();
    // 等的時候可能又有更新的答案，照更新的
    if (!this.engine || (told === "unreachable" ? this.trusted() : (told === "open") !== (this.site!.openAt > 0))) return;
    const { changed, out } = this.engine.aiGate(told === "open", Date.now());
    const before = this.site!.told;
    this.site!.told = told;
    await this.apply(out);
    if (changed || (before !== null && before !== told)) this.mark("ai", `gate_${told}`);
  }
  /**
   * 站方有沒有開著房間共同 AI。每次都問，明確說關就立刻停；關著時頁面看到的狀態是 off，打開後自己回來。
   * 主站偶爾會慢，不能因此讓整間房停下來：剛確認過開著就先照開，不然再問一次，還是問不到才當作關。
   */
  private async gate(calling: boolean): Promise<boolean> {
    if (!this.site) {
      const openAt = await this.ctx.storage.get<number>("aiOpenAt") ?? 0;
      this.site ??= { asked: openAt, openAt, saved: openAt, told: null, unsure: false };
    }
    const { site } = this;
    for (let again = false; ; again = true) {
      const asking = this.askSite();
      this.ctx.waitUntil(Promise.race([asking, new Promise((done) => { setTimeout(done, GATE_LATE_MS); })]).catch(() => {}));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const answer = await Promise.race([asking, new Promise<null>((done) => { timer = setTimeout(done, this.trusted() ? GATE_MS.sure : GATE_MS.unsure, null); })]).finally(() => { clearTimeout(timer); });
      if (answer !== null) return answer;
      site.unsure = true;
      if (this.trusted()) {
        if (calling) this.mark("ai", "gate_slow");
        await this.siteSays("open");
        return this.trusted();
      }
      if (again) break;
    }
    await this.siteSays("unreachable");
    return false;
  }
  private async callAi(order: Extract<RoomAiOrder, { act: "call" }>): Promise<void> {
    if (!(await this.gate(true))) { if (this.engine) await this.apply(this.engine.aiAnswered(order, { ok: false, reason: "off" }, Date.now())); return; }
    const reply = await this.withRoster("call", order, (roster) => callBody(order, roster, this.accounts));
    if (!reply) { if (this.engine) await this.apply(this.engine.aiAnswered(order, { ok: false, reason: "unreachable" }, Date.now())); return; }
    await this.wake();
    if (!this.engine) return;
    const now = Date.now();
    const answer = callAnswer(reply, now);
    this.mark("ai", answer.ok ? answer.reused ? "reused" : "started" : answer.reason);
    await this.apply(this.engine.aiAnswered(order, answer, now));
    this.paid(payOf(reply.body));
  }
  private async stopAi(order: Extract<RoomAiOrder, { act: "stop" }>): Promise<void> {
    const send = () => this.withRoster("stop", order, (roster) => ({ ...roster, callId: order.callId }));
    let reply = await send();
    // 停止以 callId 去重，連不上或計費暫時出錯時補送一次
    if (reply && (reply.status === 0 || reply.status >= 500)) {
      await this.wake();
      reply = await send();
    }
    if (!reply) return;
    this.mark("ai", reply.status === 200 ? "stop" : "stop_failed");
    if (reply.status === 200) await this.funded(reply.body);
  }

  private pendingRoster() { return this.has("roster") ? this.exec<{ json: string; tries: number; due: number }>("SELECT json, tries, due FROM roster")[0] ?? null : null; }
  /** 送目前這一份名單。沒送成就留著，由鬧鐘再送；等的時候有更新的一份，舊的就不管了。 */
  private async report(): Promise<void> {
    const row = this.pendingRoster();
    if (!row) return;
    const reply = await this.ask("members", JSON.parse(row.json) as WireRoster);
    await this.wake();
    if (this.pendingRoster()?.json !== row.json) return;
    const stale = isStale(reply);
    // 送到了、沒開 AI、或格式不對：都不用再送
    if (reply.status === 200 || isNotOpened(reply) || reply.status === 400) {
      this.exec(this.engine ? "DELETE FROM roster" : "DROP TABLE roster");
      // 房間結束後只為了這一份才留著的，送到就全刪
      const trace = this.engine ? null : this.trace();
      if (trace && !trace.next && !this.exec("SELECT 1 FROM log LIMIT 1").length) await this.ctx.storage.deleteAll();
      this.mark("roster", reply.status === 200 ? "ok" : reply.status === 400 ? "invalid" : "not_opened");
      if (reply.status === 200 && this.engine) await this.funded(reply.body);
      return;
    }
    this.mark("roster", stale ? "stale" : "failed");
    let { json } = row;
    if (stale) {
      const fresh = this.engine?.aiRoster(Date.now());
      if (fresh) await this.apply(fresh.out);
      if (!this.has("roster")) return;
      const old = JSON.parse(json) as WireRoster;
      json = JSON.stringify(fresh ? wireRoster(old.roomId, fresh.roster, this.accounts) : { ...old, revision: old.revision + 1 });
    }
    const due = Date.now() + ROSTER_RETRY_MS[Math.min(row.tries, ROSTER_RETRY_MS.length - 1)];
    this.exec("UPDATE roster SET json = ?, tries = tries + 1, due = ?", json, due);
    const current = await this.alarmTime();
    if (current === null || current > due) await this.setAlarm(due);
  }

  /** 該成員的單次進房最長有效截止時間：取房間 endsAtOf(now) 與「上次經主站 /enter 起 24 小時」的較早者。 */
  private sessionDeadline(memberId: string, now = Date.now()): number {
    const enteredAt = this.engine!.enteredAtOf(memberId) ?? now;
    return Math.min(this.engine!.endsAtOf(now), enteredAt + ROOM_SESSION_MAX_MS);
  }

  async fetch(request: Request): Promise<Response> {
    const ticket = ticketOf(request);
    if (!ticket || !this.engine) return new Response(null, { status: 404 });
    const peek = this.exec<{ member: string }>("SELECT member FROM tickets WHERE ticket = ?", ticket)[0];
    if (!peek) return new Response(null, { status: 404 });
    // 要等的先做完：從查到憑證到存檔之間，不能讓別的事件插進來；續連票到期日鎖定在 enteredAt + 24h
    const resumeDeadline = this.sessionDeadline(peek.member);
    const fresh = await signTicket(this.env.ROOM_TICKET_SECRET, /[^/]*$/.exec(new URL(request.url).pathname)![0], resumeDeadline);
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
    const ticketExpires = this.sessionDeadline(row.member, now);
    // 剛用的這一張先留著，等頁面說收到新的才作廢：連上了卻在收到新的之前又斷，才不會兩張都沒有。
    // 但最多再半分鐘，而且說收到之前什麼都不給、也不處理（見 webSocketMessage）：故意不說的人，一張也換不到更多
    await this.apply(out, kept ? () => {
      this.exec("DELETE FROM tickets WHERE member = ? AND conn IS NOT NULL AND ticket <> ?", row.member, ticket);
      this.exec("UPDATE tickets SET expires = MIN(expires, ?) WHERE ticket = ?", now + TICKET_MS, ticket);
      this.exec("INSERT INTO tickets (ticket, member, page, expires, conn) VALUES (?, ?, ?, ?, ?)", fresh, row.member, row.page, ticketExpires, conn);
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
    const here = !!this.engine && !out.closes.some((c) => c.conn === at.conn);
    if (here && frame?.t === "hello") this.tellPay(ws);
    return here;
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
      const roster = this.pendingRoster();
      if (until <= now) { if (roster) this.mark("roster", "abandoned"); await this.ctx.storage.deleteAll(); return; }
      if (roster && roster.due <= now) this.background(this.report());
      await this.setAlarm(roster && roster.due > now ? Math.min(until, roster.due) : until);
      return;
    }
    await this.wake();
    // 行動網路斷掉時常常收不到關閉通知：太久沒有 ping 的連線自己收掉；連滿 24 小時（自上次經主站 /enter 起算）也主動收線請頁面重走 /enter
    for (const [ws, at] of this.sockets()) {
      const enteredAt = this.engine.enteredAtOf(at.member);
      if (enteredAt !== null && now >= enteredAt + ROOM_SESSION_MAX_MS) {
        this.exec("DELETE FROM tickets WHERE member = ? AND conn IS NOT NULL", at.member);
        ws.close(1001);
        await this.apply(this.engine.detach(at.conn, now));
        continue;
      }
      const heard = this.heardAt(ws, at);
      if (now - heard > SILENT_MS[this.engine.isHidden(at.member) ? "hidden" : "visible"]) { ws.close(1001); await this.apply(this.engine.detach(at.conn, now, heard)); }
    }
    await this.apply(this.engine.tick(now));
    if (this.engine?.hasAi && this.engine.connections().length && !this.sweeping) this.background(this.sweepGate());
    const roster = this.pendingRoster();
    if (roster && roster.due <= now) this.background(this.report());
  }
  private async sweepGate(): Promise<void> {
    this.sweeping = true;
    try { await this.gate(false); } finally { this.sweeping = false; }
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
  private async spawn({ code, version, person, options, barred, text }: NonNullable<RoomOutput["spawn"]>, keepDays = 0): Promise<void> {
    const accountNumId = this.accounts.get(this.engine?.memberOf(person.accountKey) ?? "");
    const made = await this.ctx.blockConcurrencyWhile(() => this.stub(code).enter(code, version, { ...person, ...(accountNumId === undefined ? {} : { accountNumId }) }, { create: options, ...(keepDays > 0 ? { keepDays } : {}), barred, from: this.ctx.id.toString(), text }).catch(() => null));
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
  private async commit(out: RoomOutput, also?: () => void, spawnKeepDays = 0): Promise<void> {
    if (out.spawn) await this.spawn(out.spawn, spawnKeepDays);
    const { bar } = out;
    // 跟開下一間一樣：下一間沒移出成就整件事不算，按的人看到網路錯誤可以再按，不會以為移出了
    if (bar && !(await this.ctx.blockConcurrencyWhile(() => this.stub(bar.code).bar(bar.accountKey, bar.by).then(() => true, () => false)))) throw new Unsaved(null, true);
    const destroyed = out.writes.find((w) => w.t === "destroy");
    // 名單跟造成它的變動一起存：送到一半房間重啟，醒來還會補送。結束時帳號表會刪，所以先換好
    const { orders, roster } = this.outgoing(out);
    const keep = () => { if (roster) this.exec("INSERT INTO roster (id, json, tries, due) VALUES (1, ?1, 0, ?2) ON CONFLICT (id) DO UPDATE SET json = ?1, tries = 0, due = ?2", JSON.stringify(roster), Date.now() + ROSTER_RETRY_MS[0]); };
    if (!destroyed && (out.writes.length || also || roster)) try { this.ctx.storage.transactionSync(() => { for (const w of out.writes) this.write(w); also?.(); keep(); }); } catch (e) { throw new Unsaved(e); }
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
      this.accounts.clear();
      const { trace } = destroyed;
      // 沒有要留的就一次全刪，鬧鐘也一起；刪的時候執行環境不會放別的事件進來
      if (!trace.next && !roster && !this.exec("SELECT 1 FROM log WHERE json_extract(json, '$.text') IS NOT NULL LIMIT 1").length) { await this.ctx.storage.deleteAll(); return; }
      // 只留說過的文字（檢舉要用）與下一間的入口；卡片資料、憑證與其他的都刪掉
      try { this.ctx.storage.transactionSync(() => {
        this.exec("DELETE FROM log WHERE json_extract(json, '$.text') IS NULL");
        this.exec("UPDATE log SET json = json_remove(json, '$.data', '$.ai', '$.redo')");
        for (const table of ["meta", "members", "entries", "tickets", "faults", "calls", "accounts", "pay"]) this.exec(`DROP TABLE ${table}`);
        this.exec("CREATE TABLE trace (json TEXT NOT NULL)");
        this.exec("INSERT INTO trace (json) VALUES (?)", JSON.stringify(trace));
        if (roster) keep(); else this.exec("DROP TABLE roster");
      }); } catch (e) { this.restart(e); }
      await this.setAlarm(roster ? Math.min(trace.until, Date.now() + ROSTER_RETRY_MS[0]) : trace.until);
      if (roster) this.background(this.report());
      return;
    }
    for (const order of orders) this.background(order.act === "call" ? this.callAi(order) : this.stopAi(order));
    if (roster) this.background(this.report());
    const now = Date.now();
    const conns = this.engine?.connections() ?? [];
    const sessionDue = conns.length && this.engine
      ? Math.min(...conns.map((c) => (this.engine!.enteredAtOf(c.member) ?? now) + ROOM_SESSION_MAX_MS))
      : Infinity;
    const baseDue = Math.min(out.alarmAt ?? Infinity, sessionDue);
    if (!Number.isFinite(baseDue) && !conns.length && !roster) return;
    const next = Math.min(baseDue, conns.length ? now + (now - this.activeAt < SWEEP_MS.idle ? SWEEP_MS.active : this.engine!.hasAi ? GATE_SWEEP_MS : SWEEP_MS.idle) : Infinity, this.site?.unsure && this.engine?.hasAi && conns.length ? now + GATE_RETRY_MS : Infinity, roster ? now + ROSTER_RETRY_MS[0] : Infinity);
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
    else if (w.t === "ai") this.exec("INSERT INTO calls (id, json) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json", w.call.callId, JSON.stringify(w.call));
    else if (w.t === "ai.remove") this.exec("DELETE FROM calls WHERE id = ?", w.callId);
    else if (w.t === "message.remove") this.exec("DELETE FROM log WHERE seq = ?", w.seq);
  }
}
