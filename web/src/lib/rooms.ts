/**
 * 聯機房間：平台面板用的型別、請求與規則。
 *
 * 面板不自己連線。房間的狀態與動作由宿主（把畫布接上房間的那一層）實作 RoomPanelHost 交進來；
 * 欄位照舞台 common/room.ts 的 RoomInfo、RoomMember 取需要的子集，名字相同，宿主可以原樣放進來。
 * 檢舉與封鎖走主站自己的 API，跟房間連線無關，所以房間結束後也能用。
 */
import { communityRequest } from "./community";
import { ApiError } from "./api";

export type RoomPresence = "online" | "away" | "offline";
export type RoomPanelName = "invite" | "members" | "member";

export interface RoomPanelMember {
  id: string;
  name: string;
  avatarUrl: string;
  spectator: boolean;
  /** 看不到在線狀態時是 null。 */
  presence: RoomPresence | null;
  muted: boolean;
}

export interface RoomPanelInfo {
  self: string;
  host: string;
  locked: boolean;
  presence: "everyone" | "lead";
  leadPaused: boolean;
  leadSlipped: readonly string[];
  /** 這張卡不能再玩了，平台到這個時間結束房間；平常是 null。這段時間照常玩，但沒有人進得來。 */
  closingAt: number | null;
}

export interface RoomPanelState {
  code: string;
  /** 完整的邀請連結；還拿不到就是 null。 */
  url: string | null;
  cardName: string;
  /** 這張卡有沒有存檔；沒有就不請玩家存檔。 */
  hasSaves: boolean;
  info: RoomPanelInfo;
  members: readonly RoomPanelMember[];
  /** 房間結束後幾小時刪掉聊天；還不知道就不寫時數。 */
  retentionHours?: number | null;
  /** 現任主控者。停住時是空著的，或是還沒回來的那一位。 */
  leadId: string | null;
}

/** 動作失敗時丟帶 code 的錯誤，code 照舞台的 RoomErrorCode。 */
export interface RoomPanelHost {
  /** 不在房間裡是 null。回應式：宿主換掉內容，面板就跟著變。 */
  readonly state: RoomPanelState | null;
  /** 房間的現在（sdk.room.now()）。倒數用這個，裝置的時鐘可能不準。 */
  now(): number;
  setLocked(on: boolean): Promise<unknown>;
  remove(memberId: string): Promise<unknown>;
  end(): Promise<unknown>;
  takeover(memberId: string): Promise<unknown>;
}

/** 全員離線幾分鐘、開房最多幾小時就結束（D-20261225-11）。 */
export const ROOM_IDLE_MINUTES = 30;
export const ROOM_MAX_HOURS = 24;

/** 玩家在房間裡點了某一句話才打開面板時，帶著那句話。 */
export interface RoomAnchor { seq: number; text: string }

export const roomErrorCode = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "";
};

// ---- 遊戲停住時誰能接手（規則在 room-engine 的 takeover；這裡只決定畫什麼，准不准由房間說了算）----

export interface TakeoverChoices {
  /** 能選哪些別人；不能選就是空的。剛停住的排後面。 */
  others: readonly RoomPanelMember[];
  /** 自己能不能按「由我接手」。 */
  self: boolean;
  /** 先請大家等房主選。 */
  waitForHost: boolean;
}

/**
 * 只要坐在位子上就一直看得到「由我接手」，不等房主離線：房主把頁面切到背景時，名單上仍是在線，
 * 照名單藏掉按鈕整房會卡住。房主其實在場時房間回 NOT_ALLOWED。
 * 在線狀態不公開時不說房主在不在，也不能選別人。
 */
export function takeoverChoices({ info, members, leadId }: RoomPanelState): TakeoverChoices {
  const me = members.find((m) => m.id === info.self);
  const open = info.presence === "everyone" || leadId === info.self;
  const manages = info.host === info.self || leadId === info.self;
  const slipped = (m: RoomPanelMember) => Number(info.leadSlipped.includes(m.id));
  return {
    self: !!me && !me.spectator,
    others: manages && open
      ? members.filter((m) => m.id !== info.self && !m.spectator && m.presence === "online").sort((a, b) => slipped(a) - slipped(b))
      : [],
    waitForHost: !manages && open && members.find((m) => m.id === info.host)?.presence === "online",
  };
}

