<script setup lang="ts">
import { vBottomBar } from "@/lib/bottom-bar";
import { BOARD_PATH } from "@/lib/board-path";
import { stageAvailable } from "@stage-site";
/**
 * 卡片頁：還沒開始對話之前看到的那一頁（2026-10-11 改版，owner 確認過版面模擬）。
 *
 *   身分列  橫幅（作者的橫式背景圖）、封面、卡名、一句話簡介、作者／評分／對話數、開始對話、分級標示、標籤
 *   左欄    作者用 Markdown 寫的介紹，接著是評論
 *   右欄    評分、卡片資訊、同一位作者的其他作品；黏在畫面上，介紹再長也一直看得到評分
 *
 * 打賞（作者綁了打賞連結才有，owner 2026-10-11）：署名旁一顆小膠囊，作者區塊（其他作品那塊）上一顆整寬按鈕。
 * 不放動作列：開始對話是唯一的主要按鈕，手機底部那條也放不下第四個動作。
 *
 * 開場白不放在這裡：它是開始對話之後才出現的東西，而且多半是給模型看的設定，放在預覽頁沒有意義。
 * 「開始對話」一定在第一屏：桌機在身分列裡，手機固定在畫面最底部。
 */
import { cardFandom } from "@/lib/fandom";
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import OfficialBadge from "@/components/OfficialBadge.vue";
import CommunityName from "@/components/CommunityName.vue";
import LibraryToggle from "@/components/LibraryToggle.vue";
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import CommentPanel from "@/components/CommentPanel.vue";
import NotFoundPage from "@/pages/NotFoundPage.vue";
import AdultGate from "@/components/AdultGate.vue";
import RegionUnavailable from "@/components/RegionUnavailable.vue";
import { isRegionUnavailable } from "@/lib/country-region";
import CardScore from "@/components/CardScore.vue";
import CardQualitySection from "@/components/CardQualitySection.vue";
import CardSpendLeaderboard from '@/components/CardSpendLeaderboard.vue';
import ReadmeView from "@/components/ReadmeView.vue";
import CoverImg from "@/components/CoverImg.vue";
import { cardThumb, thumbChain } from "@/lib/card-thumb";
import { BANNER_THUMB_WIDTH } from "../../../shared/card-thumb";
import { MIN_SCORE_COUNT } from "../../../shared/card-score";
import { ApiError, fetchBoard, fetchCard, fetchCardPlatforms, fetchCardScore, fetchRoleDetail, saveCardScore, type CardPlatform, type CardScore as Score, type ScoreWriteRejection } from "@/lib/api";
import { isRetryableServerError, waitRetryableDelay } from "@/lib/retryable-error";
import { recallCard } from "@/lib/card-memory";
import { entryOf, readEntry } from "@/lib/card-back";
import CardBackLink from "@/components/CardBackLink.vue";
import { renderReadme } from "@/lib/card-readme";
import { DEFAULT_PROVIDER, currentProvider, type ProviderId } from "@/lib/provider";
import CardOwnerActions from "@/components/CardOwnerActions.vue";
import RatingMark from "@/components/RatingMark.vue";
import CardPlatforms from "@/components/CardPlatforms.vue";
import ShareMenu from "@/components/ShareMenu.vue";
import { currentReferralCode, withShareRef } from "@/lib/share-ref";
import { shortShareLink } from "@/lib/short-share-link";
import TipMenu from "@/components/TipMenu.vue";
import { useSession } from "@/lib/session";
import CardReportControl from "@/components/CardReportControl.vue";
import { reportTarget } from "@/lib/card-reports";
import { adultTagsVisible } from "@/lib/adult-consent";
import { visibleCardTags } from "../../../shared/tag-catalog";
import { contentLang, pageTitle, zoneLabel } from "@/lib/i18n";
import { useLocalePath } from "@/lib/use-locale";
import { compact, dateOnly, dateTime, hueFrom } from "@/lib/format";
import { titleLayout } from "@/lib/title-layout";
import { displayName, displayHtml } from "@/lib/display-name";
import { confirmDialog } from "@/lib/confirm";
import { track } from "@/lib/track";
import { canInstall } from "@/lib/pwa";
import { playAppUrl } from "@/lib/site";
import { withShareContext } from "@/lib/play-share";
import { loginPath } from "@/lib/login-return";
import CardVersionHistory from "@/components/CardVersionHistory.vue";
import CardHonors from "@/components/CardHonors.vue";
import RankBadge from "@/components/RankBadge.vue";
import { coverHonors } from "@/lib/honors";
import type { CommunityCard } from "@/lib/types";
import LineTabs from "@/components/workshop/LineTabs.vue";
import WorkshopTab from "@/components/workshop/WorkshopTab.vue";
import ManageDialog from "@/components/workshop/ManageDialog.vue";
import CapacityChoiceDialog from "@/components/workshop/CapacityChoiceDialog.vue";
import UndoToast from "@/components/workshop/UndoToast.vue";
import WorkshopIcon from "@/components/workshop/WorkshopIcon.vue";
import AdultConsentDialog from "@/components/AdultConsentDialog.vue";
import { fetchCardWorkshop, needsCapacityChoice, tierLabel, type CardWorkshopPage } from "@/lib/workshop";
import { activeCount, cardWorkshop, loadCardWorkshop, switchToRecommended } from "@/lib/card-workshop";
import { useExtensionJoin } from "@/lib/use-extension-join";
import { gamesOpen } from "@/lib/features";
import GameMark from "@/components/GameMark.vue";
import GameGenres from "@/components/GameGenres.vue";
import GameMedia from "@/components/GameMedia.vue";
import CardUsedComponents from "@/components/CardUsedComponents.vue";

const route = useRoute();
const router = useRouter();
const { locale, lp } = useLocalePath();
// 返回鈕（桌機）：記下進這張卡的那一筆歷史，按下時連同切分頁推的幾筆一起退回列表；沒有站內上一頁就讓連結帶去首頁。
// 卡片頁自己推歷史時把它帶在 state 裡，重新掛載（重新整理、從別頁返回到工坊分頁）才讀得回來（lib/card-back.ts）
const cardEntry = shallowRef(readEntry(null));
watch(() => route.params.id, () => { cardEntry.value = entryOf(window.history.state); }, { immediate: true });
const carryEntry = () => ({ cardEntry: { ...cardEntry.value } });
const { t } = useI18n();
const heatHintOpen = ref(false);

const card = ref<CommunityCard | null>(null);
/** 卡上的 #標籤：沒開成人內容的人看不到成人類型（shared/tag-catalog ADULT_TAG_KEYS） */
const shownTags = computed(() => card.value ? visibleCardTags(card.value.tags, adultTagsVisible(session)) : []);
/**
 * 遊戲卡（任務 2026-12-14-game-zone-frontend）：遊戲標記確認過的卡在標籤列前放「遊戲」標記、下面接遊戲類型；
 * 宣傳圖放在介紹上方，作者在標記確認前也看得到自己的（加一行只有你看得到的說明）。專區開關關著時一律不畫。
 */
const gamesZone = gamesOpen;
const gameCard = computed(() => gamesZone.value && !!card.value?.isGame);
/** 預覽卡（草稿、私密、暫停中）的 author.handle 是 null：作者看自己的卡改比供應商＋帳號編號 */
const authorView = computed(() => own.value || (!!card.value && !!session.me && (card.value.provider ?? DEFAULT_PROVIDER) === currentProvider()
  && card.value.author.accountNumId === session.me.accountNumId));
const promoImages = computed(() => gamesZone.value && card.value && (card.value.isGame || authorView.value) ? card.value.promoImages ?? [] : []);
const promoPreview = computed(() => promoImages.value.length > 0 && !card.value?.isGame);
// 標題照介面字形顯示（跟榜單、對話頁同一套規則）；佔位色與分享出去的標題用原文。
const shownSummary = computed(() => displayName(card.value?.summary ?? "", locale.value));
const shownName = computed(() => displayName(card.value?.name ?? "", locale.value));
const title = computed(() => titleLayout(shownName.value));
/** 跳去對話頁時交給它的卡名與封面（lib/play-intro）：載入畫面第一幀就畫這張卡 */
const playIntro = computed(() => card.value ? { name: shownName.value, art: card.value.avatarUrl ?? "", backdrop: card.value.landscapeUrl ?? "" } : null);
/** 作者的打賞連結（伺服器已照熟悉度排好）；沒綁就是空的，兩個入口都不出現 */
const tips = computed(() => card.value?.author.tips ?? []);
const loading = ref(true);
/** 手上有卡、在背景換語言重抓：舊卡留著變淡，不退回骨架 */
const revalidating = ref(false);
const missing = ref(false);
/** 成人內容、而看的人沒登入或沒開：畫門，不畫 404 */
const gated = ref(false);
const gateUnrated = ref(false);
/** 看的人選的國家／地區不提供這張卡（403 region_unavailable）：畫「暫不提供」，不畫成人內容的門 */
const regionBlocked = ref(false);
const error = ref("");
const errorRetryable = ref(false);

