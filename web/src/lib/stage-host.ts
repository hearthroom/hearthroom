import { API_PROXY_PREFIX } from '../../../shared/api-proxy';
import { chatDraftRestoreReason } from "../../../shared/chat-draft-restore";
import { stageWayBack } from "../../../shared/stage-way-back";
import { servingRootOf } from '../../../shared/site-hosts';
import { track, track as reportEvent, trackMissingReplyBody } from "./track";
import { deviceToken } from "./reward-device";
/**
 * 舞台（Moonstage）的宿主接線。
 *
 * 對話畫布是 stage/（Moonstage 的 fork）當套件打進來的：`moonstage/stage`。它不認識本站的
 * 登入、路由、語系、對話框，全靠這裡把本站的東西接給它——token 從 session 拿、確認框走
 * ConfirmDialog（站規：不用原生彈窗）、導頁走 vue-router、語系跟站台同步、文案只補站台沒有的 key。
 *
 * 套件只裝一次（installMoonStage 內部也擋重複），畫布元件由 PlayPage 掛在自己的路由裡。
 * 播放器與字典使用動態 import，只在遊玩路由預載，不增加其他頁面的初始下載量。
 */
import type { App, Component } from "vue";
import { preloadStage } from "./stage-preload";
export { preloadStage } from "./stage-preload";
import { reactive } from "vue";
import type { Router } from "vue-router";
import { recordConversation } from '@/lib/library';
import { DEFAULT_PROVIDER, apiBaseOf, can, currentProvider, type ProviderId } from '@/lib/provider';
import type { Me } from '@/lib/api';
import { UPSTREAM_API } from "@/lib/config";
import { deleteCardSave, fetchCardSaves, registerPlayWindow, writeCardSave, fetchSandboxSources, putCardSave, replayCardSaves, writeCardSaveChecked } from "@/lib/api";
import { createSaveReplay, type SaveReplay } from "@/lib/save-replay";
import { confirmDialog } from "@/lib/confirm";
import { setReviewOmitted } from "@/lib/review-omitted";
import { askAdult } from "@/lib/adult-ask";
import { useAppearance } from "@/lib/appearance";
import { loginPath } from "@/lib/login-return";
import { dropManagedToken } from "@/lib/managed-auth";
import { restorePersisted } from "@/lib/oauth";
import { forgetVerifiedAccount } from "@/lib/connections";
import { applyLocale, contentLang, i18n } from "@/lib/i18n";
import { isPlayOnlyHost, mainSiteLinks, communityHost as communityHostForHistory } from "@/lib/site";
import { isStandalone } from "@/lib/pwa";
import { onStageSignOut, previousStageStorageScope, stageStorageScope } from "@/lib/stage-storage";
import { cardMicrophoneHost } from "@/lib/card-microphone";
import { playingCardOf } from "@/lib/sandbox-card";
import { showPlayModNotice } from "@/lib/play-mod-notice";
import { openPlayModDefaultNotice, openPlayModWindow, playModWindow, setPlayModScope } from "@/lib/play-mod-window";
import { playSocialHost } from "@/lib/play-social";
import { playShareHost } from "@/lib/play-share";
import { playSharedHost } from "@/lib/play-shared";
import { isAuthorPlaytest } from "@/lib/play-author";
import { playRoom } from "@/lib/play-room";
import { markStageContentReady } from "@/lib/stage-ready";
import { creditsRecovery, noteShortfallShown } from "@/lib/credits-recovery";
import { useCheckin } from "@/lib/checkin-store";
import { refreshPassProgress } from "@/lib/pass";
import { usePeriodPlans } from "@/lib/period-plan-store";
import { whole } from "@/lib/format";
import { topUpUrl } from "@/lib/topup";

/** The isolated shell resolves relative media against a different origin. */
function absolutePlayerAvatar(avatar: string): string {
  if (!avatar) return '';
  try { return new URL(avatar, window.location.href).href; }
  catch { return avatar; }
}

let lastCreditsLoad = 0;
let lastPlansLoad = 0;
import type { useSession } from "@/lib/session";

type Session = ReturnType<typeof useSession>;

/** 舞台丟出來的提示；PlayPage 畫在畫布上方，幾秒後自動消失。 */
export const stageToasts = reactive<{ list: { id: number; text: string; kind: string }[] }>({ list: [] });
let toastSeq = 0;
/** 回傳的函式提早收掉這則提示。 */
export function pushStageToast(text: string, kind = "info", durationMs?: number): () => void {
  if (!text) return () => {};
  const id = ++toastSeq;
  stageToasts.list.push({ id, text, kind });
  const defaultDuration = kind === "error" || kind === "warning" ? 5000 : 2800;
  const duration = typeof durationMs === "number" && Number.isFinite(durationMs) ? Math.min(10000, Math.max(1500,durationMs)) : defaultDuration;
  const close = () => { stageToasts.list = stageToasts.list.filter((t) => t.id !== id); };
  setTimeout(close, duration);
  return close;
}

