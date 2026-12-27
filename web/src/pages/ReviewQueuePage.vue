<script setup lang="ts">
import CoverSensitiveBadge from "@/components/CoverSensitiveBadge.vue";
import { stageAvailable } from "@stage-site";
/**
 * /review — 社群審核的共享佇列。
 *
 * 誰想審就自己領；領了就是「我正在看」，逾時自動放回。這裡只列狀態與入口，
 * 看設定、蓋章在 ReviewDetailPage。清單不列作者，作者在審核頁看。
 *
 * 每列標出送審類型（首次送審／更新／退回後再送／重新審核，由伺服器依上次結果判定）與第幾次送審；
 * 重新審核不標次數（審的是已發布的那一版，作者送了幾次跟這次無關）。
 *
 * 冷凍並討論的卡照樣列著，標出冷凍人與理由；領了只能看、不能決定。任何審核員都能在這裡解凍，
 * 解別人的先展開理由欄（卡可能正被別人領著，進不了審核頁）。
 *
 * 領取與開始審是同一顆按鈕（2026-11-02 體檢 R1）：以前領取不導頁、「查看」又隨時可按，
 * 太早點就撞進「請先領取」。現在只有領成功才進詳情；領取送出中這一列的按鈕都不能按。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { ApiError, claimReview, dropReview, fetchReviewQueue, releaseReview, restoreReview, returnReviewToNew, unholdReview, type ReviewBatchGroup, type ReviewQueueCounts, type ReviewQueueItem, type ReviewQueueTab } from "@/lib/api";
import { submissionTypeKey, submissionTypeOf } from "@/lib/review-type";
import { localDate, monthDay, relativeTime } from "@/lib/format";
import { pageTitle } from "@/lib/i18n";
import { useReviewer } from "@/lib/review";
import { HOLD_REASON_MAX, unholdErrorKey } from "@/lib/review-hold";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { zoneLabel } from "@/lib/i18n";
import RatingMark from "@/components/RatingMark.vue";
import ReviewGameChip from "@/components/ReviewGameChip.vue";
import ReviewListTabs from "@/components/ReviewListTabs.vue";
import ReviewRowMenu from "@/components/ReviewRowMenu.vue";
import ReviewBatchSheet from "@/components/ReviewBatchSheet.vue";
import MicrophoneIcon from "@/components/MicrophoneIcon.vue";
import ActionToast from "@/components/ActionToast.vue";
import { diffSummaryChips } from "@/components/ReviewDiffView.vue";
import { loadGameTags } from "@/lib/game-tags";
import { gameTagIndex, gameTagName, type GameTagCatalog } from "../../../shared/game-tags";

const { t, locale } = useI18n();
/** 遊戲類型目錄是延後載入的大檔：清單裡有遊戲投稿才載 */
const gameCatalog = shallowRef<GameTagCatalog | null>(null);
/** 遊戲投稿列的類型：前兩個＋「+N」，名稱跟著站台語言；目錄還沒到就不畫這一行 */
const genres = (tags: number[]) => {
  const c = gameCatalog.value, byId = c ? gameTagIndex(c) : null;
  const names = byId ? tags.slice(0, 2).map((id) => byId.has(id) ? gameTagName(byId.get(id)!, String(locale.value)) : `#${id}`) : [];
  return { names, more: byId ? Math.max(0, tags.length - 2) : 0 };
};
const { lp } = useLocalePath();
const session = useSession();
const reviewerStore = useReviewer();
const router = useRouter();
const route = useRoute();
const tab = computed<ReviewQueueTab>(() => {
  const reviewTab = route.meta.reviewTab;
  return reviewTab === "entries" || reviewTab === "manual" || reviewTab === "updates" ? reviewTab : "new";
});
const counts = ref<ReviewQueueCounts | null>(null);
const batchGroups = ref<ReviewBatchGroup[]>([]);
const batchOpen = ref<ReviewBatchGroup | null>(null);
const batchCount = computed(() => batchGroups.value.reduce((n, g) => n + g.count, 0));
/** 不受理後的復原提示（ActionToast：滑過或聚焦時暫停，可以 Tab 到）*/
const toast = ref<{ id: number; text: string; label?: string; action?: () => void } | null>(null);
let toastSeq = 0;

