<script setup lang="ts">
import { stageAvailable } from "@stage-site";
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import { siteNoticeSuppressesUpdatesKey } from "@/lib/site-notice";
import { boardEndKey, boardListEndKey } from "@/lib/site-links";
import BoardCarousel from "@/components/BoardCarousel.vue";
import DownloadBanner from "@/components/DownloadBanner.vue";
import MascotWelcome from "@/components/MascotWelcome.vue";
import MascotHome from "@/components/MascotHome.vue";
import { useMascotWelcome } from "@/lib/mascot-home";
import { tourState } from "@/lib/coach-tour";
import { isNewMember, starterFor, tourDone } from "@/lib/onboarding";
import { signedInGuess } from "@/lib/signin-hint";
import type { CommunityCard } from "@/lib/types";
import FollowFeed from "@/components/FollowFeed.vue";
import CardGrid from "@/components/CardGrid.vue";
import { fetchBoard, fetchCard, fetchTagCounts } from "@/lib/api";
import { recallStream, rememberStream, prepareBoardScroll } from "@/lib/board-memory";
import { boardContinuations, createBoardStream } from "@/lib/board-stream";
import { takeInlineBoard, takeInlineCounts } from "@/lib/board-inline";
import { recallTagCounts, rememberTagCounts } from "@/lib/tag-counts-memory";
import { rememberCards } from "@/lib/card-memory";
import { contentLang, defaultZone } from "@/lib/i18n";
import DiscoveryTags from "@/components/DiscoveryTags.vue";
import NewcomerStrip from "@/components/checkin/NewcomerStrip.vue";
import NewcomerNudge from "@/components/checkin/NewcomerNudge.vue";
import { selectedTags } from "@/lib/discovery";
import { useLocalePath } from "@/lib/use-locale";
import { useMediaQuery } from "@/lib/use-media";
import { useSession } from "@/lib/session";
import { useCheckin } from "@/lib/checkin-store";
import { currentStep } from "@/lib/newcomer-tour";
import { adultTagsVisible, viewerAdult } from "@/lib/adult-consent";
import { hideParam } from "@/lib/hidden-tags";
import { track } from "@/lib/track";
import type { CardPage, Sort } from "@/lib/types";
import UpdateStrip from "@/components/UpdateStrip.vue";
import { BOARD_CONTROLS, BOARD_CONTROL_CLICK, BOARD_PERIODS, BOARD_TABS, BOARD_TAB_CLICK, type BoardTab } from "../../../shared/board-events";
import { RATINGS, RATING_NAMES, type Rating } from "../../../shared/content-rating";
import { hasLockedDiscoveryTag, tagNamesFor } from "../../../shared/tag-catalog";

const route = useRoute();
const router = useRouter();
const { locale, lp } = useLocalePath();
const session = useSession();
const checkin = useCheckin();

const { t } = useI18n();

const stream = createBoardStream(fetchBoard, canLoad);
const feed = stream.state;
const boardEnded = inject(boardEndKey, ref(false));
const boardListEnd = inject(boardListEndKey, ref(false));
watch(() => feed.done && !feed.loading && !feed.error && [feed.first, feed.week, feed.month, feed.hot].some(part => !!part?.items.length), allowed => { boardListEnd.value = allowed; }, { immediate: true });
watch(() => feed.done, done => { boardEnded.value = done; }, { immediate: true });
const page = computed(() => feed.first);
const more = computed(() => [feed.week, feed.month, feed.hot].flatMap(part => part?.items ?? []));
const continuations = computed(() => boardContinuations(feed, defaultFeed.value, sort.value));
const loading = computed(() => feed.loading);
/**
 * 從其他分頁點「榜單」進日榜。已在日、週、月榜時再點「榜單」保留原頁。
 * 全站收藏數排行與評分排行不在分頁列：舊網址 ?sort=favorites／score 不在 SORTS 裡，照沒帶 sort 退回日榜。
 * 評分排序改放搜尋頁的排序選單（站方「評分放篩選」）；收藏排行站方說跟最熱差不多，網頁不放。伺服器兩種排法都還在（開放 API 在用）。
 * 「關注」是另一種清單（關注作者的動態），不是排法，但跟排序排在同一列、同一個樣式。
 * 成就榜（年度積分、作者成就、綜合成就）排的是人，不是角色卡，放在獨立的 /achievements（owner 2026-11-20）；舊網址 ?mode=achievements 轉過去。
 */