/** 作者寫的介紹（Markdown 原文）；來源端的詳情約一秒才到 */
const readme = ref("");
/** 詳情還在路上：介紹那一塊先畫骨架，到了再換，評論不會整塊被往下推 */
const detailsPending = ref(false);
const session = useSession();
// 留言是本站自己的功能，不看供應商；只有作者在來源端關掉時才收起來
const showComments = ref(true);
const commentCount = ref<number | null>(null);
/**
 * 伺服器那份卡已經拿到了：成人卡要等這個才讀留言。先畫的那份是上一屏帶過來的，身分可能還在路上，
 * 這時讀留言會被成人內容的門擋下，錯誤就卡在留言區裡。一般卡不必等。
 */
const confirmed = ref(false);
/** 同一位作者的其他作品：右欄最多四張，其餘在作者頁 */
const more = ref<CommunityCard[]>([]);
const MORE_MAX = 4;
/** 登入的人分享出去的網址帶自己的推薦碼：朋友點進來註冊，就算他邀請的（lib/share-ref.ts）。讀不到碼就照舊分享。 */
const myRefCode = ref<string | null>(null);
watch(() => session.me?.accountNumId ?? null, async (id) => {
  myRefCode.value = null;
  if (!id) return;
  const code = await currentReferralCode(id);
  if ((session.me?.accountNumId ?? null) === id) myRefCode.value = code;
}, { immediate: true });
const shareUrl = computed(() => withShareRef(new URL(lp(`/cards/${card.value?.id ?? route.params.id}`), location.origin).href, myRefCode.value));
const shortCopyKey = computed(() => locale.value === "zh-Hans" && card.value
  ? `${card.value.id}:${session.me?.accountNumId ?? "guest"}` : undefined);
const prepareCardCopy = () => shortShareLink({ kind: "card", cardId: card.value!.id }, () => session.accessToken());
const copied = ref(false);
/**
 * 作者最後一次改內容的時間（來源端的資料，對話次數之類的統計不會動它）。
 * 玩家靠它判斷「這張卡有沒有更新」（玩家回報 2026-09-17）；很早期建的卡沒有這個值，就不顯示。
 */
const editedAt = ref<number | null>(null);

const hue = computed(() => hueFrom(card.value?.name ?? ""));
/**
 * 封面與橫幅都先用縮圖，載不了才一步步退回原圖（thumbChain）；第一個網址跟 Worker 預載的一字不差。
 * 原圖常是好幾百 KB 的 JPEG：100257 的封面 708 KB、畫出來 92×123，橫幅 845 KB（2026-10-22 實測）。
 * 封面跟首頁卡片同一個縮圖網址，邊緣已有快取，不多算一次轉換。
 */
const artStep = ref(0);
const artUrls = computed(() => (card.value?.avatarUrl ? thumbChain(card.value.avatarUrl) : []));
const hasArt = computed(() => artStep.value < artUrls.value.length);
const bannerStep = ref(0);
const bannerUrls = computed(() => (card.value?.landscapeUrl ? thumbChain(card.value.landscapeUrl, BANNER_THUMB_WIDTH) : []));
/** 橫幅只用作者的橫式背景圖；分享圖上壓著標題字，跟頁面標題重複，不拿來用 */
const banner = computed(() => bannerUrls.value[bannerStep.value] ?? "");
/** 沒有橫幅時糊掉的氛圍底圖：糊 64 px、透明度 0.28，縮圖就夠；用封面同一個縮圖網址，瀏覽器已經有了 */
const ambient = computed(() => {
  const src = card.value?.backgroundUrl || card.value?.avatarUrl;
  return src ? cardThumb(src) : "";
});
/** 在榜才有評分與評論（跟伺服器同一個條件） */
const listed = computed(() => card.value?.canInteract ?? (!card.value?.status || card.value.status === "approved"));

/**
 * 介紹：作者寫了就照 Markdown 畫；沒寫的話，簡介夠長（舊卡多半把整段介紹塞在簡介裡）就把簡介當介紹，
 * 短的簡介頁首已經顯示過，不再重複一次。
 */
const LONG_SUMMARY = 120;
const readmeHtml = computed(() => (readme.value.trim() ? displayHtml(renderReadme(readme.value), locale.value) : ""));
const summaryAsIntro = computed(() => !readmeHtml.value && [...(card.value?.summary ?? "")].length > LONG_SUMMARY);
const hasIntro = computed(() => !!readmeHtml.value || summaryAsIntro.value);

/** 介紹超過約一屏才收起來、出現「展開全文」；短的完整顯示 */
const INTRO_MAX = 900;
const introBox = ref<HTMLElement | null>(null);
const introLong = ref(false);
const introOpen = ref(false);
let introObserver: ResizeObserver | null = null;
watch(introBox, (el) => {
  introObserver?.disconnect();
  introObserver = null;
  if (!el || typeof ResizeObserver === "undefined") return;
  introObserver = new ResizeObserver(() => { introLong.value = el.scrollHeight > INTRO_MAX + 120; });
  introObserver.observe(el);
});

// ── 評分 ───────────────────────────────────────────────────────────────
const score = ref<Score | null>(null);
const scorePending = ref<{ star: number | null } | null>(null);
const scoreRejection = ref<(ScoreWriteRejection & { star: number }) | null>(null);
let scoreScope = 0;
let scoreRead = 0;
watch([() => route.params.id, () => card.value?.id, () => session.me?.accountNumId], () => {
  scoreScope++;
  score.value = null;
  scorePending.value = null;
  scoreRejection.value = null;
}, { flush: "sync" });
const own = computed(() => !!session.profile?.handle && session.profile.handle === card.value?.author.handle);
async function loadScore() {
  const scope = scoreScope;
  const read = ++scoreRead;
  const c = card.value;
  if (!c || !listed.value) { score.value = null; return; }
  try {
    const token = session.me ? (await session.accessToken()) ?? undefined : undefined;
    const got = await fetchCardScore(c.id, token);
    // 回應形狀不對（代理回了別的東西）就當成沒有評分，不讓右欄崩掉
    const valid = Array.isArray(got?.histogram) && got.histogram.length === 5 && typeof got.count === "number";
    if (scope === scoreScope && read === scoreRead) score.value = valid ? got : null;
  } catch { /* 讀不到評分只是少一塊，不擋整頁 */ }
}
async function rate(next: number | null) {
  const c = card.value;
  if (!c || scorePending.value) return;
  scoreRejection.value = null;
  const returnTo = route.fullPath;
  if (!session.me) { await router.push(lp(loginPath(returnTo))); return; }
  const scope = scoreScope;
  scorePending.value = { star: next };
  try {
    const token = await session.accessToken();
    if (!token) {
      const expiredOnCard = session.authExpired && !session.me && card.value?.id === c.id && route.fullPath === returnTo;
      if (scope === scoreScope || expiredOnCard) await router.push(lp(loginPath(returnTo)));
      return;
    }
    if (scope !== scoreScope) return;
    const rejection = await saveCardScore(c.id, next, token);
    if (scope !== scoreScope) return;
    if (rejection) {
      track("card_score", { detail: "score_failed", subject: c.roleId, ok: false });
      if (next !== null) scoreRejection.value = { ...rejection, star: next };
      return;
    }
    track("card_score", { detail: next === null ? "score_clear" : `score_${next}`, subject: c.roleId });
    if (score.value) score.value = { ...score.value, mine: next };
    void loadScore();
  } catch (err) {
    if (scope !== scoreScope) return;
    track("card_score", { detail: "score_failed", subject: c.roleId, ok: false });
    void confirmDialog({ title: t("score.title"), message: err instanceof Error ? err.message : t("state.actionFailed"), single: true });
  } finally {
    if (scope === scoreScope) scorePending.value = null;
  }
}
/** 「寫評論」：捲到評論、把游標放進輸入框（沒登入就停在登入鈕） */
async function writeReview() {
  const section = document.getElementById("comments");
  section?.scrollIntoView({ behavior: "smooth", block: "start" });
  await nextTick();
  section?.querySelector<HTMLTextAreaElement>("textarea")?.focus({ preventScroll: true });
}
watch(() => session.me?.accountNumId, () => { void loadScore(); });

