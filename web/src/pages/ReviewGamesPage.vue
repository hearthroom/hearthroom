<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { stageAvailable } from "@stage-site";
import { ApiError, claimReview, fetchGameReviewQueue, fetchReviewQueue, type GameReviewQueueItem, type ReviewQueueCounts } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { pageTitle, zoneLabel } from "@/lib/i18n";
import { useGameTags } from "@/lib/game-tags";
import { useReviewer } from "@/lib/review";
import { useGamesMessages } from "@/lib/games-messages";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { gameTagIndex, gameTagName } from "../../../shared/game-tags";
import CoverSensitiveBadge from "@/components/CoverSensitiveBadge.vue";
import ReviewListTabs from "@/components/ReviewListTabs.vue";

/**
 * /review/games — 待確認遊戲（2026-12-16 ui.md §4）。遊戲標記有自己的佇列：卡片可能已經由 AI 審卡通過、
 * 不在一般待審清單裡，這些卡也要做得了遊戲確認。
 *
 * - 卡片還在審核中：沿用原送審單的「領取並開始審」，到審核詳情做卡片裁決與遊戲確認（領了才讀得到試玩步驟）；
 * - 已過審且是公開版：直接「查看」，到只做遊戲確認的頁面；
 * - 已過審但版本還沒公開：讀不到試玩步驟與類型，列照常出現、按鈕停用。
 * 列表不露試玩步驟，也不顯示引擎。
 */
const { t, locale } = useI18n();
const { lp } = useLocalePath();
const session = useSession();
const reviewerStore = useReviewer();
const router = useRouter();
const catalog = useGameTags();
const gamesReady = useGamesMessages();

const items = ref<GameReviewQueueItem[]>([]);
const loading = ref(true);
const failed = ref(false);
const forbidden = ref(false);
const busy = ref<string | null>(null);
const rowError = ref<{ id: string; text: string } | null>(null);
/** 頁籤數字：與一般待審清單同一份（站台另外數，遊戲那格不受清單 100 筆上限影響）；讀不到就只寫名稱 */
const tabCounts = ref<ReviewQueueCounts | null>(null);

const genres = (item: GameReviewQueueItem) => {
  const c = catalog.value;
  const byId = c ? gameTagIndex(c) : null;
  const names = item.gameTags.slice(0, 2).map((id) => byId?.has(id) ? gameTagName(byId.get(id)!, String(locale.value)) : `#${id}`);
  return { names, more: Math.max(0, item.gameTags.length - 2) };
};
const stateKey = (item: GameReviewQueueItem) => `games.review.row.${item.cardState}`;

let seq = 0;
async function load() {
  const mine = ++seq;
  failed.value = false;
  loading.value = !items.value.length;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const lang = String(locale.value);
    void fetchReviewQueue(token, lang, "new").then((r) => { if (mine === seq) tabCounts.value = r.counts ?? null; }).catch(() => {});
    const result = await fetchGameReviewQueue(token, lang);
    if (mine !== seq) return;
    items.value = result;
    forbidden.value = false;
  } catch (err) {
    if (mine !== seq) return;
    if (err instanceof ApiError && err.status === 403) forbidden.value = true;
    else failed.value = true;
  } finally {
    if (mine === seq) loading.value = false;
  }
}

/** 卡片還在審核中：領原送審單，領成功才進詳情（與一般審核列同一條） */
async function claim(item: GameReviewQueueItem) {
  if (!stageAvailable || busy.value || !item.reviewId) return;
  busy.value = item.versionId;
  rowError.value = null;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await claimReview(item.reviewId, token);
    item.claim = "mine";
    void reviewerStore.refresh();
    await router.push(lp(`/review/${item.reviewId}`));
  } catch (err) {
    const taken = err instanceof ApiError && err.status === 409;
    rowError.value = { id: item.versionId, text: taken ? t("review.claim.taken")
      : err instanceof ApiError && err.code === "age_verification_required" ? t("error.ageVerificationRequired")
      : err instanceof Error && err.message === t("auth.expired") ? err.message : t("review.claim.failed") };
    if (taken) { item.claim = "other"; void load(); }
  } finally {
    busy.value = null;
  }
}

onMounted(() => void load());
watch([gamesReady, locale], () => { if (gamesReady.value) document.title = pageTitle(t("games.review.queue")); }, { immediate: true });
watch(locale, () => void load());
</script>