const PERIODS = BOARD_PERIODS;
const TABS = BOARD_TABS;
const SORTS: Sort[] = [...PERIODS, ...TABS.filter(s => s !== "following")];
const restoring = ref(false);
/** 窄螢幕的類型列收成一顆鈕，跟分級選單排在同一列（見 DiscoveryTags 的 popover） */
const narrow = useMediaQuery("(max-width: 640px)");
const sentinel = ref<HTMLElement | null>(null);
let mounted = false;
function canLoad() {
  return !mounted || (document.visibilityState !== "hidden" && ![...document.querySelectorAll<HTMLElement>('[data-discovery-overlay], [role="menu"], [role="dialog"], dialog[open]')].some(el => el.getClientRects().length > 0));
}
/** 角色卡探索或關注動態；相容舊作者榜連結。 */
const mode = computed(() => ["following", "authors"].includes(String(route.query.mode)) ? "following" : "cards");
// 成就榜搬到獨立頁面前發出去的連結（更新說明、分享）：帶著榜別與期間轉過去
watch(() => route.query.mode, (m) => {
  if (m !== "achievements") return;
  const { board, period } = route.query;
  void router.replace({ path: lp("/achievements"), query: { ...(typeof board === "string" ? { board } : {}), ...(typeof period === "string" ? { period } : {}) } });
}, { immediate: true });
const sort = computed(() => SORTS.find(s => s === route.query.sort) ?? "day");
const showPeriods = computed(() => mode.value === "cards" && PERIODS.some(period => period === sort.value));
const tags = computed(() => selectedTags(route.query.tag));
/**
 * 分級「最高到這一級」（?rating=）。選單沒有限制級：那一級由頁首的成人內容開關管。
 * 沒標分級的舊卡只知道不是限制級，伺服器只把它們算進「輔15級以下」。
 */
const MENU_RATINGS = RATINGS.filter((r) => r !== "R");
const maxRating = computed<Rating | undefined>(() => (MENU_RATINGS as readonly string[]).includes(String(route.query.rating)) ? route.query.rating as Rating : undefined);
const offset = computed(() => Number(route.query.offset ?? 0) || 0);
/** 成人類型畫不畫：身分還沒確認時看首屏榜單是不是照成人版讀的（伺服器照 cookie 判斷）。 */
const adultTags = computed(() => viewerAdult(session) ? adultTagsVisible(session) : !!page.value?.adult);
/** 類型列與榜單共用設定頁的偏好。 */
const hidden = computed(() => session.profile?.hiddenTags ?? []);
const hiddenKey = computed(() => hideParam(hidden.value));
const unlocked = computed(() => session.profile?.unlockedTags ?? []);
const unlockKey = computed(() => hideParam(unlocked.value));
/**
 * 入門卡只在首頁引導期間插入資訊流第一格。引導要等身分確認、訪客成人開關讀回才開始，入門卡再晚一步才讀到；
 * 等到那時才插進第一格，整排卡會往後擠一格（手機看起來像第一排有一張卡不見了）。所以首繪就照引導開始的條件
 * （CoachTour 的 eligible）先判斷，身分還在確認時照這個瀏覽器上次的登入狀態；會插就先把第一格留好，榜上同一張先拿掉。
 * 卡等身分與開關都確認了才讀（引導本來也是等到這時）：讀的人、讀的那一張都跟以前一樣，不多讀。
 * 猜錯（其實是老成員）或讀卡失敗才收起一次；加入七天內的新成員身分到了才知道，照舊晚一步插進來。
 */