const items = ref<ReviewQueueItem[]>([]);
watch(() => items.value.some((item) => item.game), (has) => {
  if (has && !gameCatalog.value) void loadGameTags().then((c) => { gameCatalog.value = c; }, () => {});
}, { immediate: true });
const loading = ref(true);
const error = ref("");
const busy = ref<string | null>(null);
const forbidden = ref(false);
/** 某一列領取失敗的說明：留在清單上那一列，不導頁 */
const rowError = ref<{ id: string; text: string } | null>(null);
const returnConflict = ref(false);
const numbers = computed(() => new Intl.NumberFormat(String(locale.value)));
const lengthChip = (item: ReviewQueueItem) => {
  if(item.lengthExempt)return {short:false,text:t('lengthExemption.enabled')};
  const l = item.reviewLength;
  if (!l) return null;
  const params = { total: numbers.value.format(l.total), gap: numbers.value.format(l.remaining) };
  return { short: !l.eligible, text: t(l.eligible ? "review.queue.length.ok" : "review.queue.length.short", params) };
};

/**
 * 更新列的改動摘要（審卡 V2 第二批）：不進詳情就知道這次改了什麼，字跟詳情的摘要 chip 同一份。
 * 還沒算好（pending）或不是更新單就不寫；沒有基準或讀不到寫「無法比較」。
 */
const diffLine = (item: ReviewQueueItem): string => {
  const d = item.diff;
  if (!d) return "";
  if (d.state === "no_base" || d.state === "unreadable") return t("reviewV2.diff.queue.uncomparable");
  const s = d.state === "done" ? d.summary : null;
  if (!s) return "";
  if (s.unchanged) return t("reviewV2.diff.queue.unchanged");
  const fmt = (v: number) => numbers.value.format(v);
  const chips = diffSummaryChips(s, t, fmt);
  return chips.length ? chips.join(" · ") : typeof s.totalChanged === "number" ? t("reviewV2.diff.total", { n: fmt(s.totalChanged) }, s.totalChanged) : "";
};

/** 自己領著的永遠列在最上面，免得忘了手上還有一張 */
const mine = computed(() => items.value.filter((i) => i.claim === "mine"));
const others = computed(() => items.value.filter((i) => i.claim !== "mine"));

let loadSequence = 0;
async function load(refreshCounts = false) {
  const sequence = ++loadSequence;
  if (refreshCounts) reviewerStore.invalidateQueueCounts();
  const revision = reviewerStore.queueCountsRevision;
  error.value = "";
  loading.value = !items.value.length;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const result = revision
      ? await fetchReviewQueue(token, String(locale.value), tab.value, true)
      : await fetchReviewQueue(token, String(locale.value), tab.value);
    if (sequence !== loadSequence) return;
    if (result.counts) reviewerStore.acceptQueueCounts(revision);
    items.value = result.items;
    counts.value = result.counts ?? null;
    batchGroups.value = result.batchGroups ?? [];
    forbidden.value = false;
  } catch (err) {
    if (sequence !== loadSequence) return;
    if (err instanceof ApiError && err.status === 403) forbidden.value = true;
    else error.value = err instanceof Error ? err.message : t("state.loadFailed");
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}

async function claim(item: ReviewQueueItem) {
  if (!stageAvailable || busy.value) return;
  busy.value = item.id;
  error.value = "";
  rowError.value = null;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const claimed = await claimReview(item.id, token);
    item.claimGeneration = claimed.generation;
    item.claim = "mine";
    void reviewerStore.refresh();
    await router.push(lp(`/review/${item.id}`));
  } catch (err) {
    if (err instanceof ApiError && (err.code === "review_withdrawal_pending" || err.code === "review_author_withdrawn"
      || err.code === "review_reopen_provider_blocked")) {
      void reviewerStore.refresh();
      await router.push(lp(`/review/${item.id}`));
      return;
    }
    // 被別人先領走：這一列改成「有人在看」並說明；其他失敗只說沒領成，按鈕照樣可以再按
    const taken = err instanceof ApiError && err.status === 409 && err.code !== "you already reviewed this submission";
    const text = taken ? t("review.claim.taken")
      : err instanceof ApiError && err.code === "age_verification_required" ? t("error.ageVerificationRequired")
      : err instanceof Error && err.message === t("auth.expired") ? err.message
      : t("review.claim.failed");
    rowError.value = { id: item.id, text };
    if (taken) item.claim = "other";
    if (err instanceof ApiError && err.status === 409) void load();
  } finally {
    busy.value = null;
  }
}

