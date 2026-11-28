<script setup lang="ts">
/**
 * 主頁「私密」分區的卡：唯讀，只看得到自己還沒公開的卡長什麼樣、是哪一種不公開。
 * 送審、改可見度、額度都留在「我的卡片」（MyCardTile），這裡不放按鈕（任務 2026-11-29-profile-private-tab ui.md §2）。
 */
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import AccountIcon from '@/components/AccountIcon.vue';
import { cardStill, cardThumb } from '@/lib/card-thumb';
import { displayName } from '@/lib/display-name';
import { hueFrom, relativeTime } from '@/lib/format';
import { ratingName } from '@/lib/rating';
import { useLocalePath } from '@/lib/use-locale';
import type { MyCard } from '@/lib/api';

const props = defineProps<{ card: MyCard; eager?: boolean }>();
const { lp, locale } = useLocalePath();
const { t } = useI18n();

const name = computed(() => displayName(props.card.name, locale.value));
const access = computed(() => (props.card.workVisibility?.access === 'unlisted' ? 'unlisted' : 'private'));
const href = computed(() => lp(`/cards/${props.card.num ?? props.card.detailId ?? props.card.workId ?? props.card.sourceRoleId ?? props.card.roleId}`));
const adultLabel = computed(() => ratingName('R', String(locale.value)));
const edited = computed(() => (props.card.editedAt ? t('card.updatedAgo', { time: relativeTime(props.card.editedAt) }) : ''));

/* 直式封面優先；縮圖 → 靜態縮圖 → 原圖，都掛了就退回首字佔位（同 MyCardTile） */
const failed = ref<string[]>([]);
const artwork = computed(() => [props.card.backgroundUrl, props.card.avatarUrl].find((url): url is string => !!url && !failed.value.includes(url)));
const step = ref(0);
const artSrc = computed(() => (!artwork.value ? '' : step.value === 0 ? cardThumb(artwork.value) : step.value === 1 ? cardStill(artwork.value) : artwork.value));
watch(() => [props.card.roleId, props.card.backgroundUrl, props.card.avatarUrl], () => { failed.value = []; step.value = 0; });
function onArtError() {
  if (!artwork.value) return;
  if (step.value < 2 && artSrc.value !== artwork.value) step.value += 1;
  else { failed.value.push(artwork.value); step.value = 0; }
}
const hue = computed(() => hueFrom(props.card.name));
</script>

<template>
  <article class="pcard settle">
    <div class="pcard__art">
      <img v-if="artSrc" :key="artSrc" :src="artSrc" alt="" :loading="eager ? 'eager' : 'lazy'" decoding="async" @error="onArtError" />
      <div v-else class="pcard__void" :style="{ background: `linear-gradient(160deg, hsl(${hue} 45% 78%), hsl(${(hue + 40) % 360} 40% 62%))` }"><span>{{ [...name][0] ?? '?' }}</span></div>
      <span class="pcard__access"><AccountIcon :name="access === 'unlisted' ? 'link' : 'lock'" /><span>{{ $t(`visibility.short.${access}`) }}</span></span>
      <span v-if="card.rating === 'R'" class="pcard__flag" role="img" :aria-label="adultLabel" :title="adultLabel">R</span>
    </div>
    <div class="pcard__body">
      <h3 class="pcard__name"><RouterLink :to="href" class="pcard__link">{{ name }}</RouterLink></h3>
      <p class="pcard__hook">{{ card.summary }}</p>
      <span v-if="edited" class="pcard__meta">{{ edited }}</span>
    </div>
  </article>
</template>

<style scoped>
.pcard { position: relative; display: flex; flex-direction: column; min-width: 0; background: var(--surface); border-radius: var(--r-md); box-shadow: 0 0 0 1px var(--line), var(--shadow-sm); overflow: hidden; }
.pcard__art { position: relative; aspect-ratio: 3 / 4; background: var(--surface-2); overflow: hidden; container-type: inline-size; --mark-h: 26px; --mark-in: 8px; }
.pcard__art img { width: 100%; height: 100%; object-fit: cover; transition: transform var(--dur-slow) var(--ease); }
.pcard:hover .pcard__art img { transform: scale(1.04); }
.pcard__art::after { content: ''; position: absolute; inset: 0; box-shadow: inset 0 0 0 1px rgba(16, 16, 24, 0.05); pointer-events: none; }
.pcard__void { display: grid; place-items: center; width: 100%; height: 100%; }
.pcard__void span { font-size: 40px; font-weight: 600; color: rgba(255, 255, 255, 0.9); }
/* 狀態 chip 與 R 方塊同高、同頂邊距；兩種狀態同一種中性底，只靠圖示與字分（預設態中性） */
@container (max-width: 150px) { .pcard__access, .pcard__flag { --mark-h: 24px; } }
.pcard__access { position: absolute; top: var(--mark-in); left: var(--mark-in); display: inline-flex; align-items: center; gap: 5px; height: var(--mark-h); max-width: calc(100% - 2 * var(--mark-in) - var(--mark-h) - 6px); padding: 0 10px 0 8px; border-radius: var(--r-pill); background: rgba(16, 16, 19, 0.62); color: #fff; font-size: 12px; font-weight: 600; white-space: nowrap; pointer-events: none; }
.pcard__access span { overflow: hidden; text-overflow: ellipsis; }
.pcard__access svg { flex: none; }
.pcard__access svg { width: 12px; height: 12px; }
.pcard__flag { position: absolute; top: var(--mark-in); right: var(--mark-in); display: flex; align-items: center; justify-content: center; width: var(--mark-h); height: var(--mark-h); border-radius: var(--r-sm); background: #e5141e; color: #fff; font-size: 13px; font-weight: 800; line-height: 1; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35); pointer-events: none; }
.pcard__body { display: grid; gap: 5px; padding: 10px 12px 11px; }
.pcard__name { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.35; letter-spacing: -0.01em; overflow-wrap: break-word; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: calc(14px * 1.35 * 2); }
.pcard__link { color: inherit; }
.pcard__link::after { content: ''; position: absolute; inset: 0; }
.pcard__link:hover { color: var(--accent-text); }
.pcard__hook { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--text-2); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: calc(12.5px * 1.5 * 2); }
.pcard__meta { font-size: 12px; color: var(--text-3); }
@media (prefers-reduced-motion: reduce) { .pcard__art img { transition: none; } .pcard:hover .pcard__art img { transform: none; } }
</style>