const starterSlot = computed<number | null>(() => {
  const step = tourState.step;
  // 開關還不知道時看首屏榜單是不是照成人版讀的（伺服器照 cookie 判斷），已開啟的會員可以先留成人版那一張
  const adult = viewerAdult(session)?.showNsfw ?? !!page.value?.adult;
  if (step) return step === "r18" || step === "card" || step === "choose" ? starterFor(locale.value, adult) : null;
  if (!stageAvailable || offset.value !== 0 || tourDone() || !starterFor(locale.value, false)) return null;
  const newcomer = !session.ready ? !signedInGuess() : !session.me || (!!session.profile && isNewMember(session.profile.memberSince));
  return newcomer ? starterFor(locale.value, adult) : null;
});
/** 開關變更時只採用最後一次請求。 */
const fetchedStarter = ref<CommunityCard | null>(null);
const starterFailed = ref(false);
const starterHidden = computed(() => {
  if (!fetchedStarter.value) return false;
  const excluded = new Set(hidden.value.flatMap(key => tagNamesFor(key) ?? []));
  // 和榜單一樣，明選的類型優先，其他隱藏類型照常排除。
  for (const tag of tags.value.flatMap(key => tagNamesFor(key) ?? [key])) excluded.delete(tag);
  const cardTags = fetchedStarter.value.tags;
  return hasLockedDiscoveryTag(cardTags, adultTags.value ? unlocked.value : []) || cardTags.some(tag => excluded.has(tag));
});
const starterCard = computed(() => starterHidden.value ? null : fetchedStarter.value);
let starterRequest = 0;
const viewerKnown = computed(() => !!tourState.step || session.ready);
watch(() => starterSlot.value && viewerKnown.value ? `${starterSlot.value}:${contentLang(locale.value)}` : null, (key) => {
  const request = ++starterRequest;
  fetchedStarter.value = null;
  starterFailed.value = false;
  const [num, lang] = key?.split(":") ?? [];
  if (!num) return;
  void fetchCard(num, lang, { quiet: true }).then((card) => { if (request === starterRequest) fetchedStarter.value = card; }, () => { if (request === starterRequest) { fetchedStarter.value = null; starterFailed.value = true; } });
}, { immediate: true });
/** Only an untouched landing feed expands the four ranking windows. Explicit tabs keep their current behavior. */
const defaultFeed = computed(() => route.query.sort === undefined && !tags.value.length && !maxRating.value && offset.value === 0);
/**
 * 語區跟著介面語言走，不另設開關：看日文介面的人要的就是日文卡。
 * 想看別的語言的卡，換介面語言即可——頁首那個選單同時就是語區選單。
 */
const zone = computed(() => defaultZone(locale.value));

let loadId = 0;
/** 身分在第一次讀榜還在路上時才到：等那一份回來再看它是不是照帳號開關讀的 */
let recheckAfterLoad = false;

/**
 * 這一份榜單是不是已經照看的人的開關讀好了。伺服器用 cookie 判斷時會在回應上標明；
 * 舊伺服器沒標，退回原本的規則（開關開著才需要重讀）。
 */
function servedFor(p: CardPage | null, showNsfw: boolean | undefined): boolean {
  if (!p) return false;
  return p.adult === undefined ? !showNsfw : p.adult === !!showNsfw;
}

/** 身份與內容設定分開記；推薦只在同一 history entry 的卡片返回時復原。 */
function memoryKey(query: Record<string, unknown>): string | null {
  // 知道是誰了（登入的人資料到了，或確定是訪客）才記
  if (session.me ? !session.profile : !session.ready) return null;
  const position = query.sort === "random" ? router.options.history.state.position : null;
  if (query.sort === "random" && typeof position !== "number") return null;
  const p = viewerAdult(session);
  return JSON.stringify([query, defaultFeed.value, position, session.me?.accountNumId ?? null, p?.showNsfw ?? null, p?.ageVerified ?? null, p?.adultConsent ?? null, hiddenKey.value, unlockKey.value]);
}

const currentQuery = () => ({ zone: zone.value, tag: tags.value, sort: sort.value, offset: offset.value,...(typeof route.query.cursor==='string'?{cursor:route.query.cursor}:{}), lang: contentLang(locale.value), rating: maxRating.value });

/** 身分到了、確認畫面上這份就是給他的：現在才知道該記在誰的名下 */
function adoptShown() {
  // HTML 預載與身分到達前開始讀的清單，不能寫進新偏好的鍵。
  if (loadedHide !== hiddenKey.value || loadedUnlocks !== unlockKey.value) return;
  const key = memoryKey(currentQuery());
  if (key && page.value) { shownKey = key; rememberStream(key, { stream: stream.snapshot() }); }
}

let shownKey: string | null = null;
let loadedHide = "";
let loadedUnlocks = "";
function loadMore() { return finishLoad(stream.next()); }
async function finishLoad(request: Promise<void>) {
  const id = loadId;
  await request;
  if (id !== loadId) return;
  if (recheckAfterLoad && session.profile && page.value) {
    recheckAfterLoad = false;
    if (!servedFor(page.value, session.profile.showNsfw)) { void load(); return; }
  }
  adoptShown();
  await nextTick();
  scheduleCheck();
}
async function load() {
  ++loadId;
  loadedHide = hiddenKey.value;
  loadedUnlocks = unlockKey.value;
  stream.reset(currentQuery(), defaultFeed.value);
  shownKey = null;
  restoring.value = false;
  prepareBoardScroll(null);
  if (mode.value !== "cards") return;
  const query = currentQuery();
  const key = memoryKey(query);
  const remembered = key ? recallStream(key) : null;
  if (remembered) {
    restoring.value = true;
    stream.restore(query, remembered.stream, defaultFeed.value);
    shownKey = key;
    prepareBoardScroll(remembered.scroll);
    return;
  }
  const landing = route.query.sort === undefined && !tags.value.length && !maxRating.value && offset.value === 0;
  const inline = landing ? takeInlineBoard(query) : null;
  if (inline && !loadedHide && !loadedUnlocks) {
    rememberCards(inline.items);
    stream.seed(inline);
    adoptShown();
    if (!feed.dayEnded) return;
  }
  await loadMore();
}

