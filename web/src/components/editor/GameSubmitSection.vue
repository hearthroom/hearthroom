<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import GameEditorSection from "@/components/editor/GameEditorSection.vue";
import type { OwnGameReview } from "@/lib/api";
import { gameSubmitState, normalizeHowToPlay } from "@/lib/game-submit";

/**
 * 編輯頁發布分區的「投稿為遊戲」（2026-12-16 ui.md §3）。任何卡都能投稿；是不是遊戲由審核員判斷，
 * 這裡不寫定義、不提引擎與組件。
 *
 * - 沒有宣告：一句說明加一顆按鈕，按了在原位展開三欄。填的內容只有按「投稿」才會存，
 *   頁面頂端的儲存不帶走它（避免「只想存卡，結果投稿了」）。
 * - 有宣告：三欄跟著頁面頂端的儲存走；狀態來自站台（最新送審版本），可以撤回。
 * 存檔、撤回的確認框都由編輯頁做；這裡只畫狀態、驗投稿的兩個必填欄，送出事件。
 */
const props = defineProps<{
  isNew: boolean;
  declared: boolean;
  /** 卡片目前公開中：投稿會隨下一個送出的版本進入確認 */
  published: boolean;
  review: OwnGameReview | null;
  reviewState: "loading" | "ready" | "error";
  busy: boolean;
  /** 按「投稿」後存檔沒成功（卡片其他欄位的錯誤由編輯頁頂端說，不在這裡） */
  saveFailed: boolean;
  howTo: string;
  tags: number[];
  images: string[];
  adult: boolean;
  /** 頁面頂端儲存時被擋（已有宣告的卡把步驟或類型清空） */
  howToAlert: boolean;
  tagsAlert: boolean;
  badImage: { src: string; message: string } | null;
}>();
const emit = defineEmits<{
  "update:howTo": [string]; "update:tags": [number[]]; "update:images": [string[]];
  submit: [{ howToPlay: string; tags: number[] }]; cancel: []; withdraw: []; reload: [];
}>();

const formOpen = ref(false);
const tried = ref(false);
const root = ref<HTMLElement | null>(null);
const state = computed(() => gameSubmitState(props.declared, props.review));
const editing = computed(() => props.declared || formOpen.value);
const howToMissing = computed(() => (tried.value && !props.declared && !normalizeHowToPlay(props.howTo)) || props.howToAlert);
const tagsMissing = computed(() => (tried.value && !props.declared && !props.tags.length) || props.tagsAlert);
// 投稿成功、換成有宣告的樣子之後，表單狀態歸零；撤回後要能再投一次
watch(() => props.declared, () => { formOpen.value = false; tried.value = false; });

function open() {
  formOpen.value = true;
  void nextTick(() => root.value?.querySelector<HTMLElement>("#game-howto")?.focus());
}
function cancel() {
  formOpen.value = false;
  tried.value = false;
  emit("cancel");
}
function send() {
  tried.value = true;
  const howToPlay = normalizeHowToPlay(props.howTo);
  if (!howToPlay || !props.tags.length) {
    void nextTick(() => root.value?.querySelector<HTMLElement>(!howToPlay ? "#game-howto" : "[data-game-genres] button.btn")?.focus());
    return;
  }
  emit("submit", { howToPlay, tags: [...props.tags] });
}

const chip = computed(() => {
  switch (state.value) {
    case "queued": return { key: "games.submit.state.queued", tone: "neutral" };
    case "pending": return { key: "games.submit.state.pending", tone: "neutral" };
    case "confirmed": return { key: "games.submit.state.confirmed", tone: "success" };
    case "denied": return { key: "games.submit.state.denied", tone: "warning" };
    default: return null;
  }
});
const description = computed(() => {
  switch (state.value) {
    case "queued": return props.published ? "games.submit.publishedHint" : "games.submit.state.queued.desc";
    case "pending": return "games.submit.state.pending.desc";
    case "confirmed": return "games.submit.state.confirmed.desc";
    case "denied": return "games.submit.state.denied.desc";
    default: return "games.submit.lede";
  }
});
</script>