/**
 * 主頁其餘的資料：介紹、評論開關、同一位作者的其他作品。
 * 讀不到只是少一塊，不擋整頁；跟卡片本身分開，手上一有卡就可以開始拿。
 */
function loadDetails(roleId: string, authorHandle: string | null, lang: string, provider: ProviderId) {
  detailsPending.value = true;
  void fetchRoleDetail(roleId, undefined, lang, provider)
    .then((raw) => {
      if (card.value?.roleId !== roleId) return;
      const edited = Date.parse(String(raw.contentLastEditedAt ?? ""));
      editedAt.value = Number.isFinite(edited) ? edited : null;
      readme.value = typeof raw.roleReadme === "string" ? raw.roleReadme : "";
      showComments.value = listed.value && raw.previewShowComments !== false;
    })
    .catch(() => { /* 沒有介紹也能看 */ })
    .finally(() => { if (card.value?.roleId === roleId) detailsPending.value = false; });
  void loadScore();
  // 「其他作品」要作者的本站公開 ID；作者還沒成為成員（很早期登記過、之後沒再登入）就不列
  if (authorHandle) {
    void fetchBoard({ author: authorHandle, sort: "hot", limit: MORE_MAX + 1, lang })
      .then((b) => { if (card.value?.roleId === roleId) more.value = b.items.filter((c) => c.roleId !== roleId).slice(0, MORE_MAX); })
      .catch(() => { if (card.value?.roleId === roleId) more.value = []; });
  } else {
    more.value = [];
  }
}

/** 標題與描述跟著手上這份卡走；先畫的那份就先寫，伺服器那份回來再寫一次。 */
function applyHead(c: { name: string; summary: string }) {
  document.title = pageTitle(displayName(c.name, locale.value));
  document.querySelector<HTMLMetaElement>('meta[name="description"]')?.setAttribute("content", c.summary);
}
// 字典在標題寫進分頁之後才載好時，再把分頁標題換成轉換後的寫法。
watch(shownName, (name) => { if (card.value) document.title = pageTitle(name); });

// 同一頁可能同時有好幾次讀卡在路上（進頁一次、身分到了再一次、開關改了又一次）。
// 只認最後一次：身分到之前發出的那次沒帶成人權限，它的 403 常常比後面那次的卡片晚回來，
// 照單全收就把已經畫好的卡蓋成門（玩家回報 2026-09-23，重新整理才好）。
let loadGeneration = 0;
/** afterIdentity：身分載好後的那次重讀。再被擋就是真的沒權限，畫門，不再重試。 */
async function load(afterIdentity = false) {
  const request = ++loadGeneration;
  // 換語言時手上還有卡：留著變淡，資料到了再換，不退回骨架
  revalidating.value = !!card.value;
  const id = route.params.id as string;
  const lang = contentLang(locale.value);
  // 剛才那一屏（榜單／搜尋／作者頁）看過這張卡：立刻整頁畫出來，不變淡也能點，
  // 伺服器那一份在背景更新。點一張卡要等一秒黑畫面的就是這一次往返（玩家回報 2026-09-17）。
  if (!card.value) card.value = recallCard(id);
  loading.value = !card.value;
  missing.value = false;
  gated.value = false;
  gateUnrated.value = false;
  regionBlocked.value = false;
  error.value = "";
  errorRetryable.value = false;
  const shown = card.value;
  if (shown) {
    applyHead(shown);
    loadDetails(shown.roleId, shown.author.handle, lang, (shown.provider as ProviderId) ?? currentProvider());
  }
  try {
    let fetched: CommunityCard;
    try {
      fetched = await fetchCard(id, lang);
    } catch (err) {
      if (!isRetryableServerError(err) || request !== loadGeneration) throw err;
      await waitRetryableDelay(err);
      if (request !== loadGeneration) return;
      fetched = await fetchCard(id, lang);
    }
    if (request !== loadGeneration) return;
    card.value = fetched;
    confirmed.value = true;
    if (card.value.num && id !== String(card.value.num)) {
      const url = new URL(window.location.href);
      url.pathname = lp(`/cards/${card.value.num}`);
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
  } catch (err) {
    if (request !== loadGeneration) return;
    if (err instanceof ApiError && err.status === 404) missing.value = true;
    // 先畫出來的那份（剛才那一屏記住的）也一起拿掉：這個地區不提供它
    else if (isRegionUnavailable(err)) { regionBlocked.value = true; card.value = null; confirmed.value = false; }
    else if (err instanceof ApiError && err.status === 403 && err.code === "adult_content") {
      // 被擋時身分可能還在路上：先留在骨架等它，開著就帶權限再讀一次，確定沒開才畫門。
      // 直接畫門的話，開了成人內容的人每次重新整理都會先看到門閃一下（玩家回報 2026-09-26）。
      if (!afterIdentity) {
        await session.restore();
        if (request !== loadGeneration) return;
        if (session.profile?.showNsfw) { void load(true); return; }
      }
      gateUnrated.value = err.reason === 'unrated';
      gated.value = true; card.value = null;
    }
    else {
      card.value = null; confirmed.value = false;
      errorRetryable.value = isRetryableServerError(err);
      error.value = errorRetryable.value ? t("state.temporaryBusy") : err instanceof Error ? err.message : t("state.loadFailed");
    }
    // A remembered preview is not current authorization after a failed read.
    loading.value = false;
    revalidating.value = false;
    return;
  }
  loading.value = false;
  revalidating.value = false;
  applyHead(card.value);
  // 每次審核通過都換一個 roleId。先畫的那份還是舊的時，舊 roleId 讀回來的介紹會被丟掉，要用新的再讀一次
  if (shown?.roleId !== card.value.roleId) loadDetails(card.value.roleId, card.value.author.handle, lang, (card.value.provider as ProviderId) ?? currentProvider());
  // 先畫的那份可能是別處帶過來的舊狀態（例如還沒上榜）：伺服器那份到了再讀一次評分
  else if (listed.value && !score.value) void loadScore();
}

// 卡號是本站發的永久數字（私有卡也有）：作者對外報卡、玩家在不能貼連結的地方靠它找卡
//（作者回報 2026-09-16 要 ID；2026-09-17 嫌一長串，改成短號）。搜尋框輸入卡號就會開這張卡。
// 拿不到剪貼簿就把它攤開讓人自己選。
async function copyId() {
  const id = card.value?.num ? String(card.value.num) : "";
  if (!id) return;
  try {
    await navigator.clipboard.writeText(id);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1800);
  } catch {
    await confirmDialog({ title: t("card.id"), message: t("card.copyIdManual"), detail: id, single: true });
  }
}

// 可遊玩平台和卡片本身同時查：原本要等卡片到了才掛上平台選單再查，兩趟往返疊在一起。
// 只有卡號連結先查——卡號是本站發的永久編號，一定指向同一張卡；其他形式的 ID 等卡片到了再照卡片 ID 查。
const platformsRequest = ref<{ id: string; request: Promise<CardPlatform[]> } | null>(null);
watch(() => route.params.id, () => {
  const id = String(route.params.id ?? "");
  platformsRequest.value = stageAvailable && /^[1-9]\d*$/.test(id) ? { id, request: fetchCardPlatforms(id) } : null;
  platformsRequest.value?.request.catch(() => {});
  card.value = null; readme.value = ""; detailsPending.value = false; more.value = []; artStep.value = 0; bannerStep.value = 0; editedAt.value = null;
  commentCount.value = null; showComments.value = true; score.value = null; introOpen.value = false; confirmed.value = false;
  load();
}, { immediate: true });
watch([locale, () => card.value?.id], () => { heatHintOpen.value = false; });
watch(locale, () => load());

// 加到主畫面：每張卡在卡片 App 網域上各自是一個 App（lib/site.ts），安裝要在那個網域的頁面上做，
// 所以按下去先過去那張卡的對話頁（帶 install=1，那邊會把提示卡拿出來）。
const installable = stageAvailable && canInstall();
function addToHome() {
  const c = card.value;
  if (!c) return;
  track("pwa_card_install_click", { subject: c.roleId });
  // 朋友分享的情境碼（?share=）一併帶過去：裝好之前先玩的那一局，卡片讀得到
  location.assign(withShareContext(playAppUrl(String(c.num ?? c.id), locale.value, { install: true, provider: c.provider }), route.query.share));
}

/**
 * 右欄常常比視窗高（評分、卡片資訊、其他作品加起來超過一個筆電螢幕）。只貼在頁首下，底部就永遠露不出來。
 * 把右欄高度交給 CSS：放得下就貼頁首，放不下就先跟著頁面捲，底部露出來再貼住。
 */
