/**
 * 遊玩頁接上聯機房間：卡片的 sdk.room 要開房、進房、去下一間時，由這裡向主站要入場券、連線，並把房間的狀態交給平台面板。
 *
 * 一頁屬於哪一間房記在網址的 ?room=<邀請碼>，重新整理還回得來。這一頁載的卡片內容要跟房間同一版：
 * 自己開的房間由主站比對過，留在原頁；加入別人的、或換到版本不同的下一間，就整頁重新載入那一版。
 * 房間裡只有卡片內容向房間要（contentBase），玩家自己的聊天與設定照舊。
 */
import { playModWindow } from "./play-mod-window";
import { shallowRef } from "vue";
import { ROOM_CODE_RE, roomApiProxyBase } from "../../../shared/room-proxy";
import { ApiError } from "./api";
import { communityRequest } from "./community";
import { roomAiOpen, roomsDecided, roomsOpen, roomsPending } from "./features";
import { FUNDING_WAIT_MS, postRoomAsk, type RoomAskNotice } from "./room-funding";
import type { RoomPass } from "./room-invite";
import type { RoomPanelHost, RoomPanelInfo, RoomPanelMember, RoomPanelName, RoomPanelState } from "./rooms";

// ---- 舞台那一側的型別（上游 common/room.ts、room-socket.ts），只寫這裡用得到的 ----
export type RoomFrame =
  | { t: "sync"; now: number; info: RoomPanelInfo & { code: string }; members: RoomPanelMember[]; lead: { id: string | null }; ai?: { status: string; siteOpen?: true } }
  | { t: "room"; info: RoomPanelInfo & { code: string }; members: RoomPanelMember[] }
  | { t: "lead"; lead: { id: string | null } }
  | { t: "end"; reason: string; next?: string }
  /** 支付狀態變了；只有平台收得到，不交給卡片。 */
  | { t: "pay"; roomId: string; revision: number }
  | { t: "ai"; ai: { status: string; siteOpen?: true } }
  | { t: "re" | "data" | "msg" };
export interface RoomSink { personal?(): void; frame(frame: RoomFrame): void; connection(now: "online" | "reconnecting" | "replaced"): void }
export type RoomRequest = { create: unknown } | { join: { code: string | null; spectator: boolean } };
export interface RoomPort {
  pending(): "invite" | "rejoin" | null;
  open(request: RoomRequest, sink: RoomSink, admitted: () => Promise<void>): Promise<void>;
  post(frame: unknown): void;
  next(options: unknown): Promise<{ code: string }>;
  close(): void;
  link(code: string): string | null;
  panel(panel: RoomPanelName, memberId: string | null): boolean | Promise<boolean>;
  stalled(on: boolean): void;
  /** 要不要跟卡片說這裡能開房；殼開始前才問。 */
  offered?(): boolean;
  /** 這裡接得了房間共同 AI；這張卡有沒有宣告由舞台判斷。 */
  ai?(): boolean;
  /** 重新載入平常的這一頁。 */
  goSolo?(): void;
  /** 本人提問：補上房間編號與登入送到計費伺服器。 */
  personal?(context?: string): boolean;
  waitFunding?(): Promise<boolean>;
  askPost?(path: "/ask" | "/ask/stop", body: Record<string, unknown>, signal: AbortSignal, accepted?: boolean): Promise<Response>;
  asked?(notice: RoomAskNotice): void;
}
type PlatformFrame = { t: "room"; act: "end" } | { t: "room"; act: "remove"; to: string } | { t: "room"; act: "update"; set: { locked: boolean } };
export interface RoomSocket extends RoomPort { hidden(hidden: boolean): void; stop(): void; ask(frame: PlatformFrame): Promise<void> }
export interface RoomSocketDeps {
  pending: RoomPort["pending"]; link: RoomPort["link"]; panel: RoomPort["panel"];
  enter(request: RoomRequest, resume?: number): Promise<RoomPass>;
  next(code: string, options: unknown): Promise<{ code: string }>;
}
/** 畫布現在裝著哪一份內容；沒有 workshopHash＝說不準。 */
export interface LoadedPage { workshopHash?: string; assetVersion?: number }

