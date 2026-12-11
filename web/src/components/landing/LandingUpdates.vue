<script setup lang="ts">
/**
 * 更新紀錄橫滑列（ui.md v8 §4.8b）：最新在左，卡片不可點，連結只在右上角。
 * 觸控裝置不顯示 ‹ ›（直接滑）；‹ › 每次捲兩張，到頭尾時停用。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { useI18n } from "vue-i18n";
import type { LandingUpdate } from "@/lib/api";

const props = defineProps<{ items: LandingUpdate[]; lp: (path: string) => string }>();
const emit = defineEmits<{ scrolled: []; arrow: [] }>();
const { t } = useI18n();

const row = ref<HTMLElement | null>(null);
const atStart = ref(true);
const atEnd = ref(false);
const sync = () => {
  const el = row.value;
  if (!el) return;
  atStart.value = el.scrollLeft <= 2;
  atEnd.value = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
};
let reported = false;
const onScroll = () => {
  sync();
  if (!reported && (row.value?.scrollLeft ?? 0) > 24) {
    reported = true;
    emit("scrolled");
  }
};
watch(() => props.items.length, () => nextTick(sync), { immediate: true });
const ro = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
watch(row, (el, old) => {
  if (old) ro?.unobserve(old);
  if (el) ro?.observe(el);
});
onBeforeUnmount(() => ro?.disconnect());

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
function page(dir: 1 | -1) {
  const el = row.value;
  const card = el?.querySelector<HTMLElement>("[data-update-card]");
  if (!el || !card) return;
  const step = (card.offsetWidth + 14) * 2;
  el.scrollBy({ left: dir * step, behavior: reduced() ? "auto" : "smooth" });
  emit("arrow");
}
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const tierLabel = (tier: LandingUpdate["tier"]) => t(tier === "fix" ? "landing.updates.fix" : "landing.updates.feature");
const list = computed(() => props.items);
</script>

<template>
  <section class="upd" data-landing-updates>
    <header class="upd__head">
      <h2 class="lp-h2">{{ t("landing.updates.title") }}</h2>
      <div class="upd__tools">
        <button type="button" class="btn btn--icon lp-glass-btn upd__arrow" :disabled="atStart" :aria-label="t('landing.updates.prev')" @click="page(-1)">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <button type="button" class="btn btn--icon lp-glass-btn upd__arrow" :disabled="atEnd" :aria-label="t('landing.updates.next')" @click="page(1)">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <RouterLink :to="props.lp('/updates')" class="lp-link">{{ t("landing.updates.all") }} →</RouterLink>
      </div>
    </header>
    <div ref="row" class="upd__row" role="region" tabindex="0" :aria-label="t('landing.updates.region')" @scroll.passive="onScroll">
      <article v-for="u in list" :key="u.id" class="upd__card" data-update-card>
        <div class="upd__meta">
          <time :datetime="day(u.liveAt)">{{ day(u.liveAt) }}</time>
          <span class="upd__tier" :class="{ 'upd__tier--fix': u.tier === 'fix' }">{{ tierLabel(u.tier) }}</span>
        </div>
        <h3 class="upd__title">{{ u.title }}</h3>
        <p v-if="u.body" class="upd__body">{{ u.body }}</p>
      </article>
    </div>
  </section>
</template>

<style scoped>
.upd { display: grid; gap: 18px; }
.upd__head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.upd__tools { display: flex; align-items: center; gap: 8px; }
.upd__arrow svg { width: 18px; height: 18px; }
.upd__row {
  display: flex; gap: 14px; overflow-x: auto; scroll-snap-type: x proximity; padding: 4px 2px 10px; scrollbar-width: thin;
  -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 56px), transparent); mask-image: linear-gradient(90deg, #000 calc(100% - 56px), transparent);
}
.upd__row:focus-visible { outline: 2px solid var(--lp-sky); outline-offset: 4px; border-radius: 12px; }
.upd__card {
  flex: none; width: 272px; scroll-snap-align: start; display: flex; flex-direction: column; gap: 8px;
  padding: 16px; border-radius: 12px; background: #fff; border: 1px solid var(--lp-line);
}
.upd__meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.upd__meta time { font: 500 12px/1 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--lp-ink-3); }
.upd__tier { padding: 3px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; color: #a3243f; background: rgba(224, 71, 106, .12); }
.upd__tier--fix { color: var(--lp-ink-2); background: rgba(42, 37, 64, .07); }
.upd__title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.45; color: var(--lp-ink); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.upd__body { margin: 0; font-size: 13px; line-height: 1.55; color: var(--lp-ink-2); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
@media (hover: none), (max-width: 760px) {
  .upd__arrow { display: none; }
}
@container (max-width: 760px) {
  .upd__card { width: 78%; }
}
</style>
