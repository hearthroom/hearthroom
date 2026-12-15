<script setup lang="ts">
/**
 * 一枚徽章的圖：稀有度底座（中央深色圓盤約佔 56%）上疊彩繪圖示或榜單徽章，沒有字。
 * 圖跟徽章牆（BadgeWall）同一套；尺寸由外層給 --medal。class 不叫 .medal：base.css 的 .medal 是榜單名次。名字由外層寫（這裡一律 aria-hidden）。
 */
import { computed } from "vue";
import type { BadgeIcon } from "../../../shared/community-badges";
import { parseHonorKey } from "@/lib/honors";
import { badgeRarity } from "@/lib/badge-rarity";
import CommunityIcon from "./CommunityIcon.vue";
import RankBadge from "./RankBadge.vue";

const props = defineProps<{ badge: { key: string; icon: BadgeIcon; category: string } }>();
const honor = computed(() => parseHonorKey(props.badge.key));
/** 全服唯一跟傳說共用底座 */
const base = computed(() => { const r = badgeRarity(props.badge); return `url(/badges/medal-${r === "unique" ? "legendary" : r}.webp)`; });
</script>

<template>
  <span class="badge-medal" :style="{ backgroundImage: base }" aria-hidden="true">
    <RankBadge v-if="honor" :honor="honor" decorative />
    <!-- Discord 是品牌標誌，照官方線條畫 -->
    <CommunityIcon v-else-if="badge.icon === 'discord'" name="discord" />
    <span v-else class="badge-medal__art" :style="{ backgroundImage: `url(/badges/icons/${badge.icon}.webp)` }" />
  </span>
</template>

<style scoped>
.badge-medal { display: inline-grid; grid-template: 100% / 100%; place-items: center; flex: none; width: var(--medal, 48px); height: var(--medal, 48px); background: center / contain no-repeat; color: #ead7b6; --rank-badge-h: calc(var(--medal, 48px) * 0.4); }
.badge-medal__art { width: 58%; height: 58%; background: center / contain no-repeat; }
.badge-medal > svg:not(.rank-badge) { width: 34%; height: 34%; }
</style>