/** 舞台幫忙改網址：它為了返回鍵多墊的幾格瀏覽紀錄先收掉，改好再墊回來。直接改只改得到最上面一格，重新整理會退回底下的舊網址。 */
export type Readdress = (change: () => void | Promise<void>) => Promise<void>;

/** 房間要的那一版卡片（GET /v1/rooms/:code/card），只有房裡的人讀得到。 */
export interface RoomCard { cardNumber: string; roleId: string; version: string; name: string }
export async function fetchRoomCard(code: string, token: string): Promise<RoomCard> {
  const { cardNumber, roleId, version, roleDetail } = await communityRequest<{ cardNumber: string; roleId: string; version: string; roleDetail?: { roleName?: unknown } }>(`/rooms/${encodeURIComponent(code)}/card`, token);
  return { cardNumber, roleId, version, name: typeof roleDetail?.roleName === "string" ? roleDetail.roleName : "" };
}
/** 網址上的邀請碼；格式不對就當沒有。 */
export function roomCodeOf(raw: unknown): string | null {
  const code = typeof raw === "string" ? raw.toUpperCase() : "";
  return ROOM_CODE_RE.test(code) ? code : null;
}

/** 平台面板露出來的方法（RoomPanels.vue）。 */
export interface RoomPanelsRef {
  open(panel: RoomPanelName, memberId?: string | null): boolean | Promise<boolean>;
  waitFunding?(ms?: number): Promise<boolean>;
  showRestricted(until: number): void;
  showBlockedExtensions?(names: string[]): void;
  showWithdrawn(): void;
  /** 本人提問問得怎樣，只有他自己這一頁知道。 */
  asked?(notice: RoomAskNotice): void;
}
/** 遊玩頁現在這張卡。 */
export interface PlayRoomPage {
  roleId: string;
  number: string;
  cardName: string;
  /** 這一頁載的是哪一間房的內容；平常的頁面是 null。invited：從邀請頁過來、還沒進過。 */
  room: { code: string; version: string; invited: boolean } | null;
  token(): Promise<string | null>;
  /** 邀請連結。 */
  link(code: string): string;
  /** 把網址換成在這間房裡（或不在任何一間），不重新載入。先記下這一格瀏覽紀錄選的存檔，回傳真正去改的那一步。 */
  mark(code: string | null): () => Promise<void>;
  /** 整頁載入這間房的版本；null 是平常的頁面。 */
  load(code: string | null): void;
}

const KNOWN = new Set(["NOT_SUPPORTED", "INVALID_ARGS", "RATE_LIMITED", "NETWORK", "CONFLICT", "ROOM_UNAVAILABLE", "ROOM_FULL", "VERSION_MISMATCH", "NOT_ALLOWED"]);
const failure = (code: string, data?: Record<string, unknown>) => Object.assign(new Error(code), { code }, data ? { data } : {});

/** 聯機房間對這個人開不開：null＝還沒問到。 */
export interface RoomGate { open(): boolean | null; decided(): Promise<boolean>; /** 這個站接了房間共同 AI。 */ ai(): boolean }

/** 本人提問遇到還沒開局時多試幾次、隔多久；跟支付面板一樣。 */
const ASK_TRIES = 5, ASK_WAIT_MS = 1_000;