const side = ref<HTMLElement | null>(null);
let sideObserver: ResizeObserver | null = null;
watch(side, (el) => {
  sideObserver?.disconnect();
  sideObserver = null;
  if (!el || typeof ResizeObserver === "undefined") return;
  sideObserver = new ResizeObserver(() => el.style.setProperty("--side-h", `${el.offsetHeight}px`));
  sideObserver.observe(el);
});
onBeforeUnmount(() => { loadGeneration++; sideObserver?.disconnect(); introObserver?.disconnect(); scoreScope++; });

// ── 工坊（擴充）───────────────────────────────────────────────────────
// 分頁要不要出現看伺服器的 tabVisible（原卡作者開啟了工坊才是 true）；讀不到就當沒有，
// 卡片頁跟原本一樣。分頁記在網址（?tab=workshop），可以分享，手機返回鍵回到原分頁。
const wsPage = ref<CardWorkshopPage | null>(null);
/**
 * 第一次就讀不到工坊：一般進卡片頁時不畫分頁（卡片頁跟原本一樣）；直接開 ?tab=workshop 的人是衝著工坊來的，
 * 留著分頁、在分頁裡說讀不到並給重試（ui.md §4.1 錯誤態），開始對話不受影響。
 */
const wsFailed = ref(false);
const FAILED_PAGE: CardWorkshopPage = { tabVisible: true, allowNew: true, viewerIsOwner: false, total: 0, page: 1, hasMore: false, items: [] };
const wsShown = computed<CardWorkshopPage | null>(() => wsPage.value ?? (wsFailed.value && route.query.tab === "workshop" ? FAILED_PAGE : null));
/**
 * 加入清單、字數摘要、切換檔位都用「玩家實際玩的那一份」的 roleId（Harbor 平台的那個版本），不是卡片列上的 roleId：
 * 兩者可能不同（Worker 的 /platforms 給的是過審託管版），而上下文檔位存在玩的那一份上，畫布讀的也是它。
 */
const playRoleId = ref<string | null>(null);
watch(() => card.value?.id, () => { playRoleId.value = null; });
function onPlatforms(list: CardPlatform[]) { playRoleId.value = list.find((p) => p.provider === DEFAULT_PROVIDER && p.playable)?.roleId ?? null; }
const wsState = computed(() => (playRoleId.value && session.me ? cardWorkshop(playRoleId.value, session.me.accountNumId) : null));
const wsMembership = computed(() => wsState.value?.selection?.items.map((item) => item.workshopId).sort().join(",") ?? "");
const wsCount = computed(() => (wsState.value ? activeCount(wsState.value) : 0));
const hasRetained = computed(() => wsState.value?.selection?.items.some(item => item.creatorDeleted));
const wsRecTier = computed(() => tierLabel(wsState.value?.usage?.recommendedContextTokens));
const pageTab = computed<"intro" | "workshop">(() => (wsShown.value?.tabVisible && route.query.tab === "workshop" ? "workshop" : "intro"));
const pageTabs = computed(() => [
  { key: "intro" as const, label: t("workshop.tab.intro") },
  { key: "workshop" as const, label: t("workshop.tab.workshop"), count: wsShown.value?.total || null },
]);
function setPageTab(next: "intro" | "workshop") {
  if (next === pageTab.value) return;
  // 推一筆歷史：手機返回鍵回到上一個分頁，不是離開卡片頁
  void router.push({ query: { ...route.query, tab: next === "workshop" ? "workshop" : undefined, ws: undefined, wp: undefined }, state: carryEntry() });
}
let wsGeneration = 0;
// 工坊清單可能含只有目前帳號能看的項目。切換卡片或帳號時，立即丟掉前一份投影。
watch([() => card.value?.id, () => session.me?.accountNumId], () => {
  wsGeneration++;
  wsPage.value = null;
  wsFailed.value = false;
}, { flush: "sync" });
async function loadWorkshopPage(keepCurrent = false) {
  const c = card.value;
  const n = ++wsGeneration;
  if (!c) { wsPage.value = null; return; }
  try {
    const token = session.me ? await session.accessToken() : null;
    const got = await fetchCardWorkshop(c.id, { sort: "hot", page: 1 }, token);
    if (n === wsGeneration && card.value?.id === c.id) { wsPage.value = got; wsFailed.value = false; }
  } catch { if (n === wsGeneration && !keepCurrent) { wsPage.value = null; wsFailed.value = true; } }
}
async function loadWorkshop() {
  await loadWorkshopPage();
  const s = wsState.value;
  const token = s ? await session.accessToken() : null;
  if (s && token && s.status !== "loading") await loadCardWorkshop(s, token);
}
watch([() => card.value?.id, confirmed, () => session.me?.accountNumId, playRoleId], ([id, ok]) => { if (id && ok) void loadWorkshop(); });
// 保留卡片層的第一頁投影，切回「工坊」時可直接顯示最新計數。
watch([wsState, wsMembership], ([state], [previousState]) => {
  if (confirmed.value && state && state === previousState && wsPage.value) void loadWorkshopPage(true);
});

const toast = ref<InstanceType<typeof UndoToast> | null>(null);
const say = (text: string, undo?: () => void) => toast.value?.say(text, undo);
const joiner = useExtensionJoin(() => wsState.value, say);
const manageOpen = computed(() => route.query.manage === "1" && !!wsState.value);
function openManage() { void router.push({ query: { ...route.query, manage: "1" }, state: carryEntry() }); }
// 開管理推了一筆歷史（手機返回鍵關掉它）；從別處直接帶 ?manage=1 進來的（面板的「到工坊管理」開新分頁）沒有上一頁，改成換掉網址
function closeManage() {
  if (!route.query.manage) return;
  if (window.history.state?.back) router.back();
  else void router.replace({ query: { ...route.query, manage: undefined } });
}

/** 開始對話前：放不下才問三選一；夠用、只是低於建議都直接開始 */
const capacityAsk = ref<null | ((choice: "switch" | "manage" | "go" | null) => void)>(null);
const capacityBusy = ref(false);
const capacityError = ref("");
async function beforePlay(): Promise<false | Record<string, string>> {
  const s = wsState.value;
  if (!s?.usage || !wsCount.value || !needsCapacityChoice(s.usage)) return {};
  capacityError.value = "";
  for (;;) {
    const choice = await new Promise<"switch" | "manage" | "go" | null>((resolve) => { capacityAsk.value = resolve; });
    if (choice === "switch") {
      capacityBusy.value = true;
      try {
        const token = await session.accessToken();
        if (token && await switchToRecommended(s, token)) {
          capacityAsk.value = null;
          say(t("workshop.toast.switchedStart", { tier: tierLabel(s.usage?.currentContextTokens) }));
          return {};
        }
        capacityError.value = t("state.actionFailed");
      } catch (err) {
        capacityError.value = err instanceof Error ? err.message : t("state.actionFailed");
      } finally { capacityBusy.value = false; }
      continue;
    }
    capacityAsk.value = null;
    if (choice === "manage") { openManage(); return false; }
    if (choice === "go") return { wsCapacity: "trigger" };
    return false;
  }
}

// 開關改了要重讀。身分第一次載好（undefined → 值）只在門已經畫出來時重讀：
// 讀卡被擋時自己會等身分（見 load），卡已經讀到就不必再讀一次
watch(() => session.profile?.showNsfw, (now, before) => {
  if (now === before) return;
  if (before === undefined && !gated.value) return;
  void load();
});

watch(
  [() => route.hash, () => card.value?.id, loading, showComments, listed],
  async ([hash, id, isLoading, canShow, isListed]) => {
    if (hash !== "#comments" || !id || isLoading || !canShow || !isListed) return;
    await nextTick();
    document.getElementById("comments")?.scrollIntoView({ block: "start" });
  },
  { immediate: true },
);
</script>

