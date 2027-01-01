<script setup lang="ts">
/**
 * /play/:roleId — 在站內玩一張卡。
 *
 * 整頁交給舞台（stage/ 打成的 moonstage/stage 套件）：沒有站台的頁首頁尾（route.meta.bare），
 * 因為魅魔島那類卡靠全頁樣式換背景與輸入框，套上站台外框會打架。
 * 這頁只負責三件事：把套件載進來並接上宿主、把 roleId 交給畫布、畫舞台丟出來的提示。
 *
 * 遊客也進得來（owner 2026-10-10）：看開場、挑開場、點開場選項、打字都不用登入，按下送出那一刻
 * 才在原地彈登入框（GuestSignInSheet）。這時候他最想玩，登入（＝註冊）完回到同一頁，草稿還在。
 * 遊客只走公開的路：上架中的卡、本站這一家。續玩紀錄、審核、作者試玩、別家供應商照舊要先登入。
 */
import { computed, defineAsyncComponent, getCurrentInstance, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Component } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { playProvider } from '@/lib/play-context';
import { accountToken, connectAccount } from '@/lib/connections';
import { DEFAULT_PROVIDER, currentProvider, apiBaseOf, type ProviderId } from '@/lib/provider';
import { platformPath } from '@/lib/distribution';
import { ensurePlayAuthorization } from "@/lib/play-authorization";
import { keepThroughMove } from "@/lib/device-page";
import { pullFromMain, takeDrafts } from "@/lib/device-sync";
import { ensureStage, preloadStage, dismissStageNotice, remergeStageMessages, stageNotices, stageToasts } from "@/lib/stage-host";
import { setSandboxCard } from "@/lib/sandbox-card";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { contentLang, pageTitle } from "@/lib/i18n";
import { track } from "@/lib/track";
import { fetchCard, fetchMeAt, fetchRoleDetail } from "@/lib/api";
import { isRetryableServerError, retryOnceOnRetryable503, waitRetryableDelay } from "@/lib/retryable-error";
import { PlayConversationNotFound, resolvePlayCard } from "@/lib/play-card";
import { takeEarlyPlayCard } from "@/lib/play-early";
import { prefetchOpening } from "@/lib/play-opening";
import { fetchOwnedHistory } from "@/lib/owned-history";
import { authorPlaytest } from "@/lib/play-recovery";
import { loginPath } from "@/lib/login-return";
import { fetchRoomCard, playRoom, roomCodeOf, type RoomPanelsRef } from "@/lib/play-room";
import { roomsDecided } from "@/lib/features";
import { isManagedAuth } from "@/lib/managed-auth";
import { applyCardHead } from "@/lib/card-manifest";
import { requestInstallToast } from "@/lib/pwa";
import { communityHost, isDeviceHost, isPlayHost, isPlayOnlyHost, mainSiteLinks } from "@/lib/site";
import { playReportEntry, registerPlayCard } from "@/lib/play-social";
import { resolveShareToken, setPlayShare, setPlayShareRef, shareContextOf, shareTokenOf } from "@/lib/play-share";
import { setAuthorPlaytest } from "@/lib/play-author";
import { currentReferralCode } from "@/lib/share-ref";
import CardReportControl from "@/components/CardReportControl.vue";
import { reportTarget } from "@/lib/card-reports";
import type { CommunityCard } from "@/lib/types";
import PlayInfoPanel from "@/components/PlayInfoPanel.vue";
import PlayModWindow from "@/components/workshop/PlayModWindow.vue";
import AdultConsentDialog from "@/components/AdultConsentDialog.vue";
import { adultAsk, settleAdultAsk } from "@/lib/adult-ask";
import { reviewOmitted, setReviewOmitted } from "@/lib/review-omitted";
import { dismissPlayModNotice, managePlayModNotice, playModNotice } from "@/lib/play-mod-notice";
import { playModWindow, recordPlayModDefaultNotice, setPlayModScope } from "@/lib/play-mod-window";
import { fetchCardWorkshop, fetchPolicy } from "@/lib/workshop";
import ActionToast from "@/components/ActionToast.vue";
import GuestSignInSheet from "@/components/GuestSignInSheet.vue";
import PlayLoading from "@/components/PlayLoading.vue";
import AdultGate from "@/components/AdultGate.vue";
import RegionUnavailable from "@/components/RegionUnavailable.vue";
import { isRegionUnavailable } from "@/lib/country-region";
import { readPlayIntro, type PlayIntro } from "@/lib/play-intro";
import { stageContentSeq } from "@/lib/stage-ready";
import { displayName } from "@/lib/display-name";

const route = useRoute();
const router = useRouter();
const session = useSession();
const { locale, lp } = useLocalePath();
const { t, n } = useI18n();

const routeId = computed(() => String(route.params.roleId || ""));
const roleId = shallowRef("");
const reportCard = shallowRef<CommunityCard | null>(null);
const reportControl = shallowRef<InstanceType<typeof CardReportControl> | null>(null);
const reportOwn = computed(() => !!session.profile?.handle && session.profile.handle === reportCard.value?.author?.handle);
watch(() => {
  const control = reportControl.value;
  return roleId.value && control?.visible ? {
    roleId: roleId.value, label: control.entryLabel, open: () => { void control.open(); },
  } : null;
}, (entry) => { playReportEntry.value = entry; }, { flush: "sync" });

