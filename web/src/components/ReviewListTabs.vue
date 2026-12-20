<script setup lang="ts">
/**
 * 卡片審核的清單各有網址。窄螢幕沿用 .seg 橫滑，目前那格自動捲進可視範圍。
 *
 * counts：各頁的待審數（伺服器另外數，不受清單 200 筆上限影響）；還不知道就是 null，只寫名稱不寫 0。
 */
import { eventsOpen } from "@/lib/features";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { useLocalePath } from "@/lib/use-locale";
import type { ReviewQueueCounts } from "@/lib/api";

const props = defineProps<{ active: "new" | "manual" | "updates" | "entries" | "dropped" | "history"; counts: Partial<ReviewQueueCounts> | null }>();
const { lp } = useLocalePath();
const nav = ref<HTMLElement | null>(null);

const tabs = computed(() => ([
  { id: "new", path: "/review", key: "new" },
  { id: "manual", path: "/review/manual", key: "manual" },
  { id: "updates", path: "/review/updates", key: "updates" },
  { id: "entries", path: "/review/entries", key: "entries" },
] as const).filter((tab) => tab.id !== "entries" || eventsOpen.value));

const scrollToActive = () => void nextTick(() => nav.value?.querySelector<HTMLElement>("[aria-current=page]")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
onMounted(scrollToActive);
watch(() => props.active, scrollToActive);
</script>

<template>
  <nav ref="nav" class="seg review-tabs" :aria-label="$t('review.queue.tab.label')">
    <RouterLink v-for="tab in tabs" :key="tab.id" class="seg__item" :class="{ 'seg__item--on': props.active === tab.id }"
      :aria-current="props.active === tab.id ? 'page' : undefined" :to="lp(tab.path)" :data-review-tab="tab.id">
      {{ counts?.[tab.id] == null ? $t(`reviewV2.tabs.${tab.key}NoCount`) : $t(`reviewV2.tabs.${tab.key}`, { n: counts[tab.id] }) }}
    </RouterLink>
    <RouterLink class="seg__item" :class="{ 'seg__item--on': props.active === 'dropped' }" :aria-current="props.active === 'dropped' ? 'page' : undefined" :to="lp('/review/dropped')" data-review-tab="dropped">
      {{ counts?.dropped == null ? $t("reviewV2.tabs.droppedNoCount") : $t("reviewV2.tabs.dropped", { n: counts.dropped }) }}
    </RouterLink>
    <RouterLink class="seg__item" :class="{ 'seg__item--on': props.active === 'history' }" :aria-current="props.active === 'history' ? 'page' : undefined" :to="lp('/review/decisions')" data-review-tab="history">
      {{ $t("review.history.title") }}
    </RouterLink>
  </nav>
</template>

<style scoped>
/* 放不下就整排橫滑，右緣漸層提示還有；捲動容器本身不加左右 padding（DESIGN §5） */
.review-tabs { display: inline-flex; max-width: 100%; overflow-x: auto; scrollbar-width: none; overscroll-behavior-x: contain;
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); }
.review-tabs::-webkit-scrollbar { display: none; }
.review-tabs .seg__item { flex: none; white-space: nowrap; min-height: var(--h-lg); display: inline-flex; align-items: center; text-decoration: none; }
.review-tabs .seg__item:last-child { margin-right: 20px; }
</style>