/** 正在寫解凍理由的那一列。heldAt 是打開理由欄時看到的那次冷凍：清單中途重讀、換成新的冷凍時，不能用舊理由解掉它 */
const releasing = ref<{ id: string; heldAt: number; reason: string } | null>(null);
const isReleasing = (item: ReviewQueueItem) => !!item.hold?.canRelease && releasing.value?.id === item.id;
function cancelRelease(item: ReviewQueueItem) {
  releasing.value = null;
  if (rowError.value?.id === item.id) rowError.value = null;
  void nextTick(() => document.querySelector<HTMLElement>(`[data-review-row="${item.id}"] [data-unhold]`)?.focus());
}
async function unhold(item: ReviewQueueItem) {
  if (busy.value || !item.hold) return;
  const open = releasing.value?.id === item.id ? releasing.value : null;
  if (!item.hold.byMe && !open) {
    rowError.value = null;
    releasing.value = { id: item.id, heldAt: item.hold.at, reason: "" };
    void nextTick(() => document.getElementById(`unhold-${item.id}`)?.focus());
    return;
  }
  if (!item.hold.byMe && !open!.reason.trim()) return;
  busy.value = item.id;
  rowError.value = null;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await unholdReview(item.id, token, item.hold.byMe ? item.hold.at : open!.heldAt, item.hold.byMe ? undefined : open!.reason.trim());
    item.hold = null;
    if (open) releasing.value = null;
  } catch (err) {
    rowError.value = { id: item.id, text: err instanceof Error && err.message === t("auth.expired") ? err.message : t(unholdErrorKey(err)) };
    if (err instanceof ApiError && err.status === 409) {
      await load();
      // 已經說了「重新冷凍」並換上新的冷凍理由：下一次按就是解這一次
      const now = items.value.find((row) => row.id === item.id)?.hold;
      if (open && now) open.heldAt = now.at;
    }
  } finally {
    busy.value = null;
  }
}

async function release(item: ReviewQueueItem) {
  busy.value = item.id;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await releaseReview(item.id, token,item.claimGeneration);
    item.claim = "free";
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("state.actionFailed");
  } finally {
    busy.value = null;
  }
}

/** 不受理：不必領取、不跳確認，一步完成；底部提示可以復原 */
async function drop(item: ReviewQueueItem) {
  if (busy.value) return;
  busy.value = item.id;
  rowError.value = null;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await dropReview(item.id, token);
    items.value = items.value.filter((i) => i.id !== item.id);
    if (counts.value) counts.value = { ...counts.value, [tab.value]: Math.max(0, (counts.value[tab.value] ?? 0) - 1), dropped: counts.value.dropped + 1 };
    showToast(t("reviewV2.toast.dropped", { card: item.card.name }), t("reviewV2.toast.undo"), () => void undo(item));
    void reviewerStore.refresh();
  } catch (err) {
    rowError.value = { id: item.id, text: err instanceof Error && err.message === t("auth.expired") ? err.message : err instanceof ApiError && err.code === "claimed_by_other" ? t("reviewV2.menu.claimedByOther") : err instanceof ApiError && err.code === "review_held" ? t("reviewV2.menu.held") : t("reviewV2.toast.failed") };
    if (err instanceof ApiError && err.status === 409) void load();
  } finally {
    busy.value = null;
  }
}

async function returnToNew(item: ReviewQueueItem) {
  if (busy.value || !item.manualReview) return;
  busy.value = item.id;
  rowError.value = null;
  returnConflict.value = false;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await returnReviewToNew(item.id, token, item.manualReview.transferId);
    items.value = items.value.filter((row) => row.id !== item.id);
    showToast(t("reviewV2.manual.returned", { card: item.card.name }));
    await load(true);
    void reviewerStore.refresh();
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      returnConflict.value = true;
      void load(true);
    } else {
      rowError.value = { id: item.id, text: t("reviewV2.toast.failed") };
    }
  } finally {
    busy.value = null;
  }
}

