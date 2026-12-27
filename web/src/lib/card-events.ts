/**
 * 卡片賽事（/v1/card-events、/v1/me/card-events、/v1/review/card-events，只對測試分組開）：公開讀取、作者報名、送審時順便報名，以及站方管理。
 * 帶登入的身分讀：伺服器要認得是不是成員，並照這個人的成人開關決定給哪些卡。
 */
import { reactive } from "vue";
import { eventContentLocked, type EntryMode, type EventKind, type EventPhase, type EventTimes } from "../../../shared/card-events";
import { ApiError, authHeaders, from, gamesAccess, json } from "./api";
import type { Localized } from "./blog";
import { rememberCards } from "./card-memory";
import { COMMUNITY_API } from "./config";
import { confirmState, type ConfirmOptions } from "./confirm";
import { eventsOpen } from "./features";
import { monthDayTime } from "./format";
import { i18n } from "./i18n";
import { fetchWorkVisibility, type VisibilityRevision } from "./work-visibility";
import { switchToPrivate } from "./visibility-controller";
import { DEFAULT_PROVIDER, type ProviderId } from "./provider";
import { useSession } from "./session";
import type { CommunityCard } from "./types";
import type { WorkAccess } from "./work-visibility";

/** 一屆（形狀同 src/card-event-list.ts 的 EventSummary）；groups 由早到晚。 */
export interface EventSummary {
  id: string; kind: EventKind; entryMode: EntryMode; phase: EventPhase; title: string; intro: string; bannerUrl: string | null;
  startsAt: number | null; signupUntil: number | null; contentUntil: number | null; contentResumeAt?: number | null; groups: { no: number; releaseAt: number }[];
  entered: number; publicCards: number; scoreDays: number; rehearsal: boolean;
  /** 結算了、站方還在核對名次；expectedAt 是預計公布的那一天。 */
  awardsReview?: { expectedAt: number | null };
}
export type EventSort = "heat" | "favorites" | "talks" | "rank";
export interface EventCard { card: CommunityCard; group: number | null; rank: number | null }
/** 全部屆次，由新到舊；current 是伺服器建議先看的那一屆（最新一屆有公開卡片的）。now 是伺服器算階段的時刻，nextAt 是下一次會變的時刻。 */
export interface EventList { items: EventSummary[]; current: string | null; now: number; nextAt: number | null }
/** tags 是類型目錄的鍵（shared/tag-catalog），由多到少。ranked：這一屆（或選的這一組）有最終名次，沒指定排序時就照名次排。 */
export interface EventCards { items: EventCard[]; total: number; tags: string[]; ranked: boolean }

async function read<T>(path: string, params: URLSearchParams): Promise<T> {
  params.set("lang", String(i18n.global.locale.value));
  const viewer = await gamesAccess();
  if (viewer.param) params.set("nsfw", "1");
  return json<T>(await fetch(`${COMMUNITY_API}/card-events${path}?${params}`, { headers: { ...from(), ...viewer.headers } }));
}

export const fetchEvents = () => read<EventList>("", new URLSearchParams());

export async function fetchEventCards(id: string, query: { sort?: EventSort; group?: number; tag?: string; offset?: number }): Promise<EventCards> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
  const page = await read<EventCards>(`/${encodeURIComponent(id)}/cards`, params);
  rememberCards(page.items.map((i) => i.card));
  return page;
}

// ---- 作者報名 ----
/** 自己報的一張卡（形狀同 src/card-events.ts 的 MyEntry）。name 是 null：還沒送審過，站上沒有卡名。removed：被站方移出，不能再報這一屆，也不佔名額。awardExcluded：不列入獎勵（仍算有參賽）。resubmit：被拒，而且截止時不會自動送審。 */
export interface MyEntry { roleId: string; name: string | null; coverUrl: string | null; review: "none" | "pending" | "approved" | "rejected"; group: number | null; enteredAt: number; removed?: true; awardExcluded?: true; published?: true; updateCredits?: number; autoStatus?: string; waitsUntil?: number; resubmit?: true }
export interface MyEntries { entries: MyEntry[]; limit: number }
export interface MyEvent extends MyEntries { event: EventSummary }

