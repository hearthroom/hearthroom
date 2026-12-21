<script setup lang="ts">
/**
 * 送審時問這張卡要不要參加賽事（lib/card-events.ts 的 askEvent）。
 * 不替作者預選：選錯任何一邊，結果都是卡片用他沒想到的方式公開或不公開。
 * 取消、Esc、點背景、離開頁面都一樣：停止送審，什麼都還沒送出去。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { eventChoice } from "@/lib/card-events";
import { confirmState } from "@/lib/confirm";
import { wrapTab } from "@/lib/focus-trap";

const route = useRoute();
const box = ref<HTMLElement | null>(null);
/** 還在讀就不畫，免得沒有賽事可報時閃一下 */
const ask = computed(() => eventChoice.current && (eventChoice.current.failed || eventChoice.current.options.length) ? eventChoice.current : null);
/** null 是還沒選；空字串是不參加 */
const picked = ref<string | null>(null);
const hint = ref("");
let opener: HTMLElement | null = null;
watch([ask, () => ask.value?.failed], async ([now], [before]) => {
  if (!now) { opener?.focus(); opener = null; return; }
  if (!before) { opener = document.activeElement as HTMLElement | null; picked.value = null; hint.value = ""; }
  await nextTick();
  focusIn();
});
const focusIn = () => box.value?.querySelector<HTMLElement>("input:not(:disabled), button")?.focus();
const cancel = () => eventChoice.current?.resolve(null);
watch(() => route.path, cancel);
// 掛在 document：點了彈層裡的字，焦點就不在彈層裡了。上面有確認框時由它處理
function onKey(e: KeyboardEvent) {
  if (!ask.value || confirmState.current || e.defaultPrevented) return;
  if (e.key === "Escape") { e.preventDefault(); cancel(); }
  else if (e.key === "Tab" && !box.value?.contains(document.activeElement)) { e.preventDefault(); focusIn(); }
  else wrapTab(e, box.value);
}
onMounted(() => document.addEventListener("keydown", onKey));
onBeforeUnmount(() => { document.removeEventListener("keydown", onKey); cancel(); });
function next() {
  if (picked.value === null) return;
  const option = ask.value?.options.find((o) => o.event.id === picked.value);
  ask.value?.resolve(option ? { eventId: option.event.id, event: option.event, ...(option.linked ? { linked: true } : {}) } : { eventId: null });
}
</script>

<template>
  <Teleport to="body">
    <div v-if="ask" class="modal-backdrop" @click.self="cancel">
      <section ref="box" class="modal panel event-choice" role="dialog" aria-modal="true" aria-labelledby="event-choice-title" data-event-choice>
        <h2 id="event-choice-title" class="modal__title">{{ $t("events.ask.title") }}</h2>
        <template v-if="ask.failed">
          <p class="notice notice--error" role="alert">{{ $t("events.ask.failed") }}</p>
          <div class="modal__actions event-choice__actions">
            <button type="button" class="btn" data-cancel @click="cancel">{{ $t("dialog.cancel") }}</button>
            <button type="button" class="btn" data-skip @click="ask.resolve({ eventId: null })">{{ $t("events.ask.skip") }}</button>
            <button type="button" class="btn btn--primary" data-retry :aria-disabled="ask.busy || undefined" :aria-busy="ask.busy || undefined" @click="ask.load()">{{ $t("home.retry") }}</button>
          </div>
        </template>
        <template v-else>
          <div class="visibility-options" role="radiogroup" aria-labelledby="event-choice-title">
            <label v-for="o in ask.options" :key="o.event.id" class="visibility-option" :title="o.blocked || undefined" :tabindex="o.blocked ? 0 : undefined"
              @mouseenter="hint = o.blocked" @focus="hint = o.blocked" @mouseleave="hint = ''" @blur="hint = ''" @click="hint = o.blocked" :class="{ 'visibility-option--selected': picked === o.event.id, 'visibility-option--disabled': o.blocked }">
              <span class="visibility-option__body">
                <span class="visibility-option__title">{{ $t("events.ask.enter", { title: o.event.title }) }}</span>
                <span :id="`event-choice-${o.event.id}`" class="visibility-option__description">{{ o.blocked || $t(o.event.rehearsal ? "events.ask.trial" : "events.ask.hold") }}</span>
              </span>
              <input v-model="picked" type="radio" name="event-choice" :value="o.event.id" :disabled="!!o.blocked" :aria-describedby="`event-choice-${o.event.id}`" />
            </label>
            <label class="visibility-option" :class="{ 'visibility-option--selected': picked === '' }">
              <span class="visibility-option__body">
                <span class="visibility-option__title">{{ $t("events.ask.none") }}</span>
                <span id="event-choice-none" class="visibility-option__description">{{ $t("events.ask.none.hint") }}</span>
              </span>
              <input v-model="picked" type="radio" name="event-choice" value="" aria-describedby="event-choice-none" />
            </label>
          </div>
          <p v-if="hint" role="status" class="subtle">{{ hint }}</p>
          <p v-if="ask.options.some((o) => o.linked && o.event.id === picked)" class="notice" data-link-note>{{ $t("events.enter.linkNote") }}</p>
          <div class="modal__actions">
            <button type="button" class="btn" data-cancel @click="cancel">{{ $t("dialog.cancel") }}</button>
            <button type="button" class="btn btn--primary" data-next :disabled="picked === null" @click="next">{{ $t("rating.next") }}</button>
          </div>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.modal__title, .event-choice p { margin: 0; overflow-wrap: anywhere; }
.visibility-option--disabled { filter: grayscale(1); opacity: .65; cursor: not-allowed; }
.visibility-option__title { overflow-wrap: anywhere; }
.event-choice__actions { flex-wrap: wrap; }
.event-choice:lang(ko) { word-break: keep-all; }
.event-choice:lang(ja) { word-break: auto-phrase; }
</style>
