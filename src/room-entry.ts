/**
 * 聯機房間的主站入口：驗身分、卡片、分級、地區與處分，通過才跟房間服務要入場券。
 *
 * 房間規則不在這裡（在房間服務），卡片的版本與快照也不在這裡（room-version.ts）；這支只決定「這個人現在能不能進這間房」。
 * 主站不能在執行期引用 stage 或 rooms 的程式（公開 CI 沒有），所以房間服務的形狀在這裡另寫一份介面。
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { PRIMARY_HOST, siteRootOf } from "../shared/site-hosts";
import { featureOn } from "./feature-gates";
import { requireMember, viewerAllowsNsfw, viewerCountryRegion, type Member } from "./members";
import { readBlockedSnapshot } from "./member-blocks";
import { bumpOp } from "./ops-metrics";
import { readActiveRoomMute } from "./room-moderation";
import { DEFAULT_PROVIDER } from "./providers";
import { markRoomEndedForRecentRooms, recordMemberRoomParticipation, syncSavedRoomParticipation } from "./room-reports";
import { loadRoomTextRulesSnapshotSafe, type RoomTextRulesSnapshot } from "./room-text-rules";
import { readActiveRoomCardVersion, readRoomSaveKeepDays } from "./room-version";
import { roomFace } from "./room-avatar";
import { HttpError, type Env } from "./types";

type Ctx = Context<{ Bindings: Env }>;

/** 房間服務給主站叫的（rooms/src/room.ts）。accountKey 是站內成員編號，只在伺服器之間用，不送到頁面。 */
export interface RoomPerson { accountKey: string; name: string; avatarUrl: string; mutes: string[]; /** 封鎖名單的版次：先後顛倒時，舊的不會蓋掉新的。 */ mutesRev: number; /** 付費用的帳號編號；房間服務只在伺服器之間用，不送到頁面。 */ accountNumId?: number }
type Failure = { ok: false; code: string; data?: Record<string, unknown>; ended?: true };
export interface RoomStub {
  enter(code: string, version: string, person: RoomPerson, request: { text: RoomTextRulesSnapshot | null } & ({ create: unknown; keepDays?: number } | { join: { spectator: boolean; resume?: number } })): Promise<{ ok: true; ticket: string; page: number; keepDays?: number; activeAccountKeys?: string[]; removedAccountKeys?: string[] } | Failure>;
  next(person: RoomPerson, options: unknown, opening: { code: string; version: string; keepDays?: number } | null): Promise<{ ok: true; code: string | null } | Failure>;
  preview(accountKey: string): Promise<{ version: string; host: { name: string; avatarUrl: string }; people: Array<{ name: string; avatarUrl: string }>; capacity: number; full: boolean; spectatable: boolean; /** 現在由誰支付共同 AI。 */ funding?: { mode: string; payers: Array<{ name: string; avatarUrl: string }> } | null } | null>;
  /** 檢舉用：檢舉的人自己看得到的一段文字。target 與 people 是站內成員編號。結束後一天內也拿得到。 */
  evidence(reporterKey: string, targetId: string, anchor: number | null): Promise<
    | { ok: true; evidence: { target: string; /** 檢舉的人在房裡的代號。 */ reporter: string; version: string; endedAt: number | null; people: string[]; messages: Array<{ seq: number; at: number; from: string; lead: boolean; text: string }> } }
    | { ok: false; code: "ROOM_NOT_FOUND" | "NOT_PARTICIPANT" | "TARGET_NOT_FOUND" }>;
  /** 待過這間房的人，才能把房內的成員代號換成站內成員編號。 */
  accountOf(requesterKey: string, memberId: string): Promise<string | null>;
  setMutes(accountKey: string, mutes: string[], rev: number): Promise<void>;
  /** 這張卡不能再玩了：60 秒後結束。回 false 表示這間已經不在了；下面兩個也是。 */
  withdraw(): Promise<boolean>;
  /** 帳號被停權：當下移出。 */
  expel(accountKey: string): Promise<boolean>;
  textRules(rules: RoomTextRulesSnapshot): Promise<boolean>;
  membership(accountKey: string): Promise<{ roomId: string; memberId: string; version: string; from: string | null; sleeping?: boolean; played?: boolean } | null>;
  /** 原開房者的站內帳號鍵（分組開關以房間為單位查這一位）；房間不存在或帳號已清除是 null。 */
  aiHostKey?(): Promise<string | null>;
  /** 房間共同 AI 開局要附的名單與房主（保留房附 keepDays）；沒接計費伺服器是 null。 */
  aiRoster(): Promise<{ host: number; roster: Record<string, unknown>; keepDays?: number } | null>;
  /** 開局成功後，計費伺服器的回應原樣交過去。 */
  aiOpened(reply: Record<string, unknown>): Promise<boolean>;
}
export interface RoomNamespace { idFromName(code: string): { toString(): string }; idFromString(id: string): { toString(): string }; get(id: { toString(): string }): RoomStub }