async function undo(item: ReviewQueueItem) {
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await restoreReview(item.id, token);
    showToast(t("reviewV2.toast.restored", { card: item.card.name }));
    void load();
    void reviewerStore.refresh();
  } catch {
    showToast(t("reviewV2.toast.failed"));
  }
}

function showToast(text: string, label?: string, action?: () => void) { toast.value = { id: ++toastSeq, text, label, action }; }
function batchClosed(changed: boolean) { batchOpen.value = null; if (changed) void load(); }
function refreshQueue() {
  returnConflict.value = false;
  void load(true);
}
watch(tab, () => { items.value = []; returnConflict.value = false; void load(); });
onBeforeUnmount(() => { loadSequence++; });

onMounted(() => {
  document.title = pageTitle(t("review.title"));
  void reviewerStore.refresh();
  void load();
});
</script>

<template>
  <section class="review-queue">
    <header class="head">
      <ReviewListTabs :active="tab" :counts="counts" />
      <button class="btn btn--sm" :disabled="loading" @click="refreshQueue">{{ $t("review.refresh") }}</button>
    </header>

    <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
    <p v-if="returnConflict" class="notice notice--error" role="alert">{{ $t("reviewV2.manual.conflict") }}</p>
    <!-- 疑似大量送審（只有管理員收得到）：一次處理一組，處理完下一組補上 -->
    <div v-if="tab !== 'manual' && batchGroups.length" class="notice batch-banner" data-batch-banner>
      <span>{{ $t("reviewV2.batch.banner", { groups: batchGroups.length, n: batchCount }) }}</span>
      <button class="btn btn--sm" @click="batchOpen = batchGroups[0]">{{ $t("reviewV2.batch.view") }}</button>
    </div>

    <div v-if="forbidden" class="empty panel"><p class="empty__title">{{ $t("review.notReviewer") }}</p></div>
    <div v-else-if="loading" class="list" aria-hidden="true"><div v-for="i in 4" :key="i" class="ghost row-ghost" /></div>
    <!-- 讀不到就只說讀不到：沒載入成功的清單不能說成「沒有待審的卡」 -->
    <template v-else-if="!items.length">
      <div v-if="!error" class="empty panel">
        <p class="empty__title">{{ $t(tab === "manual" ? "reviewV2.manual.empty" : "review.empty") }}</p>
        <p class="subtle">{{ $t(tab === "manual" ? "reviewV2.manual.emptyHint" : "review.emptyHint") }}</p>
        <p v-if="tab !== 'manual' && counts?.dropped"><RouterLink class="link" :to="lp('/review/dropped')">{{ $t("reviewV2.tabs.dropped", { n: counts.dropped }) }}</RouterLink></p>
      </div>
    </template>

    <template v-else>
      <ul v-for="(group, gi) in [mine, others]" :key="gi" class="list">
        <li v-for="item in group" :key="item.id" class="row panel" :class="{ 'row--mine': item.claim === 'mine' }" :data-review-row="item.id">
          <div class="row__art">
            <img v-if="item.card.avatarUrl" :src="item.card.avatarUrl" alt="" loading="lazy" />
            <div v-else class="row__void" />
            <CoverSensitiveBadge v-if="item.card.avatarUrl && item.card.coverSensitive" />
          </div>
          <div class="row__body">
            <div class="row__top">
              <span class="row__name">{{ item.card.name }}</span>
              <!-- 遊戲投稿：卡上的標示，排第一個 chip，換行時也不會被擠到後面（ui.md §3） -->
              <ReviewGameChip v-if="item.game" />
              <span v-if="item.event" class="chip chip--event" data-event-chip>{{ $t("events.review.entry", { title: item.event.title }) }}</span>
              <span v-if="item.flip" class="chip chip--flip" data-flip-chip>{{ $t("review.flipApprove.chip") }}</span>
              <span class="chip" :class="{ 'chip--re': submissionTypeOf(item) !== 'first' }" data-type-chip :data-reopen-chip="submissionTypeOf(item) === 'reopen' ? '' : undefined">{{ $t(submissionTypeKey(submissionTypeOf(item))) }}</span>
              <span v-if="submissionTypeOf(item) !== 'reopen' && (item.attempt ?? 1) >= 2" class="chip chip--attempt" data-attempt>{{ $t("review.attempt", { n: item.attempt }) }}</span>
              <span v-if="item.fastTrackDuplicate" class="chip chip--attempt" data-fast-track-duplicate-chip>{{ $t("review.duplicate.label") }}</span>
              <span v-if="lengthChip(item)" class="chip chip--length" :class="{ 'chip--short': lengthChip(item)!.short }" data-length-chip>{{ lengthChip(item)!.text }}</span>
              <!-- 世界書條目與正規表示式規則（全部，含停用）：挑卡前先知道要讀多少；不知道就不標，0 照標 -->
              <span v-if="typeof item.worldbookEntries === 'number'" class="chip chip--count" data-worldbook-chip>{{ $t("review.queue.worldbook", { n: numbers.format(item.worldbookEntries) }) }}</span>
              <span v-if="typeof item.regexRules === 'number'" class="chip chip--count" data-regex-chip>{{ $t("review.queue.regex", { n: numbers.format(item.regexRules) }) }}</span>
              <span v-if="item.microphone" class="chip chip--mic" data-microphone-chip><MicrophoneIcon :size="13" />{{ $t("editor.permissions.microphone") }}</span>
              <span v-if="item.stampedByMe" class="chip">{{ $t("review.queue.reviewed") }}</span>
              <RatingMark v-if="item.rating" :rating="item.rating" variant="chip" />
              <span v-if="item.hold" class="chip chip--hold" data-hold-chip>{{ $t("review.hold.chip") }}</span>
              <span v-if="item.fast" class="chip chip--fast" data-fast-chip>{{ $t("reviewV2.fast.chip") }}</span>
              <span v-if="item.afterDrop" class="chip" data-after-drop>{{ $t("reviewV2.queue.afterDrop") }}</span>
              <!-- 作者標記：只放標記與計數，不放身分 -->
              <span v-if="item.authorMark && item.authorMark.tier !== 'general'" class="chip chip--mark" data-author-mark>{{ $t(`reviewV2.mark.tier.${item.authorMark.tier}`) }}</span>
              <span v-if="item.authorMark?.batchSuspected" class="chip chip--batch" data-batch-flag>{{ $t("reviewV2.mark.batch") }}<template v-if="item.authorMark.deviceAccounts"> · {{ $t("reviewV2.mark.deviceAccounts", { n: item.authorMark.deviceAccounts }, item.authorMark.deviceAccounts) }}</template></span>
            </div>
            <p v-if="item.game?.tags.length && gameCatalog" class="row__genres" data-game-genres>
              <span v-for="name in genres(item.game.tags).names" :key="name" class="chip">{{ name }}</span>
              <span v-if="genres(item.game.tags).more" class="chip">+{{ genres(item.game.tags).more }}</span>
            </p>
            <p class="row__hook">{{ item.card.summary }}</p>
            <p v-if="diffLine(item)" class="row__diff" data-diff-summary>{{ diffLine(item) }}</p>
            <p class="row__meta">{{ zoneLabel(item.card.zone) }} · {{ relativeTime(item.submittedAt) }}</p>
            <template v-if="tab === 'manual' && item.manualReview">
              <p class="row__manual-by" data-manual-by>{{ $t("reviewV2.manual.by", { name: item.manualReview.by || "—", time: relativeTime(item.manualReview.at) }) }}</p>
              <p class="row__manual-reason" data-manual-reason>{{ $t("reviewV2.manual.reasonLine", { reason: item.manualReview.reason }) }}</p>
            </template>
            <!-- 改判單：誰發起、何時、原本哪天駁回（ui-flip-approve.md）；只有發起人能處理，別人看到有人在看 -->
            <p v-if="item.flip" class="row__meta" data-flip-by>{{ $t("review.flipApprove.queueSubline", { name: item.flip.by, time: relativeTime(item.flip.at), rejectedAt: item.flip.rejectedAt ? monthDay(localDate(item.flip.rejectedAt)) : "—" }) }}</p>
            <p v-if="item.hold" class="row__meta row__hold" data-hold-by>{{ item.hold.byMe ? $t("review.hold.byMe") : $t("review.hold.by", { name: item.hold.holder || $t("review.hold.someone") }) }} · {{ relativeTime(item.hold.at) }}</p>
            <p v-if="item.hold?.reason" class="row__hold-reason" :class="{ 'row__hold-reason--full': isReleasing(item) }" data-hold-reason>{{ $t("review.hold.reason", { reason: item.hold.reason }) }}</p>
            <p v-if="item.hold && !item.hold.canRelease" class="row__hold-reason" data-hold-own>{{ $t("review.hold.ownHeld") }}</p>
            <p v-if="rowError?.id === item.id && !isReleasing(item)" class="notice notice--error row__error" role="alert">{{ rowError.text }}</p>
          </div>
          <!-- 解別人的冷凍：理由欄佔整列，這時只留「解凍」一個主行動 -->
          <div v-if="isReleasing(item)" class="field row__release">
            <label :for="`unhold-${item.id}`">{{ $t("review.hold.reasonLabel") }}</label>
            <textarea :id="`unhold-${item.id}`" v-model="releasing!.reason" autocomplete="off" class="input" rows="2" :maxlength="HOLD_REASON_MAX" :disabled="busy === item.id" />
            <p v-if="rowError?.id === item.id" class="notice notice--error row__error" role="alert">{{ rowError.text }}</p>
            <div class="row__release-acts">
              <button type="button" class="btn btn--ghost" :disabled="busy === item.id" @click="cancelRelease(item)">{{ $t("dialog.cancel") }}</button>
              <button type="button" class="btn btn--primary" :disabled="!!busy || !releasing!.reason.trim()" :aria-busy="busy === item.id" data-unhold-confirm @click="unhold(item)">{{ $t("review.action.unhold") }}</button>
            </div>
          </div>
          <div v-else class="row__acts">
            <template v-if="item.claim === 'mine'">
              <RouterLink v-if="stageAvailable" class="btn btn--primary row__main" :to="lp(`/review/${item.id}`)">{{ $t("review.action.continue") }}</RouterLink>
              <button class="btn btn--ghost row__minor" :disabled="busy === item.id" @click="release(item)">{{ $t("review.action.release") }}</button>
            </template>
            <RouterLink v-else-if="stageAvailable && item.stampedByMe" class="btn row__main" :to="lp(`/review/${item.id}`)">{{ $t("review.action.open") }}</RouterLink>
            <button v-else-if="item.claim === 'other'" class="btn row__main" disabled>{{ $t("review.claim.other") }}</button>
            <button v-else-if="stageAvailable" class="btn btn--primary row__main" :disabled="!!busy" :aria-busy="busy === item.id" @click="claim(item)">
              {{ busy === item.id ? $t("review.action.claiming") : $t(item.hold ? "review.action.claimHeld" : "review.action.claim") }}
            </button>
            <button v-if="item.hold?.canRelease" class="btn btn--ghost row__minor" :disabled="!!busy" data-unhold @click="unhold(item)">{{ $t("review.action.unhold") }}</button>
          </div>
          <!-- 重新審核單不是作者送的，不能不受理 -->
          <ReviewRowMenu v-if="!item.reopen && !item.flip" class="row__menu" :name="item.card.name" :busy="busy === item.id"
            :blocked="item.claim === 'other' ? 'claimed' : item.hold ? 'held' : null" :can-return="tab === 'manual' && !!item.manualReview"
            @drop="drop(item)" @return-to-new="returnToNew(item)" />
        </li>
      </ul>
    </template>
    <ReviewBatchSheet v-if="batchOpen" :anchor-id="batchOpen.anchorId" :scope="batchOpen.scope" @close="batchClosed" />
    <ActionToast v-if="toast" :key="toast.id" :message="toast.text" :action-label="toast.label" @action="toast?.action?.(); toast = null" @dismiss="toast = null" />
  </section>
