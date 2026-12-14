<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { wrapTab } from "@/lib/focus-trap";
import { guideDocUrl } from "@/lib/games";

/**
 * 「關於源」（ui.md §3.5）：三個分頁——加入源、提交組件、建立源。只是說明，沒有任何寫入。
 * 兩個外連指到說明站的源說明（提交組件、建立源兩段）。
 */
const { locale } = useI18n();
/** 源說明（提交組件 #submit、建立源 #create）：說明站部署讀回前不顯示 */
const submitUrl = computed(() => guideDocUrl("sources", String(locale.value), "submit"));
const createUrl = computed(() => guideDocUrl("sources", String(locale.value), "create"));
const ADD_CMD = "hearthroom component source add github:<owner>/<repo>";
const LIST_CMD = "hearthroom component source ls";

const emit = defineEmits<{ close: [] }>();
const tab = ref<"view" | "submit" | "own">("view");
const tabs = ["view", "submit", "own"] as const;
const box = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;
onMounted(() => {
  if (document.activeElement instanceof HTMLElement) opener = document.activeElement;
  box.value?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
});
onBeforeUnmount(() => opener?.focus());

function arrow(e: KeyboardEvent) {
  const i = tabs.indexOf(tab.value);
  const next = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length : -1;
  if (next < 0) return;
  e.preventDefault();
  tab.value = tabs[next]!;
  void Promise.resolve().then(() => box.value?.querySelector<HTMLElement>(`#srcguide-tab-${tab.value}`)?.focus());
}
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @click.self="emit('close')">
      <section ref="box" class="modal guide panel" role="dialog" aria-modal="true" aria-labelledby="srcguide-title"
        @keydown.esc.prevent.stop="emit('close')" @keydown.tab="wrapTab($event, box)">
        <h2 id="srcguide-title" class="modal__title">{{ $t("games.src.guide.title") }}</h2>
        <div class="seg" role="tablist" @keydown="arrow">
          <button v-for="x in tabs" :id="`srcguide-tab-${x}`" :key="x" type="button" class="seg__item" :class="{ 'seg__item--on': tab === x }"
            role="tab" :aria-selected="tab === x" :tabindex="tab === x ? 0 : -1" aria-controls="srcguide-panel" @click="tab = x">
            {{ $t(`games.src.guide.tab.${x}`) }}
          </button>
        </div>
        <div id="srcguide-panel" class="guide__panel" role="tabpanel" :aria-labelledby="`srcguide-tab-${tab}`">
          <template v-if="tab === 'view'">
            <p class="guide__intro">{{ $t("games.src.guide.what.body") }}</p>
            <div class="gsec">
              <h3>{{ $t("games.src.guide.see.title") }}</h3>
              <p>{{ $t("games.src.guide.see.body") }}</p>
              <code class="gcmd">{{ LIST_CMD }}</code>
            </div>
            <div class="gsec">
              <h3>{{ $t("games.src.guide.add.title") }}</h3>
              <p>{{ $t("games.src.guide.add.body") }}</p>
              <code class="gcmd">{{ ADD_CMD }}</code>
            </div>
          </template>
          <template v-else-if="tab === 'submit'">
            <section v-for="k in ['official', 'community']" :key="k" class="gcard">
              <h3>{{ $t(`games.src.guide.submit.${k}.title`) }}</h3>
              <p class="gcard__bar">{{ $t(`games.src.guide.submit.${k}.bar`) }}</p>
              <ol class="gsteps">
                <li v-for="n in 3" :key="n">{{ $t(`games.src.guide.submit.${k}.s${n}`) }}</li>
              </ol>
            </section>
            <a v-if="submitUrl" class="link guide__ext" :href="submitUrl" target="_blank" rel="noopener">{{ $t("games.src.guide.submit.cta") }}</a>
          </template>
          <template v-else>
            <div class="gsec">
              <h3>{{ $t("games.src.guide.own.title") }}</h3>
              <ol class="gsteps">
                <li v-for="n in 4" :key="n">{{ $t(`games.src.guide.own.s${n}`) }}</li>
              </ol>
            </div>
            <a v-if="createUrl" class="link guide__ext" :href="createUrl" target="_blank" rel="noopener">{{ $t("games.src.guide.own.cta") }}</a>
          </template>
        </div>
        <div class="modal__actions">
          <button type="button" class="btn" @click="emit('close')">{{ $t("dialog.close") }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.guide { width: min(560px, 100%); }
.modal__title { margin: 0; }
.seg { justify-self: start; max-width: 100%; overflow-x: auto; scrollbar-width: none; }
.guide__panel { display: grid; gap: var(--s-3); }
.guide__intro { margin: 0; font-size: 14px; line-height: 1.6; color: var(--text-2); }
.gsec { display: grid; gap: var(--s-1); }
.gsec h3, .gcard h3 { margin: 0; font-size: 14px; font-weight: 600; }
.gsec p { margin: 0; font-size: 13px; line-height: 1.65; color: var(--text-2); }
.gcmd {
  display: block; padding: var(--s-2) 10px; border-radius: var(--r-sm); background: var(--surface-2);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere;
}
.gcard { display: grid; gap: var(--s-2); padding: var(--s-3) var(--s-4); border-radius: var(--r-md); box-shadow: inset 0 0 0 1px var(--line); }
.gcard__bar { margin: 0; font-size: 13px; color: var(--text-3); }
.gsteps { margin: 0; padding-inline-start: 1.3em; display: grid; gap: 2px; font-size: 13px; line-height: 1.6; color: var(--text-2); }
.guide__ext { justify-self: start; font-size: 13px; }
:lang(ko) .guide__panel { word-break: keep-all; }
:lang(ja) .guide__panel { word-break: auto-phrase; }
</style>