<template>
  <section v-if="gamesReady" class="review-games">
    <header class="head">
      <ReviewListTabs active="games" :counts="tabCounts" />
      <button class="btn btn--sm" :disabled="loading" @click="load">{{ $t("review.refresh") }}</button>
    </header>
    <h1 class="sr-only">{{ $t("games.review.queue") }}</h1>

    <div v-if="forbidden" class="empty panel"><p class="empty__title">{{ $t("review.notReviewer") }}</p></div>
    <div v-else-if="loading" class="list" aria-hidden="true"><div v-for="i in 4" :key="i" class="ghost row-ghost" /></div>
    <!-- 讀不到就只說讀不到，不說成「沒有待確認」 -->
    <p v-else-if="failed" class="notice notice--error" role="alert" data-games-queue-error>{{ $t("games.review.queue.err") }}</p>
    <div v-else-if="!items.length" class="empty panel"><p class="empty__title">{{ $t("games.review.queue.empty") }}</p></div>

    <ul v-else class="list">
      <li v-for="item in items" :key="item.versionId" class="row panel" :class="{ 'row--mine': item.claim === 'mine' }" :data-game-review-row="item.cardId">
        <div class="row__art">
          <img v-if="item.cover" :src="item.cover" alt="" loading="lazy" />
          <div v-else class="row__void" />
          <CoverSensitiveBadge v-if="item.cover && item.coverSensitive" />
        </div>
        <div class="row__body">
          <div class="row__top">
            <span class="row__name">{{ item.name }}</span>
            <span class="chip" :class="{ 'chip--muted': item.cardState === 'notPublic' }" data-card-state>{{ $t(stateKey(item)) }}</span>
          </div>
          <p v-if="item.gameTags.length" class="row__genres">
            <span v-for="name in genres(item).names" :key="name" class="chip">{{ name }}</span>
            <span v-if="genres(item).more" class="chip">+{{ genres(item).more }}</span>
          </p>
          <p class="row__meta">{{ zoneLabel(item.zone) }} · {{ relativeTime(item.createdAt) }}</p>
          <p v-if="rowError?.id === item.versionId" class="notice notice--error row__error" role="alert">{{ rowError.text }}</p>
        </div>
        <div class="row__acts">
          <template v-if="item.cardState === 'inReview'">
            <RouterLink v-if="item.claim === 'mine' && stageAvailable && item.reviewId" class="btn btn--primary row__main" :to="lp(`/review/${item.reviewId}`)">{{ $t("review.action.continue") }}</RouterLink>
            <button v-else-if="item.claim === 'other'" class="btn row__main" disabled>{{ $t("review.claim.other") }}</button>
            <button v-else-if="stageAvailable" class="btn btn--primary row__main" :disabled="!!busy || !item.reviewId" :aria-busy="busy === item.versionId || undefined" @click="claim(item)">
              {{ busy === item.versionId ? $t("review.action.claiming") : $t("review.action.claim") }}
            </button>
          </template>
          <RouterLink v-else-if="item.cardState === 'public'" class="btn row__main" :to="lp(`/review/games/${item.cardId}`)">{{ $t("review.action.open") }}</RouterLink>
          <button v-else class="btn row__main" disabled>{{ $t("review.action.open") }}</button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.head { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: center; justify-content: space-between; margin-bottom: var(--s-4); }
.list { list-style: none; margin: 0 0 var(--s-4); padding: 0; display: grid; gap: var(--s-3); }
.row { display: grid; grid-template-columns: 56px minmax(0, 1fr) 150px; gap: var(--s-3); padding: var(--s-3); align-items: center; }
.row--mine { box-shadow: 0 0 0 1px var(--accent), var(--shadow-sm); }
.row__art { position: relative; display: block; width: 56px; aspect-ratio: 3 / 4; border-radius: var(--r-sm); overflow: hidden; background: var(--surface-2); }
.row__art img { width: 100%; height: 100%; object-fit: cover; }
.row__void { width: 100%; height: 100%; }
.row__body { display: grid; gap: 4px; min-width: 0; }
.row__top { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }
.row__name { font-weight: 600; font-size: 15px; overflow-wrap: anywhere; }
.row__genres { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; }
.row__meta { margin: 0; font-size: 12px; color: var(--text-3); }
.row__error { margin: var(--s-1) 0 0; font-size: 13px; }
.row__acts { display: grid; gap: var(--s-2); }
.row__main { min-height: var(--h-lg); width: 100%; white-space: normal; text-align: center; line-height: 1.25; }
.chip--muted { color: var(--text-3); }
.row-ghost { height: 96px; border-radius: var(--r-md); }
.empty { padding: var(--s-8) var(--s-5); text-align: center; display: grid; gap: var(--s-2); }
.empty__title { font-size: 16px; font-weight: 600; }
.notice { margin: 0 0 var(--s-4); }
@media (max-width: 600px) {
  .row { grid-template-columns: 48px minmax(0, 1fr); }
  .row__art { width: 48px; }
  .row__acts { grid-column: 1 / -1; }
}
</style>