// Both IntersectionObserver and scroll/resize check the tail: an appended batch may
// leave the sentinel intersecting, which does not produce another observer transition.
let observer: IntersectionObserver | undefined;
let frame = 0;
let foregroundPending = false;
function checkTail() {
  frame = 0;
  if (!mounted || mode.value !== "cards" || feed.loading || feed.done || !canLoad()) return;
  if (foregroundPending) {
    foregroundPending = false;
    const request = stream.refreshIfStale();
    if (request) { void finishLoad(request); return; }
  }
  if (feed.error) return;
  if (sentinel.value && sentinel.value.getBoundingClientRect().top < window.innerHeight + 400) void loadMore();
}
function scheduleCheck() {
  if (mounted && !frame) frame = requestAnimationFrame(checkTail);
}
// 不記預載、關注動態或只切了網址的瞬間。等這一榜真的畫出來，直接進入與快取還原也算。
const newChartViewer = computed(() => session.ready && mode.value === "cards" && route.query.mode !== "achievements"
  && sort.value === "new" && page.value?.sort === "new" && !feed.error ? session.me?.accountNumId : null);
function reportNewChart() {
  const viewer = newChartViewer.value;
  const visible = () => mounted && !!viewer && newChartViewer.value === viewer && document.visibilityState === "visible";
  if (visible()) void checkin.recordNewChartView(currentQuery(), page.value?.newChartProof, visible);
}
watch(newChartViewer, reportNewChart, { flush: "post" });
function onForeground() {
  if (document.visibilityState === "hidden" || mode.value !== "cards") return;
  reportNewChart();
  foregroundPending = true;
  scheduleCheck();
}
onMounted(() => {
  mounted = true;
  if (typeof IntersectionObserver !== "undefined") {
    observer = new IntersectionObserver(scheduleCheck, { rootMargin: "400px" });
    if (sentinel.value) observer.observe(sentinel.value);
  }
  window.addEventListener("scroll", scheduleCheck, { passive: true });
  window.addEventListener("resize", scheduleCheck);
  document.addEventListener("visibilitychange", onForeground);
  window.addEventListener("focus", onForeground);
  document.addEventListener("click", scheduleCheck);
  document.addEventListener("keydown", scheduleCheck);
  onForeground();
});
onBeforeRouteLeave(() => {
  if (shownKey && page.value) {
    const anchor = [...document.querySelectorAll<HTMLElement>('[data-board-list] .card__link')].find(el => el.getBoundingClientRect().bottom > 100);
    rememberStream(shownKey, { stream: stream.snapshot(), scroll: { top: window.scrollY, anchor: anchor?.getAttribute('href') ?? undefined, delta: anchor?.getBoundingClientRect().top } });
  }
});
onBeforeUnmount(() => {
  mounted = false;
  ++loadId;
  stream.invalidate();
  observer?.disconnect();
  cancelAnimationFrame(frame);
  window.removeEventListener("scroll", scheduleCheck);
  window.removeEventListener("resize", scheduleCheck);
  document.removeEventListener("visibilitychange", onForeground);
  window.removeEventListener("focus", onForeground);
  document.removeEventListener("click", scheduleCheck);
  document.removeEventListener("keydown", scheduleCheck);
});
/** 狀態放進網址：篩選結果可以直接分享，上一頁也回得去。 */
function navigate(patch: Record<string, string | string[] | undefined>) {
  const query: Record<string, string | string[]> = { ...(route.query as Record<string, string | string[]>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === "") delete query[k];
    else query[k] = v;
  }
  if (!("offset" in patch)) {delete query.offset;delete query.cursor;}
  return router.push({ query });
}

function boardClickContext() {
  const page = route.path.replace(/\/$/, "") === lp("/discover") ? "board" : "home";
  return `${page}_${narrow.value ? "narrow" : "wide"}`;
}