<template>
  <NotFoundPage v-if="missing" :title="$t('card.notFound.title')" :hint="$t('card.notFound.hint')" />
  <RegionUnavailable v-else-if="regionBlocked" />
  <div v-else-if="gated" class="page"><AdultGate :unrated="gateUnrated" @enabled="load()" /></div>

  <div v-else class="page role">
    <!-- 骨架照著真的版面畫：封面＋名字，下面左右兩欄，資料來了不跳版 -->
    <div v-if="loading" aria-hidden="true">
      <div class="role__hero role__hero--plain">
        <div class="ghost role__art" />
        <div class="role__id">
          <div class="ghost" style="height: 32px; width: 70%" />
          <div class="ghost" style="height: 44px" />
          <div class="ghost" style="height: 44px; width: 200px; border-radius: 999px" />
        </div>
      </div>
      <div class="role__body">
        <div class="role__main"><div class="ghost" style="height: 320px; border-radius: 16px" /></div>
        <div class="role__side"><div class="ghost" style="height: 220px; border-radius: 16px" /></div>
      </div>
    </div>
    <div v-else-if="error" class="notice notice--error role__error" role="alert">
      <span class="role__error-text">{{ error }}</span>
      <button v-if="errorRetryable" type="button" class="btn btn--primary" @click="load()">{{ $t("state.refresh") }}</button>
    </div>

    <template v-else-if="card">
      <!-- 頂部橫幅：作者的橫式背景圖，下緣淡進頁面底色。沒有橫式圖就把直式圖糊掉當氛圍 -->
      <div v-if="banner" class="role__banner" aria-hidden="true">
        <img :key="banner" :src="banner" alt="" fetchpriority="high" @error="bannerStep += 1" />
      </div>
      <div v-else class="role__ambient" :style="{ backgroundImage: `url(${ambient})` }" aria-hidden="true" />

      <!-- 社群審核影響榜單收錄，詳情連結仍可分享。 -->

      <!-- 桌機的返回鈕：手機有系統返回手勢，版面也留給封面與名字 -->
      <CardBackLink :to="lp(BOARD_PATH)" :entry="cardEntry" class="btn btn--sm role__back" data-card-back>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
        <span>{{ $t("card.back") }}</span>
      </CardBackLink>

      <header class="role__hero settle" :class="{ 'role__hero--plain': !banner }" :aria-busy="revalidating || undefined">
        <div class="role__art">
          <img v-if="hasArt" :key="artUrls[artStep]" :src="artUrls[artStep]" alt="" :fetchpriority="banner ? 'auto' : 'high'" @error="artStep += 1" />
          <div v-else class="role__void" :style="{ background: `linear-gradient(160deg, hsl(${hue} 45% 78%), hsl(${(hue + 40) % 360} 40% 62%))` }">
            <span>{{ [...shownName][0] }}</span>
          </div>
          <!-- 左上：榜單榮譽的放大版（每期別最高一枚，日→週→月）。精選標移到左下，和卡片格的封面同一個位置：
               手機上這張圖只有約 92px 寬，精選標和三枚徽章放不進同一列 -->
          <div v-if="coverHonors(card.honors ?? []).length" class="role__marks">
            <RankBadge v-for="honor in coverHonors(card.honors ?? [])" :key="honor.window" :honor="honor" class="role__honor" />
          </div>
          <span v-if="card.featured" class="role__featured" :title="$t('card.featuredHint')"><span class="role__featured-long">{{ $t("card.featured") }}</span><span class="role__featured-short">{{ $t("card.featuredShort") }}</span></span>
        </div>

        <div class="role__id">
          <h1 class="role__name display" :class="{ 'role__name--designed': title.designed }" :style="title.designed ? { '--title-em': title.widestEm } : undefined">
            {{ title.text }}
          </h1>
          <div class="role__meta">
            <component :is="card.author.handle ? RouterLink : 'span'" :to="card.author.handle ? lp(`/authors/${card.author.handle}`) : undefined" class="role__by">
              <CommunityAvatar :handle="card.author.handle ?? undefined" :src="card.author.avatar" :name="card.author.name" class="role__by-avatar" />
              <CommunityName :handle="card.author.handle ?? undefined" :name="card.author.name" :official="card.author.official" />
            </component>
            <TipMenu v-if="tips.length" :tips="tips" variant="pill" />
            <a v-if="score" class="role__score" href="#score" @click.prevent="side?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })">
              <template v-if="score.count >= MIN_SCORE_COUNT || (own && score.count > 0)">
                <span class="role__score-star" aria-hidden="true">★</span>
                <strong>{{ score.average?.toFixed(1) }}</strong>
                <span class="subtle">{{ $t("score.count", { n: score.count }) }}</span>
              </template>
              <span v-else class="subtle">{{ $t("score.insufficient") }}</span>
            </a>
            <span v-if="wsPage?.viewerIsOwner && wsPage.tabVisible" class="chip ws-chip--on">{{ $t("workshop.badge.yours") }}</span>
            <span v-if="card.talkNum" class="subtle">{{ $t("card.talkCount", { n: compact(card.talkNum) }) }}</span>
            <span v-if="(card.heat ?? 0) > 0" class="subtle role__heat">{{ $t("card.heatCount", { n: compact(card.heat!) }) }}</span>
          </div>
          <!-- 一句話簡介；舊卡的簡介常常是一整段，頁首只露出三行，全文在下面的介紹或卡片的說明裡 -->
          <p v-if="card.summary" class="role__tagline" :title="shownSummary">{{ shownSummary }}</p>

          <!-- 主行動：桌機在這一列；手機固定在畫面最底部（見樣式），不會落到第一屏外 -->
          <div class="role__actions">
            <div class="role__cta" v-bottom-bar>
              <CardPlatforms v-if="stageAvailable" class="role__platforms" :card-id="card.id" :provider="card.provider" :card-number="card.num" :pending="platformsRequest" :intro="playIntro" :before-play="beforePlay" @platforms="onPlatforms" />
              <LibraryToggle v-if="listed" kind="favorites" :target="card.id" @count="card.favoriteCount = $event" />
              <ShareMenu data-tour="card-share" :url="shareUrl" :short-copy-key="shortCopyKey"
                :prepare-copy-url="prepareCardCopy" :title="card.name" :subject="card.roleId" />
            </div>
          </div>
          <!-- 已刪除作品沒有詳情頁，即使全關仍需從管理重新啟用或移除。 -->
          <p v-if="stageAvailable && ((wsCount && wsPage?.tabVisible) || hasRetained)" class="role__ws">
            <WorkshopIcon name="layers" />
            <span v-if="wsCount && wsPage?.tabVisible">{{ wsRecTier ? $t("workshop.start.hint", { n: wsCount, tier: wsRecTier }) : $t("workshop.start.hintNoTier", { n: wsCount }) }}</span>
            <button type="button" class="role__ws-manage" @click="openManage">{{ $t("workshop.strip.manage") }}</button>
          </p>
          <!-- 分級標示緊貼開始對話（遊戲軟體分級管理辦法第 11、12 條：標識與情節名稱放在說明或起始處旁）。
               評級缺失的舊一般卡不標（owner 2026-10-10），作者下次送審時補上 -->
          <div v-if="card.rating" class="role__grade" data-tour="card-grade">
            <RatingMark :rating="card.rating" :descriptors="card.ratingDescriptors ?? []" />
          </div>
          <CardOwnerActions :card="card" @submitted="load" />

          <ul v-if="gameCard || card.fandom || shownTags.length || card.honors?.length" class="role__tags">
            <li v-if="gameCard"><GameMark size="lg" /></li>
            <CardHonors :card-id="card.id" :honors="card.honors" />
            <li v-if="card.fandom">
              <RouterLink :to="{ path: lp('/search'), query: { fandom: card.fandomKey ?? card.fandom } }" class="chip role__fandom">{{ $t("card.fandom") }} {{ cardFandom(card, locale) }}</RouterLink>
            </li>
            <li v-for="tag in shownTags" :key="tag">
              <RouterLink :to="{ path: lp(BOARD_PATH), query: { tag } }" class="chip">#{{ tag }}</RouterLink>
            </li>
          </ul>
          <GameGenres v-if="gameCard" class="role__genres" :card-id="card.id" :votes="card.gameTagVotes ?? []" :state="card.gameVote ?? null" :adult="adultTagsVisible(session)" />
        </div>
      </header>

      <LineTabs v-if="wsShown?.tabVisible" class="role__tabs" :tabs="pageTabs" :model-value="pageTab" :label="$t('workshop.tab.label')" id-prefix="card" @update:model-value="setPageTab" />
      <WorkshopTab v-if="pageTab === 'workshop' && wsShown" class="role__ws-tab" :card-id="card.id" :card-num="String(card.num ?? card.id)" :role-id="card.roleId" :initial="wsShown" :initial-failed="!wsPage" :membership="wsMembership" @retry="loadWorkshop" @refresh="loadWorkshopPage()" :state="wsState" :join-busy="joiner.busy.value" @manage="openManage" @join="joiner.join" />
      <div v-else class="role__body" :id="wsShown?.tabVisible ? 'card-panel' : undefined" :role="wsShown?.tabVisible ? 'tabpanel' : undefined" :aria-labelledby="wsShown?.tabVisible ? 'card-tab-intro' : undefined" :aria-busy="revalidating || undefined">
        <div class="role__main">
          <!-- 宣傳圖與介紹是同一塊：手機版各區塊散進具名格，分開放的話宣傳圖會被排到別的空格 -->
          <div v-if="promoImages.length || detailsPending || hasIntro" class="role__lead">
            <p v-if="promoPreview" class="role__preview-note" role="note">{{ $t("games.card.media.preview") }}</p>
            <GameMedia v-if="promoImages.length" class="role__media" :images="promoImages" />
            <!-- 介紹：沒有「介紹」標題（看到內容就知道），頂端跟右欄第一塊對齊 -->
            <section v-if="detailsPending && !hasIntro" class="role__intro-wrap" aria-hidden="true">
              <div class="ghost role__intro-ghost" />
            </section>
            <section v-else-if="hasIntro" class="role__intro-wrap" aria-labelledby="intro-h" data-tour="card-intro">
              <h2 id="intro-h" class="sr-only">{{ $t("card.about") }}</h2>
              <div ref="introBox" class="role__intro panel" :class="{ 'role__intro--clamped': introLong && !introOpen }" :style="{ '--intro-max': `${INTRO_MAX}px` }">
                <ReadmeView v-if="readmeHtml" :html="readmeHtml" />
                <p v-else class="role__text">{{ shownSummary }}</p>
                <div v-if="introLong && !introOpen" class="role__intro-fade">
                  <button type="button" class="btn" @click="introOpen = true">{{ $t("card.aboutMore") }}</button>
                </div>
              </div>
            </section>
          </div>

          <CardVersionHistory :key="card.id" class="role__versions-wrap" :card-id="card.id" :target="typeof route.query.version==='string'?route.query.version:undefined" />

          <!-- 評論：接在介紹下面；作者關掉評論、或卡還沒上榜就不放 -->
          <section v-if="showComments && listed" id="comments" class="role__comments-wrap" aria-labelledby="comments-h">
            <h2 id="comments-h" class="role__h2">{{ $t("card.tab.comments") }}<span v-if="commentCount" class="role__h2-n">{{ commentCount }}</span></h2>
            <div class="panel role__comments">
              <CommentPanel v-if="confirmed || (card.rating !== 'R' && card.status !== 'unlisted' && card.status !== 'private')" :key="card.id" data-tour="card-comments" :card-id="card.id" :role-id="card.roleId" :my-score="score?.mine ?? null" @count="commentCount = $event" />
            </div>
          </section>
        </div>

        <aside ref="side" class="role__side">
          <CardScore v-if="listed && score" id="score" class="role__score-box"
            :score="score" :own="own" :busy="!!scorePending" :pending-star="scorePending?.star"
            :rejection="scoreRejection" @dismiss="scoreRejection = null" @rate="rate" @write="writeReview" />
          <!-- 卡片數據（篇幅、聊滿人數）：桌機在評分之後；手機排在名字與簡介正下方、介紹之前，預設收合 -->
          <CardQualitySection v-if="listed" :key="card.id" class="role__quality" :card="card" />

          <CardSpendLeaderboard v-if="card.provider===DEFAULT_PROVIDER" :key="card.id" :card-id="card.id" :play-url="stageAvailable ? playAppUrl(String(card.num ?? card.id), locale, { provider: card.provider }) : undefined" />

          <section class="panel role__info" :aria-label="$t('card.info')">
            <dl class="role__stats">
              <div class="stat"><dt>{{ $t("card.stat.talk") }}</dt><dd>{{ compact(card.talkNum) }}</dd></div>
              <div class="stat" :title="heatHintOpen ? undefined : $t('card.stat.heatHint')">
                <dt>
                  <button type="button" class="stat__hint-toggle" :aria-expanded="heatHintOpen"
                    aria-controls="card-heat-hint" @click="heatHintOpen = !heatHintOpen">
                    {{ $t("card.stat.heat") }}
                    <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                      <circle cx="8" cy="8" r="6.5" /><path d="M8 7.5v3.75M8 4.75v.1" />
                    </svg>
                  </button>
                </dt>
                <dd>{{ (card.heat ?? 0) > 0 ? compact(card.heat!) : "—" }}</dd>
              </div>
              <div class="stat"><dt>{{ $t("card.stat.follow") }}</dt><dd>{{ compact(card.favoriteCount ?? 0) }}</dd></div>
            </dl>
            <p v-show="heatHintOpen" id="card-heat-hint" class="stat__hint">{{ $t("card.stat.heatHint") }}</p>
            <dl class="role__kv">
              <template v-if="card.num">
                <dt>{{ $t("card.id") }}</dt>
                <dd>
                  <button type="button" class="role__cid" :title="$t('card.copyId')" @click="copyId">
                    <code class="mono">#{{ card.num }}</code>
                    <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4" /><path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
                  </button>
                </dd>
              </template>
              <dt>{{ $t("card.language") }}</dt><dd>{{ zoneLabel(card.zone) }}</dd>
            </dl>
            <div class="role__links">
              <RouterLink v-if="stageAvailable && card.provider === DEFAULT_PROVIDER && (playRoleId || authorView)" :to="lp(`/cards/${encodeURIComponent(String(card.num ?? card.id))}/import`)">{{ $t("card.importChat") }}</RouterLink>
              <CardReportControl :card-id="reportTarget(card)" :own="own" />
              <!-- 加到主畫面：能裝網頁的瀏覽器才出現；成人卡要過了門（有鑰匙）才有 -->
              <button v-if="installable && ((card.rating !== 'R' && card.status !== 'unlisted' && card.status !== 'private') || card.shortcutKey)" type="button" @click="addToHome">{{ $t("card.addHome") }}</button>
            </div>
          </section>

          <CardUsedComponents v-if="card.usedComponents?.length" :items="card.usedComponents" />

          <section v-if="more.length || tips.length" class="panel role__more" :class="{ 'role__more--tips': tips.length }" aria-labelledby="more-h">
            <!-- 作者綁了打賞：這塊變成作者區塊，頭上是作者與打賞按鈕，其他作品接在下面 -->
            <div v-if="tips.length" class="role__author">
              <component :is="card.author.handle ? RouterLink : 'span'" :to="card.author.handle ? lp(`/authors/${card.author.handle}`) : undefined" class="role__author-who">
                <CommunityAvatar :handle="card.author.handle ?? undefined" :src="card.author.avatar" :name="card.author.name" class="role__author-avatar" />
                <CommunityName :handle="card.author.handle ?? undefined" :name="card.author.name" />
              </component>
              <TipMenu :tips="tips" variant="block" />
            </div>
            <h2 v-if="more.length" id="more-h" class="role__more-title">
              <i18n-t keypath="card.moreBy" tag="span">
                <template #author>{{ card.author.name }}<OfficialBadge v-if="card.author.official === true" class="role__more-official" /></template>
              </i18n-t>
              <RouterLink v-if="card.author.handle" :to="lp(`/authors/${card.author.handle}`)">{{ $t("card.moreAll") }}</RouterLink>
            </h2>
            <h2 v-else id="more-h" class="sr-only">{{ card.author.name }}</h2>
            <RouterLink v-for="m in more" :key="m.id" :to="lp(`/cards/${m.num ?? m.id}`)" class="role__mini">
              <CoverImg v-if="m.avatarUrl" :src="m.avatarUrl" :sensitive="m.coverSensitive" loading="lazy" />
              <span v-else class="role__mini-void" :style="{ background: `hsl(${hueFrom(m.name)} 40% 62%)` }" />
              <span class="role__mini-text">
                <strong>{{ displayName(m.name, locale) }}</strong>
                <span class="subtle">{{ displayName(m.summary, locale) }}</span>
              </span>
            </RouterLink>
          </section>
        </aside>
      </div>
    </template>

    <ManageDialog v-if="manageOpen && wsState" :state="wsState" @close="closeManage" @toast="say" />
    <CapacityChoiceDialog v-if="capacityAsk && wsState?.usage" :usage="wsState.usage" :busy="capacityBusy" :error="capacityError" @close="capacityAsk(null)" @choose="capacityAsk($event)" />
    <AdultConsentDialog v-if="joiner.askingAdult.value" :higher-rated-extension="joiner.askingAdult.value.extension.adult"
      @close="joiner.askingAdult.value = null" @done="joiner.adultDone" />
    <UndoToast ref="toast" />
    <!-- live region 要先存在再改內容，讀屏器才會唸；所以常駐、用 hidden 切 -->
    <div class="toast" role="status" :hidden="!copied">{{ copied ? $t("card.idCopied") : "" }}</div>
  </div>
