<script setup lang="ts">
/** 審核清單上的「遊戲」標示（2026-12-16 game-review-merge ui.md §3）：遊戲投稿是卡上的一個標示，不是另一條佇列。 */
</script>

<template>
  <span class="chip review-game-chip" data-game-chip>
    <svg class="review-game-chip__icon" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 11h4M8 9v4M15 12h.01M18 10h.01" /><path
      d="M17.32 5H6.68a4 4 0 0 0-3.98 3.59l-.82 7.4A2.6 2.6 0 0 0 4.47 19c.9 0 1.73-.5 2.15-1.3L8 15h8l1.38 2.7A2.43 2.43 0 0 0 19.53 19a2.6 2.6 0 0 0 2.59-3.01l-.82-7.4A4 4 0 0 0 17.32 5Z" /></svg>{{ $t("review.game.chip") }}
  </span>
</template>

<style scoped>
.review-game-chip { gap: 4px; color: var(--text); font-weight: 600; }
.review-game-chip__icon { flex: none; display: block; }
</style>
