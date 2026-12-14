<script setup lang="ts">
/**
 * 遊戲專區內頁的麵包屑（組件目錄、源頁、組件頁共用）：遊戲 › 組件 › 目前這頁。
 * 最後一項是目前頁面，不給連結。
 */
defineProps<{ items: Array<{ label: string; to?: string }> }>();
</script>

<template>
  <nav class="crumb" :aria-label="$t('blog.breadcrumb')">
    <template v-for="(item, i) in items" :key="i">
      <svg v-if="i" class="crumb__sep" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
      <RouterLink v-if="item.to" class="crumb__link" :to="item.to">{{ item.label }}</RouterLink>
      <span v-else class="crumb__here" aria-current="page">{{ item.label }}</span>
    </template>
  </nav>
</template>

<style scoped>
.crumb { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; margin-bottom: var(--s-3); font-size: 13px; color: var(--text-3); }
.crumb__link { display: inline-flex; align-items: center; min-height: var(--h-sm); color: var(--text-2); text-decoration: none; }
.crumb__link:hover { color: var(--accent-text); }
.crumb__here { min-width: 0; overflow-wrap: anywhere; }
.crumb__sep { width: 12px; height: 12px; flex: none; }
</style>
