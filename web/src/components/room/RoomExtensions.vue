<script setup lang="ts">
/** 這間房用哪些擴充：整間房照房主開的那一組（owner 12-25），點開看名稱。沒有擴充就不出現。 */
import type { RoomExtension } from "@/lib/rooms";
defineProps<{ items?: readonly RoomExtension[]; /** 自己是房主 */ mine?: boolean }>();
</script>

<template>
  <details v-if="items?.length" class="room-ext" data-testid="room-extensions">
    <summary>
      <span>{{ $t(mine ? "rooms.extensions.mine" : "rooms.extensions.host", { n: items.length }, items.length) }}</span>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </summary>
    <ul><li v-for="item in items" :key="item.id">{{ item.name }}</li></ul>
  </details>
</template>

<style scoped>
.room-ext { font-size: 14px; line-height: 1.5; color: var(--text); }
.room-ext summary { display: flex; align-items: center; gap: var(--s-1); min-height: 32px; cursor: pointer; list-style: none; }
.room-ext summary::-webkit-details-marker { display: none; }
.room-ext summary svg { flex: none; color: var(--text-3); transition: transform .15s; }
.room-ext[open] summary svg { transform: rotate(180deg); }
.room-ext ul { margin: 0; padding: 0 0 var(--s-1) 1.2em; display: grid; gap: 2px; font-size: 13px; color: var(--text-2); }
.room-ext li { overflow-wrap: anywhere; }
@media (pointer: coarse) { .room-ext summary { min-height: 40px; } }
@media (prefers-reduced-motion: reduce) { .room-ext summary svg { transition: none; } }
</style>