/** 舞台丟出來、留到處理完的提示（可附一個動作）；PlayPage 畫在同一疊提示裡。 */
export const stageNotices = reactive<{ list: { id: number; text: string; actionLabel?: string; busy: boolean; run: () => Promise<void>; onDismiss?: () => void }[] }>({ list: [] });
function removeStageNotice(id: number): void {
  stageNotices.list = stageNotices.list.filter((n) => n.id !== id);
}
/** 玩家按了 ×。 */
export function dismissStageNotice(id: number): void {
  const notice = stageNotices.list.find((n) => n.id === id);
  removeStageNotice(id);
  notice?.onDismiss?.();
}
export function pushStageNotice(options: { text: string; onDismiss?: () => void; action?: { label: string; run: () => Promise<void> } }): () => void {
  const id = ++toastSeq;
  const run = async () => {
    const notice = stageNotices.list.find((n) => n.id === id);
    if (!notice || notice.busy || !options.action) return;
    notice.busy = true;
    try { await options.action.run(); } finally { notice.busy = false; }
  };
  stageNotices.list.push({ id, text: options.text, actionLabel: options.action?.label, busy: false, run, onDismiss: options.onDismiss });
  return () => removeStageNotice(id);
}

export interface StageDeps {
  app: App;
  router: Router;
  session: Session;
  provider?: ProviderId;
  accessToken?: () => Promise<string | null>;
  player?: Me | null;
  /** 目前所在頁的完整路徑，登入後要回到這裡。 */
  currentPath: () => string;
  currentRoleId?: () => string;
  workshopAllowed?: (roleId: string) => boolean;
  /** 站台的 locale 前綴工具（/zh-Hans/...）。 */
  lp: (path: string) => string;
  /**
   * 遊客（沒登入）在對話頁（owner 2026-10-10）：舞台只畫開場，不打要登入的請求；
   * 萬一有請求被拒也不把他送去登入頁。按下送出時叫 onSignInRequired，由對話頁在原地請他登入。
   */
  guest?: boolean;
  reviewId?: string;
  onSignInRequired?: () => void;
  /** 遊客在卡片介面裡觸發了要用 AI 的動作；要不要請他登入由對話頁決定。 */
  onAiSignInRequired?: () => void;
}

let stagePromise: Promise<Component> | null = null;
let stageIdentity: string | null = null;
/** 現在這一頁。宿主一份文件只裝一次，站內再進另一張卡時（新手導覽、匯入對話）不能還認第一頁。 */
let livePage: StageDeps | null = null;

/**
 * 舞台被供應商拒絕時問一次：手上這張 token 是不是已經被換掉了。
 * 託管模式會重用 token 幾分鐘（managed-auth.ts），另一台設備換綁後這裡拿的可能是舊的。
 * 丟掉快取再拿一次：拿到另一張回 true（呼叫端重新載入即可），同一張或拿不到回 false（真的要重新登入）。
 */
export async function recoverRejectedToken(provider: ProviderId, accessToken: () => Promise<string | null>): Promise<boolean> {
  const rejected = restorePersisted(provider)?.accessToken;
  dropManagedToken(provider, rejected);
  forgetVerifiedAccount(provider);
  const fresh = await accessToken().catch(() => null);
  return !!fresh && !!rejected && fresh !== rejected;
}

/** 殼網址要用的卡號：只認遊玩頁從伺服器解析出的那一組 roleId→卡號，對不上就回 null。 */
export interface SandboxCardOf { (roleId: string): string | null }

/** 問伺服器玩過哪些版本最多等這麼久；等不到就只搬這一版（hello 在等它）。 */
const SOURCES_TIMEOUT_MS = 3000;

/** 這張卡哪些舊網址的資料搬過了（記在本站，按供應商與卡號）。 */
const MOVED_KEY = (provider: ProviderId, card: string) => `hearthroom-sandbox-moved:${provider}:${card}`;
function movedOrigins(provider: ProviderId, card: string): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(MOVED_KEY(provider, card)) ?? "[]");
    return new Set(Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : []);
  } catch { return new Set(); }
}

const safeLocalStorage = (): Storage | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };

/**
 * 新版沙箱卡的殼在哪裡。正式站每張卡一個子網域 `c<卡號>.hearthroom.club`（Worker 出殼頁、補 CSP）：
 * 草稿試玩、審核與各公開版共用，過審換版不換網址，作者存在 localStorage 的東西才留得住。
 * 卡與卡仍各自一個網址。對不到卡號（還在解析、唯讀紀錄只剩 roleId）就退回舊的 `c<roleId>`，一樣只給這一版用。
 * 本機開發或別的主機上沒有那些子網域，退回不透明 origin 載同源的 /sandbox/index.html
 * （前端 build 會把上游的殼複製到 web/public/sandbox/）。
 *
 * 以前每一版一個 `c<roleId>`：legacy 列出這張卡、這位玩家玩過的舊版網址，舞台在掛殼前把那邊的
 * localStorage 搬過來（只搬新網址還沒有的 key），搬過的記下不再開。
 */