const activeTab = computed(() => mode.value === "following" ? "following" : sort.value);
async function selectTab(tab: BoardTab, patch: Parameters<typeof navigate>[0]) {
  const changed = activeTab.value !== tab;
  const subject = boardClickContext();
  const failure = await navigate(patch);
  if (!failure && changed && activeTab.value === tab) track(BOARD_TAB_CLICK, { detail: tab, subject });
}

function recordBoardControl(event: MouseEvent) {
  const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-board-control]") : null;
  const detail = BOARD_CONTROLS.find(action => action === control?.dataset.boardControl);
  if (detail) track(BOARD_CONTROL_CLICK, { detail, subject: boardClickContext() });
}

function changeRating(event: Event) {
  const rating = (event.target as HTMLSelectElement).value || undefined;
  if (rating !== maxRating.value) track(BOARD_CONTROL_CLICK, { detail: "filter_rating", subject: boardClickContext() });
  return navigate({ rating });
}

/** 已登入的人頂端放蘇綺面板；新訪客的歡迎橫幅還在時先放橫幅，一次只放一塊。翻到後面幾頁不放。 */
const welcome = useMascotWelcome();
const showHome = computed(() => welcome.member.value && !welcome.visible.value && offset.value === 0);
/** 輪播的第一張就是頂端這塊蘇綺；兩塊都不在時輪播只放活動 */
const hasHero = computed(() => welcome.visible.value || showHome.value);
const tourHero = computed(() => currentStep()?.target === '[data-tour="home-roll"]');
const sortsEl = ref<HTMLElement | null>(null);
/**
 * 面板上的「找新卡」：不在面板裡列卡，切到日榜（上榜 24 小時內）、捲到榜單那一列。
 * 換分頁時路由會先捲回頂端，等它捲完下一個畫格再捲下來。
 */
async function toNewCards() {
  if (mode.value !== "cards" || sort.value !== "day") await router.push({ query: { ...route.query, mode: undefined, sort: "day", offset: undefined, cursor: undefined } });
  await nextTick();
  requestAnimationFrame(() => sortsEl.value?.scrollIntoView({ behavior: "smooth", block: "start" }));
}

function reloadViewer() {
  if (route.query.cursor !== undefined || offset.value) navigate({});
  else void load();
}
watch(() => route.query, load, { immediate: true });
watch(locale, reloadViewer);
// 開關改了要重讀。身分第一次載好（undefined → 值）時，第一屏多半已經照帳號開關讀好了
// （伺服器用 cookie 判斷並標明），對得上就不再讀一次；那一份還在路上就等它回來再比。
watch(() => session.profile?.showNsfw, (now, before) => {
  if (now === before) return;
  if (before === undefined) {
    if (loading.value) { recheckAfterLoad = true; return; }
    if (servedFor(page.value, now)) { adoptShown(); return; }
  }
  reloadViewer();
});
watch(() => session.me?.accountNumId, (now, before) => { if (now !== before && (before !== undefined || session.ready)) reloadViewer(); });
watch(() => session.profile?.ageVerified, (now, before) => { if (before !== undefined && now !== before) reloadViewer(); });
watch(() => session.profile?.adultConsent, (now, before) => { if (before !== undefined && now !== before) reloadViewer(); });
watch(() => session.ready, ready => { if (ready && servedFor(page.value, viewerAdult(session)?.showNsfw)) adoptShown(); });
// 不想看的類型載好或改了（設定頁改完回來）：同樣重讀
watch([hiddenKey, unlockKey], reloadViewer);

/**
 * 類型列每顆籤後面的張數。跟排序、翻頁無關，只看語區、選了什麼、看的人的開關；讀不到就不標（籤照常能點）。
 * 開關的依據跟榜單一樣：登入的人看帳號。
 */
const tagCounts = ref<Record<string, number> | null>(null);
const ratingCounts = ref<Record<string, number> | null>(null);
/**
 * 張數還沒到時籤的寬度照什麼排：首頁 HTML 帶來的那份（沒登入的人）直接就是張數；沒有的話用這個瀏覽器上次看到的，
 * 只撐寬度、數字不顯示。兩者都沒有就跟以前一樣讀到才補（桌機籤列會長高一次）。
 */