async function mine(method: string, eventId: string, path: string, token: string, body?: unknown): Promise<MyEntries> {
  return json<MyEntries>(await fetch(`${COMMUNITY_API}/me/card-events/${encodeURIComponent(eventId)}${path}?lang=${encodeURIComponent(String(i18n.global.locale.value))}`, {
    method, headers: { ...from(), ...authHeaders(token), ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  }));
}
export async function fetchMyEntries(eventId: string, token: string): Promise<MyEntries> { return mine("GET", eventId, "", token); }
/** 已經報過的再報一次照樣成功，所以回應遺失時直接再送一次就好；換卡也是。 */
export async function enterEvent(eventId: string, roleId: string, token: string, replaceRoleId?: string): Promise<void> {
  const send = () => mine("PUT", eventId, "/entry", token, { roleId, replaceRoleId });
  try { await send(); } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "event_rating_required") throw error;
    const { fetchRatingDraft, saveRatingDraft } = await import("./api");
    const { askRating } = await import("./rating");
    const saved = await fetchRatingDraft(roleId, token);
    const answers = await askRating(saved.answers, saved.ratingFloor ?? null, saved.ratingLock ?? null);
    if (!answers) throw new ApiError(409, i18n.global.t("events.error.event_rating_required"), "event_rating_required");
    await saveRatingDraft(roleId, answers, token);
    await send();
  }
}
export async function withdrawEvent(eventId: string, roleId: string, token: string): Promise<void> {
  await mine("DELETE", eventId, `/entry/${encodeURIComponent(roleId)}`, token);
}
/** 沒有確切答案的失敗（斷線、5xx）：伺服器可能已經做了。 */
export const uncertain = (e: unknown): boolean => !(e instanceof ApiError) || e.status >= 500;

/** 參賽紀錄在活動結束後仍可查閱，更新權限由禁止更新時段決定。 */
const LIVE = ["signup", "closed", "locked", "running", "ended"];
/** 還在進行的報名制屆次裡自己報了什麼。 */
export const myEvents = (items: EventSummary[], token: string): Promise<MyEvent[]> =>
  Promise.all(items.filter((e) => e.entryMode === "signup" && LIVE.includes(e.phase))
    .map(async (event) => ({ event, ...(await fetchMyEntries(event.id, token)) })));
/** 預發布已核准的審核單在上架前仍是 pending，對作者要顯示真實的審核進度。 */
/** released：這張卡已經隨賽事公開過，改成僅自己之後可以照一般卡設回公開。 */
export type EnteredEvent = EventSummary & { heldApproval?: boolean; released?: boolean; contentLocked?: boolean; updateCredits?: number; autoStatus?: string; waitsUntil?: number };
/** 首批公開取決於放出時間，內容截止可以更晚。 */
export const firstBatchDeadline = (e: EventSummary) => e.groups[0]?.releaseAt ?? e.contentUntil!;
export function entryStatus(m: MyEvent | undefined, roleId: string, now: number): EnteredEvent | null {
  if (!m) return null;
  const e = m.entries.find(e => e.roleId === roleId && !e.removed);
  if (!e) return null;
  return { ...m.event, heldApproval: e.review === "approved" && !e.published, released: !!e.published && !m.event.rehearsal, updateCredits: e.updateCredits, autoStatus: e.autoStatus, waitsUntil: e.waitsUntil, contentLocked: !e.updateCredits && eventContentLocked(m.event.phase, m.event.contentUntil, now, m.event.contentResumeAt) };
}
/** 已通過、還沒公開的卡要顯示的字，以卡片代號查。審核單在公開前仍是 pending，只看單子會說成審核中。 */
export async function heldApprovals(token: string): Promise<Record<string, string>> {
  const list = await fetchEvents();
  const mine = await myEvents(list.items.filter((e) => e.phase !== "ended"), token);
  return Object.fromEntries(mine.flatMap((m) => m.entries.filter((e) => entryStatus(m, e.roleId, list.now)?.heldApproval)
    .map((e) => [e.roleId, m.event.rehearsal ? "events.mine.approved.trial" : "events.mine.approved"])));
}
/** 截止自動送審時只差送審額度的卡：說明在等什麼、等到什麼時候。 */
export const quotaWaitNote = (entry: { autoStatus?: string; waitsUntil?: number } | null | undefined): string =>
  entry?.autoStatus === "waiting" && entry.waitsUntil ? i18n.global.t("events.auto.waiting", { time: monthDayTime(entry.waitsUntil) }) : "";
/** 不會自動送、要作者自己送時說的話：被拒的卡在報名截止前，或等額度時改過稿的卡在內容截止前；其他情況是空字串。 */
export const resubmitNote = (event: EventSummary, entry: MyEntry | undefined): string =>
  entry?.autoStatus === "edited" && event.contentUntil ? i18n.global.t("events.mine.resubmit", { time: monthDayTime(event.contentUntil) })
    : entry?.resubmit && event.phase === "signup" && event.signupUntil ? i18n.global.t("events.mine.resubmit", { time: monthDayTime(event.signupUntil) }) : "";
