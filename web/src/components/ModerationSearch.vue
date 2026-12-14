<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { TAG_CATALOG, tagLabel } from "../../../shared/tag-catalog";
import { wrapTab } from "@/lib/focus-trap";
const props = defineProps<{ tab:string; q:string; tags?:string[]; range?:string; loading:boolean }>();
const emit = defineEmits<{ apply:[q:string,tags:string[]] }>();
const { t,locale }=useI18n();
const text=ref(props.q), picker=ref(false), pending=ref<string[]>([]);
const panel=ref<HTMLElement>(), toggle=ref<HTMLButtonElement>(), input=ref<HTMLInputElement>();
const label=computed(()=>t(props.tab==="reports"?"cardReports.searchPlaceholder":props.tab==="cases"?"moderation.grid.searchCases":"moderation.grid.searchCards"));
const selected=computed(()=>TAG_CATALOG.filter(tag=>props.tags?.includes(tag.key)));
watch(()=>[props.q,props.tab],()=>{ text.value=props.q;picker.value=false; });
function open() {
  pending.value=[...(props.tags ?? [])];
  picker.value=true;
  void nextTick(()=>panel.value?.focus());
}
function dismiss() { picker.value=false;toggle.value?.focus(); }
function apply() { dismiss(); emit("apply",text.value.trim(),pending.value); }
function submit() {
  const value=text.value.trim();
  const number=value.match(/^(?:https?:\/\/[^/]+)?\/(?:[a-zA-Z-]+\/)?cards?\/(\d+)(?:[/?#].*)?$/)?.[1];
  emit("apply",number ?? value.replace(/^#(?=\d+$)/,""),props.tags ?? []);
}
defineExpose({focus:()=>input.value?.focus()});
</script>
<template>
  <form class="desk-search" @submit.prevent="submit">
    <input ref="input" v-model="text" class="input" type="search" maxlength="100" :placeholder="label" :aria-label="label"/>
    <div v-if="tags" class="picker">
      <button ref="toggle" type="button" class="btn" :aria-expanded="picker" @click="open">{{ tags.length?t('moderation.grid.tagsCount',{n:tags.length}):t('moderation.grid.tags') }}</button>
      <div v-if="picker" class="picker-mask" @click.self="dismiss">
        <section ref="panel" class="panel picker-panel" role="dialog" aria-modal="true" aria-labelledby="desk-filter" tabindex="-1"
          @keydown.esc.stop.prevent="dismiss" @keydown.tab="wrapTab($event,panel ?? null,'button:not(:disabled), input')">
          <strong id="desk-filter">{{ t('moderation.grid.tagsTitle') }}</strong>
          <p>{{ t(tab==='cards'?'moderation.grid.tagsHintCards':'moderation.grid.tagsHintCases') }}</p>
          <div class="picker-options">
            <label v-for="entry in TAG_CATALOG" :key="entry.key" class="chip">
              <input v-model="pending" type="checkbox" :value="entry.key"/>{{ tagLabel(entry,locale) }}
            </label>
          </div>
          <div class="desk-row">
            <button type="button" class="btn" @click="pending=[]">{{ t('moderation.grid.clearSelection') }}</button>
            <button type="button" class="btn btn--primary" @click="apply">{{ t('moderation.grid.apply') }}</button>
          </div>
        </section>
      </div>
    </div>
    <button class="btn btn--primary" :disabled="loading">{{ t('moderation.find') }}</button>
  </form>
  <div v-if="q || selected.length" class="desk-row conditions">
    <button v-if="q" class="btn btn--sm" :aria-label="t('moderation.grid.removeFilter',{label:q})" @click="text='';emit('apply','',tags??[])">{{ t('moderation.grid.chipSearch',{query:q}) }} ×</button>
    <button v-for="tag in selected" :key="tag.key" class="btn btn--sm" :aria-label="t('moderation.grid.removeFilter',{label:tagLabel(tag,locale)})"
      @click="emit('apply',q,tags!.filter(key=>key!==tag.key))">{{ tagLabel(tag,locale) }} ×</button>
    <button class="btn btn--ghost btn--sm" @click="text='';emit('apply','',[])">{{ t('cardReports.clearFilters') }}</button>
    <span class="subtle">{{ range }}</span>
  </div>
</template>
<style scoped>
.desk-search,.desk-row,.picker-options { display:flex;gap:var(--s-2);align-items:center;flex-wrap:wrap; }
.desk-search { flex-wrap:nowrap; }
.desk-search .input { min-width:0;flex:1; }
.conditions { margin-top:var(--s-2); }
.conditions span { margin-inline-start:auto; }
.conditions .btn,.picker-options .chip { white-space:normal;height:auto;min-height:var(--h-sm);overflow-wrap:anywhere;max-width:100%; }
.picker { position:relative; }
.picker-mask { position:absolute;z-index:40;inset-inline-end:0;top:calc(100% + var(--s-2)); }
.picker-mask::before { content:"";position:fixed;inset:0; }
/* 長標籤清單只在選項區捲動，保留底部兩個操作的高度。 */
.picker-panel { position:relative;display:flex;flex-direction:column;gap:var(--s-3);padding:var(--s-4);width:min(560px,70vw);max-height:60dvh;box-shadow:var(--shadow-md); }
.picker-panel p { margin:0;font-size:14px; }
.picker-options { min-height:0;overflow:auto;overscroll-behavior:contain;padding:var(--s-1); }
.picker-options label { cursor:pointer;gap:var(--s-1); }
.picker-options label:has(:checked) { background:var(--accent-soft);color:var(--accent-text); }
.picker-panel .desk-row { justify-content:end; }
@media(max-width:760px) {
  .desk-search .btn,.desk-search .input { min-height:var(--h-lg);padding-inline:var(--s-2); }
  .picker-mask { position:fixed;inset:0;background:var(--modal-scrim);display:grid;align-items:end;z-index:105; }
  .picker-mask::before { display:none; }
  .picker-panel { width:100%;max-height:85dvh;border-radius:24px 24px 0 0;padding-bottom:calc(var(--s-4) + env(safe-area-inset-bottom)); }
}
</style>