export interface RoomViewer { allowAdult: boolean; countryRegion: string | null; authorization: string }
export interface RoomExtensionView { id: string; name: string; usable?: boolean; reason?: string }
/** 頁面載的是哪一版卡片；跟現在的不同就不開房，請他重新整理。 */
export interface RoomPageVersion { conversationId?: string; version?: string; roleId?: string; workshopHash?: string; assetVersion?: number }
export interface RoomCard { id: number; name: string; coverUrl: string | null }
export type RoomCardCheck =
  | { ok: true; card: RoomCard; /** 原稿的角色編號；還沒登記的草稿沒有卡號，網頁認得的是它。 */ sourceRoleId?: string; version: string; extensions: RoomExtensionView[] }
  | { ok: false; reason: "gone" | "adult" | "region" | "closed" | "unsupported" }
  | { ok: false; reason: "extensions"; card: RoomCard; extensions: RoomExtensionView[] };
/** 房間鎖住的那一版卡片。capture 不行就丟 HttpError。 */
export interface RoomCards {
  capture(c: Ctx, input: { roomId: string; card: { ref: string } | { sameAs: string }; viewer: RoomViewer; page: RoomPageVersion; keepDays?: number }): Promise<{ version: string; card: RoomCard; hostPay?: boolean; roomSupported?: boolean }>;
  /** joining：第一次進來。已經在房裡的人（重新整理）只擋被撤回的卡，不擋作者後來改的公開設定。 */
  check(c: Ctx, roomId: string, viewer: RoomViewer, joining: boolean): Promise<RoomCardCheck>;
  /** 成員經 /enter 進入或喚醒房間後更新活躍時間與保留房到期日。 */
  touch?(c: Ctx, roomId: string, keepDays: number): Promise<void>;
  release(c: Ctx, roomId: string): Promise<void>;
  /** 跟計費伺服器開局；declared 沒給就從鎖住的那一版讀。 */
  openAi(c: Ctx, roomId: string, room: RoomStub, declared?: boolean): Promise<boolean>;
}
export interface RoomEntryDeps { rooms(env: Env): RoomNamespace | null; cards: RoomCards; newCode(): string }

const CODE = /^[A-HJ-NP-Z2-9]{10}$/;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** 邀請碼：32 個字取 10 位，猜不到。跟房間服務的 newRoomCode 同一種。 */
export const newRoomCode = () => [...crypto.getRandomValues(new Uint8Array(10))].map((n) => CODE_CHARS[n % 32]).join("");

const STATUS: Record<string, HttpError["status"]> = {
  ROOM_UNAVAILABLE: 404, ROOM_FULL: 409, NOT_ALLOWED: 403, VERSION_MISMATCH: 409, CONFLICT: 409, RATE_LIMITED: 429, INVALID_ARGS: 400, NOT_SUPPORTED: 403, NETWORK: 503,
};
const refuse = (code: string, extra?: Record<string, unknown>) => new HttpError(STATUS[code] ?? 503, STATUS[code] ? code : "NETWORK", undefined, extra);
const failed = (f: Failure) => refuse(f.code, f.data);
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