/** 這張卡正在參加哪一屆；沒開功能的人不發請求。 */
export async function enteredEvent(roleId: string, token: string): Promise<EnteredEvent | null> {
  if (!eventsOpen.value) return null;
  const list = await fetchEvents();
  return entryStatus(entered(await myEvents(list.items, token), roleId), roleId, list.now);
}
const entered = (list: MyEvent[], roleId: string) => list.find((m) => m.entries.some((e) => e.roleId === roleId && !e.removed));

// ---- 送審時問要不要參賽 ----
/** eventId 是要報名的那一屆。eventId 是 null 卻有 event：這張卡早就在那一屆，只送審。 */
/** linked：卡現在是「有連結的人」，報名前要先改為僅自己（作者在確認框按下時才改）。 */
export interface EventChoice { eventId: string | null; event?: EventSummary; linked?: boolean }
/** blocked：這一屆不能選的原因；空字串是可以。linked：選了它，報名前卡會先改為僅自己。 */
export interface EventOption { event: EventSummary; blocked: string; linked?: boolean }
export interface AskOptions {
  provider?: ProviderId;
  /** 卡片現在的公開範圍：「有連結的人」可以選，報名前先改為僅自己；公開的不會問 */
  access?: WorkAccess;
  /** 等答案的這段時間畫面上沒有東西，由頁面顯示忙碌；不必等就不會呼叫 */
  waiting?: (on: boolean) => void;
}
interface Asking { options: EventOption[]; failed: boolean; busy: boolean; load: () => Promise<void>; resolve: (choice: EventChoice | null) => void }
/** 畫面由 EventChoiceDialog 負責，掛在 App.vue，一次只會有一個。 */
export const eventChoice = reactive<{ current: Asking | null }>({ current: null });

/**
 * 送審前問這張卡要不要報名。null＝作者取消送審。
 * 不必問就直接回 {eventId:null}：功能沒開（或還沒問到，不等）、不是本站預設供應商的卡、沒有報名中的屆次、被那一屆移出；已經在參賽的也不問，但帶著那一屆。
 * 讀不到屆次時不替作者決定：停在彈窗裡讓他重試、不參賽直接送，或取消。
 */
export function askEvent(roleId: string, { provider = DEFAULT_PROVIDER, access = "private", waiting }: AskOptions = {}): Promise<EventChoice | null> {
  eventChoice.current?.resolve(null);
  if (provider !== DEFAULT_PROVIDER || !eventsOpen.value) return Promise.resolve({ eventId: null });
  return new Promise((resolve) => {
    const ask: Asking = reactive({
      options: [], failed: false, busy: false,
      resolve: (choice: EventChoice | null) => { if (eventChoice.current === ask) eventChoice.current = null; waiting?.(false); resolve(choice); },
      load: async () => {
        if (ask.busy) return;
        ask.busy = true;
        waiting?.(true);
        try {
          const found = await inTime(choices(roleId, access));
          if (!Array.isArray(found)) ask.resolve({ eventId: null, event: found });
          else if (found.length) Object.assign(ask, { options: found, failed: false });
          else ask.resolve({ eventId: null });
        } catch { ask.failed = true; } finally {
          ask.busy = false;
          // 中途取消的已經還原過，這時忙的可能是別的事
          if (eventChoice.current === ask) waiting?.(false);
        }
      },
    });
    eventChoice.current = ask;
    void ask.load();
  });
}
/** 太久沒回應就當讀不到，交給作者決定。 */
const inTime = <T>(work: Promise<T>): Promise<T> => Promise.race([work, new Promise<never>((_, reject) => setTimeout(reject, 15_000, new Error("timeout")))]);
/** 報名中的屆次；這張卡已經在參賽就回那一屆。 */
async function choices(roleId: string, access: WorkAccess): Promise<EventOption[] | EventSummary> {
  const list = await fetchEvents().catch((e) => {
    // 剛被移出測試分組：對他來說沒有賽事這回事
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });
  if (!list?.items.some((e) => e.entryMode === "signup" && LIVE.includes(e.phase))) return [];
  const token = await useSession().accessToken(), t = i18n.global.t;
  if (!token) throw new Error(t("auth.expired"));
  const mine = await myEvents(list.items, token), already = entered(mine, roleId);
  if (already) return already.event;
  return mine.filter((m) => m.event.phase === "signup" && !m.entries.some((e) => e.roleId === roleId)).map(({ event, entries, limit }) => ({
    event, blocked: entries.filter((e) => !e.removed).length >= limit ? t("events.ask.full", { n: limit }, limit) : "",
    ...(access === "unlisted" ? { linked: true } : {}),
  }));
}