const workshopAllowed = shallowRef(false);
const workshopCard = shallowRef("");
const workshopToken = shallowRef<() => Promise<string | null>>(async () => null);
const workshopHref = computed(() => {
  if (!workshopCard.value) return "";
  const links = mainSiteLinks({ locale: String(locale.value), lp });
  return links.origin + links.lp(`/cards/${encodeURIComponent(workshopCard.value)}`) + "?tab=workshop";
});
function showWorkshopCapacity() {
  playModWindow.open = false;
  playModWindow.showCapacity?.();
}
const historyBootstrap = shallowRef<{conversationId?:string;resumeConversationId?:string;pointerRoleId?:string;readOnly?:boolean;reason?:string;title?:string}>({});
/**
 * 卡片工坊交給畫布的三個參數（interface-stage.md §6；畫布不讀網址）：
 *   wsCapacity=trigger  卡片頁放不下時選了「照樣開始」，畫布對這次進頁的對話寫一次容量選擇
 *   wsTrial、wsOpening  擴充作者從編輯頁開的試玩，只套這一個擴充的草稿
 * 進頁時記下來交給畫布；wsCapacity 是一次性的，交出去就從網址拿掉，重新整理不會再送（再送也只是同樣的選擇）。
 */
const queryText = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const workshopProps = shallowRef({ wsCapacity: queryText(route.query.wsCapacity), wsTrial: queryText(route.query.wsTrial), wsOpening: queryText(route.query.wsOpening) });
if (workshopProps.value.wsCapacity) keepThroughMove({ wsCapacity: workshopProps.value.wsCapacity });
if (workshopProps.value.wsCapacity) void router.replace({ query: { ...route.query, wsCapacity: undefined }, hash: route.hash });
const Stage = shallowRef<Component | null>(null);
const error = shallowRef("");
const retryableError = shallowRef(false);
const authorDraftHref = shallowRef("");
const conversationMissing = shallowRef(false);
const reopenCard = computed(() => ({ path: route.path, query: { ...route.query, resume: undefined, resumeFromRole: undefined }, hash: route.hash }));
const errorLoginHref = computed(() => lp(loginPath(route.fullPath)));
/** 審核試玩打不開是因為沒領著（含領取過了時效）或這輪已結束：回審核頁就能處理，不是舞台壞了 */
const backToReview = shallowRef(false);
/**
 * 成人內容的卡、看的人還沒打開（讀卡回 403 adult_content）：畫卡片頁那道門，不是「載不進來」。
 * 在門上打開了就把 retry 加一，整條開卡流程重跑一次。
 */
const gated = shallowRef(false);
const gateUnrated = shallowRef(false);
/** 讀卡或續聊授權回 403 region_unavailable：畫「暫不提供」，舞台不掛、不建立對話連線 */
const regionBlocked = shallowRef(false);
// A shallow ref forces a multi-source watch to run even when its values are
// unchanged. Overlay history pops must not restart this mounted player.
const retry = ref(0);
/** 遊客按了送出：在原地請他登入 */
const signInOpen = shallowRef(false);
/** 登入框用遊戲版的字（打開遊戲卡時自動開的那一次） */
const signInFor = shallowRef<"game" | "ai">();
/** 遊客打開的遊戲卡（roleId）：遊客的遊玩進度不會保存，畫面出來後先講一次 */
const guestGame = shallowRef('');
let gameAsked = '';
// 舞台看的「剛按過」是本頁的啟用狀態，關掉登入框那一下也算，瀏覽器保留約 5 秒。
// 這段時間的 AI 呼叫多半是遊戲自己重試，不再彈一次。
const AI_SIGNIN_QUIET_MS = 5000;
let signInClosedAt = 0;
function closeSignIn() { signInClosedAt = Date.now(); signInOpen.value = false; }

/**
 * 載入畫面（PlayLoading）：從第一幀蓋到舞台喊「畫好了」（lib/stage-ready）。卡名與封面先用卡片頁
 * 交過來的（lib/play-intro），直接開網址的等卡片解析好再補。舞台掛上之後一直沒喊（卡住、舊版舞台）
 * 時限到了照樣收：沙箱殼握手逾時是 20 秒，到那時舞台自己會顯示提示，這一層不該再擋著。
 * 時限從舞台掛上才開始算：還沒掛上就是還在載（失敗會走錯誤畫面），這時收掉只會留下一片空白。
 */
const COVER_MAX_MS = 22_000;
const intro = shallowRef<PlayIntro | null>(readPlayIntro(routeId.value));
const readyBaseline = shallowRef(stageContentSeq.value);
const coverExpired = shallowRef(false);
const openingProgress = shallowRef<{ label: string; percent: number | null } | null>(null);
const playModNoticeText = computed(() => {
  const notice = playModNotice.value;
  if (!notice) return "";
  return t(`workshop.window.notice.${notice.count === 1 ? "autoAttachedOne" : "autoAttachedMany"}`, { name: notice.name ?? "", n: n(notice.count) }, notice.count);
});
const ReviewOmittedNotice = defineAsyncComponent(() => import("@/components/ReviewOmittedNotice.vue"));
const covering = computed(() => !error.value && !gated.value && !regionBlocked.value && !coverExpired.value && stageContentSeq.value <= readyBaseline.value);
let coverTimer: ReturnType<typeof setTimeout> | undefined;
function resetCover() {
  readyBaseline.value = stageContentSeq.value;
  coverExpired.value = false;
  openingProgress.value = null;
  clearTimeout(coverTimer);
  if (!intro.value) intro.value = readPlayIntro(routeId.value);
}
// 遊戲畫面出來後才開登入框，同一次開頁同一張卡只開一次
watch([guestGame, covering, Stage], () => {
  const role = guestGame.value;
  if (!role || gameAsked === role || covering.value || !Stage.value) return;
  gameAsked = role;
  signInFor.value = "game";
  signInOpen.value = true;
});
watch(Stage, (stage) => {
  clearTimeout(coverTimer);
  if (stage) coverTimer = setTimeout(() => { coverExpired.value = true; }, COVER_MAX_MS);
});
onBeforeUnmount(() => clearTimeout(coverTimer));