</template>

<style scoped>
.chip--event { color: var(--accent-text); background: var(--accent-soft); white-space: normal; overflow-wrap: anywhere; }
.head { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: center; justify-content: space-between; margin-bottom: var(--s-4); }
.list { list-style: none; margin: 0 0 var(--s-4); padding: 0; display: grid; gap: var(--s-3); }
.row { display: grid; grid-template-columns: 56px minmax(0, 1fr) 150px auto; gap: var(--s-3); padding: var(--s-3); align-items: center; }
.row__menu { align-self: start; }
.chip--fast, .chip--mark { background: var(--accent-tint); color: var(--accent-text); }
.chip--batch { color: var(--warning-text); }
.batch-banner { display: flex; flex-wrap: wrap; gap: var(--s-3); align-items: center; justify-content: space-between; margin-bottom: var(--s-3); }
.row--mine { box-shadow: 0 0 0 1px var(--accent), var(--shadow-sm); }
.row__art { position: relative; display: block; width: 56px; aspect-ratio: 3 / 4; border-radius: var(--r-sm); overflow: hidden; background: var(--surface-2); }
.row__art img { width: 100%; height: 100%; object-fit: cover; }
.row__void { width: 100%; height: 100%; }
.row__body { display: grid; gap: 4px; min-width: 0; }
.row__top { display: flex; flex-wrap: wrap; gap: var(--s-2); align-items: center; }
.row__name { font-weight: 600; font-size: 15px; overflow-wrap: anywhere; }
.row__genres { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; }
.row__hook { font-size: 12.5px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row__meta { font-size: 12px; color: var(--text-3); }
.row__manual-by, .row__manual-reason { margin: 0; font-size: 12px; color: var(--text-2); overflow-wrap: anywhere; }
.row__manual-by { color: var(--accent-text); }
.row__manual-reason { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.row__manual-by:lang(ko), .row__manual-reason:lang(ko) { word-break: keep-all; }
.row__manual-by:lang(ja), .row__manual-reason:lang(ja) { word-break: auto-phrase; }
.row__diff { font-size: 12px; color: var(--text-2); overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.row__error { margin: var(--s-1) 0 0; font-size: 13px; }
.row__acts { display: grid; gap: var(--s-2); }
/* 主行動 44（觸控主行動）；放回是次要動作，至少 36 */
.row__main { min-height: var(--h-lg); width: 100%; white-space: normal; text-align: center; line-height: 1.25; }
.row__minor { min-height: var(--h-md); width: 100%; }
.chip--re { background: var(--accent-tint); color: var(--accent-text); }
.chip--attempt { color: var(--warning-text); }
/* 裝置權限跟旁邊的中性數量要一眼分得出來（ui.md §5） */
.chip--mic { gap: 4px; background: var(--accent-tint); color: var(--accent-text); font-weight: 600; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent-text) 34%, transparent); }
.chip--length, .chip--count { font-variant-numeric: tabular-nums; }
.chip--short { color: var(--warning-text); }
.chip--hold { color: var(--warning-text); }
.chip--flip { background: var(--accent-tint); color: var(--accent-text); }
.row__hold { color: var(--warning-text); overflow-wrap: anywhere; }
.row__hold-reason { margin: 0; font-size: 13px; color: var(--text-2); overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.row__hold-reason--full { display: block; -webkit-line-clamp: none; }
.row__hold-reason:lang(ko), .row__release:lang(ko) { word-break: keep-all; }
.row__hold-reason:lang(ja), .row__release:lang(ja) { word-break: auto-phrase; }
.row__release { grid-column: 1 / -1; margin: 0; grid-row: 2; }
/* 沒有行動欄時，「⋯」仍留在第一列右側 */
.row__release ~ .row__menu { grid-column: -2 / -1; grid-row: 1; }
.row__release .input { min-height: 72px; }
.row__release-acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--s-2); }
.row__release-acts .btn { min-height: var(--h-lg); min-width: 96px; }
.row-ghost { height: 96px; border-radius: var(--r-md); }
.empty { padding: var(--s-8) var(--s-5); text-align: center; display: grid; gap: var(--s-2); }
.empty__title { font-size: 16px; font-weight: 600; }
@media (max-width: 600px) {
  .row { grid-template-columns: 48px minmax(0, 1fr) auto; }
  .row__art { width: 48px; }
  .row__menu { grid-column: 3; grid-row: 1; }
  .row__acts { grid-column: 1 / -1; }
}
</style>