<template>
  <section ref="root" class="panel game-submit" aria-labelledby="game-submit-h" data-game-submit>
    <div class="game-submit__head">
      <h2 id="game-submit-h">{{ $t("games.submit.title") }}</h2>
      <span v-if="declared && reviewState === 'ready' && chip" class="game-submit__chip" :class="`game-submit__chip--${chip.tone}`" data-game-submit-chip>{{ $t(chip.key) }}</span>
    </div>

    <template v-if="!isNew && reviewState === 'error'">
      <div class="notice notice--error game-submit__load" role="alert">
        <span>{{ $t("games.submit.err.load") }}</span>
        <button type="button" class="btn btn--sm" data-game-submit-reload @click="emit('reload')">{{ $t("games.submit.reload") }}</button>
      </div>
    </template>
    <template v-else-if="declared && reviewState === 'loading'">
      <p class="subtle">{{ $t(description) }}</p>
      <div class="ghost game-submit__ghost" aria-hidden="true" />
    </template>
    <template v-else>
      <p class="muted game-submit__desc">{{ $t(description) }}</p>
      <div v-if="declared && state === 'denied'" class="game-submit__reason" data-game-denied-reason>
        <h3>{{ $t("games.submit.state.denied.reason") }}</h3>
        <p>{{ review?.reason }}</p>
      </div>
      <p v-if="declared && state === 'denied'" class="subtle">{{ $t("games.submit.state.denied.next") }}</p>

      <div v-if="!editing" class="game-submit__start">
        <button type="button" class="btn" :disabled="isNew || busy" data-game-submit-open @click="open">{{ $t("games.submit.cta") }}</button>
        <p v-if="isNew" class="subtle">{{ $t("games.submit.saveFirst") }}</p>
      </div>

      <template v-else>
        <GameEditorSection :how-to="howTo" :how-to-alert="howToMissing" :tags="tags" :images="images" :adult="adult"
                           :tags-alert="tagsMissing" :bad-image="badImage"
                           @update:how-to="emit('update:howTo', $event)" @update:tags="emit('update:tags', $event)" @update:images="emit('update:images', $event)" />
        <p v-if="!declared && saveFailed" class="notice notice--error" role="alert">{{ $t("games.submit.err.save") }}</p>
        <div v-if="!declared" class="game-submit__actions">
          <button type="button" class="btn btn--ghost" :disabled="busy" @click="cancel">{{ $t("dialog.cancel") }}</button>
          <button type="button" class="btn game-submit__send" :disabled="busy" :aria-busy="busy || undefined" data-game-submit-send @click="send">{{ $t("games.submit.action.submit") }}</button>
        </div>
        <div v-else class="game-submit__actions game-submit__actions--start">
          <button type="button" class="btn btn--ghost" :disabled="busy" data-game-withdraw @click="emit('withdraw')">{{ $t("games.submit.action.withdraw") }}</button>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.game-submit { display: grid; gap: var(--s-3); padding: var(--s-5); }
.game-submit__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-3); }
.game-submit__head h2 { margin: 0; font-size: 16px; font-weight: 600; }
.game-submit__desc, .game-submit p { margin: 0; }
/* 狀態 chip：文字就是狀態，不只靠顏色。未確認用警示色不用錯誤紅（只是遊戲標記沒過，不影響卡片本身） */
.game-submit__chip { display: inline-flex; align-items: center; height: 26px; padding: 0 10px; border-radius: var(--r-pill); font-size: 12px; font-weight: 600; white-space: nowrap; }
.game-submit__chip--neutral { box-shadow: inset 0 0 0 1px var(--border-strong); color: var(--text-2); }
.game-submit__chip--success { background: var(--success-soft); color: var(--success); }
.game-submit__chip--warning { background: color-mix(in srgb, var(--warning-text) 14%, var(--surface)); color: var(--warning-text); }
.game-submit__reason { display: grid; gap: 4px; padding: var(--s-3); border-radius: var(--r-md); background: var(--surface-2); }
.game-submit__reason h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--text-2); }
.game-submit__reason p { font-size: 14px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.game-submit__start { display: grid; justify-items: start; gap: var(--s-2); }
.game-submit__actions { display: flex; justify-content: flex-end; gap: var(--s-2); }
.game-submit__actions--start { justify-content: flex-start; }
.game-submit__load { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); }
.game-submit__ghost { height: 72px; border-radius: var(--r-md); }
:lang(ko) .game-submit { word-break: keep-all; }
:lang(ja) .game-submit { word-break: auto-phrase; }
@media (max-width: 760px) {
  .game-submit { padding: var(--s-4); }
  .game-submit__actions:not(.game-submit__actions--start) .btn { flex: 1; min-height: var(--h-lg); }
  .game-submit__actions--start .btn { min-height: var(--h-lg); }
}
</style>