let inlineCounts = takeInlineCounts(zone.value);
const inlineZone = zone.value;
const countsShape = ref<Record<string, number> | null>(inlineCounts ? null : recallTagCounts(zone.value));
let countsId = 0;
watch(() => mode.value === "cards" ? JSON.stringify([zone.value, tags.value, maxRating.value, hidden.value, unlockKey.value, viewerAdult(session)?.showNsfw ?? null]) : null, (now) => {
  if (!now) return;
  const id = ++countsId;
  const plain = !tags.value.length && !maxRating.value && !hidden.value.length;
  // 首頁 HTML 那份是照這個訪客的開關讀的：開關還不知道、或知道了一樣，就還是這一份，不再讀
  const nsfw = viewerAdult(session)?.showNsfw;
  if (inlineCounts && plain && zone.value === inlineZone && !session.me && (nsfw === undefined || nsfw === inlineCounts.adult)) {
    tagCounts.value = inlineCounts.counts;
    ratingCounts.value = inlineCounts.ratings;
    return;
  }
  inlineCounts = null;
  void fetchTagCounts({ zone: zone.value, tag: tags.value, rating: maxRating.value }).then((got) => {
    if (id !== countsId) return;
    tagCounts.value = got.counts;
    ratingCounts.value = got.ratings;
    if (!tags.value.length && !maxRating.value) rememberTagCounts(zone.value, got.counts);
  }, () => { if (id === countsId) { tagCounts.value = null; ratingCounts.value = null; countsShape.value = null; } });
}, { immediate: true });
/** 分級選單：數字是累計的（最高到這一級共有幾張），輔15級以下再加上沒標分級的 */
const ratingOptions = computed(() => {
  let sum = 0;
  return MENU_RATINGS.map((r) => {
    sum += ratingCounts.value?.[r] ?? 0;
    const n = ratingCounts.value ? sum + (r === "PG15" ? ratingCounts.value.none ?? 0 : 0) : null;
    const name = RATING_NAMES[r][locale.value as keyof typeof RATING_NAMES[typeof r]] ?? RATING_NAMES[r]["zh-Hant"];
    return { value: r, n, label: r === "G" ? name : t("board.rating.upTo", { level: name }) };
  });
});
const siteNoticeSuppressesUpdates = inject(siteNoticeSuppressesUpdatesKey);
</script>