type Operation = "open" | "invite" | "enter" | "next" | "ai";

export function createRoomEntryRoutes(deps: RoomEntryDeps) {
  const routes = new Hono<{ Bindings: Env }>();
  const small = bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: "INVALID_ARGS" }, 413) });

  /** 每個入口共用：不快取、記一筆結果；叫房間服務失敗一律當網路錯誤，不把內部訊息送出去。 */
  const entrance = (operation: Operation, run: (c: Ctx, member: Member, at: RoomNamespace) => Promise<Response>) => async (c: Ctx) => {
    c.header("Cache-Control", "private, no-store");
    let outcome: "success" | "denied" | "error" = "error";
    try {
      const member = await requireMember(c);
      const at = deps.rooms(c.env);
      if (!at || !c.env.ROOMS_ORIGIN) throw refuse("NOT_SUPPORTED");
      await limit(c, member.id);
      const response = await run(c, member, at);
      outcome = "success";
      return response;
    } catch (e) {
      if (e instanceof HttpError) { if (e.status < 500) outcome = "denied"; throw e; }
      console.error("room_entry_failed", { operation, kind: e instanceof Error ? e.name : "unknown" });
      throw refuse("NETWORK");
    } finally {
      await bumpOp(c.env.DB, "room_entry", operation, outcome).catch(() => undefined);
    }
  };
  /** 限流服務自己壞了不擋人。 */
  const limit = async (c: Ctx, memberId: string) => {
    if (!c.env.ROOM_ENTRY_LIMIT) return;
    const allowed = await c.env.ROOM_ENTRY_LIMIT.limit({ key: memberId }).then(({ success }) => success, () => true);
    if (!allowed) throw refuse("RATE_LIMITED");
  };
  const viewerOf = async (c: Ctx): Promise<RoomViewer> => {
    const [allowAdult, countryRegion] = await Promise.all([viewerAllowsNsfw(c as never, { card: true }), viewerCountryRegion(c)]);
    return { allowAdult: allowAdult && countryRegion !== "CN", countryRegion, authorization: c.req.header("Authorization") ?? "" };
  };
  /** 被處分的人不能開新的、加入新的、去下一間。已經在房裡的不受影響。 */
  const unrestricted = async (c: Ctx, member: Member) => {
    const mute = await readActiveRoomMute(c.env.DB, member.id, Date.now());
    if (mute.muted) throw refuse("NOT_ALLOWED", { until: mute.until });
  };
  const codeOf = (c: Ctx) => {
    const code = (c.req.param("code") ?? "").toUpperCase();
    if (!CODE.test(code)) throw refuse("ROOM_UNAVAILABLE");
    return code;
  };
  const personOf = async (c: Ctx, member: Member, roomId: string): Promise<RoomPerson> => {
    const [face, { mutes, revision }] = await Promise.all([roomFace(c.env, member.id, roomId), readBlockedSnapshot(c.env.DB, member.id)]);
    return { accountKey: member.id, ...face, mutes, mutesRev: revision, ...(member.provider === DEFAULT_PROVIDER ? { accountNumId: member.externalId } : {}) };
  };
  const body = async (c: Ctx) => { const b: unknown = await c.req.json().catch(() => null); if (!record(b)) throw refuse("INVALID_ARGS"); return b; };
  const pageOf = (raw: unknown): RoomPageVersion => {
    if (!record(raw)) return {};
    const text = (v: unknown) => (typeof v === "string" && v.length <= 128 ? v : undefined);
    return { conversationId: text(raw.conversationId), version: text(raw.version), roleId: text(raw.roleId), workshopHash: text(raw.workshopHash), assetVersion: Number.isSafeInteger(raw.assetVersion) ? raw.assetVersion as number : undefined };
  };
  /** 每次有人進來都順便帶最新的文字規則；讀不到就讓房間用手上的。 */
  const textRules = async (c: Ctx) => (await loadRoomTextRulesSnapshotSafe(c.env.DB)).snapshot;
  /** 登記他來過這間：離開之後還能檢舉，保留房並記錄可續玩截止日與同步 removed_at。登記不成不擋他進房，只記下來。 */
  const attend = async (
    c: Ctx,
    member: Member,
    person: RoomPerson,
    room: RoomStub,
    code: string,
    card: { id: number; name: string },
    extra?: { keepDays?: number; removedAccountKeys?: string[] },
  ) => {
    try {
      const now = Date.now();
      const memberId = (await room.membership(member.id))?.memberId;
      const keepDays = extra?.keepDays ?? 0;
      await recordMemberRoomParticipation(c.env.DB, { memberId: member.id, roomCode: code, cardId: card.id, cardName: card.name, roomMemberId: memberId, nickname: person.name, avatarUrl: person.avatarUrl, now, keepDays });
      if (keepDays > 0 || (extra?.removedAccountKeys?.length ?? 0) > 0) {
        await syncSavedRoomParticipation(c.env.DB, { roomCode: code, keepDays, removedMemberIds: extra?.removedAccountKeys, now });
      }
    } catch { await bumpOp(c.env.DB, "room_entry", "attend", "error").catch(() => undefined); }
  };
  /** 判斷這次開房／下一間是否啟用保留房，天數只能由主站依開關與設定注入。 */
  const resolveKeepDays = async (c: Ctx, rawOptions: unknown, fallbackKeep = false): Promise<number> => {
    if (!(await featureOn(c, "room_save"))) return 0;
    const wanted = record(rawOptions) && typeof rawOptions.keep === "boolean"
      ? rawOptions.keep
      : rawOptions == null
        ? fallbackKeep
        : false;
    if (!wanted) return 0;
    return await readRoomSaveKeepDays(c.env.DB);
  };
  /** card 是頁面網址上的那一個：還沒登記的草稿沒有卡號，用角色編號。 */
  const pass = (c: Ctx, code: string, made: { ticket: string; page: number }, version: string, card: number | string) =>
    c.json({ code, card, ticket: made.ticket, page: made.page, version, url: `${c.env.ROOMS_ORIGIN!.replace("{site}", siteRootOf(new URL(c.req.url).hostname) ?? PRIMARY_HOST)}/r/${code}` });

  const later = (c: Ctx, work: Promise<unknown>) => { const quiet = work.catch(() => undefined); try { c.executionCtx.waitUntil(quiet); } catch { /* 測試裡沒有 */ } };

  /** 先把卡片存好再開房：開不成就把存的放掉，不會有開了卻載不到卡的房間。 */
  const opening = async <T,>(c: Ctx, at: RoomNamespace, which: { ref: string } | { sameAs: string }, viewer: RoomViewer, page: RoomPageVersion, open: (code: string, roomId: string, version: string, card: RoomCard) => Promise<{ kept: boolean; value: T }>, keepDays = 0): Promise<T> => {
    const code = deps.newCode();
    const roomId = at.idFromName(code).toString();
    const { version, card, hostPay, roomSupported } = await deps.cards.capture(c, { roomId, card: which, viewer, page, ...(keepDays > 0 ? { keepDays } : {}) });
    let kept = false;
    try {
      const made = await open(code, roomId, version, card); kept = made.kept;
      // 不讓開房等它：開成了房間會自己通知大家
      if (kept && (roomSupported ?? hostPay)) later(c, deps.cards.openAi(c, roomId, at.get(at.idFromName(code)), true));
      return made.value;
    }
    finally { if (!kept) await deps.cards.release(c, roomId).catch(() => undefined); }
  };

  routes.use("/v1/rooms", small);
  routes.use("/v1/rooms/:code/enter", small);
  routes.use("/v1/rooms/:code/next", small);
  routes.use("/v1/rooms/:code/ai", small);

  routes.post("/v1/rooms", entrance("open", async (c, member, at) => {
    const b = await body(c);
    if (typeof b.card !== "string" || !b.card || b.card.length > 128) throw refuse("INVALID_ARGS");
    const ref = b.card;
    await unrestricted(c, member);
    const keepDays = await resolveKeepDays(c, b.options);
    return opening(c, at, { ref }, await viewerOf(c), pageOf(b.page), async (code, roomId, version, card) => {
      const room = at.get(at.idFromName(code));
      const person = await personOf(c, member, roomId);
      const made = await room.enter(code, version, person, { create: b.options, ...(keepDays > 0 ? { keepDays } : {}), text: await textRules(c) });
      if (!made.ok) throw failed(made);
      await attend(c, member, person, room, code, card, { keepDays: made.keepDays ?? keepDays, removedAccountKeys: made.removedAccountKeys });
      return { kept: true, value: pass(c, code, made, version, card.id || ref) };
    }, keepDays);
  }));

  routes.get("/v1/rooms/:code/invite", entrance("invite", async (c, member, at) => {
    const code = (c.req.param("code") ?? "").toUpperCase();
    if (!CODE.test(code)) return c.json({ kind: "unavailable" });
    const id = at.idFromName(code), room = at.get(id);
    const inside = await room.membership(member.id);
    if (!inside || inside.sleeping) {
      const mute = await readActiveRoomMute(c.env.DB, member.id, Date.now());
      if (mute.muted) return c.json({ kind: "restricted", until: mute.until });
    }
    // 進不去的（沒有這間、鎖了、被移出）先擋：回答一律相同，不說房間在不在、是哪張卡
    const preview = await room.preview(member.id);
    if (!preview) return c.json({ kind: "unavailable" });
    const card = await deps.cards.check(c, id.toString(), await viewerOf(c), !inside);
    // 過了這一關，回應才能帶卡名與房裡的人
    if (!card.ok && card.reason !== "extensions") return c.json({ kind: ({ gone: "unavailable", closed: "card_closed", adult: "adult", region: "region", unsupported: "unsupported" } as const)[card.reason] });
    const self = await roomFace(c.env, member.id, id.toString());
    return c.json({
      kind: "open", cardName: card.card.name, coverUrl: card.card.coverUrl, hostName: preview.host.name, members: preview.people, memberCount: preview.people.length,
      seatsLeft: preview.full ? 0 : Math.max(inside ? 0 : 1, preview.capacity - preview.people.length), canSpectate: preview.spectatable, funding: preview.funding ?? null, extensions: card.extensions, self,
    });
  }));

  routes.post("/v1/rooms/:code/enter", entrance("enter", async (c, member, at) => {
    const code = codeOf(c), b = await body(c);
    if (b.spectator !== undefined && typeof b.spectator !== "boolean") throw refuse("INVALID_ARGS");
    if (b.resume !== undefined && !Number.isSafeInteger(b.resume)) throw refuse("INVALID_ARGS");
    const id = at.idFromName(code), room = at.get(id);
    const inside = await room.membership(member.id);
    // 被處分者不能進新房，也不能喚醒休眠中的保留房
    if (!inside || inside.sleeping) await unrestricted(c, member);
    const card = await deps.cards.check(c, id.toString(), await viewerOf(c), !inside);
    const person = await personOf(c, member, id.toString());
    const join = { text: await textRules(c), join: { spectator: b.spectator === true, resume: b.resume as number | undefined } };
    if (!card.ok) {
      // 進不去的房間不說是卡片的問題，跟沒有這間一樣
      if (card.reason !== "gone") {
        if (!(await room.preview(member.id))) throw refuse("ROOM_UNAVAILABLE");
        throw refuse("NOT_ALLOWED", card.reason === "unsupported" ? { reason: "room_card_not_supported" } : undefined);
      }
      // 這一間結束了，原本的成員可能還有開好的下一間：由房間回答。沒有這個版本，進不去任何房間
      const asked = await room.enter(code, "", person, join);
      if (!asked.ok && asked.ended) await markRoomEndedForRecentRooms(c.env.DB, code, Date.now()).catch(() => undefined);
      throw refuse("ROOM_UNAVAILABLE", !asked.ok && asked.code === "ROOM_UNAVAILABLE" ? asked.data : undefined);
    }
    // 從一張卡裡輸入別張卡的邀請碼：不能加入，也不說那是哪一張
    if (b.card !== undefined && !(String(b.card) === String(card.card.id || "") || (card.sourceRoleId && b.card === card.sourceRoleId))) throw refuse("ROOM_UNAVAILABLE");
    const made = await room.enter(code, card.version, person, join);
    if (!made.ok) {
      // 只有房間服務明確說「這間真的已結束（ended: true）」才釋放快照與標記結束；被移出或上鎖絕不動快照
      if (made.ended) {
        await Promise.allSettled([
          deps.cards.release(c, id.toString()),
          markRoomEndedForRecentRooms(c.env.DB, code, Date.now()),
        ]);
      }
      throw failed(made);
    }
    const effectiveKeepDays = made.keepDays ?? 0;
    await deps.cards.touch?.(c, id.toString(), effectiveKeepDays).catch(async () => {
      await bumpOp(c.env.DB, "room_entry", "touch", "error").catch(() => undefined);
    });
    if (!inside || effectiveKeepDays > 0 || (made.removedAccountKeys?.length ?? 0) > 0) {
      await attend(c, member, person, room, code, card.card, { keepDays: effectiveKeepDays, removedAccountKeys: made.removedAccountKeys });
    }
    return pass(c, code, made, card.version, card.card.id || card.sourceRoleId || 0);
  }));

  routes.post("/v1/rooms/:code/next", entrance("next", async (c, member, at) => {
    const code = codeOf(c), b = await body(c);
    const id = at.idFromName(code), room = at.get(id);
    await unrestricted(c, member);
    const person = await personOf(c, member, id.toString());
    const options = b.options ?? null;
    const asked = await room.next(person, options, null);
    if (!asked.ok) throw failed(asked);
    if (asked.code) return c.json({ code: asked.code });
    // options 為 null 時沿用上一間是否保留，但仍一律重看一次 room_save 開關
    const prev = options == null ? await readActiveRoomCardVersion(c.env.DB, id.toString()).catch(() => null) : null;
    const keepDays = await resolveKeepDays(c, options, (prev?.keep_days ?? 0) > 0);
    return opening(c, at, { sameAs: id.toString() }, await viewerOf(c), {}, async (fresh, roomId, version, card) => {
      const host = { ...person, ...await roomFace(c.env, member.id, roomId) };
      const made = await room.next(host, options, { code: fresh, version, ...(keepDays > 0 ? { keepDays } : {}) });
      if (!made.ok || !made.code) throw made.ok ? refuse("NETWORK") : failed(made);
      // 開的時候房主就在名單上了，之後他自己進房不算第一次
      if (made.code === fresh) await attend(c, member, host, at.get(at.idFromName(fresh)), fresh, card, { keepDays });
      // 等存卡片的時候別人先開好了：跟著去那一間，剛存的放掉
      return { kept: made.code === fresh, value: c.json({ code: made.code }) };
    }, keepDays);
  }));

  // 計費伺服器說還沒收到這間房時，付款面板叫這支補開一次。只有房裡的人能叫
  routes.post("/v1/rooms/:code/ai", entrance("ai", async (c, member, at) => {
    const id = at.idFromName(codeOf(c)), room = at.get(id);
    if (!(await room.membership(member.id))) throw refuse("ROOM_UNAVAILABLE");
    return c.json({ opened: await deps.cards.openAi(c, id.toString(), room) });
  }));

  return routes;
}