// ---- 檢舉 ----

export const ROOM_REPORT_REASONS = ["abuse", "spam", "other"] as const;
export type RoomReportReason = (typeof ROOM_REPORT_REASONS)[number];
export const ROOM_REPORT_NOTE_MAX = 300;

export interface RoomReportTarget {
  roomCode: string;
  nickname: string;
  avatarUrl?: string;
  /** 在房間裡是成員代號；離開後從最近的房間進來是另一種代號。 */
  memberId?: string;
  reportTarget?: string;
  anchor?: RoomAnchor;
}
export interface RoomReportInput { reason: RoomReportReason; note: string; replaceReportId?: string }
export interface RoomReportOldest { id: string; reason: RoomReportReason; createdAt: number }

export type RoomReportOutcome =
  | { kind: "received" }
  | { kind: "limit"; oldest: RoomReportOldest | null }
  /** 還沒說過話、沒有保留的內容。 */
  | { kind: "nothing" }
  | { kind: "ai" }
  /** 過了期限，或房間的內容已經清掉。 */
  | { kind: "closed" }
  | { kind: "failed"; reason: "note" | "rate" | "retry" };

const NOTHING = new Set(["room_report_no_target_message", "room_report_empty_evidence", "room_report_invalid_anchor"]);
const CLOSED = new Set(["room_report_closed", "room_report_unavailable"]);

export function reportFailure(err: unknown): RoomReportOutcome {
  const code = roomErrorCode(err);
  if (code === "room_report_ai_message") return { kind: "ai" };
  if (NOTHING.has(code)) return { kind: "nothing" };
  if (CLOSED.has(code)) return { kind: "closed" };
  if (code === "room_report_snippet_limit") return { kind: "limit", oldest: (err as { oldest?: RoomReportOldest }).oldest ?? null };
  if (code === "room_report_note_required") return { kind: "failed", reason: "note" };
  if (code === "room_report_rate_limited" || (err instanceof ApiError && err.status === 429)) return { kind: "failed", reason: "rate" };
  return { kind: "failed", reason: "retry" };
}

/**
 * 同一份內容重送要用同一個 operationId（伺服器才認得是同一次）；改了原因、說明或要換掉的那一份就是新的一次。
 * 每開一次檢舉畫面建一個。
 */
export function reportOperations(make: () => string = () => crypto.randomUUID()) {
  let last = "", id = "";
  return (input: RoomReportInput): string => {
    const key = JSON.stringify([input.reason, input.note.trim(), input.replaceReportId ?? ""]);
    if (key !== last) { last = key; id = make(); }
    return id;
  };
}

export async function submitRoomReport(target: RoomReportTarget, input: RoomReportInput, operationId: string, token: string): Promise<RoomReportOutcome> {
  try {
    const result = await roomRequest<{ stored: boolean }>(`/rooms/${encodeURIComponent(target.roomCode)}/reports`, token, "POST", {
      ...(target.reportTarget ? { reportTarget: target.reportTarget } : { targetMemberId: target.memberId }),
      ...(target.anchor ? { anchorSeq: target.anchor.seq } : {}),
      reason: input.reason,
      note: input.note.trim(),
      operationId,
      ...(input.replaceReportId ? { replaceReportId: input.replaceReportId } : {}),
    });
    // 沒有存下來就不能說收到了
    return result.stored ? { kind: "received" } : { kind: "failed", reason: "retry" };
  } catch (err) {
    return reportFailure(err);
  }
}

/** communityRequest 的錯誤只帶碼；檢舉滿次數時還需要回應裡最早那一份。 */
async function roomRequest<T>(path: string, token: string, method: string, body: unknown): Promise<T> {
  let details: Record<string, unknown> | null = null;
  try {
    return await communityRequest<T>(path, token, method, body, undefined, (result) => { details = result; });
  } catch (err) {
    const oldest = (details as { oldest?: unknown } | null)?.oldest;
    throw oldest && typeof oldest === "object" && err instanceof Error ? Object.assign(err, { oldest }) : err;
  }
}