export function sandboxOptions(hostname: string, session: Pick<Session, 'accessToken'>, provider: ProviderId = currentProvider(), guest = false, review = false, cardOf: SandboxCardOf = () => null) {
  // 卡片 App 網域（play.<站台>）也在同一個 zone 底下，殼子網域一樣用得到
  const root = servingRootOf(hostname);
  const production = !!root;
  const token = () => session.accessToken();
  let lastToken: string | null = null;
  const withToken = async <T>(fn: (t: string) => Promise<T>): Promise<T> => {
    const t = await token();
    if (!t) throw new Error("not signed in");
    lastToken = t;
    return fn(t);
  };
  // 進頁只讀一次存檔，讀不到的話這張卡整場都不能存檔：站方暫時答不出來（5xx）就再試兩次。
  const retrySavesRead = async <T>(first: Promise<T>, again: () => Promise<T>): Promise<T> => {
    let attempt = first;
    for (const wait of [400, 1200]) {
      try { return await attempt; }
      catch (e) {
        if (!(Number((e as { status?: unknown })?.status) >= 500)) throw e;
        await new Promise((done) => setTimeout(done, wait));
        attempt = again();
      }
    }
    return attempt;
  };
  // 只保留這次啟動的一份存檔；握手消耗後不再快取。憑證、卡片及期限都要吻合。
  type Prefetch = { roleId: string; token: string; started: number; value: ReturnType<typeof fetchCardSaves> };
  let pending: Prefetch | null = null;
  let generation = 0;
  let registered: { roleId: string; value: Awaited<ReturnType<typeof fetchCardSaves>> } | null = null;
  const invalidate = () => { generation++; pending = null; registered = null; };
  // 同一頁離開再進同一張卡：上一次的存檔可能還在路上，這時讀到的是舊的，卡片接著存就把剛存的那筆蓋掉。
  // 所以讀之前先等它們有結果（成敗都算）；一直沒有結果也最多等 4 秒，不能讓卡片打不開。
  const writing = new Map<string, Set<Promise<unknown>>>();
  const track = <T>(roleId: string, write: Promise<T>): Promise<T> => {
    const sent = writing.get(roleId) ?? new Set();
    writing.set(roleId, sent.add(write));
    const done = () => { sent.delete(write); if (!sent.size && writing.get(roleId) === sent) writing.delete(roleId); };
    write.then(done, done);
    return write;
  };
  const sayIfSlow = async <T>(work: Promise<T>): Promise<T> => {
    let close = () => {};
    const slow = setTimeout(() => { close = pushStageToast(i18n.global.t('play.readingSave'), 'info', 5000); }, 1000);
    try { return await work; } finally { clearTimeout(slow); close(); }
  };
  const written = async (roleId: string): Promise<void> => {
    const sent = writing.get(roleId);
    if (!sent) return;
    let limit: ReturnType<typeof setTimeout> | undefined;
    await sayIfSlow(Promise.race([Promise.allSettled([...sent]), new Promise((done) => { limit = setTimeout(done, 4000); })]));
    clearTimeout(limit);
  };
  // 離頁沒送完的存檔，下次打開時補（save-replay.ts）。遊客與審核沒有存檔，不建。
  const replay: SaveReplay | null = guest || review ? null : createSaveReplay({
    storage: safeLocalStorage(),
    locks: globalThis.navigator?.locks ?? null,
    // 離開的當下沒有時間再要憑證，用上一次的
    send: (roleId, pack, how) => "keepalive" in how
      ? (lastToken ? replayCardSaves(roleId, pack, how, lastToken, provider) : Promise.reject(new Error("not signed in")))
      : withToken((t) => replayCardSaves(roleId, pack, how, t, provider)),
    reread: (roleId) => withToken(async (t) => {
      const { saves, versions } = await fetchCardSaves(roleId, t, provider, true);
      if (!versions) throw new Error("saves came without versions");
      return { saves, versions };
    }),
    dropped: () => reportEvent("card_save_replay", { detail: "dropped" }),
  });
  if (replay) {
    window.addEventListener("pagehide", () => replay.leave());
    onStageSignOut(() => { lastToken = null; replay.forget(); });
  }
  const plainWrite = <T>(roleId: string, key: string, change: { value: unknown } | { remove: true }, send: (t: string, rev?: string) => Promise<T>): Promise<T> => {
    invalidate();
    const noted = replay?.write(roleId, key, change);
    const write = withToken((t) => send(t, noted?.rev));
    if (noted) write.then(() => noted.done(), (e) => noted.done(e ?? new Error("failed")));
    return track(roleId, write);
  };
  // 玩過哪些舊版本，掛殼時才問會讓卡片多等一趟；這個瀏覽器搬過這張卡就知道它是沙箱卡，跟存檔一起先問。
  // 沒搬過的不先問：一般卡用不到，不替它們多一次查詢。同一份只用一次，重新掛殼會重問。
  let sources: { roleId: string; token: string; value: Promise<string[]> } | null = null;
  const prefetchSources = (roleId: string, t: string) => {
    sources = null;
    const card = cardNumber(roleId);
    if (guest || !card || !movedOrigins(provider, card).size) return;
    const value = fetchSandboxSources(roleId, t, provider);
    value.catch(() => {});
    sources = { roleId, token: t, value };
  };
  const readSources = (roleId: string, t: string): Promise<string[]> => {
    const first = sources;
    sources = null;
    return first && first.roleId === roleId && first.token === t ? first.value : fetchSandboxSources(roleId, t, provider);
  };
  const prefetch = async (roleId: string): Promise<void> => {
    const version = ++generation;
    pending = null;
    try {
      const t = await token();
      if (!t || version !== generation) return;
      prefetchSources(roleId, t);
      const entry = { roleId, token: t, started: Date.now(), value: fetchCardSaves(roleId, t, provider) };
      pending = entry;
      try { await entry.value; }
      catch { if (pending === entry) pending = null; }
    } catch { /* 預取失敗由握手正常讀取重試，不以空存檔啟動。 */ }
  };
  // 子網域標籤：瀏覽器把主機名一律小寫，postMessage 的 origin 也是小寫，這裡先小寫才對得上；
  // 不合 DNS 標籤（只許 a-z 0-9 -，最長 62）的 roleId 退回同站 opaque 殼，不硬湊一個連不上的主機名。
  const label = (roleId: string): string | null => {
    const l = String(roleId).toLowerCase();
    return production && /^[a-z0-9-]{1,62}$/.test(l) ? l : null;
  };
  // 卡號標籤只收純數字：託管 roleId 是 36 字的 UUID，跟卡號的標籤長得不一樣，舊網址不會撞到別張卡的新網址。
  const cardNumber = (roleId: string): string | null => {
    const n = cardOf(roleId);
    return production && n && /^[1-9]\d{0,15}$/.test(n) ? n : null;
  };
  const stable = (roleId: string): string | null => cardNumber(roleId) ?? label(roleId);
  const shellOf = (l: string) => `https://c${l}.${root}/sandbox/`;
  const originOf = (l: string) => `https://c${l}.${root}`;
  // 沒附版本的寫入在這裡等；附版本的由舞台的 versioned-saves 等
  const readSaves = (roleId: string) => written(roleId).then(() => withToken((t) => {
    const entry = pending;
    invalidate();
    const first = entry && entry.roleId === roleId && entry.token === t && Date.now() - entry.started < 30_000
      ? entry.value : fetchCardSaves(roleId, t, provider);
    return retrySavesRead(first, () => fetchCardSaves(roleId, t, provider));
  })).then((read) => replay ? sayIfSlow(replay.opened(roleId, read)) : read);
  const reviewSaves=new Map<string,Record<string,unknown>>();
  return {
    prefetch: review ? async (_roleId:string)=>{} : prefetch,
    shellUrl: (roleId: string) => { const l = stable(roleId); return l ? shellOf(l) : "/sandbox/"; },
    origin: (roleId: string) => { const l = stable(roleId); return l ? originOf(l) : "null"; },
    // 審核員不搬（候選版的資料不帶進玩家的網址）。登入的玩家問伺服器他玩過這張卡的哪些版本（新到舊），
    // 再加上這一版自己的舊網址：玩過的紀錄可能沒記成（記錄請求失敗、當時是遊客），這一版的舊網址最常有資料。
    // 換成卡號網址之後才出的版本，它的舊網址是空的，只會多開一次（搬過就記下不再開）。
    legacy: async (roleId: string): Promise<{ shellUrl: string; origin: string }[]> => {
      const card = cardNumber(roleId);
      if (review || !card) return [];
      let played: string[] | null = null;
      if (!guest) {
        try {
          const t = await token();
          if (t) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            played = await Promise.race([
              readSources(roleId, t),
              new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SOURCES_TIMEOUT_MS); }),
            ]).finally(() => clearTimeout(timer));
          }
        } catch { /* 問不到就只搬這一版的 */ }
      }
      const moved = movedOrigins(provider, card);
      const labels = [...new Set([...(played ?? []), roleId])].map(label).filter((l): l is string => !!l && l !== card);
      return [...new Set(labels)].map(l => ({ shellUrl: shellOf(l), origin: originOf(l) })).filter(s => !moved.has(s.origin));
    },
    legacyDone: (roleId: string, origins: string[]) => {
      const card = cardNumber(roleId);
      if (!card || !origins.length) return;
      const moved = movedOrigins(provider, card);
      for (const o of origins) moved.add(o);
      try { localStorage.setItem(MOVED_KEY(provider, card), JSON.stringify([...moved].slice(-50))); } catch { /* 記不下：下次再搬一次，只寫沒有的 key */ }
    },
    // 遊客沒有存檔：讀到的是空的、寫的不留（沙箱卡照樣能從頭玩），不當錯誤丟給作者腳本。
    saves: review ? {
      load: async (roleId:string)=>structuredClone(reviewSaves.get(roleId)??{}),
      set: async (roleId:string,key:string,value:unknown)=>{const saved=reviewSaves.get(roleId)??{};saved[key]=structuredClone(value);reviewSaves.set(roleId,saved);},
      remove: async (roleId:string,key:string)=>{const saved=reviewSaves.get(roleId);if(saved)delete saved[key];},
      windows: {
        register: async (roleId: string) => structuredClone(reviewSaves.get(roleId) ?? {}),
        write: async (roleId: string, key: string, change: { value: unknown } | { remove: true }) => {
          const saved = reviewSaves.get(roleId) ?? {};
          if ("value" in change) saved[key] = structuredClone(change.value);
          else delete saved[key];
          reviewSaves.set(roleId, saved);
        },
      },
    } : guest ? {
      load: async (_roleId: string) => ({} as Record<string, unknown>),
      set: async (_roleId: string, _key: string, _value: unknown) => {},
      remove: async (_roleId: string, _key: string) => {},
      windows: { register: async () => ({} as Record<string, unknown>), write: async () => {} },
    } : {
      load: async (roleId: string) => (await readSaves(roleId)).saves,
      set: (roleId: string, key: string, value: unknown) => plainWrite(roleId, key, { value }, (t, rev) => putCardSave(roleId, key, value, t, provider, rev)),
      remove: (roleId: string, key: string) => plainWrite(roleId, key, { remove: true }, (t) => deleteCardSave(roleId, key, t, provider)),
      // 同一局一個視窗：登記與寫入都說出是哪段對話、哪個視窗（舞台的 canvas-play-window／canvas-play-saves）
      windows: {
        register: (roleId: string, conversationId: string, window: string, number: number) => withToken(async (t) => {
          invalidate();
          const snap = await registerPlayWindow(roleId, conversationId, window, number, t, provider);
          if (!snap) return null;
          registered = { roleId, value: snap };
          return snap.saves;
        }),
        write: (roleId: string, key: string, change: { value: unknown } | { remove: true }, writer: { conversationId: string | null; window?: string; seq?: number }) =>
          plainWrite(roleId, key, change, (t, rev) => (rev ? writeCardSave(roleId, key, change, writer, t, provider, rev) : writeCardSave(roleId, key, change, writer, t, provider))),
      },
      // 附版本的存檔：平台上那一格不是卡片看過的那一版就不寫（舞台的 versioned-saves 決定怎麼送）
      versions: {
        open: (roleId: string) => {
          const snap = registered;
          registered = null;
          if (snap && snap.roleId === roleId) return Promise.resolve(snap.value);
          return readSaves(roleId);
        },
        fresh: (roleId: string) => withToken(async (t) => {
          const { saves, versions } = await fetchCardSaves(roleId, t, provider, true);
          // 沒有版本就不知道寫了沒，不能當成每一格都是空的
          if (!versions) throw new Error("saves came without versions");
          return { saves, versions };
        }),
        write: (roleId: string, key: string, change: Parameters<typeof writeCardSaveChecked>[2], wanted: (string | null)[], options?: { keepalive?: boolean; writer?: { conversationId: string | null; window?: string; seq?: number } }) => {
          invalidate();
          replay?.versioned(roleId, key);
          const write = withToken((t) => writeCardSaveChecked(roleId, key, change, wanted, !!options?.keepalive, t, provider, options?.writer));
          write.then(({ versions }) => replay?.versioned(roleId, key, versions[key] ?? null), () => {});
          return write;
        },
      },
    },
  };
}