<template>
  <div class="page board-page" @click.capture="recordBoardControl">
    <h1 class="sr-only">{{ $t("site.tagline") }}</h1>
    <!-- 頂端輪播：第一張是蘇綺，後面接推薦到首頁的活動（翻到後面幾頁不放活動，同蘇綺面板）；沒有活動就只有蘇綺，跟以前一樣 -->
    <!-- 新手七日：常駐卡在最頂端（不是榜單裡、不是第五個選項）；每天第一次進來桌寵另外彈一張提示 -->
    <div class="board-hero">
    <NewcomerStrip v-if="stageAvailable && offset === 0" />
    <NewcomerNudge v-if="stageAvailable && offset === 0" />
    <BoardCarousel :hero="hasHero" :campaigns="offset === 0" :tour-hero="tourHero">
      <MascotWelcome />
      <MascotHome v-if="showHome" @discover="toNewCards" />
    </BoardCarousel>
    </div>
    <DownloadBanner />
    <UpdateStrip v-if="!siteNoticeSuppressesUpdates" />

    <div class="board-main" :class="{ 'board-main--restored': restoring }">
    <div ref="sortsEl" class="sorts" role="group" :aria-label="$t('board.sorts')">
      <div class="sorts__tabs">
        <button type="button" class="sorts__item" :class="{ 'sorts__item--on': showPeriods }"
          :aria-pressed="showPeriods" :aria-expanded="showPeriods" :aria-controls="showPeriods ? 'board-periods' : undefined"
          @click="!showPeriods && selectTab('day', { mode: undefined, sort: 'day' })">{{ $t("nav.board") }}</button>
        <template v-for="s in TABS" :key="s">
          <button v-if="s === 'following'" type="button" class="sorts__item" :class="{ 'sorts__item--on': mode === 'following' }" :aria-pressed="mode === 'following'" @click="selectTab(s, { mode: s, sort: undefined, tag: undefined, rating: undefined })">{{ $t("board.mode.following") }}</button>
          <button v-else type="button" class="sorts__item" :class="{ 'sorts__item--on': mode === 'cards' && sort === s }" :aria-pressed="mode === 'cards' && sort === s" @click="selectTab(s, { mode: undefined, sort: s })">
            {{ $t(`board.sort.${s}`) }}
          </button>
        </template>
      </div>
      <div v-if="showPeriods" id="board-periods" class="seg sorts__periods" role="group" :aria-label="$t('nav.board')">
        <button v-for="period in PERIODS" :key="period" type="button" class="seg__item"
          :class="{ 'seg__item--on': sort === period }" :aria-pressed="sort === period" @click="selectTab(period, { sort: period })">
          {{ $t(`board.sort.${period}`) }}
        </button>
      </div>
    </div>

    <!--
      類型列：固定的一排（照魅魔島），鍵進網址、名字跟介面語言走。寬螢幕組名一欄、籤一欄全部攤開；
      窄螢幕收成一顆「類型」鈕放進分級那一列，點開浮層才看全部（站方 2026-11-02）：不另佔一行，首屏多露出卡片。
    -->
    <DiscoveryTags v-if="mode === 'cards' && !narrow" :selected="tags" :hidden="hidden" :unlocked="unlocked" :adult="adultTags" :counts="tagCounts" :counts-shape="countsShape" browse @change="navigate({ tag: $event.length ? $event : undefined })" />

    <template v-if="mode === 'cards'">
      <div class="count-row" :class="{ 'count-row--tags': narrow }">
        <DiscoveryTags v-if="narrow" :selected="tags" :hidden="hidden" :unlocked="unlocked" :adult="adultTags" :counts="tagCounts" popover @change="navigate({ tag: $event.length ? $event : undefined })" />
        <div class="count-row__end">
          <p class="subtle count">{{ sort !== 'day' && page && page.total !== null ? $t("board.count", { n: page.total }) : "" }}</p>
          <label class="rating-filter">
            <span class="sr-only">{{ $t("board.rating.label") }}</span>
            <select :value="maxRating ?? ''" @change="changeRating">
              <option value="">{{ $t("board.rating.all") }}</option>
              <option v-for="o in ratingOptions" :key="o.value" :value="o.value" :disabled="o.n === 0 && maxRating !== o.value">{{ o.label }}{{ o.n === null ? "" : ` (${o.n})` }}</option>
            </select>
          </label>
        </div>
      </div>
      <CardGrid
        v-if="page?.items.length || starterCard || (loading && !page)"
        data-board-list
        discovery
        :cards="page?.items ?? []"
        :starter="offset === 0 ? starterCard : null"
        :starter-slot="offset === 0 && !starterFailed && !starterHidden ? starterSlot : null"
        :loading="loading && !page"
        :busy="false"
        :ranked="!tags.length"
        :rank-offset="page?.offset ?? 0"
        :empty-title="$t(tags.length ? 'board.empty.search.title' : 'board.empty.title')"
        :empty-hint="$t(tags.length ? 'board.empty.search.hint' : 'board.empty.hint')"
      />
      <template v-for="part in continuations" :key="part.sort">
        <!-- 上一段的結尾說明：在分隔線上方，屬於上一段 -->
        <p class="subtle more__lead" data-board-end :data-board-end-before="part.sort">{{ $t(part.endKey) }}</p>
        <section class="more" data-board-more :data-board-segment="part.sort">
          <h2 class="more__title">{{ $t(`board.sort.${part.sort}`) }}</h2>
          <CardGrid data-board-list :cards="part.items" discovery />
        </section>
      </template>
      <div ref="sentinel" class="stream-tail" data-board-tail>
        <div v-if="feed.error" class="notice notice--error" role="alert">
          <p>{{ $t((page?.items.length || more.length) ? 'home.appendError' : 'home.firstError') }}</p>
          <button class="btn" data-board-control="retry" @click="loadMore">{{ $t('home.retry') }}</button>
        </div>
        <template v-else-if="loading && !feed.refreshing">
          <p class="sr-only" role="status">{{ $t('home.loading') }}</p>
          <div v-if="page" class="tail-skeleton" aria-hidden="true"><div v-for="i in 9" :key="i" class="ghost" /></div>
        </template>
        <div v-else-if="feed.done" class="stream-end" role="status">
          <template v-if="!page?.items.length && !more.length">
            <p>{{ $t(tags.length || maxRating ? 'home.empty' : 'board.empty.title') }}</p>
            <p v-if="!tags.length && !maxRating" class="muted">{{ $t('board.empty.hint') }}</p>
            <button v-if="tags.length || maxRating" class="btn" data-board-control="clear_filters" @click="navigate({ tag: undefined, rating: undefined })">{{ $t('home.clear') }}</button>
          </template>
          <p>{{ $t('home.end') }}</p>
          <button class="btn btn--ghost" data-board-control="back_to_top" @click="sortsEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })">{{ $t('home.top') }}</button>
        </div>
      </div>
    </template>

    <FollowFeed v-else @discover="toNewCards" @top="sortsEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })" />
    </div>
  </div>
</template>

