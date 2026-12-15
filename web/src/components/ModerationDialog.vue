<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { wrapTab } from "@/lib/focus-trap";
import ModerationThumb from "./ModerationThumb.vue";
const props=defineProps<{ title:string; number?:number|null; version?:string; url?:string|null; sensitive?:boolean; busy:boolean; reading?:boolean }>();
const emit=defineEmits<{ close:[] }>();
const {t}=useI18n();
const box=ref<HTMLElement>(), closeButton=ref<HTMLButtonElement>();
function close() { if (!props.busy) emit("close"); }
function keyboard(event:KeyboardEvent) {
  if (event.defaultPrevented) return;
  if (event.key==="Escape") { event.preventDefault();close(); }
  wrapTab(event,box.value ?? null,":is(button,input,textarea,select,summary,a[href],[tabindex='0']):not(:disabled):not(details:not([open]) > :not(summary),details:not([open]) > :not(summary) *)");
}
onMounted(()=>{ document.body.classList.add("moderation-open"); closeButton.value?.focus(); });
// A completed decision can remove the focused button. Keep keyboard navigation in this dialog.
watch(()=>props.busy, pending=>{
  if (props.reading && !pending && document.activeElement===document.body) closeButton.value?.focus();
},{flush:"post"});
onBeforeUnmount(()=>document.body.classList.remove("moderation-open"));
</script>
<template>
  <Teleport to="body">
    <div class="modal-backdrop desk-mask" @click.self="close">
      <section ref="box" role="dialog" aria-modal="true" aria-labelledby="desk-title" class="modal panel work-detail" :class="{reading}" @keydown="keyboard">
        <header>
          <ModerationThumb :title="title" :url="url" :sensitive="sensitive" />
          <div class="heading">
            <h2 id="desk-title">{{ title || '—' }}</h2>
            <span class="subtle">{{ version?t('moderation.modal.subtitle',{number:number??'—',version}):t('moderation.grid.cardNumber',{number:number??'—'}) }}</span>
            <slot name="status" />
          </div>
          <button ref="closeButton" type="button" class="btn btn--ghost btn--icon" :aria-label="t('moderation.modal.close')" :disabled="busy" @click="close">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m5 5 14 14M19 5 5 19"/></svg>
          </button>
        </header>
        <slot name="notice" />
        <div class="desk-body"><slot /></div>
      </section>
    </div>
  </Teleport>
</template>
<style scoped>
:global(body.moderation-open) { overflow:hidden; }
.desk-mask { grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr); }
.work-detail { width:min(900px,100%);min-width:0;max-height:100%;overflow:hidden;grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr);overflow-wrap:anywhere; }
.work-detail:lang(ko) { word-break:keep-all; }
.work-detail:lang(ja) { word-break:auto-phrase; }
header { display:flex;align-items:center;gap:var(--s-3); }
header .btn { flex:none;width:var(--h-lg);height:var(--h-lg); }
.heading { flex:1;min-width:0; }
h2 { margin:0;font-size:18px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden; }
.heading .subtle { margin-inline-end:var(--s-2); }
.desk-body { grid-row:3;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);min-height:0;gap:var(--s-4); }
.desk-body :deep(.desk-column) { min-width:0;display:grid;align-content:start;gap:var(--s-3);overflow:auto;padding:var(--s-1);overscroll-behavior:contain;grid-template-columns:minmax(0,1fr); }
.desk-body :deep(.desk-column:only-child) { grid-column:1/-1; }
.desk-body :deep(.desk-column > p) { margin:0; }
@media(max-width:760px) {
  .desk-mask { place-items:end center;padding:0; }
  .work-detail { height:calc(100vh - 28px);height:calc(100dvh - 28px);border-radius:24px 24px 0 0;padding:var(--s-4) var(--s-3) calc(var(--s-3) + env(safe-area-inset-bottom)); }
  .desk-body { display:block;overflow:auto;overscroll-behavior:contain; }
  .desk-body :deep(.desk-column) { overflow:visible; }
  .desk-body :deep(.btn),.desk-body :deep(select) { min-height:var(--h-lg);height:auto;white-space:normal; }
}
.reading { width:min(var(--page),100%); }
.reading .desk-body { grid-template-columns:minmax(0,1fr) 360px; }
@media(max-width:760px) {
  .reading .desk-body { display:grid; grid-template-columns:minmax(0,1fr); grid-auto-rows:max-content; }
}
</style>
