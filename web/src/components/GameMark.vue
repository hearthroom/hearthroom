<script setup lang="ts">
/**
 * 「遊戲」標記（遊戲專區 ui.md §3）：審核員確認過的遊戲卡在一般榜單、作者頁、搜尋、收藏與卡片頁標上它。
 * 不寫引擎（owner 12/14：玩家不在意用什麼引擎做的）。accent 只在這裡用：徽章是例外態才用強調色。
 * size="lg"：卡片頁標籤列（與 .chip 同高）。
 */
defineProps<{ size?: "lg" }>();
</script>

<template>
  <span class="gmark" :class="{ 'gmark--lg': size === 'lg' }" role="img" :aria-label="$t('games.mark.ariaNone')">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M6 8h12a4 4 0 0 1 4 4v1.5a3.5 3.5 0 0 1-6.3 2.1L14.5 14h-5l-1.2 1.6A3.5 3.5 0 0 1 2 13.5V12a4 4 0 0 1 4-4Z" />
      <path d="M8 10.5v3M6.5 12h3M16 11.2v.01M18 12.8v.01" />
    </svg>
    <span aria-hidden="true">{{ $t("games.mark.game") }}</span>
  </span>
</template>

<style scoped>
.gmark {
  display: inline-flex; align-items: center; gap: 3px; flex: none;
  height: 20px; padding: 0 6px; border-radius: 6px;
  font-size: 11px; font-weight: 600; white-space: nowrap;
  color: var(--accent-text); background: var(--accent-tint);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent);
}
.gmark svg { width: 12px; height: 12px; flex: none; }
.gmark--lg { height: 26px; padding: 0 8px; gap: 4px; font-size: 12px; border-radius: var(--r-pill); }
.gmark--lg svg { width: 14px; height: 14px; }
</style>
