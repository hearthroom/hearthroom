<script setup lang="ts">
/**
 * 卡片頁右欄最上面的評分塊（owner 2026-10-11）：平均、1–5 星分布、自己給的星數。
 *
 * 只管畫與收點擊；讀寫在卡片頁（頁首那一行也要用同一份平均）。
 * 星數是一組單選：方向鍵移動、空白鍵選；再點一次自己目前的星數就是收回。
 */
import { computed, onUnmounted, ref, watch } from "vue";
import { MIN_SCORE_COUNT } from "../../../shared/card-score";
import type { CardScore, ScoreWriteRejection } from "@/lib/api";

const props = defineProps<{
  score: CardScore | null;
  /** 看的人是這張卡的作者：不能評自己的卡，只看分布 */
  own: boolean;
  busy?: boolean;
  pendingStar?: number | null;
  rejection?: (ScoreWriteRejection & { star: number }) | null;
}>();
const emit = defineEmits<{ rate: [score: number | null]; write: []; dismiss: [] }>();
const spinner = ref(false);
let spinnerTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => props.busy, (busy) => {
  clearTimeout(spinnerTimer);
  spinner.value = false;
  if (busy) spinnerTimer = setTimeout(() => { spinner.value = true; }, 200);
}, { immediate: true });
onUnmounted(() => clearTimeout(spinnerTimer));

/** 滑過時先亮到那一顆，讓人看得出點下去是幾星 */
const hover = ref(0);
const shown = computed(() => {
  const mine = props.score?.mine ?? 0;
  if (props.busy) return props.pendingStar ?? mine;
  return props.rejection ? mine : hover.value || mine;
});
const max = computed(() => Math.max(1, ...(props.score?.histogram ?? [0])));
const stars = ref<HTMLElement | null>(null);

function preview(e: PointerEvent, n: number) {
  if (!props.busy) hover.value = e.pointerType === "mouse" ? n : 0;
}

function pick(n: number) {
  if (props.busy) return;
  hover.value = 0;
  emit("rate", props.score?.mine === n ? null : n);
}
function focusStar(n: number) {
  stars.value?.querySelector<HTMLButtonElement>(`[data-star="${n}"]`)?.focus();
}
function dismiss() {
  if (!props.rejection) return;
  focusStar(props.rejection.star);
  emit("dismiss");
}
function retry() {
  if (props.busy || props.rejection?.kind !== "unavailable") return;
  focusStar(props.rejection.star);
  emit("rate", props.rejection.star);
}
function onKey(e: KeyboardEvent, n: number) {
  const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  if (props.busy) return;
  const to = Math.min(5, Math.max(1, n + step));
  focusStar(to);
  pick(to);
}
const STAR = "m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9Z";
</script>

<template>
  <section class="score panel" data-tour="card-score" :aria-labelledby="'score-h'">
    <h2 id="score-h" class="score__title">{{ $t("score.title") }}</h2>
    <div v-if="own || (score?.count ?? 0) >= MIN_SCORE_COUNT" class="score__row">
      <div class="score__big">
        <strong class="score__avg">{{ score?.average != null ? score.average.toFixed(1) : "—" }}</strong>
        <span class="score__stars" role="img" :aria-label="$t('score.average', { n: score?.average ?? 0 })">
          <span v-for="i in 5" :key="i" :class="{ 'is-on': (score?.average ?? 0) >= i - 0.5 }">★</span>
        </span>
        <small class="subtle">{{ $t("score.count", { n: score?.count ?? 0 }) }}</small>
      </div>
      <ol class="score__hist" :aria-label="$t('score.histogram')">
        <li v-for="i in [5, 4, 3, 2, 1]" :key="i">
          <span>{{ i }}</span>
          <span class="score__bar"><i :style="{ width: `${((score?.histogram[i - 1] ?? 0) / max) * 100}%` }" /></span>
          <span class="score__n">{{ score?.histogram[i - 1] ?? 0 }}</span>
        </li>
      </ol>
    </div>
    <p v-else class="score__insufficient subtle">{{ $t("score.insufficient") }}</p>

    <div v-if="!own" class="score__mine">
      <div class="score__mine-head">
        <span>{{ $t("score.mine") }}</span>
        <button type="button" class="score__write" @click="emit('write')">{{ $t("score.write") }}</button>
      </div>
      <div ref="stars" class="score__input" role="radiogroup" :aria-label="$t('score.rate')" :aria-busy="busy || undefined" @mouseleave="hover = 0">
        <button
          v-for="i in 5"
          :key="i"
          type="button"
          role="radio"
          class="score__star"
          :class="{ 'is-on': i <= shown }"
          :data-star="i"
          :aria-checked="score?.mine === i"
          :aria-disabled="busy || undefined"
          :aria-label="$t('score.stars', { n: i })"
          :tabindex="(score?.mine ?? 1) === i ? 0 : -1"
          @pointerenter="preview($event, i)"
          @click="pick(i)"
          @keydown="onKey($event, i)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="STAR" fill="currentColor" /></svg>
        </button>
        <span v-if="spinner" class="score__spinner" aria-hidden="true" />
      </div>
      <span class="sr-only" role="status">{{ spinner ? $t('score.submitting') : '' }}</span>
      <div class="score__feedback" :class="{ score__notice: rejection, 'score__notice--unavailable': rejection?.kind === 'unavailable' }">
        <div class="score__notice-copy" role="status">
          <template v-if="rejection?.kind === 'play_required'">
            <p>{{ $t('score.playRequired', { ...rejection.progress }) }}</p>
            <p class="subtle">{{ $t('score.playPaidAlternative', { ...rejection.progress }) }}</p>
          </template>
          <p v-else-if="rejection?.kind === 'unavailable'">{{ $t('score.playUnavailable') }}</p>
        </div>
        <button v-if="rejection" type="button" class="btn btn--ghost btn--icon score__close" :aria-label="$t('dialog.close')" @click="dismiss">
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
        <div v-if="rejection?.kind === 'unavailable'" class="score__retry-row">
          <button type="button" class="btn btn--sm score__retry" @click="retry">{{ $t('home.retry') }}</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.score { display: grid; gap: var(--s-3); padding: var(--s-4); }