</template>

<style scoped>
.role { position: relative; }
.role__error { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2) var(--s-4); }
.role__error-text { min-width: 0; overflow-wrap: anywhere; }
.role__error-text:lang(ko) { word-break: keep-all; }
.role__error-text:lang(ja) { word-break: auto-phrase; }

.role__ambient {
  position: absolute; inset: 0 -50vw auto -50vw; height: 50vh; z-index: 0;
  background-size: cover; background-position: center 30%;
  opacity: 0.28; filter: blur(64px) saturate(1.2);
  mask-image: linear-gradient(to bottom, #000 20%, transparent);
  -webkit-mask-image: linear-gradient(to bottom, #000 20%, transparent);
  pointer-events: none;
}

/* 橫幅滿版：上半保留原圖色彩（日間也不刷白），下緣才淡進頁面底色；文字一律排在橫幅之後，只有封面壓在圖上 */
.role__banner {
  --banner-h: 320px;
  position: absolute; z-index: 0; top: calc(-1 * var(--s-5)); left: 50%; width: 100vw; height: var(--banner-h);
  transform: translateX(-50%); overflow: hidden; pointer-events: none;
}
.role__banner img { width: 100%; height: 100%; object-fit: cover; object-position: center 20%; }
.role__banner::after {
  content: ""; position: absolute; inset: 0;
  background: linear-gradient(to bottom, transparent 0%, transparent 45%, color-mix(in srgb, var(--hr-page-bg) 70%, transparent) 75%, var(--hr-page-bg) 97%);
}

.role__own { position: relative; z-index: 1; margin-bottom: var(--s-4); }

/* 返回鈕：在橫幅上也讀得到（.btn 自帶 --surface 底）；佔掉的高度從橫幅版的上留白扣回，封面位置不動 */
.role__back { position: relative; z-index: 3; margin-bottom: var(--s-3); padding-inline-start: var(--s-2); }
.role__back svg { width: 16px; height: 16px; }
@media (min-width: 821px) { .role__back + .role__hero:not(.role__hero--plain) { margin-top: calc(170px - var(--h-sm) - var(--s-3)); } }

/* ── 身分列 ── */
/* 疊在下半部之上：手機的「開始對話」固定在畫面底部，是身分列裡的元素，要蓋得過捲上來的評論 */
.role__hero {
  position: relative; z-index: 2;
  display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: var(--s-6); align-items: start;
  margin-top: 170px;
}
.role__hero > .role__id { padding-top: 106px; }
.role__hero--plain { margin-top: 0; }
.role__hero--plain > .role__id { padding-top: var(--s-2); }

.role__art { position: relative; aspect-ratio: 3 / 4; border-radius: var(--r-lg); overflow: hidden; background: var(--surface-2); box-shadow: 0 0 0 1px var(--line), var(--shadow-md); }
.role__art img { width: 100%; height: 100%; object-fit: cover; }
/* 大圖寬時用放大版（43 高）；手機上大圖縮成小圖（約 92 寬），徽章跟卡片格的封面一樣用 24 高，三枚才放得下 */
.role__art { container-type: inline-size; }
.role__marks { position: absolute; left: 8px; top: 8px; right: 8px; display: flex; align-items: center; gap: 3px; pointer-events: none; --rank-badge-h: 43px; }
@container (max-width: 200px) { .role__marks { left: 5px; top: 5px; gap: 1px; --rank-badge-h: 24px; } }
/* 小圖上精選標用短字（和卡片格同一個字），長字放不下 */
.role__featured-short { display: none; }
@container (max-width: 200px) { .role__featured-long { display: none; } .role__featured-short { display: inline; } }
.role__honor { filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.4)); }
.role__featured {
  position: absolute; left: 8px; bottom: 8px; max-width: calc(100% - 16px);
  display: inline-flex; align-items: center; height: 20px; padding: 0 7px;
  border-radius: 4px; background: var(--accent-deep); color: var(--on-accent);
  font-size: 11px; font-weight: 700; letter-spacing: 0.02em; line-height: 1;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.role__void { display: grid; place-items: center; height: 100%; }
.role__void span { font-size: 80px; font-weight: 600; color: rgba(255, 255, 255, 0.9); }

.role__id { display: grid; gap: var(--s-3); min-width: 0; overflow-wrap: anywhere; container-type: inline-size; align-content: start; }
/* 名字與榜單卡片同一套規則（見 title-layout.ts）：留作者的換行、先在空格換行 */
.role__name { font-size: 30px; line-height: 1.25; white-space: pre-line; overflow-wrap: break-word; text-wrap: balance; }
.role__name--designed { word-break: keep-all; font-size: clamp(18px, 100cqi / var(--title-em, 1), 30px); }
.role__meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-4); font-size: 13.5px; }
.role__by { display: inline-flex; align-items: center; gap: 8px; min-width: 0; font-weight: 600; color: var(--text); }
a.role__by:hover { color: var(--accent-text); }
.role__by :deep(img), .role__by :deep(.role__by-avatar) { width: 24px; height: 24px; border-radius: var(--r-pill); object-fit: cover; flex: none; font-size: 11px; }
.role__score { display: inline-flex; align-items: center; gap: 5px; color: var(--text); }
.role__score-star { color: var(--gold); }
.role__tagline {
  margin: 0; max-width: 62ch; font-size: 16px; line-height: 1.65; color: var(--text-2); white-space: pre-line;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}