// 路由守衛每次導航都會把標題設回預設，換卡（同一個元件實例）之後要再蓋一次
watch(roleId, () => settleAdultAsk(false));
watch(roleId, () => { document.title = pageTitle(t("play.title")); }, { immediate: true });

// 卡片 App 網域（lib/site.ts）：這一頁的 manifest 是這張卡的，瀏覽器的「安裝」與 iOS 的「加入主畫面」
// 裝下去的就是它（lib/card-manifest.ts）。私有卡也以數字卡號解析，內容仍由來源平台授權。
// 主站的對話頁不換：卡片只該有一個 App 身分，就是卡片 App 網域上那個。
const playApp = isPlayHost();
/** 網址是 /<卡號>/ 的網域：卡片 App 與 device. */
const playOnly = isPlayOnlyHost();
const cardNumber = shallowRef<string>("");
// 讀卡失敗時還沒有解析結果；卡片頁也接受網址上的卡號／舊 roleId。
const cardPagePath = computed(() => `/cards/${encodeURIComponent(cardNumber.value || routeId.value)}`);
const cardPageUrl = computed(() => `https://${communityHost()}${locale.value === "zh-Hant" ? "" : `/${locale.value}`}${cardPagePath.value}`);
const homeUrl = computed(() => `https://${communityHost()}${locale.value === "zh-Hant" ? "" : `/${locale.value}`}/`);
const reviewPath = computed(() => `/review/${encodeURIComponent(String(route.query.review ?? ""))}`);
if (playApp) {
  onBeforeUnmount(() => applyCardHead(null, String(locale.value)));
  // 卡片頁按了「加到主畫面」帶 ?install=1 過來：把提示卡拿出來
  if (route.query.install === "1") requestInstallToast();
}

/**
 * 卡片解析好了：記下卡號與畫布要的 roleId、登記頁首的收藏與卡片資訊、卡片 App 的頭，網址換成卡號那一個。
 * 換網址途中又換了卡（stale）回 false。
 */
async function adopt(resolved: Awaited<ReturnType<typeof resolvePlayCard>>, provider: ReturnType<typeof playProvider>, stale: () => boolean, token: () => Promise<string | null>): Promise<boolean> {
  cardNumber.value = resolved.number;
  historyBootstrap.value = {conversationId:resolved.conversationId,resumeConversationId:resolved.resumeConversationId,pointerRoleId:resolved.pointerRoleId,readOnly:resolved.readOnly,reason:resolved.reason,title:resolved.title};
  if (resolved.card && !intro.value) intro.value = { name: displayName(resolved.card.name ?? "", locale.value), art: resolved.card.avatarUrl ?? "", backdrop: resolved.card.landscapeUrl ?? "" };
  roleId.value = resolved.roleId;
  if (isDeviceHost()) takeDrafts(resolved.roleId);
  reportCard.value = resolved.authorSource || route.query.mode === "source" || typeof route.query.review === "string"
    ? null : resolved.card ?? null;
  // 沙箱殼的網址跟著卡號（換版不換）；只認這一組伺服器解析出的 roleId→卡號
  setSandboxCard({ roleId: resolved.roleId, number: resolved.number });
  // 作者本人試玩（擁有權已驗過）才讓舞台開 ?sdkDebug=1 的除錯面板
  setAuthorPlaytest(resolved.authorSource ? resolved.roleId : null);
  // 頁首的收藏與卡片資訊只給上架中的公開卡：作者試玩的是草稿、審核的還沒上架，都不登記。
  const listed = resolved.card && route.query.mode !== "source" && typeof route.query.review !== "string"
    && (!resolved.card.status || resolved.card.status === "approved");
  registerPlayCard(listed ? { roleId: resolved.roleId, cardId: String(resolved.card!.id), provider, card: resolved.card } : null);
  await adoptShare(resolved, stale, { provider, token });
  if (stale()) return false;
  if (playApp) applyCardHead(resolved.card, locale.value);
  if (routeId.value !== resolved.number) {
    const destination = { path: playOnly ? `/${resolved.number}/` : route.path.replace(/[^/]+\/?$/, resolved.number), query: route.query, hash: route.hash };
    canonicalNavigation = router.resolve(destination).fullPath;
    await router.replace(destination);
    canonicalNavigation = "";
    if (stale()) return false;
  }
  return true;
}

/**
 * 卡內分享情境（lib/play-share）：朋友的情境碼只在一般遊玩開機時給，看紀錄、審核試玩不帶；
 * 分享連結與「誰打得開」照給。登入者的推薦碼跟舞台一起載，通常在殼握手前就到了。
 */
