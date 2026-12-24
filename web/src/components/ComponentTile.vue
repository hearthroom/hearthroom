<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { componentPath, type ComponentItem } from "@/lib/games";
import { useLocalePath } from "@/lib/use-locale";
import { RATING_NAMES, type Rating } from "../../../shared/content-rating";

/**
 * 組件目錄的一格（ui.md §3.2）：左邊封面（其他源沒有封面，畫種類圖示），右邊名稱、摘要、版本・授權・種類。
 * showSource：目錄在「全部源／全部其他源」時才標來源；只看一個源時不重複標。
 * 分級不是全年齡才標。
 */
const props = defineProps<{ item: ComponentItem; showSource?: boolean }>();
const { t, locale } = useI18n();
const { lp } = useLocalePath();

const to = computed(() => lp(componentPath(props.item)));
const sourceLabel = computed(() => {
  const s = props.item.source;
  return s.kind === "other" ? s.name : t(`games.src.${s.kind}`);
});
const ratingLabel = computed(() => {
  const r = props.item.rating as Rating;
  if (!r || r === "G" || !RATING_NAMES[r]) return "";
  return RATING_NAMES[r][locale.value as keyof (typeof RATING_NAMES)[typeof r]] ?? RATING_NAMES[r]["zh-Hant"];
});
</script>

<template>
  <li class="ctile">
    <RouterLink class="ctile__link" :to="to">
      <span class="ctile__cover">
        <img v-if="item.cover" :src="item.cover" alt="" loading="lazy" decoding="async" />
        <svg v-else class="ctile__ph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></svg>
      </span>
      <span class="ctile__body">
        <span v-if="showSource || ratingLabel" class="ctile__top">
          <span v-if="showSource" class="src" :class="{ 'src--official': item.source.kind === 'official' }">{{ sourceLabel }}</span>
          <span v-if="ratingLabel" class="src">{{ ratingLabel }}</span>
        </span>
        <span class="ctile__name">{{ item.title }}</span>
        <span class="ctile__sum">{{ item.summary }}</span>
        <span class="ctile__meta">
          <span>v{{ item.version }}</span>
          <span v-if="item.license">{{ item.license }}</span>
          <span>{{ $t(`games.comp.kind.${item.kind}`) }}</span>
        </span>
      </span>
    </RouterLink>
  </li>
</template>

<style scoped>
.ctile { list-style: none; min-width: 0; }
.ctile__link {
  display: grid; grid-template-columns: 104px minmax(0, 1fr); height: 100%;
  background: var(--surface); border-radius: var(--r-md); box-shadow: 0 0 0 1px var(--line), var(--shadow-sm);
  overflow: hidden; color: var(--text); text-decoration: none;
  transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.ctile__link:hover { transform: translateY(-3px); box-shadow: 0 0 0 1px var(--line), var(--shadow-md); }
.ctile__cover { position: relative; min-height: 78px; background: var(--surface-2); overflow: hidden; display: grid; place-items: center; color: var(--text-3); }
.ctile__cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.ctile__ph { width: 30px; height: 30px; }
.ctile__body { display: grid; gap: 6px; align-content: start; min-width: 0; padding: 10px 12px 11px; }
.ctile__top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.src {
  display: inline-flex; align-items: center; height: 20px; max-width: 11em; padding: 0 7px; border-radius: 6px;
  font-size: 11px; font-weight: 600; background: var(--surface-2); color: var(--text-2);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.src--official { background: var(--accent-tint); color: var(--accent-text); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent); }
.ctile__name { font-size: 15px; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
.ctile__sum {
  font-size: 13px; line-height: 1.5; color: var(--text-2); overflow: hidden;
  display: -webkit-box; -webkit-line-clamp: 4; line-clamp: 4; -webkit-box-orient: vertical;
}
.ctile__meta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; }
:lang(ko) .ctile__name, :lang(ko) .ctile__sum { word-break: keep-all; }
:lang(ja) .ctile__name, :lang(ja) .ctile__sum { word-break: auto-phrase; }
</style>