export interface MyRoomReport {
  id: string;
  reason: RoomReportReason;
  createdAt: number;
  closedAt: number | null;
  result: "upheld" | "dismissed" | null;
  cardName?: string | null;
}
export const fetchMyRoomReports = (token: string, offset = 0) =>
  communityRequest<{ items: MyRoomReport[]; hasNext: boolean }>(`/me/room-reports?offset=${offset}`, token);

export interface RoomPeer { reportTarget: string; nickname: string; avatarUrl: string }
export interface RecentRoom {
  roomCode: string;
  cardName: string;
  joinedAt: number;
  endedAt: number | null;
  reportUntil: number;
  peers?: RoomPeer[];
}
export const fetchRecentRooms = async (token: string) =>
  (await communityRequest<{ items: RecentRoom[] }>("/me/recent-rooms", token)).items;

// ---- 封鎖 ----

export interface BlockedMember {
  id: string;
  source: "profile" | "room";
  /** 從房間封鎖的人沒有這一欄：不讓人由此查到對方的帳號。 */
  handle: string | null;
  displayName: string;
  avatarUrl: string;
  cardName: string | null;
  createdAt: number;
}
export interface BlockResult { blocked: boolean; alreadyBlocked?: boolean; blockId?: string; roomSynced?: boolean }

export const fetchBlocks = (token: string, offset = 0) =>
  communityRequest<{ items: BlockedMember[]; hasNext: boolean; total: number; limit: number }>(`/me/blocks?offset=${offset}`, token);

export const blockRoomMember = (room: Pick<RoomPanelState, "code" | "cardName">, member: Pick<RoomPanelMember, "id" | "name" | "avatarUrl">, token: string) =>
  communityRequest<BlockResult>("/me/blocks", token, "POST", {
    roomCode: room.code, targetMemberId: member.id, nickname: member.name, avatar: member.avatarUrl, cardName: room.cardName,
  });

export const unblock = (item: Pick<BlockedMember, "id">, token: string, roomCode?: string) =>
  communityRequest<BlockResult>(`/me/blocks/id/${encodeURIComponent(item.id)}${roomCode ? `?roomCode=${encodeURIComponent(roomCode)}` : ""}`, token, "DELETE");

// ---- 邀請頁 ----

/** 房間用的擴充：房主開房時開著的那一組，全房相同。name 已照看的人的語言；usable 是 false 代表看的人不能用它。 */
export interface RoomExtension { id: string; name: string; usable?: boolean; reason?: "adult_content" | "region_unavailable" | "extension_unavailable" }

/** /r/:code 進房前的資料。看不到內容的三種（成人、地區、沒開放）不帶卡名與房裡的人。 */
export type RoomInvite =
  | {
      kind: "open";
      cardName: string;
      coverUrl: string | null;
      hostName: string;
      members: readonly { name: string; avatarUrl: string }[];
      memberCount: number;
      seatsLeft: number;
      canSpectate: boolean;
      retentionHours?: number | null;
      /** 沒有就不提。有一個不能用就不能加入：全房要用同一組。 */
      extensions?: readonly RoomExtension[];
      self: { name: string; avatarUrl: string };
    }
  | { kind: "unavailable"; card?: { id: string | number; name: string } | null }
  | { kind: "adult" }
  | { kind: "region" }
  | { kind: "card_closed" }
  /** 被處分的這段時間；until 是結束的毫秒時間。不說是誰檢舉、為了什麼。 */
  | { kind: "restricted"; until: number };

/** 邀請頁的資料與進房由主站的房間入口提供；頁面不認得路由與錯誤碼以外的事。 */
export interface RoomInviteSource {
  load(code: string, token: string): Promise<RoomInvite>;
  /** 進得去就換到遊玩頁；失敗丟帶 code 的錯誤，ROOM_FULL、ROOM_UNAVAILABLE、NOT_ALLOWED 會重讀一次 load。 */
  enter(code: string, options: { spectator: boolean }): Promise<unknown>;
}