async function adoptShare(resolved: Awaited<ReturnType<typeof resolvePlayCard>>, stale: () => boolean, play: { provider: ReturnType<typeof playProvider>; token: () => Promise<string | null> }) {
  const fresh = typeof route.query.review !== "string" && typeof route.query.resume !== "string" && !resolved.resumeConversationId;
  let raw = fresh && typeof route.query.share === "string" ? route.query.share : null;
  const enabled = resolved.card?.shareContext === true;
  // 平台短碼（分享回流）：先解回情境碼再掛舞台，卡片腳本一跑就讀得到；解不開就當沒有。
  let poll: { token: string; key: string; options: string[] } | null = null;
  const token = enabled ? shareTokenOf(raw) : null;
  if (token) {
    const hit = await resolveShareToken(resolved.roleId, token, { bearer: await play.token().catch(() => null), provider: play.provider });
    // 查短碼的途中換了卡：這一筆不能蓋掉下一張卡的值
    if (stale()) return;
    raw = hit?.context ?? null;
    poll = hit?.poll ? { token, ...hit.poll } : null;
  }
  // 共用狀態（lib/play-shared）用這一局的 token 與供應商；作者試玩寫進自己的草稿那一份
  setPlayShare({ roleId: resolved.roleId, cardNumber: resolved.number, context: raw, audience: resolved.card?.audience ?? null, enabled, poll, provider: play.provider, token: play.token, draft: route.query.mode === "source", review: typeof route.query.review === "string" });
  // 從帶情境的連結開卡記一次（情境碼本身不送）：看得出卡內分享有沒有人點、碼有沒有壞、開關是不是關著
  const asked = fresh && typeof route.query.share === "string";
  if (asked) track("share_context", { subject: resolved.roleId, detail: !enabled ? "disabled" : raw !== null && shareContextOf(raw) ? "delivered" : "invalid" });
  // 推薦碼在讀卡的同時就開始問（startShareRef），這裡只是接上；多半在殼握手前就到了
  void (pendingShareRef ?? Promise.resolve(null)).then((code) => setPlayShareRef(resolved.roleId, code), () => {});
}

/** 登入者的推薦碼：跟讀卡同時開始問，卡片腳本一跑就拿得到帶推薦碼的分享連結（作者常在載入時就備好連結與 QR）。 */
let pendingShareRef: Promise<string | null> | null = null;
function startShareRef(profileReady: Promise<unknown>) {
  const id = session.me?.accountNumId;
  // 查推薦碼要用到個人資料（服務帳號），等它好了再問，不另外觸發一次讀取
  pendingShareRef = id ? profileReady.then(() => currentReferralCode(id)).catch(() => null) : null;
}

/**
 * 聯機房間（lib/play-room）：網址帶 ?room= 就載房間那一版，只有房裡的人讀得到；不是的話回邀請頁，由它說明。
 * 平台面板等卡片真的用到房間才下載。
 */
const roomPanels = shallowRef<Component | null>(null);
watch(playRoom.wanted, async (on) => {
  if (!on) { roomPanels.value = null; return; }
  try { roomPanels.value = (await import("@/components/room/RoomPanels.vue")).default as Component; }
  catch { playRoom.panelsFailed(); }
});
const setRoomPanels = (ref: unknown) => playRoom.setPanels(ref as RoomPanelsRef | null);
const siteUrl = (path: string) => { const links = mainSiteLinks({ locale: String(locale.value), lp }); return links.origin + links.lp(path); };
function toInvite(code: string) {
  if (playOnly) location.replace(siteUrl(`/r/${code}`));
  else void router.replace(lp(`/r/${code}`));
}
/** 進出房間只換網址，不重跑開卡；這一格瀏覽紀錄記著的存檔要跟著走。 */
function markRoom(code: string | null) {
  // 改的時候可能已經退回底下那一格，它不記得後來選的存檔，所以先讀
  const archive = window.history.state?.playArchive;
  return async () => {
    const destination = { path: route.path, query: { ...route.query, room: code ?? undefined }, hash: route.hash };
    const path = router.resolve(destination).fullPath;
    canonicalNavigation = path;
    try { await router.replace({ ...destination, state: { playArchive: archive ? { ...archive, path } : null, roomInvite: null } }); }
    finally { if (canonicalNavigation === path) canonicalNavigation = ""; }
  };
}

let generation = 0;
let canonicalNavigation = "";
let pendingDeletedResume = "";

function rememberedArchive(provider: ProviderId): string | undefined {
  const saved = window.history.state?.playArchive;
  if (session.me && saved?.player === session.me.accountNumId && saved.provider === provider && saved.path === route.fullPath &&
      typeof saved.conversationId === "string" && saved.conversationId) return saved.conversationId;
}

function rememberArchive(provider: ProviderId, conversationId: string | null) {
  if (!session.me || typeof route.query.review === "string") return;
  // This browser entry keeps the explicit selection without changing the shared URL.
  window.history.replaceState({
    ...window.history.state,
    playArchive: conversationId ? { player: session.me.accountNumId, provider, path: route.fullPath, conversationId } : null,
  }, "");
}

function onArchiveChanged({ previousId, conversationId }: { previousId: string; conversationId: string }) {
  if (typeof route.query.resume === "string" || pendingDeletedResume === previousId) {
    void replaceLinkedResume(previousId, conversationId);
  } else {
    rememberArchive(playProvider(route.query.provider), conversationId);
  }
}

function onArchiveDeleted({ conversationId, successorId }: { conversationId: string; successorId: string | null }) {
  const provider = playProvider(route.query.provider);
  if (rememberedArchive(provider) === conversationId) rememberArchive(provider, successorId);
  void replaceLinkedResume(conversationId, successorId);
}