/**
 * 送審的那一步連同報名：先報名、成功了才送審。一次送審用一份，報名成功後重試只補送審。
 * 報名沒成功就不送審；送審沒成功時卡片已經在參賽，確認框與頁面都要說。
 */
export function eventSubmission(choice: EventChoice, roleId: string, expected?: VisibilityRevision) {
  const { event } = choice, t = i18n.global.t;
  let bound: VisibilityRevision | undefined;
  let done = choice.eventId === null, unsure = false, left = "";
  // 改成僅自己只做一次：之後重試不再改，也不再提
  let switching = !done && !!choice.linked;
  return {
    /** 併進送審確認框的選項 */
    confirm: (event ? {
      consequences: [...(switching ? [t("events.enter.linkNote")] : []), t(done ? "events.submit.entered" : "events.submit.enter", { title: event.title }), t(event.rehearsal ? "events.ask.trial" : ["running", "ended"].includes(event.phase) ? "events.editor.fixed" : "events.ask.hold")],
      ...(done ? {} : { confirmText: t(switching ? "events.submit.switchConfirm" : "events.submit.confirm") }),
    } : {}) as Partial<ConfirmOptions>,
    /** 動過報名或參賽卡的送審，而且沒有完成：頁面要重讀公開範圍，並顯示 message */
    unfinished: false,
    /** 頁面上的話：接在已經有的原因（例如字數不足）後面，不蓋掉它 */
    message: (reason: string): string => [reason, left].filter(Boolean).join(" "),
    async send<R>(token: string, submit: (bound?: VisibilityRevision) => Promise<R>): Promise<R> {
      this.unfinished = !!event;
      if (event && !done) {
        left = "";
        const switched = !!choice.linked;
        if (switching) {
          const result = await switchToPrivate({ id: roleId, provider: DEFAULT_PROVIDER, actor: String(useSession().me?.accountNumId ?? ""), token: async () => token });
          if (result.state !== "done") {
            left = t(result.state === "unsure" ? "events.submit.switchUnsure" : "events.submit.switchFailed");
            throw new ApiError(409, left);
          }
          switching = false;
          // 確認框還開著：後面重試只剩報名，按鈕與說明跟著改
          const open = confirmState.current;
          if (open) { open.confirmText = t("events.submit.confirm"); open.consequences = open.consequences?.filter((c) => c !== t("events.enter.linkNote")); }
        }
        try { await enterEvent(event.id, roleId, token); } catch (e) {
          // 上一次沒有答案、這一次說報名已截止：截止比「已經報過」先檢查，所以仍然不知道
          if (uncertain(e) || (unsure && (e as ApiError).code === "event_signup_closed")) { unsure = true; left = t("events.submit.maybe", { title: event.title }); }
          // 卡已經改為僅自己：確認框關掉之後頁面上也要說
          else if (switched) left = t("events.submit.switchedRefused", { reason: (e as ApiError).message });
          // 不讓確認框把它當成「送審結果待確認」：送審根本還沒開始
          throw uncertain(e) ? new ApiError(409, t("events.submit.unsure")) : new ApiError((e as ApiError).status, left || t(switched ? "events.submit.switchedRefused" : "events.submit.refused", { reason: (e as ApiError).message }), (e as ApiError).code);
        }
        done = true;
      }
      try {
        // 同一次確認中先報名會綁定私人託管。只接受同一份核准、仍然私人且可送審的新權限版本。
        if (expected && choice.eventId && !bound) {
          const { workVisibility: latest } = await fetchWorkVisibility(roleId, token, DEFAULT_PROVIDER);
          if (!latest || latest.access !== "private" || latest.everPublic || latest.syncState !== "complete" ||
              latest.approvalRevision !== expected.approvalRevision || !latest.actions.includes("submit_review")) {
            throw new ApiError(409, t("workspace.submitConflict"), "visibility_operation_conflict");
          }
          bound = { policyRevision: latest.policyRevision, approvalRevision: latest.approvalRevision };
        }
        const result = await submit(bound);
        this.unfinished = false;
        return result;
      } catch (e) {
        // 內容鎖定的拒絕再送也一樣：只留伺服器自己的說明，不叫人再送一次
        if (event && !(e instanceof ApiError && e.code === "event_content_locked")) {
          left = t(uncertain(e) ? "events.submit.unknown" : "events.submit.left", { title: event.title });
          if (confirmState.current) confirmState.current.warning = left;
        }
        throw e;
      }
    },
  };
}

