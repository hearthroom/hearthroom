<script setup lang="ts">
import { useI18n } from "vue-i18n";
import ModerationThumb from "./ModerationThumb.vue";
defineProps<{ number?: number | null; name:string; url?:string|null; sensitive?:boolean; urgent?:boolean; draft?:boolean; status?:string }>();
const { t } = useI18n();
</script>
<template>
  <button type="button" class="work-item panel" :class="{ 'work-item--urgent': urgent }">
    <ModerationThumb :title="name" :url="url" :sensitive="sensitive" />
    <span class="tile-copy">
      <span class="tile-top"><strong :aria-label="t('moderation.grid.cardNumber',{number:number ?? '—'})">{{ number ? '#'+number : '—' }}</strong><slot name="meta" /></span>
      <span class="tile-title">{{ name || '—' }}</span>
      <span v-if="status" class="tile-status">{{ status }}</span>
    </span>
    <span class="tile-flags">
      <slot />
      <span v-if="draft" class="chip tile-draft">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 16 16 4l4 4L8 20l-5 1zM13 7l4 4"/></svg>
        {{ t('moderation.grid.chipDraft') }}
      </span>
    </span>
    <slot name="footer" />
  </button>
</template>
<style scoped>
.work-item { display:grid;grid-template-columns:auto minmax(0,1fr);align-content:start;gap:var(--s-1) var(--s-2);padding:var(--s-2);border:1px solid var(--line);border-radius:var(--r-md);text-align:start;cursor:pointer;color:var(--text);font:inherit;font-size:13px;overflow-wrap:anywhere;min-width:0; }
.work-item:hover,.work-item:focus-visible { border-color:var(--accent);background:var(--surface-2); }
.work-item--urgent { border-inline-start:3px solid var(--danger); }
.tile-top,.tile-flags { display:flex;gap:var(--s-1);align-items:center;flex-wrap:wrap; }
.tile-top { justify-content:space-between;color:var(--text-2);font-size:12px; }
.tile-top strong { font:600 13px/1.4 ui-monospace,monospace;font-variant-numeric:tabular-nums;color:var(--text); }
.tile-title { display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.35;font-weight:500; }
.tile-flags { grid-column:1/-1; }
.tile-flags:empty { display:none; }
.tile-status { position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden; }
.work-item :deep(.chip) { height:auto;min-height:22px;line-height:1.35;white-space:normal;max-width:100%;padding:0 var(--s-2); }
.tile-draft { color:var(--accent-text);background:var(--accent-soft);gap:var(--s-1); }
.work-item:lang(ko) { word-break:keep-all; }
.work-item:lang(ja) { word-break:auto-phrase; }
</style>