async function replaceLinkedResume(conversationId: string, successorId: string | null) {
  if (route.query.resume !== conversationId && pendingDeletedResume !== conversationId) return;
  pendingDeletedResume = successorId ? '' : conversationId;
  // A new or greeting-only successor may not have its own library pointer.
  const destination = {
    path: route.path,
    query: { ...route.query, resume: successorId ?? undefined, resumeFromRole: successorId ? historyBootstrap.value.pointerRoleId : undefined },
    hash: route.hash,
  };
  const expectedPath = router.resolve(destination).fullPath;
  if (canonicalNavigation === expectedPath) return;
  canonicalNavigation = expectedPath;
  try {
    await router.replace(destination);
  } finally {
    if (canonicalNavigation === expectedPath) canonicalNavigation = "";
  }
}
let playerProvider = "";
onBeforeUnmount(() => { generation++; setReviewOmitted("", null); playReportEntry.value = null; registerPlayCard(null); setPlayShare(null); setPlayModScope(""); setSandboxCard(null); settleAdultAsk(false); playRoom.leavePage(); });
onMounted(() => {
  const app = getCurrentInstance()?.appContext.app;
  if (!app) return;
  watch([routeId, () => route.query.provider, () => route.query.mode, () => route.query.review, () => route.query.resume, () => route.query.resumeFromRole, () => route.query.room, retry], async () => {
    if (route.fullPath === canonicalNavigation) return;
    pendingDeletedResume = "";
    playRoom.leavePage();
    const request = ++generation;
    const stale = () => request !== generation;
    // 換卡（同一個元件實例）：上一張的封面不能留在新卡的載入畫面上
    if (roleId.value) intro.value = null;
    resetCover();
    Stage.value = null;
    guestGame.value = "";
    roleId.value = "";
    cardNumber.value = "";
    error.value = "";
    retryableError.value = false;
    conversationMissing.value = false;
    authorDraftHref.value = "";
    gated.value = false; gateUnrated.value = false;
    regionBlocked.value = false;
    backToReview.value = false;
    reportCard.value = null;
    registerPlayCard(null);
    setReviewOmitted("", null);
    setPlayModScope("");
    setSandboxCard(null);
    workshopAllowed.value = false;
    workshopCard.value = "";
    setPlayShare(null);
    setAuthorPlaytest(null);
    let recoveryProvider: ProviderId | null = null;
    let roomCode: string | null = null;
    try {
      void preloadStage();
      if (isDeviceHost()) await pullFromMain();
      if (stale()) return;
      const provider = playProvider(route.query.provider);
      recoveryProvider = provider;
      // Stage installs its API and credential host once per document.
      const reviewId=typeof route.query.review==='string'?route.query.review:undefined;
      const documentIdentity=provider+':'+(reviewId??'');
      if(playerProvider&&playerProvider!==documentIdentity){location.assign(route.fullPath);return;}
      const sameProvider = provider === currentProvider();
      const returnTo = route.fullPath;
      const plain = sameProvider && route.query.mode !== "source" && typeof route.query.review !== "string" && typeof route.query.resume !== "string";
      roomCode = plain && provider === DEFAULT_PROVIDER ? roomCodeOf(route.query.room) : null;
      let publicPlay = !roomCode && plain;
      // A library anchor starts a fresh document too. Restore the saved session
      // before asking for credentials; otherwise accessToken() can refresh an
      // empty in-memory session while App's restore is still in flight.
      if (!publicPlay && !session.me && !session.ready) await session.restore();
      if (stale()) return;
      // 房間關著：照常開卡，網址留著，之後重新整理還回得去
      if (roomCode && !(await roomsDecided())) { roomCode = null; publicPlay = plain; }
      if (stale()) return;
      if (roomCode && !session.me) { toInvite(roomCode); return; }
      const profileReady = session.ensureProfile();
      if (!sameProvider) await profileReady;
      if (stale()) return;
      // 遊客：本站這一家、上架中的卡，不必登入就掛舞台（只畫開場，送出時才請他登入）
      // 路由不再擋未登入的人：身分還沒確認就在這裡確認（已經知道是誰就不必等）
      if (publicPlay && !session.me && !session.ready) await session.restore();
      if (stale()) return;
      startShareRef(profileReady);
      // 開頁時跟登入確認同時出門的讀卡：確認完是誰才領，領了只用一次（重試照舊重讀）
      let early = publicPlay ? takeEarlyPlayCard({ id: routeId.value, provider, lang: contentLang(locale.value), signedIn: !!session.me }) : undefined;
      const takeEarly = () => { const taken = early; early = undefined; return taken; };
      if (publicPlay && !session.me) {
        const resolved = await retryOnceOnRetryable503(
          () => resolvePlayCard(routeId.value, provider, contentLang(locale.value), false, undefined, undefined, takeEarly()),
          { cancelled: stale },
        );
        if (stale()) return;
        if (!(await adopt(resolved, provider, stale, async () => null))) return;
        playerProvider = documentIdentity;
        const stage = await ensureStage({ app, router, session, provider, accessToken: async () => null, player: null,
          currentPath: () => route.fullPath, currentRoleId: () => roleId.value, lp, guest: true,
          onSignInRequired: () => { signInFor.value = undefined; signInOpen.value = true; track("play_signin", { subject: roleId.value }); },
          onAiSignInRequired: () => {
            if (!guestGame.value || signInOpen.value || Date.now() - signInClosedAt < AI_SIGNIN_QUIET_MS) return;
            signInFor.value = "ai"; signInOpen.value = true; track("play_signin", { subject: roleId.value });
          } });
        if (stale()) return;
        Stage.value = stage;
        track("play_open", { subject: roleId.value, detail: "guest" });
        // 是不是遊戲卡看角色詳情：卡片資料的 isGame 對非成員一律是 false。讀不到就當一般卡。
        const role = resolved.roleId;
        void fetchRoleDetail(role, undefined, contentLang(locale.value), provider)
          .then((detail) => { if (!stale() && detail.isGame === true) guestGame.value = role; })
          .catch(() => {});
        return;
      }
      const identity = session.profile?.identities.find(i => i.provider === provider);
      const accessToken = () => sameProvider ? session.accessToken() : accountToken(provider, identity?.externalId);
      if (!sameProvider && !identity) { await connectAccount(provider, returnTo); return; }
      const token = await accessToken();
      if (stale()) return;
      if (!token) { await connectAccount(provider, returnTo); return; }
      // 授權要重做時先等卡：卡被地區擋下就留在「暫不提供」，不先被帶去授權頁。
      // 授權檢查照舊最先出門，卡讀完才把結果交給它
      // 授權檢查用不到它（探測通過）時沒人等這個 promise：先接住，讀卡失敗才不會變成沒接住的錯誤
      let cardSettled!: (read: Promise<unknown>) => void;
      const cardGate = new Promise<unknown>((done) => { cardSettled = done; });
      cardGate.catch(() => {});
      const authorization = ensurePlayAuthorization(token, returnTo, provider, cardGate);
      authorization.catch(() => {});
      const reviewOpts = typeof route.query.review === "string" ? { id: route.query.review, token } : undefined;
      const resumeOpts = typeof route.query.resume === "string" ? {
        id: route.query.resume, token: await session.accessToken() ?? "", providerToken: token,
        ...(typeof route.query.resumeFromRole === 'string' ? { resumeFromRole: route.query.resumeFromRole } : {}),
      } : undefined;
      let room: Awaited<ReturnType<typeof fetchRoomCard>> | null = null;
      const readRoomCard = async (code: string): ReturnType<typeof resolvePlayCard> => {
        room = await fetchRoomCard(code, token);
        // 頁首的收藏與卡片資訊用公開的那一份；作者後來改成私人就沒有
        const card = await fetchCard(room.cardNumber, contentLang(locale.value), { quiet: true }).catch(() => null);
        return { card, number: room.cardNumber, roleId: room.roleId };
      };
      const readPlayCard = () => roomCode ? readRoomCard(roomCode) : resolvePlayCard(routeId.value, provider, contentLang(locale.value), route.query.mode === "source", reviewOpts, resumeOpts, takeEarly());
      let cardRead = readPlayCard();
      cardSettled(cardRead);
      // 工坊試玩的資產帶別的參數，先讀的對不上
      if (publicPlay && !route.query.wsTrial) cardRead.then((read) => { if (!stale()) prefetchOpening(read.roleId, token); }, () => {});
      let authorized: boolean;
      let resolved: Awaited<ReturnType<typeof resolvePlayCard>>;
      try {
        [authorized, , resolved] = await Promise.all([authorization, profileReady, cardRead]);
      } catch (err) {
        if (!isRetryableServerError(err) || stale()) throw err;
        await waitRetryableDelay(err);
        if (stale()) throw err;
        cardRead = readPlayCard();
        [authorized, , resolved] = await Promise.all([authorization, profileReady, cardRead]);
      }
      if (!authorized || stale()) return;
      // 換網址時選好的存檔放在網址上（lib/device-page）：收進這一筆瀏覽紀錄就從網址拿掉
      const archive = queryText(route.query.archive);
      if (archive) {
        await router.replace({ query: { ...route.query, archive: undefined }, hash: route.hash });
        if (stale()) return;
        rememberArchive(provider, archive);
      }
      if (!reviewId && !roomCode && typeof route.query.resume !== "string") {
        const selected = rememberedArchive(provider);
        if (selected) {
          const owned = await fetchOwnedHistory(provider, selected, token, true).catch((error: unknown) => {
            if ((error as { status?: number })?.status === 404) return null;
            throw error;
          });
          if (stale()) return;
          // Keep the resolved card role so exact start still checks the work binding.
          if (owned?.canGenerate) resolved.resumeConversationId = selected;
          else rememberArchive(provider, null);
        }
      }
      if (!(await adopt(resolved, provider, stale, accessToken))) return;
      const player = sameProvider ? session.me : await fetchMeAt(apiBaseOf(provider), token);
      if (stale()) return;
      playerProvider = documentIdentity;
      if (provider === DEFAULT_PROVIDER && !roomCode && !reviewId && (resolved.authorSource || route.query.mode !== "source")) {
        workshopToken.value = accessToken;
        if (resolved.authorSource) {
          void fetchPolicy(resolved.roleId, token).then(policy => {
            if (!stale()) workshopAllowed.value = policy.allowNew;
          }, () => {});
        } else if (resolved.card?.status === "private" || resolved.card?.status === "unlisted") {
          workshopAllowed.value = true;
        } else if (resolved.card && resolved.number) {
          workshopCard.value = resolved.number;
          void fetchCardWorkshop(resolved.number, { sort: "new", page: 1 }, token).then(workshop => {
            if (!stale()) workshopAllowed.value = workshop.allowNew;
          }, () => {});
        }
      }
      if (plain && provider === DEFAULT_PROVIDER && !isDeviceHost()) {
        const at = room as Awaited<ReturnType<typeof fetchRoomCard>> | null;
        playRoom.enterPage({
          roleId: resolved.roleId, number: resolved.number, cardName: at?.name || displayName(resolved.card?.name ?? "", locale.value),
          room: at && roomCode ? { code: roomCode, version: at.version, invited: window.history.state?.roomInvite === roomCode } : null,
          token: accessToken, link: (code) => siteUrl(`/r/${code}`), mark: markRoom,
          // 回到平常的頁面用取代的：按上一頁不會又回到那間已經離開的房間
          load: (code) => location[code ? "assign" : "replace"](router.resolve({ path: route.path, query: { room: code ?? undefined } }).href),
        });
      }
      const stage = await ensureStage({ app, router, session, provider, accessToken, player,
        currentPath: () => route.fullPath, currentRoleId: () => roleId.value, lp, reviewId,
        workshopAllowed: id => id === roleId.value && workshopAllowed.value && !playRoom.inRoom(),
      });
      if (stale()) return;
      Stage.value = stage;
      track("play_open", { subject: roleId.value });
    } catch (err) {
      if (stale()) return;
      // lib/api 的 ApiError：伺服器原文在 code，message 已換成「請求失敗」
      const { status, code, reason } = (err ?? {}) as { status?: number; code?: string; reason?: string };
      // 還沒解析出卡號：門下的「回到卡片」用網址上的 ID，卡片頁自己會換成卡號
      if (err instanceof PlayConversationNotFound) {
        conversationMissing.value = true;
        error.value = t('play.conversationMissing');
        return;
      }
      if (roomCode && (status === 404 || (status === 403 && code === "room_card_not_supported"))) { toInvite(roomCode); return; }
      if (isRegionUnavailable(err)) { regionBlocked.value = true; return; }
      if (status === 403 && code === "adult_content") { gateUnrated.value = reason === 'unrated'; gated.value = true; cardNumber.value ||= routeId.value; return; }
      if (isRetryableServerError(err)) {
        retryableError.value = true;
        error.value = t("state.temporaryBusy");
        return;
      }
      backToReview.value = typeof route.query.review === "string" && (code === "claim this submission first" || status === 410);
      // No extra request on a successful entrance. Keep the cover while checking,
      // and never infer ownership from public author metadata or from a 404.
      if (session.me && recoveryProvider && !roomCode && route.query.mode !== "source" && typeof route.query.review !== "string" && typeof route.query.resume !== "string") {
        const actor = session.me.accountNumId;
        const number = await authorPlaytest(routeId.value, recoveryProvider, contentLang(locale.value));
        if (stale()) return;
        if (number && session.me?.accountNumId === actor) {
          authorDraftHref.value = platformPath(lp(`${playOnly ? `/${number}/` : `/play/${number}`}?mode=source`), recoveryProvider);
        }
      }
      error.value = !backToReview.value ? t("play.loadFailed") : status === 410 ? t("review.inactive") : t("play.claimFirst");
    }
  }, { immediate: true });
});