// ---- 站方管理（審核人可讀，只有應用管理員能改）----
/** 一屆的完整設定（形狀同 src/card-events.ts 的 CardEvent）。 */
export interface StaffEvent extends EventTimes {
  id: string; kind: EventKind; rehearsal: boolean; title: Localized; intro: Localized;
  bannerKey: string | null; perAuthor: number; groups: { no: number; releaseAt: number }[]; revision: number;
}
export interface StaffEventInput {
  id: string; kind: EventKind; title: Localized; intro: Localized; bannerKey: string | null;
  signupFrom: number | null; signupUntil: number | null; contentUntil: number | null; contentResumeAt?: number | null; perAuthor: number; scoreDays: number; groups: { no: number; releaseAt: number | null }[];
}
/**
 * 站方看一張參賽卡（形狀同 src/card-events.ts 的 StaffEntry）。name 是 null：沒有可用的卡名、看的人不能看，或卡已經不在了。
 * hidden：審核員刪了、還能復原；purged：已清除；deleted：作者刪了；removed：已移出這一屆。
 */
export interface StaffEntry {
  roleId: string; cardId: string | null; name: string | null; author: string; adult: boolean; adultHidden?: true; review: MyEntry["review"]; group: number | null;
  updateCredits?: number; autoStatus?: string; waitsUntil?: number;
  state: "entered" | "hidden" | "purged" | "deleted" | "removed";
}
export interface StaffEventDetail { canEdit: boolean; event: StaffEvent; entries: StaffEntry[] }
/** 400 event_invalid 帶的欄位，讓表單把那一格標出來。 */
export class EventError extends ApiError {
  constructor(status: number, message: string, code: string, readonly field: string) { super(status, message, code); }
}

export async function manage<T>(token: string, path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`${COMMUNITY_API}/review/card-events${path}?lang=${encodeURIComponent(String(i18n.global.locale.value))}`, {
    method, headers: { ...from(), ...authHeaders(token), ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const said = res.ok ? null : await res.clone().json().catch(() => null) as { field?: unknown } | null;
  return json<T>(res).catch((e) => {
    throw e instanceof ApiError && typeof said?.field === "string" ? new EventError(e.status, e.message, e.code, said.field) : e;
  });
}
export const fetchStaffEvents = (token: string) => manage<{ canEdit: boolean; items: StaffEvent[] }>(token, "");
export const fetchStaffEvent = (id: string, token: string) => manage<StaffEventDetail>(token, `/${encodeURIComponent(id)}`);
/** 沒給 expectedRevision 是建立草稿。 */
export const saveStaffEvent = (input: StaffEventInput, operationId: string, token: string, expectedRevision?: number) =>
  manage<StaffEvent>(token, "", "POST", { ...input, operationId, expectedRevision });
/** 這兩個的 expectedRevision 是畫面讀到的版本：之後有人改過就 409，不照舊畫面開啟、取消或分組。 */
export const setStaffEventState = (id: string, state: "open" | "cancelled", operationId: string, token: string, expectedRevision: number) =>
  manage<StaffEvent>(token, `/${encodeURIComponent(id)}/state`, "POST", { state, operationId, expectedRevision });
export const assignEventGroups = (id: string, items: { roleId: string; group: number | null }[], operationId: string, token: string, expectedRevision: number) =>
  manage<StaffEvent>(token, `/${encodeURIComponent(id)}/groups`, "PUT", { items, operationId, expectedRevision });
export const removeEventEntry = (id: string, roleId: string, reason: string, operationId: string, token: string, ban = false) =>
  manage<{ roleId: string }>(token, `/${encodeURIComponent(id)}/entries/${encodeURIComponent(roleId)}/state`, "POST", { state: "removed", reason, operationId, ban });
export type EntryAction = "grant_update" | "revoke_update" | "unban_entry";
export const manageEventEntry = (id: string, roleId: string, state: EntryAction, operationId: string, token: string) =>
  manage<{ roleId: string; updateCredits: number }>(token, `/${encodeURIComponent(id)}/entries/${encodeURIComponent(roleId)}/state`, "POST", { state, operationId });