/** 載入並安裝舞台套件，回畫布元件。重複呼叫共用同一個 Promise。 */
export function ensureStage(page: StageDeps): Promise<Component> {
  const identity=(page.provider??currentProvider())+':'+(page.reviewId??'');
  if(stagePromise&&stageIdentity!==identity){
    window.location.assign(page.currentPath());
    return Promise.reject(new Error('stage_context_reloading'));
  }
  livePage = page;
  if (stagePromise) return stagePromise;
  stageIdentity=identity;
  const live = () => livePage ?? page;
  const deps: StageDeps = {
    ...page,
    currentPath: () => live().currentPath(),
    currentRoleId: page.currentRoleId && (() => live().currentRoleId?.() ?? ""),
    workshopAllowed: page.workshopAllowed && ((id) => !!live().workshopAllowed?.(id)),
    onSignInRequired: page.onSignInRequired && (() => live().onSignInRequired?.()),
    onAiSignInRequired: page.onAiSignInRequired && (() => live().onAiSignInRequired?.()),
  };
  stagePromise = (async () => {
    const provider = deps.provider ?? currentProvider();
    const accessToken = deps.accessToken ?? (() => deps.session.accessToken());
    // 卡號只認遊玩頁現在這張卡（lib/sandbox-card）；換卡途中對不上就退回 roleId 網址
    const sandbox = sandboxOptions(window.location.hostname, { accessToken }, provider, !!deps.guest, !!deps.reviewId, playingCardOf);
    let recovering = false;
    const initialRoleId = deps.currentRoleId?.();
    if (initialRoleId) void sandbox.prefetch(initialRoleId);
    // 套件的 CSS 之後再蓋站台的接線（styles/stage.css）：畫布的變數改接站台的 token，深淺與主題才跟得上
    const stage = await preloadStage();
    // 一般畫布與 sandbox 頁首經 uni.reLaunch 走 toEntry；navigateBack 則走 back。
    // 兩條都要回站內上一頁。history.length 也包含站外頁，不能單靠它決定。
    const backToPreviousOrCard = () => {
      const back = window.history.state?.back;
      let previousIsInternal = typeof back === 'string' && back.startsWith('/') && !back.startsWith('//');
      // 卡片頁的開始對話是整頁導航，新的 router 沒有 back，這時用 referrer 辨識來源。
      if (back == null && document.referrer) {
        try {
          const referrer = new URL(document.referrer);
          const root = servingRootOf(location.hostname);
          previousIsInternal = referrer.origin === location.origin
            || (referrer.protocol === 'https:' && !!root && servingRootOf(referrer.hostname) === root);
        } catch { /* 無法辨識來源就回卡片頁。 */ }
      }
      if (window.history.length > 1 && previousIsInternal) { deps.router.back(); return; }
      // PlayPage 在掛舞台前已將 roleId 正規化成卡號；讀即時路徑也涵蓋站內換卡。
      const path = deps.currentPath().split(/[?#]/)[0];
      const card = path.split('/').filter(Boolean).at(-1) ?? '';
      const links = mainSiteLinks({ locale: String(i18n.global.locale.value), lp: deps.lp });
      const target = links.lp(`/cards/${card}`);
      if (isPlayOnlyHost()) window.location.assign(`${links.origin}${target}`);
      else void deps.router.push(target);
    };
    const host = stage.browserHost({
      stageWayBack: true,
      microphone: cardMicrophoneHost({
        account: () => deps.session.me?.accountNumId ?? null,
        t: (key) => i18n.global.t(key), toast: (text) => pushStageToast(text, 'warning'), notice: pushStageNotice,
      }),
      ...(!deps.guest && !deps.reviewId ? { observeMissingReplyBody: trackMissingReplyBody } : {}),
      ...(provider === DEFAULT_PROVIDER && !deps.guest && !deps.reviewId ? { chatDeviceToken: deviceToken } : {}),
      ...(provider === DEFAULT_PROVIDER && !deps.guest && !deps.reviewId && deps.workshopAllowed
        ? { workshopWindow: {
          allowed: deps.workshopAllowed,
          openDefaultNotice: (roleId, conversationId, noticeId, card) => {
            if (roleId !== deps.currentRoleId?.()) return false;
            if (!card?.sandbox) return openPlayModDefaultNotice(conversationId, noticeId);
            // 沙盒遊戲卡：短提示不擋遊戲，也不讓送出停下來等。
            void showPlayModNotice(conversationId, noticeId, accessToken);
            return false;
          },
        } } : {}),
      ...(deps.reviewId ? { reviewOmittedDefaults: setReviewOmitted } : {}),
      // 卡片要開分級較高的作者 DLC：由網站開聲明窗。沒登入不會走到這裡（舞台先擋）。
      confirmAdult: () => (deps.session.me ? askAdult() : Promise.resolve(false)),
      ui: {
        toast: (text, kind, durationMs) => pushStageToast(text, kind, durationMs),
        notice: pushStageNotice,
        confirm: (o) => confirmDialog({ title: o.title, message: o.content, confirmText: o.confirmText, cancelText: o.cancelText }),
        loading: () => {},
        // 手機的系統狀態列跟著頁面的 theme-color 塗色：對話頁上塗成舞台頂欄的實際底色（作者換配色會再叫），
        // 離開對話頁（null）還原成站台自己的底色。怎麼換才讓 iOS Safari 重新染色見 lib/appearance.ts。
        themeColor: (color) => {
          useAppearance().setChromeColor(color);
        },
        // 舞台第一次畫出內容：對話頁收掉蓋在上面的載入畫面（lib/stage-ready）
        contentReady: () => markStageContentReady(),
        // 積分不夠：今日任務還能拿多少、儲值（ui.md §7.2）。面板沒讀過或放久了就重讀，卡片跟著更新
        availableCredits: () => {
          const wallet = deps.session.wallet;
          if (!wallet || !Number.isFinite(wallet.score) || !Number.isFinite(wallet.tempScore)) return null;
          return wallet.score + wallet.tempScore;
        },
        creditsActions: (shortfall) => {
          const checkin = useCheckin();
          // 畫面每次重畫都會問一次：一分鐘最多讀一次，讀不到（獎勵沒開、限流）也不連續重試
          if (deps.session.me && !checkin.loading && !checkin.disabled && Date.now() - lastCreditsLoad > 60_000) { lastCreditsLoad = Date.now(); void checkin.load(); }
          noteShortfallShown(shortfall);
          // 畫布可能在卡片 App 網域上：那裡沒有簽到頁，連結一律回主站
          const site = mainSiteLinks({ locale: String(i18n.global.locale.value), lp: deps.lp });
          const plans = usePeriodPlans();
          if (deps.session.me && Date.now() - lastPlansLoad > 60_000) { lastPlansLoad = Date.now(); void plans.load(); }
          return creditsRecovery(checkin.panel, shortfall, {
            origin: site.origin, lp: site.lp, t: (k, p) => i18n.global.t(k, p ?? {}), whole,
            topUp: topUpUrl(`${site.origin}/`),
            plan: { offer: plans.offer, canPurchase: plans.loaded && !plans.failed ? (plans.mine?.canPurchase ?? true) : null },
          });
        },
      },
      nav: {
        toConversations: () => {
          if (isPlayOnlyHost()) window.location.assign(`https://${communityHostForHistory()}${deps.lp('/library?tab=conversations')}`);
          else void deps.router.push(deps.lp('/library?tab=conversations'));
        },
        ...(!deps.guest && !deps.reviewId && provider === DEFAULT_PROVIDER ? {
          toImportChat: (targetRoleId: string, jobId?: string) => {
            const cardId = playingCardOf(targetRoleId) || targetRoleId;
            const qs = jobId ? `?job=${encodeURIComponent(jobId)}` : '';
            const path = deps.lp(`/cards/${encodeURIComponent(cardId)}/import${qs}`);
            if (isPlayOnlyHost()) window.open(`https://${communityHostForHistory()}${path}`, '_blank', 'noopener');
            else void deps.router.push(path);
          },
        } : {}),
        back: backToPreviousOrCard,
        toEntry: backToPreviousOrCard,
        // 從主畫面圖示開進來的獨立卡片 App：沒有上一頁，舞台（頁首與沙箱殼的頁首）都不畫返回鍵
        canBack: () => !(isPlayOnlyHost() && isStandalone()),
        toLogin: (returnTo) => { void deps.router.push(deps.lp(loginPath(returnTo || deps.currentPath()))); },
        // 回覆偏好裡「管理我的預設」：站台有這一頁才給；卡片 App 網域上沒有站台頁面，到社群站開
        ...(can('presets') ? {
          toPresets: () => {
            if (isPlayOnlyHost()) window.location.assign(`https://${communityHostForHistory()}${deps.lp('/me/presets')}`);
            else void deps.router.push(deps.lp('/me/presets'));
          },
          // 選擇器「在網站查看內容」：開新分頁看預設詳情，玩家留在對話裡
          toPreset: (presetId: string) => {
            const path = deps.lp(`/presets/${encodeURIComponent(presetId)}`);
            window.open(isPlayOnlyHost() ? `https://${communityHostForHistory()}${path}` : path, "_blank", "noopener");
          },
        } : {}),
        // 長期指令面板裡「管理指令組」：站台有「長期指令」頁才給
        ...(can('instructions') ? {
          toInstructions: () => {
            if (isPlayOnlyHost()) window.location.assign(`https://${communityHostForHistory()}${deps.lp('/me/instructions')}`);
            else void deps.router.push(deps.lp('/me/instructions'));
          },
        } : {}),
      },
      locale: {
        get: () => i18n.global.locale.value,
        set: (code) => { void applyLocale(code); },
      },
      // 頁首的收藏與卡片資訊：收藏記在本站帳號上（跟卡片頁同一份），不是遊玩用的供應商帳號。
      card: playSocialHost({
        signedIn: () => !!deps.session.me,
        token: () => deps.session.accessToken(),
        lang: () => contentLang(i18n.global.locale.value),
      }),
      // 卡內分享情境（sdk.share／stage.share）：連結指回社群站的卡片頁，值由 PlayPage 設（lib/play-share）
      share: playShareHost({ links: () => mainSiteLinks({ locale: String(i18n.global.locale.value), lp: deps.lp }) }),
      // 卡片的共用狀態與分享回流（sdk.shared／stage.shared）：打本站 Worker，token 與供應商照這一局（lib/play-shared）
      shared: playSharedHost({ links: () => mainSiteLinks({ locale: String(i18n.global.locale.value), lp: deps.lp }) }),
      // ?sdkDebug=1 的除錯面板只給作者本人試玩（lib/play-author，PlayPage 驗過擁有權才設）
      authorPlaytest: (roleId: string) => isAuthorPlaytest(roleId),
      // 聯機房間：要登入、只在本站這一家；這一頁這張卡能不能用由 lib/play-room 決定
      ...(provider === DEFAULT_PROVIDER && !deps.guest && !deps.reviewId ? {
        cardContentBase: () => playRoom.contentBase(),
        rooms: { connect: (roleId, page, readdress) => playRoom.connect(stage.createRoomSocket, roleId, page, readdress) },
      } : {}),
    });
    const player = deps.player === undefined ? deps.session.me : deps.player;
    // 作者規則快取綁在這個帳號上（雜湊，不是帳號 ID）；沒登入就不存。登出時由 stage-storage 叫舞台清掉。
    const [storageScope, previousStorageScope] = await Promise.all([
      stageStorageScope(provider, player), previousStageStorageScope(player),
    ]);
    const startedConversations = new Set<string>();
    if (host.workshopWindow) {
      const scope = (payload: unknown) => {
        const target = payload as { roleId?: unknown; conversationId?: unknown; trialWorkshopId?: unknown; showCapacity?: unknown } | null;
        if (!target || target.roleId !== deps.currentRoleId?.() || typeof target.conversationId !== "string") return null;
        return {
          id: target.conversationId,
          trialWorkshopId: typeof target.trialWorkshopId === "string" ? target.trialWorkshopId : "",
          showCapacity: typeof target.showCapacity === "function" ? target.showCapacity as () => void : undefined,
        };
      };
      host.events.on("workshopWindowScope", event => {
        const target = scope(event);
        if (target) setPlayModScope(target.id);
      });
      host.events.on("workshopWindowOpen", event => {
        const target = scope(event);
        if (target) openPlayModWindow(target.id, target.trialWorkshopId, target.showCapacity);
      });
      host.events.on("workshopTurnAccepted", event => {
        if (scope(event)?.id === playModWindow.conversationId) playModWindow.acceptedTurn++;
      });
      host.events.on("workshopSettingsChanged", event => {
        if (scope(event)?.id === playModWindow.conversationId) playModWindow.settingsChanged++;
      });
    }
    if (!deps.guest && !deps.reviewId) {
      host.events.on("chatDraftRestored", (payload: unknown) => {
        const detail = chatDraftRestoreReason(payload);
        if (detail) track("chat_draft_restored", { detail, ok: false });
      });
      host.events.on("stageLeftFull", (payload: unknown) => {
        const detail = stageWayBack(payload);
        if (detail) track("stage_left_full", { detail });
      });
    }
    host.events.on('conversationActivity', async (payload: unknown) => {
      if(deps.reviewId)return;
      const activity = payload as { roleId?: unknown; conversationId?: unknown } | null;
      const conversationId = activity?.conversationId;
      const path = deps.currentPath().split('?')[0] || '';
      const roleId = deps.currentRoleId?.() ?? path.match(/\/play\/([^/]+)\/?$/)?.[1];
      if (typeof conversationId !== 'string' || !conversationId || !roleId || activity?.roleId !== decodeURIComponent(roleId)) return;
      void deps.session.refreshWallet?.();
      if (!deps.guest && !isPlayOnlyHost() && provider === currentProvider()) refreshPassProgress(deps.session, player?.accountNumId);
      try {
        const token = await accessToken();
        if (!token) throw new Error('unauthorized');
        const recorded = await recordConversation(token, provider, decodeURIComponent(roleId), conversationId);
        if (!startedConversations.has(conversationId)) {
          startedConversations.add(conversationId);
          track("chat_start");
          if (recorded?.first) track("first_chat");
        }
      } catch { pushStageToast(i18n.global.t('library.recordFailed'), 'error'); }
    });
    await stage.installMoonStage(deps.app, {
      host,
      auth: {
        getAccessToken: accessToken,
        onUnauthorized: () => {
          // 遊客本來就沒有可以換的 token：被拒的請求就讓它失敗，不把他從這張卡帶走。
          if (deps.guest || recovering) return;
          recovering = true;
          void recoverRejectedToken(provider, accessToken).then((replaced) => {
            if (replaced) { window.location.reload(); return; }
            recovering = false;
            void deps.router.push(deps.lp(loginPath(deps.currentPath())));
          });
        },
        ...(deps.onSignInRequired ? { onSignInRequired: deps.onSignInRequired } : {}),
        ...(deps.onAiSignInRequired ? { onAiSignInRequired: deps.onAiSignInRequired } : {}),
        // 畫布送訊息前看的是「有沒有登入的人」；遊客沒有，送出時舞台會叫 onSignInRequired
        user: player
          ? { id: String(player.accountNumId), nickName: player.nickName, avatar: absolutePlayerAvatar(player.avatar) }
          : undefined,
        storageScope,
        previousStorageScope,
      },
      api: { base: deps.reviewId ? new URL(`${API_PROXY_PREFIX}/reviews/${encodeURIComponent(deps.reviewId)}`,window.location.origin).href : provider === currentProvider() ? UPSTREAM_API : apiBaseOf(provider) },
      i18n: i18n.global,
      sandbox,
    });
    onStageSignOut(() => stage.clearAuthorRuleStorage?.());
    return stage.MoonStage;
  })();
  stagePromise.catch(() => { stagePromise = null; stageIdentity=null; });
  return stagePromise;
}

/** 切語言後站台會整份換掉該語言的文案表，舞台的 key 要再補一次。 */
export async function remergeStageMessages(): Promise<void> {
  if (!stagePromise) return;
  const stage = await import("moonstage/stage");
  stage.mergeStageMessages(i18n.global);
}