watch(() => session.profile?.showNsfw, enabled => {
  if (enabled && gated.value) retry.value++;
});
watch(locale, () => { void remergeStageMessages(); });
</script>

<template>
  <div class="play" tabindex="-1">
    <component :is="Stage" v-if="Stage" :key="roleId" :role-id="roleId" :conversation-id="historyBootstrap.conversationId" :resume-conversation-id="historyBootstrap.resumeConversationId" :read-only="historyBootstrap.readOnly" :access-reason="historyBootstrap.reason" :history-title="historyBootstrap.title" :ws-capacity="workshopProps.wsCapacity" :ws-trial="workshopProps.wsTrial" :ws-opening="workshopProps.wsOpening" @opening-progress="openingProgress = $event" @archive-deleted="onArchiveDeleted" @archive-changed="onArchiveChanged" />
    <RegionUnavailable v-else-if="regionBlocked" :href="playOnly ? homeUrl : undefined" />
    <div v-else-if="error || gated" class="play__state" :class="{ 'play__state--author': authorDraftHref || retryableError }">
      <AdultGate v-if="gated" :unrated="gateUnrated" @enabled="gated && retry++" />
      <div v-else role="alert">
        <p class="play__error">{{ error }}</p>
        <p v-if="authorDraftHref" class="play__author-hint muted">{{ $t('play.authorDraftHint') }}</p>
      </div>
      <RouterLink v-if="conversationMissing" class="btn" :to="reopenCard">{{ $t('play.reopenCard') }}</RouterLink>
      <div v-else-if="retryableError" class="play__recovery-actions">
        <button type="button" class="btn btn--primary btn--lg" @click="retry++">{{ $t('state.refresh') }}</button>
        <a v-if="playOnly" class="btn btn--lg" :href="cardPageUrl">{{ $t('play.backToCard') }}</a>
        <RouterLink v-else class="btn btn--lg" :to="lp(cardPagePath)">{{ $t('play.backToCard') }}</RouterLink>
      </div>
      <div v-else-if="authorDraftHref" class="play__recovery-actions">
        <a class="btn btn--primary btn--lg" :href="authorDraftHref">{{ $t('card.owner.playDraft') }}</a>
        <a v-if="playOnly" class="btn btn--lg" :href="cardPageUrl">{{ $t('play.backToCard') }}</a>
        <RouterLink v-else class="btn btn--lg" :to="lp(cardPagePath)">{{ $t('play.backToCard') }}</RouterLink>
      </div>
      <a v-else-if="backToReview && playOnly" class="btn" :href="`https://${communityHost()}${lp(reviewPath)}`">{{ $t("play.backToReview") }}</a>
      <RouterLink v-else-if="backToReview" class="btn" :to="lp(reviewPath)">{{ $t("play.backToReview") }}</RouterLink>
      <a v-else-if="playOnly" class="btn" :href="cardPageUrl">{{ $t("play.backToCard") }}</a>
      <RouterLink v-else class="btn" :to="lp(cardPagePath)">{{ $t("play.backToCard") }}</RouterLink>
      <RouterLink v-if="error && !session.me && !backToReview && isManagedAuth()" class="btn btn--ghost" :to="errorLoginHref">{{ $t('nav.login') }}</RouterLink>
    </div>
    <!-- Hidden pages may never run the animation frames needed by a CSS leave
         transition. Once loading ends, remove the input-blocking cover directly. -->
    <PlayLoading v-if="covering" :name="intro?.name" :art="intro?.art" :backdrop="intro?.backdrop" :opening-progress="openingProgress" />
    <PlayInfoPanel />
    <component :is="roomPanels" v-if="roomPanels" :ref="setRoomPanels" :host="playRoom.host" :blocks-href="siteUrl('/settings/content#blocked')" />
    <CardReportControl ref="reportControl" :card-id="reportTarget(reportCard)" :own="reportOwn" embedded />
    <PlayModWindow
      :open="playModWindow.open" :conversation-id="playModWindow.conversationId" :token="workshopToken"
      :trial-workshop-id="playModWindow.trialWorkshopId"
      :browse-href="workshopHref" :accepted-turn="playModWindow.acceptedTurn"
      :settings-changed="playModWindow.settingsChanged" :capacity-pending="!!playModWindow.showCapacity"
      @close="playModWindow.open = false" @capacity="showWorkshopCapacity" @default-notice-shown="recordPlayModDefaultNotice"
    />
    <AdultConsentDialog v-if="adultAsk.open" :higher-rated-extension="!reviewOmitted" @close="settleAdultAsk(false)" @done="settleAdultAsk(true)" />
    <GuestSignInSheet v-if="signInOpen" :return-to="route.fullPath" :variant="signInFor" @close="closeSignIn" />
    <div class="play__toasts" aria-live="polite">
      <div v-for="toast in stageToasts.list" :key="toast.id" class="play__toast" :class="`play__toast--${toast.kind}`" :role="toast.kind === 'error' ? 'alert' : 'status'" :aria-live="toast.kind === 'error' ? 'assertive' : 'polite'" aria-atomic="true">
        <svg v-if="toast.kind === 'error' || toast.kind === 'warning'" class="play__toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3 2 21h20L12 3Z"/><path d="M12 9v5m0 3v1"/></svg>
        <span>{{ toast.text }}</span>
      </div>
      <ActionToast v-for="notice in stageNotices.list" :key="notice.id" class="play__toast play__toast--warning play__notice" data-stage-notice :message="notice.text" :action-label="notice.actionLabel" :busy="notice.busy" :close-label="t('dialog.close')" stay @action="notice.run()" @dismiss="dismissStageNotice(notice.id)" />
      <ActionToast v-if="playModNotice && !covering" :key="playModNotice.id" class="play__toast play__notice play__notice--info" data-stage-notice :message="playModNoticeText" :action-label="t('workshop.window.notice.manage')" :close-label="t('dialog.close')" @action="managePlayModNotice" @dismiss="dismissPlayModNotice" />
      <ReviewOmittedNotice v-if="reviewOmitted && !covering" v-bind="reviewOmitted" :settings-href="siteUrl('/settings/content')" />
    </div>
  </div>
