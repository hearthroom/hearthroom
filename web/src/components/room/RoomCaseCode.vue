<script setup lang="ts">
/** 檢舉的短編號：唸得出來，按一下複製。只拿來溝通與查找，處理案件一律用完整編號。 */
import { onBeforeUnmount, ref } from "vue";

const props = defineProps<{ code: string }>();
const state = ref<"" | "copied" | "failed">("");
let timer: ReturnType<typeof setTimeout> | undefined;
async function copy() {
  clearTimeout(timer);
  try {
    await navigator.clipboard.writeText(props.code);
    state.value = "copied";
    timer = setTimeout(() => { state.value = ""; }, 2000);
  } catch { state.value = "failed"; }
}
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <span class="case-code">
    <button type="button" :title="$t('roomReview.code.copy')" :aria-label="state === 'copied' ? $t('roomReview.code.copied') : $t('roomReview.code.label', { code })" data-testid="room-case-code" @click="copy">
      <span>{{ code }}</span>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path v-if="state === 'copied'" d="M5 12.5l4.5 4.5L19 7.5" />
        <template v-else><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h8" /></template>
      </svg>
    </button>
    <small role="status">{{ state === "failed" ? $t("roomReview.code.failed") : state === "copied" ? $t("roomReview.code.copied") : "" }}</small>
  </span>
</template>

<style scoped>
.case-code { display: flex; align-items: center; flex-wrap: wrap; gap: 0 var(--s-2); }
.case-code button { display: inline-flex; align-items: center; gap: 6px; min-height: var(--h-sm); padding: 0; border: 0; border-radius: var(--r-sm); background: none; color: var(--text-2); font: 500 13px var(--font-mono); cursor: pointer; }
.case-code button:hover { color: var(--text); }
/* 不能複製時要選得起來 */
.case-code button span { -webkit-user-select: text; user-select: text; }
.case-code small { font-size: 13px; color: var(--text-2); }
@media (max-width: 860px) { .case-code button { min-height: var(--h-lg); } }
</style>