export function createPlayRoom(gate: RoomGate) {
  let page: PlayRoomPage | null = null;
  let readdress: Readdress = async (change) => change();
  let socket: RoomSocket | null = null;
  /** 這一頁屬於哪一間房。 */
  let bound: string | null = null;
  /** 這一頁載的內容是哪一版；平常載入的不知道，是 null。 */
  let version: string | null = null;
  let invited = false;
  /** 畫面上那份狀態是第幾次進房的；換房間時舊的那間還會收到幾則。 */
  let shown = 0;
  let opens = 0;
  /** 已經確定進得去下一間，正在離開原本那一間：它的結束不算離開房間。 */
  let moving = false;
  let skew = 0;
  /** 房間開出來的下一間。 */
  const onwards = new Set<string>();
  /** 這一次進房拿到的；重連拿的不算，它可能在換房間的途中才回來。 */
  let lastPass: RoomPass | null = null;
  /** 這一間房本身開了共同 AI（分組測試中非分組好友進到分組房主的房間也能用）。 */
  let roomHasAi = false;
  let siteOpen = false;
  let personalSink: RoomSink | null = null;
  let personal = new Set<string>();
  let personalLink: RoomPanelState["funding"] = null;
  function updatePersonal(ids: string[]) {
    const next = new Set(ids.filter(id => typeof id === "string" && id.trim()));
    if (next.size === personal.size && [...next].every(id => personal.has(id))) return;
    personal = next;
    personalSink?.personal?.();
  }
  function clearRoom() {
    state.value = null; roomHasAi = siteOpen = false;
    personalSink = null; personalLink = null;
    personal.clear();
  }

  const state = shallowRef<RoomPanelState | null>(null);
  const panels = shallowRef<RoomPanelsRef | null>(null);
  /** 卡片開始用房間了，才載入平台面板；沒用到房間的卡不多下載。 */
  const wanted = shallowRef(false);
  let arrived: Array<{ done(ref: RoomPanelsRef): void; fail(err: Error): void }> = [];
  const panel = (ms?: number) => panels.value ? Promise.resolve(panels.value) : new Promise<RoomPanelsRef>((done, fail) => {
    const entry = { done: (ref: RoomPanelsRef) => { clearTimeout(timer); done(ref); },
      fail: (err: Error) => { clearTimeout(timer); fail(err); } };
    const timer = ms === undefined ? undefined : setTimeout(() => {
      arrived = arrived.filter(one => one !== entry);
      fail(failure("NETWORK"));
    }, ms);
    arrived.push(entry);
    wanted.value = true;
  });
  /** 面板下載和本人狀態共用一段等待時間，逾時就撤掉這次動作。 */
  async function readyPanel() {
    const code = state.value?.code, round = shown;
    if (!code) return null;
    const until = Date.now() + FUNDING_WAIT_MS;
    const ref = await panel(FUNDING_WAIT_MS).catch(() => null);
    const left = until - Date.now();
    if (!ref || left <= 0 || shown !== round || state.value?.code !== code || !await ref.waitFunding?.(left)) return null;
    return panels.value === ref && shown === round && state.value?.code === code ? ref : null;
  }
  /** 面板在畫面上才做；載不到就算了。 */
  const tell = (act: (ref: RoomPanelsRef) => void) => { void panel().then(act, () => {}); };

  async function call<T>(path: string, body?: unknown): Promise<T> {
    let told: Record<string, unknown> = {};
    try {
      const token = await page?.token();
      if (!token) throw failure("NOT_ALLOWED");
      return await communityRequest<T>(path, token, body === undefined ? "GET" : "POST", body, undefined, (result) => { told = result; });
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (!(err instanceof ApiError)) throw code === "NOT_ALLOWED" ? err : failure("NETWORK");
      if (typeof told.until === "number") tell((ref) => ref.showRestricted(told.until as number));
      if (Array.isArray(told.blockedExtensions)) {
        const names = told.blockedExtensions
          .map((x) => (x && typeof x === "object" && typeof (x as { name?: unknown }).name === "string" ? (x as { name: string }).name.trim() : ""))
          .filter(Boolean);
        if (names.length) tell((ref) => ref.showBlockedExtensions?.(names));
      }
      throw failure(typeof code === "string" && KNOWN.has(code) ? code : err.status === 429 ? "RATE_LIMITED" : err.status >= 500 ? "NETWORK" : "NOT_SUPPORTED", told);
    }
  }

  /** 改網址或換掉這一頁；輪到時已經不在這一頁就算了。 */
  const address = (at: PlayRoomPage, change: () => void | Promise<void>) => { void readdress(() => page === at ? change() : undefined).catch(() => {}); };
  /** 整頁換掉：不會回來了，所以不結束，舞台也就不再墊紀錄。 */
  const load = (at: PlayRoomPage, code: string | null) => address(at, () => { at.load(code); return new Promise(() => {}); });
  const bind = (code: string | null) => {
    if (bound === code) return;
    bound = code;
    invited = false;
    if (page) address(page, page.mark(code));
  };

  /** 房間說的事照樣交給卡片，同時留一份給平台面板。 */
  function watch(sink: RoomSink, mine: number): RoomSink {
    const set = (next: Partial<RoomPanelState>) => { if (state.value) state.value = { ...state.value, ...next }; };
    return {
      connection(now) {
        // 被別的視窗接手：這一頁不能再管這間房，面板收起來；拿回來時會收到完整狀態
        if (mine === shown && now === "replaced") { clearRoom(); }
        const link = state.value?.funding;
        if (mine === shown && now === "reconnecting" && link) {
          set({ funding: { ...link, reconnecting: true } });
        }
        sink.connection(now);
      },
      frame(frame: RoomFrame) {
        if (mine === shown) {
          if (frame.t === "sync") {
            skew = frame.now - Date.now();
            const { code } = frame.info;
            const prev = state.value?.code === code ? state.value : null;
            personalSink = sink;
            personal.clear();
            siteOpen = !!frame.ai && (frame.ai.status !== "off" || frame.ai.siteOpen === true);
            const nextAiOff = frame.ai?.status === "off";
            roomHasAi = frame.ai !== undefined || prev?.funding != null;
            // 連線已經恢復不代表本人狀態也已更新。重新取一次，即使支付版次沒變。
            const old = prev?.funding;
            const funding = old && (old.reconnecting || (prev.aiOff && !nextAiOff))
              ? { roomId: old.roomId, revision: old.revision } : old ?? null;
            // 房間裡還不能存檔，不請玩家存
            state.value = { code, url: page?.link(code) ?? null, cardName: page?.cardName ?? "", hasSaves: false, info: frame.info, members: frame.members, leadId: frame.lead.id, funding, aiOff: roomHasAi ? nextAiOff : undefined };
          } else if (frame.t === "room") set({ info: frame.info, members: frame.members });
          else if (frame.t === "pay") {
            roomHasAi = true;
            set({ funding: { roomId: frame.roomId, revision: frame.revision }, aiOff: state.value?.aiOff ?? false });
          } else if (frame.t === "ai") {
            roomHasAi = true;
            const wasOpen = siteOpen;
            siteOpen = frame.ai.status !== "off" || frame.ai.siteOpen === true;
            if (!siteOpen) personal.clear();
            const wasOff = state.value?.aiOff === true;
            const nextOff = frame.ai.status === "off";
            // 關掉時維持 funding 不清掉（付款人仍看得到「停止支付」）；重新打開時給新物件讓面板重讀 /state
            set({
              aiOff: nextOff,
              ...(((wasOff && !nextOff) || (!wasOpen && siteOpen)) && state.value?.funding ? { funding: { ...state.value.funding } } : {}),
            });
          } else if (frame.t === "lead") set({ leadId: frame.lead.id });
          else if (frame.t === "end") {
            clearRoom();
            if (!moving) {
              bind(null);
              if (frame.reason === "withdrawn") tell((ref) => ref.showWithdrawn());
            }
          }
        }
        // 卡片的橋接本來就不認得這一種；這裡先擋下，房間編號不往卡片那邊走
        if (frame.t !== "pay") sink.frame(frame);
      },
    };
  }

  function connect(create: (deps: RoomSocketDeps) => RoomSocket, roleId: string, loaded: () => LoadedPage, around: Readdress = async (change) => change()): RoomPort | null {
    if (!page || page.roleId !== roleId || gate.open() === false) return null;
    const at = page;
    readdress = around;
    const line = create({
      pending: () => (bound ? invited ? "invite" : "rejoin" : null),
      link: (code) => at.link(code),
      panel: (name, memberId) => {
        if (name !== "payment" || panels.value) return panels.value?.open(name, memberId) ?? false;
        return readyPanel().then(ref => ref?.open(name, memberId) ?? false);
      },
      async enter(request, resume): Promise<RoomPass> {
        if ("create" in request) {
          const now = loaded();
          // 只傳舞台目前的對話範圍，啟用清單由主站向 Provider 核對。
          const conversationId = !at.room && !version && playModWindow.conversationId;
          lastPass = await call<RoomPass>("/rooms", {
            card: at.number, options: request.create,
            page: { roleId, ...now, ...(version ? { version } : {}), ...(conversationId ? { conversationId } : {}) },
          });
          // 主站比對過這一頁載的就是目前這一版；說不準裝了哪些擴充的就重新載入
          if (now.workshopHash !== undefined) version = lastPass.version;
          return lastPass;
        }
        const code = request.join.code ?? bound;
        if (!code) throw failure("ROOM_UNAVAILABLE");
        try {
          const pass = await call<RoomPass>(`/rooms/${code}/enter`, { card: at.number, spectator: request.join.spectator, ...(resume === undefined ? {} : { resume }) });
          if (resume === undefined) {
            lastPass = pass;
            // 平常載入的這一頁有玩家自己的對話：去卡片指定的別間一定整頁重載，開過房、版本一樣也不例外
            if (!at.room && code !== bound && !onwards.has(code)) version = null;
          }
          return pass;
        } catch (err) {
          // 這一頁在等的那一間已經沒有了；斷線重連的由連線那一層說結束
          if (resume === undefined && code === bound && !state.value && (err as { code?: string }).code === "ROOM_UNAVAILABLE") bind(null);
          throw err;
        }
      },
      next: async (code, options) => { const made = await call<{ code: string }>(`/rooms/${code}/next`, { options }); onwards.add(made.code); return made; },
    });
    socket?.stop();
    socket = line;
    line.hidden(document.hidden);
    return {
      pending: line.pending, link: line.link, panel: line.panel, post: line.post, next: line.next, stalled: line.stalled,
      // 還沒問到答案就先當沒有：寧可這次不出現，也不讓沒開放的人看到按了沒用的按鈕
      offered: () => gate.open() === true,
      ai: () => gate.ai() || roomHasAi,
      goSolo: () => load(at, null),
      personal: context => siteOpen && (context === undefined ? personal.size > 0 : personal.has(context)),
      waitFunding: async () => siteOpen && !!await readyPanel(),
      askPost,
      asked: (notice) => tell((ref) => ref.asked?.(notice)),
      async open(request, sink, admitted) {
        if (!(await gate.decided())) throw failure("NOT_SUPPORTED");
        wanted.value = true;
        // 沒有面板就邀不了人：載不下來時不開一間沒人進得來的房
        if ("create" in request) await panel();
        const mine = (opens += 1);
        let left = false;
        try {
          await line.open(request, watch(sink, mine), async () => {
            moving = true;
            await admitted();
            left = true;
            const pass = lastPass!;
            if (pass.version !== version) {
              load(at, pass.code);
              // 這一頁要換掉了，不再往下連
              await new Promise(() => {});
            }
            shown = mine;
            clearRoom();
            bind(pass.code);
            invited = false;
          });
        } catch (err) {
          // 已經離開原本那一間、新的卻沒連上：人還在新的那一間的名單上，留著網址讓他重新整理回得去
          if (left) { clearRoom(); }
          throw err;
        } finally { moving = false; }
      },
      close() { clearRoom(); line.close(); },
    };
  }

  /** 計費伺服器還不認得這間房時，請主站補開局再試。 */
  async function askPost(path: "/ask" | "/ask/stop", body: Record<string, unknown>, signal: AbortSignal, accepted?: boolean): Promise<Response> {
    const code = state.value?.code, round = shown;
    const context = (body.ai as { id?: string } | undefined)?.id;
    for (let tries = 0; ; tries += 1) {
      const now = state.value;
      let link = now && now.code === code ? now.funding : null;
      const token = link && await page?.token();
      // 取登入或重試時可能又斷線。尚未受理的每次送出都要核對當前資格，已受理的只續讀或停筆。
      if (path === "/ask" && !accepted && context) {
        if (siteOpen && personalLink !== state.value?.funding && !await readyPanel()) return new Response(null, { status: 408 });
        if (!siteOpen || !personal.has(context)) return new Response(JSON.stringify({ error: "room_funding_unavailable" }), { status: 404 });
        if (!personalLink || personalLink !== state.value?.funding) return new Response(null, { status: 408 });
        link = personalLink;
      }
      if (signal.aborted || shown !== round || code !== state.value?.code || (link && link.roomId !== state.value?.funding?.roomId)) throw failure("NETWORK");
      const res = link && token ? await postRoomAsk(token, path, link.roomId, body, signal) : null;
      if (path === "/ask" && res?.status === 404 && link && state.value?.funding === link &&
          (await res.clone().json().catch(() => null))?.error === "room_funding_unavailable" && state.value?.funding === link) {
        updatePersonal([]);
        state.value = { ...state.value, funding: { ...link } };
      }
      const early = res ? !res.ok && ((await res.clone().json().catch(() => null)) as { error?: unknown } | null)?.error === "room_funding_not_ready" : !link && !!now;
      if (!early || tries >= ASK_TRIES || path === "/ask/stop") return res ?? new Response(JSON.stringify({ error: "room_funding_unavailable" }), { status: 404 });
      if (!tries) await host.openFunding?.().catch(() => {});
      await new Promise((done) => { setTimeout(done, ASK_WAIT_MS); });
    }
  }

  const visible = () => socket?.hidden(document.hidden);
  const ask = (frame: Parameters<RoomSocket["ask"]>[0]) => socket ? socket.ask(frame) : Promise.reject(failure("NETWORK"));
  const host: RoomPanelHost = {
    get state() { return state.value; },
    now: () => Date.now() + skew,
    setLocked: (on: boolean) => ask({ t: "room", act: "update", set: { locked: on } }),
    remove: (memberId: string) => ask({ t: "room", act: "remove", to: memberId }),
    end: () => ask({ t: "room", act: "end" }),
    personal(link, ids) {
      if (siteOpen && state.value?.funding === link) { personalLink = link; updatePersonal(ids); }
    },
    openFunding: () => call(`/rooms/${state.value?.code}/ai`, {}),
  };

  return {
    /** 平台面板要不要掛上。 */
    wanted,
    host,
    connect,
    /** 換到這一頁的這張卡。 */
    enterPage(next: PlayRoomPage) {
      page = next;
      bound = next.room?.code ?? null;
      version = next.room?.version ?? null;
      invited = next.room?.invited ?? false;
      document.addEventListener("visibilitychange", visible);
    },
    leavePage() {
      document.removeEventListener("visibilitychange", visible);
      socket?.stop();
      socket = null; page = null; bound = null; version = null; invited = false;
      clearRoom(); this.panelsFailed();
    },
    setPanels(ref: RoomPanelsRef | null) {
      panels.value = ref;
      if (ref) for (const { done } of arrived.splice(0)) done(ref);
    },
    /** 面板載不下來：等著它的動作都算失敗，下次再試。 */
    panelsFailed() {
      wanted.value = false;
      for (const { fail } of arrived.splice(0)) fail(failure("NETWORK"));
    },
    /** 卡片內容改向哪裡要；不在房間裡是 null。 */
    contentBase(): string | null {
      const base = bound && roomApiProxyBase(bound);
      return base ? new URL(base, location.origin).href : null;
    },
    inRoom: () => bound !== null,
  };
}

/** 舞台一份文件只裝一次，所以這裡也只有一份；換卡時由遊玩頁換掉裡面的那一頁。 */
export const playRoom = createPlayRoom({ open: () => (roomsPending.value ? null : roomsOpen.value), decided: roomsDecided, ai: () => roomAiOpen.value });