.role__actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.role__cta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
/* 收藏、分享、主按鈕永遠同一排；錯誤各自佔滿一行（桌機在下、手機在上），不跟按鈕搶寬度也不推動按鈕 */
.role__cta > .library-toggle, .role__cta > .role__platforms { display: contents; }
.role__cta > .library-toggle :deep([role="alert"]), .role__cta > .role__platforms :deep([role="alert"]) { order: 3; flex: 0 0 100%; max-width: none; margin: 0; }
/* 有好幾個平台可選時，選單與說明也各佔一行 */
.role__cta > .role__platforms :deep(> :is(fieldset, .note)) { flex: 0 0 100%; }
.role__platforms { width: auto; min-width: 200px; }
.role__platforms :deep(.btn--primary) { min-width: 200px; }
.role__grade { display: flex; }
.role__ws { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; font-size: 13px; color: var(--text-2); }
.role__ws svg { width: 16px; height: 16px; flex: none; color: var(--accent-text); }
.role__ws-manage { padding: 0; border: 0; background: none; font: inherit; font-weight: 600; color: var(--accent-text); cursor: pointer; }
.role__tabs { position: relative; z-index: 1; margin-top: var(--s-5); }
.role__ws-tab { position: relative; z-index: 1; margin-top: var(--s-5); }
/* 每一個（含換行後的第二行）都垂直置中、同高（owner 2026-11-03：「至少，它得居中對齊吧？」） */
.role__tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; padding: 0; list-style: none; }
.role__tags > li { display: flex; align-items: center; }
.role__genres { margin-top: var(--s-2); }
/* 宣傳圖接在介紹上方；作者預覽說明貼著宣傳圖，不另隔一大段 */
.role__preview-note { margin: 0 0 calc(var(--s-2) - var(--lead-gap)); padding: var(--s-2) var(--s-3); border-radius: var(--r-md); background: var(--surface-2); color: var(--text-2); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
:lang(ko) .role__preview-note { word-break: keep-all; }
.role__fandom { color: var(--text); box-shadow: inset 0 0 0 1px var(--line-strong); background: transparent; }

/* ── 下半：左欄介紹＋評論，右欄黏住 ── */
.role__body {
  position: relative; z-index: 1;
  display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: var(--s-6); align-items: start;
  margin-top: var(--s-6);
}
.role__main { display: grid; gap: var(--s-6); min-width: 0; align-content: start; }
.role__lead { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--lead-gap); min-width: 0; --lead-gap: var(--s-6); }
.role__side {
  display: grid; gap: var(--s-4); min-width: 0;
  position: sticky;
  top: min(calc(var(--header-h) + var(--s-4)), calc(100vh - var(--side-h, 0px) - var(--s-4)));
  top: min(calc(var(--header-h) + var(--s-4)), calc(100dvh - var(--side-h, 0px) - var(--s-4)));
}

.role__intro { position: relative; padding: var(--s-5) var(--s-6); overflow: hidden; }
.role__intro--clamped { max-height: var(--intro-max); }
.role__intro-fade {
  position: absolute; left: 0; right: 0; bottom: 0; height: 160px;
  display: flex; align-items: flex-end; justify-content: center; padding-bottom: var(--s-4);
  background: linear-gradient(to bottom, transparent, var(--surface) 70%);
}
.role__intro-ghost { height: 280px; border-radius: var(--r-lg); }
.role__text { margin: 0; max-width: 68ch; font-size: 15px; line-height: 1.8; white-space: pre-wrap; }