</template>

<style scoped>
.play { min-height: 100vh; min-height: 100dvh; }
.play__state { min-height: 60vh; display: grid; place-content: center; gap: var(--s-4); text-align: center; padding: var(--s-6); }
.play__error { color: var(--danger); max-width: 360px; line-height: 1.6; overflow-wrap: anywhere; }
.play__error:lang(ko) { word-break: keep-all; }
.play__error:lang(ja) { word-break: auto-phrase; }
.play__state--author { justify-items: center; grid-template-columns: min(100%, 360px); }
.play__author-hint { max-width: 360px; margin-top: var(--s-4); font-size: 14px; line-height: 1.7; overflow-wrap: anywhere; }
.play__author-hint:lang(ko) { word-break: keep-all; }
.play__author-hint:lang(ja) { word-break: auto-phrase; }
.play__recovery-actions { display: grid; gap: var(--s-3); width: min(100%, 320px); }
@media (min-width: 760px) { .play__recovery-actions { width: 240px; } }
.play__toasts { position: fixed; left: 50%; width: min(calc(100vw - 2 * var(--s-2)), 480px); justify-items: center; top: calc(var(--s-4) + env(safe-area-inset-top, 0px)); transform: translateX(-50%); z-index: 1200; display: grid; gap: var(--s-2); pointer-events: none; }
.play__toast { display: flex; align-items: center; gap: var(--s-2); padding: var(--s-2) var(--s-4); border-radius: var(--r-md); background: var(--surface); color: var(--text); box-shadow: var(--shadow-md); font-size: 14px; max-width: 100%; }
.play__toast:lang(ko) { word-break: keep-all; overflow-wrap: anywhere; }
.play__toast-icon { width: 20px; height: 20px; flex: 0 0 20px; }
.play__toast--warning { border-left: 3px solid var(--warning-text); }
.play__toast--error { border-left: 3px solid var(--danger); }
.play__toast--success { border-left: 3px solid var(--accent); }
/* 借用 ActionToast 的互動，位置與外觀跟這一疊提示走 */
.play__notice.action-toast { position: static; transform: none; animation: none; pointer-events: auto; width: 100%; max-width: 100%; border: 1px solid var(--line-strong); border-left: 3px solid var(--warning-text); border-radius: var(--r-md); background: var(--surface); color: var(--text); font-size: 14px; }
.play__notice :deep(span) { flex: 1 1 0; min-width: 0; }
.play__notice :deep([data-toast-action]) { min-height: var(--h-md); border: 1px solid color-mix(in srgb, var(--accent-text) 34%, transparent); border-radius: var(--r-pill); background: var(--accent-tint); color: var(--accent-text); font-size: 13px; font-weight: 600; text-decoration: none; white-space: nowrap; }
.play__notice--info.action-toast { border-left-color: var(--accent); }
.play__notice:lang(ja) { word-break: auto-phrase; }
/* 會停留的提示：手機讓開頂列的返回與選單鍵 */
@media (max-width: 760px) { .play__toasts:has(.play__notice, [data-review-omitted]) { top: calc(56px + env(safe-area-inset-top, 0px)); } }
/* 全螢幕時錄音中的小標示在頂端正中央，提示往下讓 */
.play:has(#lt-mic-live[data-full]:not([hidden])) .play__toasts { top: calc(56px + env(safe-area-inset-top, 0px)); }
@media (max-width: 480px) {
  .play__notice.action-toast { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--s-2); }
  .play__notice :deep([data-toast-action]) { grid-row: 2; grid-column: 1 / -1; justify-self: end; min-height: var(--h-lg); }
}
@media (min-width: 481px) { .play__notice :deep([data-toast-close]) { width: 32px; height: 32px; } }
</style>