.score__title { margin: 0; font-size: 13px; font-weight: 600; color: var(--text-2); }
.score__insufficient { margin: 0; font-size: 13px; }
.score__row { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--s-4); align-items: center; }
.score__big { display: grid; justify-items: center; gap: 2px; }
.score__avg { font-size: 40px; line-height: 1; font-weight: 700; font-variant-numeric: tabular-nums; }
.score__stars { font-size: 13px; letter-spacing: 1px; color: var(--border-strong); }
.score__stars .is-on { color: var(--gold); }
.score__big small { font-size: 12px; }
.score__hist { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; font-size: 11.5px; color: var(--text-3); }
.score__hist li { display: grid; grid-template-columns: 10px minmax(0, 1fr) 28px; gap: 6px; align-items: center; }
.score__bar { height: 6px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
.score__bar i { display: block; height: 100%; border-radius: 3px; background: var(--gold); }
.score__n { text-align: right; font-variant-numeric: tabular-nums; }

.score__mine { display: grid; gap: 6px; padding-top: var(--s-3); box-shadow: 0 -1px 0 var(--line); }
.score__mine-head { display: flex; justify-content: space-between; align-items: center; font-size: 13px; color: var(--text-2); }
.score__write { border: 0; background: none; padding: 4px 0; font: inherit; font-weight: 600; color: var(--accent-text); cursor: pointer; }
.score__input { display: flex; align-items: center; gap: 2px; }
.score__feedback:not(.score__notice) { position: absolute; }
.score__notice {
  position: relative;
  min-width: 0;
  padding: var(--s-3);
  border-radius: var(--r-md);
  background: var(--surface-2);
}
.score__notice--unavailable { border-inline-start: 3px solid var(--warning-text); }
.score__notice-copy {
  padding-inline-end: calc(var(--h-lg) - var(--s-3) + var(--s-1));
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.score__notice-copy p { margin: 0; }
.score__notice-copy p + p { margin-top: var(--s-1); }
.score__close {
  position: absolute;
  inset-block-start: 0;
  inset-inline-end: 0;
  width: var(--h-lg);
  height: var(--h-lg);
}
.score__retry-row { display: flex; align-items: center; min-height: var(--h-lg); }
.score__retry { position: relative; }
.score__retry::after {
  content: "";
  position: absolute;
  inset-inline: 0;
  inset-block-start: 50%;
  height: var(--h-lg);
  transform: translateY(-50%);
}
.score__spinner {
  width: 14px;
  height: 14px;
  margin-inline-start: var(--s-1);
  border: 2px solid var(--border-strong);
  border-top-color: var(--text-2);
  border-radius: 50%;
  animation: score-spin calc(var(--dur-slow) * 2) linear infinite;
}
@keyframes score-spin { to { transform: rotate(360deg); } }
.score__star { width: 36px; height: 36px; padding: 3px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--border-strong); cursor: pointer; transition: color var(--dur) var(--ease), transform var(--dur) var(--ease); }
.score__star svg { width: 100%; height: 100%; }
.score__star.is-on { color: var(--gold); }
.score__star:hover { transform: scale(1.08); }
.score__star:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.score__input[aria-busy="true"] { opacity: 0.6; }
.score__star[aria-disabled="true"] { cursor: progress; transform: none; }
@media (prefers-reduced-motion: reduce) {
  .score__star { transition: none; }
  .score__star:hover { transform: none; }
  .score__spinner { animation: none; }
}
</style>