.role__h2 { display: flex; align-items: baseline; gap: 8px; margin: 0 0 var(--s-3); font-size: 18px; }
.role__h2-n { font-size: 13px; font-weight: 400; color: var(--text-3); font-variant-numeric: tabular-nums; }
.role__comments { padding: var(--s-5); }
#comments { scroll-margin-top: calc(var(--header-h) + var(--s-4)); }

.role__info { display: grid; gap: var(--s-3); padding: var(--s-4); }
/* 三格的標籤與數字各佔同一列（subgrid），同列以基線對齊：中日韓字型的標籤與拉丁字型的數字單獨排，基線會差一點 */
.role__stats { display: grid; grid-template-columns: repeat(3, 1fr); grid-template-rows: auto auto; align-items: baseline; gap: 0 var(--s-2); margin: 0; padding-bottom: var(--s-3); box-shadow: 0 1px 0 var(--line); text-align: center; }
.role__stats .stat { display: grid; grid-row: span 2; grid-template-rows: subgrid; }
.role__stats .stat dt { display: flex; align-items: center; justify-content: center; }
.role__stats .stat dd { font-size: 17px; }
.stat__hint-toggle {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  min-width: var(--h-sm); min-height: var(--h-sm); padding: 0 4px; border: 0; border-radius: var(--r-sm);
  background: none; color: var(--text-3); font: inherit; cursor: pointer;
}
.stat__hint-toggle:focus-visible { outline-offset: -2px; }
.stat__hint-toggle:hover, .stat__hint-toggle[aria-expanded="true"] { color: var(--accent-text); }
.stat__hint { margin: 0; font-size: 13px; line-height: 1.55; color: var(--text-2); }
.stat__hint:lang(ko) { word-break: keep-all; }
.stat__hint:lang(ja) { word-break: auto-phrase; }
.role__heat { white-space: nowrap; }
.role__kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px var(--s-4); margin: 0; font-size: 13.5px; }
.role__kv dt { color: var(--text-3); }
.role__kv dd { margin: 0; text-align: right; overflow-wrap: anywhere; }
.role__cid { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: none; color: var(--text); font: inherit; cursor: pointer; }
.role__cid code { font-size: 12.5px; }
.role__cid svg { width: 14px; height: 14px; color: var(--text-3); }
.role__cid:hover svg { color: var(--accent-text); }
.role__links { display: flex; flex-wrap: wrap; gap: var(--s-2) var(--s-4); padding-top: var(--s-3); box-shadow: 0 -1px 0 var(--line); font-size: 13px; }
.role__links a, .role__links button { padding: 0; border: 0; background: none; font: inherit; color: var(--text-2); cursor: pointer; }
.role__links a:hover, .role__links button:hover { color: var(--accent-text); }

.role__more { display: grid; gap: 2px; padding: var(--s-4) var(--s-3); }
.role__author { display: grid; gap: var(--s-3); margin: 0 var(--s-1); }
.role__more--tips .role__author + .role__more-title { margin-top: var(--s-3); padding-top: var(--s-4); box-shadow: 0 -1px 0 var(--line); }
.role__author-who { display: flex; align-items: center; gap: var(--s-3); min-width: 0; font-size: 15px; font-weight: 600; color: var(--text); }
a.role__author-who:hover { color: var(--accent-text); }
.role__author-who :deep(img), .role__author-who :deep(.role__author-avatar) { width: 40px; height: 40px; border-radius: var(--r-pill); object-fit: cover; flex: none; font-size: 15px; }
.role__more-title { display: flex; justify-content: space-between; align-items: baseline; gap: var(--s-2); margin: 0 var(--s-1) var(--s-2); font-size: 13px; font-weight: 600; color: var(--text-2); }
.role__more-title span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.role__more-official { margin-inline-start: var(--s-1); }
.role__more-title a { flex: none; font-size: 12.5px; color: var(--accent-text); }
.role__mini { display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: var(--s-3); align-items: center; padding: 6px; border-radius: var(--r-md); color: var(--text); transition: background var(--dur) var(--ease); }
.role__mini:hover { background: var(--surface-2); }
.role__mini img, .role__mini-void { width: 44px; aspect-ratio: 3 / 4; border-radius: var(--r-sm); object-fit: cover; }
.role__mini-text { display: grid; min-width: 0; }
.role__mini-text strong, .role__mini-text span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.role__mini-text strong { font-size: 13.5px; }
.role__mini-text span { font-size: 12px; }

/* ── 手機：單欄，介紹 → 評分 → 評論 → 卡片資訊 → 其他作品；開始對話固定在畫面最底部 ── */
@media (max-width: 820px) {
  .role__back { display: none; }
  .role__comments :deep(.cmt--card > .toast) { bottom: calc(var(--h-lg) + var(--s-3) * 3 + env(safe-area-inset-bottom)); }
  .role { padding-bottom: calc(var(--s-8) + 72px); }
  .role__banner { --banner-h: 230px; top: calc(-1 * var(--s-4)); }
  .role__hero {
    grid-template-columns: 104px minmax(0, 1fr); column-gap: var(--s-4); row-gap: var(--s-3);
    grid-template-areas: "art name" "meta meta" "tagline tagline" "ws ws" "grade grade" "owner owner" "tags tags";
    align-items: end; margin-top: 120px;
  }
  .role__hero--plain { margin-top: 0; }
  .role__hero > .role__id { display: contents; }
  .role__art { grid-area: art; }
  .role__name { grid-area: name; font-size: 21px; align-self: end; }
  .role__name--designed { font-size: clamp(15px, 100cqi / var(--title-em, 1), 21px); }
  .role__meta { grid-area: meta; }
  .role__tagline { grid-area: tagline; font-size: 15px; }
  /* 動作列整條搬到畫面底部（收藏、分享、開始對話），身分列裡不留一行空的 */
  .role__actions { display: contents; }
  .role__grade { grid-area: grade; }
  .role__ws { grid-area: ws; }
  .role__hero :deep(.card-owner-actions) { grid-area: owner; }
  .role__tags { grid-area: tags; }
  /* 遊戲類型沒有自己的格：不給的話自動排進 104px 的封面欄，tag 被擠成一行一顆（美術總監 12/14 上線簽核） */
  .role__genres { grid-column: 1 / -1; margin-top: 0; }
  .role__cta {
    position: fixed; z-index: 15; left: 0; right: 0; bottom: 0;
    padding: 12px var(--s-4) calc(12px + env(safe-area-inset-bottom, 0px));
    background: color-mix(in srgb, var(--hr-page-bg) 84%, transparent);
    backdrop-filter: blur(16px) saturate(1.2); -webkit-backdrop-filter: blur(16px) saturate(1.2);
    box-shadow: 0 -1px 0 var(--line);
  }
  .role__cta > .library-toggle :deep([role="alert"]), .role__cta > .role__platforms :deep([role="alert"]) { order: 0; }
  .role__cta > .library-toggle :deep(.btn), .role__cta > .sh { order: 1; flex: none; }
  .role__cta > .role__platforms :deep(> :is(.btn, .subtle:not(.note))) { order: 2; flex: 1; min-width: 0; margin: 0; }

  .role__body { grid-template-columns: minmax(0, 1fr); grid-template-areas: "intro" "versions" "score" "spend" "comments" "info" "more"; gap: var(--s-5); margin-top: var(--s-5); }
  .role__main, .role__side { display: contents; }
  .role__lead { grid-area: intro; --lead-gap: var(--s-5); }
  .role__versions-wrap { grid-area: versions; }
  .role__score-box { grid-area: score; }
  .role__quality { grid-area: quality; }
  .role__comments-wrap { grid-area: comments; }
  .role__info { grid-area: info; }
  .role__more { grid-area: more; }
  /* 作者綁了打賞：作者區塊從最底下移到介紹正下方，讀完介紹就看得到（其他作品跟著上來） */
  .role__body:has(.role__more--tips) { grid-template-areas: "intro" "versions" "more" "score" "spend" "comments" "info"; }
  /* 卡片數據在名字與簡介正下方、介紹之前；沒有這一塊時不留空列 */
  .role__body:has(.role__quality) { grid-template-areas: "quality" "intro" "versions" "score" "spend" "comments" "info" "more"; }
  .role__body:has(.role__quality):has(.role__more--tips) { grid-template-areas: "quality" "intro" "versions" "more" "score" "spend" "comments" "info"; }
  .role__intro { padding: var(--s-4); }
  .role__comments { padding: var(--s-4); }
}
@media (max-width: 400px) {
  .role__hero { grid-template-columns: 92px minmax(0, 1fr); }
}
</style>
