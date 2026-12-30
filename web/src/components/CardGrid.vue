<script setup lang="ts">
import CardTile from "./CardTile.vue";
import MascotSay from "./MascotSay.vue";
import type { CommunityCard } from "@/lib/types";
import { computed } from "vue";

const props = defineProps<{
  cards: CommunityCard[];
  /** 僅新手引導時插入第一格，與榜單共用尺寸，不改寫榜單資料與名次。 */
  starter?: CommunityCard | null;
  /** 入門卡還在讀時先留第一格（卡號，用來把榜上同一張先拿掉），讀到再換成卡片，後面的卡不用往後擠。 */
  starterSlot?: number | null;
  /** 完全沒東西可畫時才是 loading（骨架屏）；手上有舊資料時用 busy，舊卡留在原地變淡 */
  loading?: boolean;
  busy?: boolean;
  /** 榜單模式：卡片帶名次。作者主頁這種非排名場景不給。 */
  ranked?: boolean;
  rankOffset?: number;
  /** 名次由資料給（賽事的最終名次，中間可以有缺），跟 cards 一一對應；給了就不照順序數 */
  ranks?: (number | null)[];
  /** 跨語區的清單（作者主頁）在卡片上標語言而不是作者。 */
  showZone?: boolean;
  discovery?: boolean;
  /** 遊戲榜：磚的標籤列改列遊戲類型、名次用中性圈（不用金銀銅，遊戲榜純展示，不暗示獎勵） */
  gameZone?: boolean;
  emptyTitle?: string;
  emptyHint?: string;
  /** 空的時候讓看板娘出來說一句（只給站台自己的頁面，例如搜尋；作者頁不給） */
  emptyMascot?: { src: string; line: string };
}>();

const entries = computed(() => props.cards.map((card, i) => ({
  card,
  rank: props.ranks ? props.ranks[i] ?? undefined : props.ranked ? (props.rankOffset ?? 0) + i + 1 : undefined,
})).filter(({ card }) => {
  if (props.starter) return card.num && props.starter.num ? card.num !== props.starter.num : card.id !== props.starter.id;
  return !props.starterSlot || card.num !== props.starterSlot;
}));
/** 第一格留著但卡還沒到；榜單本身是空的就不留（照空榜單畫） */
const holding = computed(() => !props.starter && !!props.starterSlot && props.cards.length > 0);

/** 首屏一排的張數上限：這幾張立刻載，其餘懶載入 */
const EAGER = 6;
</script>

<template>
  <!-- 骨架屏而不是遮罩 spinner：版面不跳動，也看得出接下來會出現什麼 -->
  <div v-if="loading && !starter" class="grid" aria-hidden="true">
    <slot name="lead" />
    <div v-for="i in 12" :key="i" class="ghost ghost--card" />
  </div>

  <div v-else-if="!cards.length && !starter" class="empty panel">
    <MascotSay v-if="emptyMascot" class="empty__mascot" :src="emptyMascot.src" :size="156" />
    <p class="empty__title">{{ emptyTitle ?? $t("board.empty.title") }}</p>
    <p class="empty__hint muted">{{ emptyHint ?? $t("board.empty.hint") }}</p>
    <p v-if="emptyMascot" class="empty__say">{{ emptyMascot.line }}</p>
  </div>

  <div v-else class="grid" :aria-busy="busy || undefined">
    <!-- 主頁在第一格放「建立新卡」：跟卡片同尺寸，不算在卡片清單裡 -->
    <slot name="lead" />
    <CardTile
      v-if="starter"
      :card="starter"
      :discovery="discovery"
      data-tour="starter"
      eager
    />
    <div v-else-if="holding" class="ghost ghost--card" :class="{ 'ghost--slot': entries.length }" aria-hidden="true" />
    <CardTile
      v-for="({ card, rank }, i) in entries"
      :key="card.id"
      :card="card"
      :rank="rank"
      :show-zone="showZone"
      :discovery="discovery"
      :game-zone="gameZone"
      :eager="i < EAGER"
    >
      <template v-if="$slots['card-menu']" #menu><slot name="card-menu" :card="card" /></template>
    </CardTile>
  </div>
</template>

<style scoped>
.grid {
  display: grid;
  gap: var(--s-5) var(--s-4);
  /*
   * 欄數釘死，不讓它隨寬度自動算：一頁 24 張，欄數必須整除 24，最後一列才不會缺角
   * （owner 2026-09-07：桌機自動算出 5 欄，最後一列只剩 4 張）。2／3／4／6 都整除 24；
   * 手機兩欄、平板三到四欄、桌機六欄——1080px 以上六欄每張仍有 158px 以上，名字放得下。
   */
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
@media (min-width: 600px) { .grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (min-width: 820px) { .grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (min-width: 1080px) { .grid { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
.ghost--card { aspect-ratio: 3 / 5.3; }
/* 跟同一排的卡一樣高（卡片高度依名字、簡介行數而定），換成入門卡時那一排不變高；那一排沒有別的卡就照卡片比例 */
.ghost--slot { align-self: stretch; aspect-ratio: auto; }

.empty { padding: var(--s-8) var(--s-5); text-align: center; }
.empty__title { font-size: 16px; font-weight: 600; margin-bottom: var(--s-2); }
.empty__hint { font-size: 13.5px; max-width: 40ch; margin: 0 auto; }
.empty__mascot { margin-bottom: var(--s-3); }
.empty__say { margin: var(--s-3) auto 0; font-size: 13px; color: var(--text-3); }
</style>