<style scoped>
.board-hero { --hero-gutter: var(--s-5); width: min(calc(100vw - 2 * var(--hero-gutter)), calc(var(--page) - 2 * var(--hero-gutter))); position: relative; left: 50%; transform: translateX(-50%); }
@media(max-width:640px) { .board-hero { --hero-gutter: var(--s-4); } }
.board-page { max-width: 2400px; width: calc(100% - 2 * clamp(16px, 2.5vw, 64px)); padding-inline: 0; --board-columns: 2; }
.board-page :deep(.grid), .board-page .tail-skeleton { grid-template-columns: repeat(var(--board-columns), minmax(0, 1fr)); }
@media(min-width:600px) { .board-page { --board-columns: 3; } }
@media(min-width:820px) { .board-page { --board-columns: 4; } }
@media(min-width:1080px) { .board-page { --board-columns: 5; } }
@media(min-width:1440px) { .board-page { --board-columns: 6; } }
@media(min-width:1920px) { .board-page { --board-columns: 7; } }
@media(min-width:2200px) { .board-page { --board-columns: 8; } }
@media(min-width:2400px) { .board-page { --board-columns: 9; } }
/* Already-read cards restore in place; entrance transforms would move the scroll anchor. */
.board-main--restored :deep(.settle) { animation: none; }
/* 主分頁擠不下就換行，榜單期間另起一列。 */
.sorts { display: flex; flex-direction: column; align-items: flex-start; gap: var(--s-2); margin-bottom: var(--s-3); scroll-margin-top: 76px; }
.sorts__tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; }
.sorts__periods .seg__item--on { color: var(--accent-text); font-weight: 600; }
.sorts__item {
  height: var(--h-sm); padding: 0 6px; border: 0; border-radius: var(--r-pill);
  background: transparent; font-size: 15px; font-weight: 600; color: var(--text-2); cursor: pointer;
  transition: color var(--dur) var(--ease), background var(--dur) var(--ease);
}
.sorts__item:hover { color: var(--text); }
.sorts__item--on { color: var(--accent-text); background: var(--accent-tint); }
@media (min-width: 641px) {
  .sorts { margin-bottom: var(--s-4); }
  .sorts__tabs { gap: 4px; }
  .sorts__item { height: var(--h-md); padding: 0 12px; font-size: 16px; }
}

.count { margin: 0; font-variant-numeric: tabular-nums; }
.count-row { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); margin-bottom: var(--s-3); }
/*
  窄螢幕：類型鈕（與選中的籤）在左、張數與分級在右；類型浮層錨在這一列，跟整列一樣寬。
  選中的籤一行排不下時，張數與分級一起換到下一行靠右（張數與分級包成一組：分開換行會把分級單獨甩到下一行最左邊），籤自己橫排，不擠成一顆一行。
  寬螢幕那一組 display: contents，版面跟以前一樣：張數在左、分級在右。
*/
.count-row--tags { position: relative; flex-wrap: wrap; gap: var(--s-2); }
.count-row__end { display: contents; }
.count-row--tags .count-row__end { display: flex; align-items: center; gap: var(--s-3); margin-inline-start: auto; }
.count-row--tags .count:empty { display: none; }
.rating-filter select {
  height: var(--h-sm); padding: 0 var(--s-6) 0 var(--s-3); border: 1px solid var(--line); border-radius: var(--r-pill);
  background: var(--surface); color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer;
}
.rating-filter select:hover { border-color: var(--line-strong); color: var(--text); }
.more__lead { margin: var(--s-6) 0 var(--s-3); }
.more { padding-top: var(--s-5); border-top: 1px solid var(--line); }
.more__title { margin: 0 0 var(--s-3); font-size: 15px; font-weight: 600; color: var(--text-2); }
.stream-tail { min-height: 1px; margin-top: var(--s-5); }
/* 觸控裝置上「重試」用 44 高，手指按得到 */
@media (pointer: coarse) { .stream-tail .notice .btn { height: var(--h-lg); } }
.stream-end { text-align: center; padding: var(--s-6); color: var(--text-2); }
.tail-skeleton { display: grid; gap: var(--s-4); }
.tail-skeleton .ghost { aspect-ratio: 3 / 5.3; }
@media (width < 2400px) {
  .tail-skeleton .ghost:nth-child(9), .board-page :deep(.feed__ghosts .ghost:nth-child(9)) { display: none; }
}
.ghosts { display: grid; gap: 6px; }
.ghosts .ghost { height: 62px; }
.empty { padding: var(--s-8) var(--s-5); text-align: center; }
.empty__title { font-size: 16px; font-weight: 600; margin-bottom: var(--s-2); }
.empty__hint { font-size: 13.5px; }

</style>
