<script setup lang="ts">
/** 平台面板裡的一列：一個人、一個動作或一間房。to 是連結（另開分頁，不離開房間），action 是按鈕，都沒有就只是一列。 */
import { hueFrom } from "@/lib/format";

defineProps<{ title: string; note?: string; avatar?: string | null; person?: boolean; action?: boolean; to?: string; danger?: boolean; disabled?: boolean; expanded?: boolean }>();
</script>

<template>
  <component
    :is="to ? 'a' : action ? 'button' : 'div'" class="room-row" :class="{ 'room-row--danger': danger, 'room-row--go': action || to }"
    v-bind="to ? { href: to, target: '_blank', rel: 'noopener' } : action ? { type: 'button', disabled, 'aria-expanded': expanded } : {}"
  >
    <template v-if="person">
      <img v-if="avatar" class="room-row__face" :src="avatar" alt="" />
      <span v-else class="room-row__face room-row__initial" :style="{ '--h': hueFrom(title || '?') }" aria-hidden="true">{{ [...(title || "?")][0] }}</span>
    </template>
    <span v-else-if="$slots.icon" class="room-row__icon"><slot name="icon" /></span>
    <span class="room-row__text"><strong>{{ title }}</strong><small v-if="note">{{ note }}</small></span>
    <slot />
    <svg v-if="(action || to) && !danger && !$slots.default" class="room-row__chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" /></svg>
  </component>
</template>

<style scoped>
.room-row { display: flex; align-items: center; gap: var(--s-3); width: 100%; min-height: 56px; padding: var(--s-1) var(--s-2); border: 0; border-radius: var(--r-md); background: none; color: var(--text); font: inherit; text-align: start; text-decoration: none; }
.room-row--go { cursor: pointer; transition: background var(--dur) var(--ease); }
.room-row--go:hover:not(:disabled) { background: var(--surface-2); }
.room-row:disabled { opacity: 0.45; cursor: default; }
.room-row__face { width: 40px; height: 40px; flex: none; border-radius: 50%; object-fit: cover; }
.room-row__initial { display: grid; place-items: center; font-weight: 600; color: hsl(var(--h) 45% 30%); background: hsl(var(--h) 55% 86%); }
.room-row__icon { display: grid; place-items: center; width: 24px; flex: none; color: var(--text-2); }
.room-row__icon :slotted(svg) { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.room-row__text { flex: 1; min-width: 0; display: grid; gap: 1px; }
.room-row__text strong { font-weight: 500; font-size: 15px; overflow-wrap: anywhere; }
.room-row__text small { font-size: 13px; line-height: 1.45; color: var(--text-2); }
.room-row--danger, .room-row--danger .room-row__icon { color: var(--danger); }
.room-row__chevron { width: 16px; height: 16px; flex: none; fill: none; stroke: var(--text-3); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.room-row[aria-expanded="true"] .room-row__chevron { transform: rotate(90deg); }
</style>
