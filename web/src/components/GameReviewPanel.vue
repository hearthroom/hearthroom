<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { GameReviewRecord } from "@/lib/api";
import { useGameTags } from "@/lib/game-tags";
import { gameTagIndex, gameTagName } from "../../../shared/game-tags";

/**
 * 審核頁的「遊戲確認」區（2026-12-16 ui.md §5）：作者寫的試玩步驟與遊戲類型、理由欄、確認與不確認。
 * 審核員照常識判斷，這裡不放判準、不顯示引擎。卡片裁決與遊戲確認互不影響，不合併成一次送出；
 * 卡片還要裁決時主按鈕是卡片的「通過」，這裡用一般按鈕（primary＝頁面只剩遊戲確認）。
 * 已經裁決過的版本唯讀。
 */
const props = defineProps<{
  record: GameReviewRecord;
  primary: boolean;
  busy: boolean;
  /** 卡片狀態已變（新版本、他人或另一分頁已決定、領取逾時、不再符合公開），這筆裁決被拒：整塊停用，請審核員重新整理 */
  stale?: boolean;
  /** 送出失敗（不是世代號變了） */
  failed?: string;
  /** 剛送出成功的回饋（審核詳情沒有 toast，留在這一塊） */
  done?: string;
}>();
const emit = defineEmits<{ decide: [{ action: "confirm" | "deny"; reason: string }]; reload: [] }>();
const { locale } = useI18n();
const catalog = useGameTags();
const reason = ref("");
const reasonMissing = ref(false);
const root = ref<HTMLElement | null>(null);

const genres = computed(() => {
  const c = catalog.value;
  const byId = c ? gameTagIndex(c) : null;
  return (props.record.gameTags ?? []).map((id) => ({ id, name: byId?.has(id) ? gameTagName(byId.get(id)!, String(locale.value)) : `#${id}` }));
});
const open = computed(() => props.record.status === "pending");
const locked = computed(() => props.busy || !!props.stale);

function decide(action: "confirm" | "deny") {
  const text = reason.value.trim();
  if (action === "deny" && !text) {
    reasonMissing.value = true;
    void nextTick(() => root.value?.querySelector<HTMLElement>("#game-review-reason")?.focus());
    return;
  }
  reasonMissing.value = false;
  emit("decide", { action, reason: text });
}
</script>

<template>
  <section ref="root" class="panel game-review" aria-labelledby="game-review-h" data-game-review>
    <div class="game-review__head">
      <h2 id="game-review-h">{{ $t("games.review.title") }}</h2>
      <span v-if="record.status === 'confirmed'" class="game-review__chip game-review__chip--success" data-game-review-chip>{{ $t("games.submit.state.confirmed") }}</span>
      <span v-else-if="record.status === 'denied'" class="game-review__chip game-review__chip--warning" data-game-review-chip>{{ $t("games.submit.state.denied") }}</span>
    </div>

    <p v-if="done" class="subtle" role="status" data-game-review-done>{{ done }}</p>
    <div v-if="stale" class="notice notice--error game-review__stale" role="alert">
      <span>{{ $t("games.review.err.stale") }}</span>
      <button type="button" class="btn btn--sm" @click="emit('reload')">{{ $t("review.refresh") }}</button>
    </div>

    <div class="game-review__block">
      <h3>{{ $t("games.review.howto") }}</h3>
      <p class="game-review__howto" data-game-review-howto>{{ record.howToPlay }}</p>
    </div>
    <div v-if="genres.length" class="game-review__block">
      <h3 id="game-review-genres-h">{{ $t("games.review.genres") }}</h3>
      <ul class="game-review__genres" aria-labelledby="game-review-genres-h" data-game-review-genres>
        <li v-for="g in genres" :key="g.id" class="chip">{{ g.name }}</li>
      </ul>
    </div>

    <template v-if="open">
      <div class="field game-review__reason">
        <label for="game-review-reason">{{ $t("games.review.reason") }}</label>
        <textarea id="game-review-reason" v-model="reason" class="input" autocomplete="off" rows="3" maxlength="1200" :disabled="locked"
                  :aria-invalid="reasonMissing || undefined" :aria-describedby="reasonMissing ? 'game-review-reason-err' : undefined" />
        <p v-if="reasonMissing" id="game-review-reason-err" class="game-review__err">{{ $t("games.review.reason.err") }}</p>
      </div>
      <p v-if="failed && !stale" class="notice notice--error" role="alert">{{ failed }}</p>
      <div class="game-review__actions">
        <button type="button" class="btn" :disabled="locked" data-game-review-deny @click="decide('deny')">{{ $t("games.review.deny") }}</button>
        <button type="button" class="btn" :class="{ 'btn--primary': primary }" :disabled="locked" :aria-busy="busy || undefined" data-game-review-confirm @click="decide('confirm')">{{ $t("games.review.confirm") }}</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.game-review { display: grid; gap: var(--s-4); padding: var(--s-5); }
.game-review__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-3); }
.game-review__head h2 { margin: 0; font-size: 16px; font-weight: 600; }
.game-review__block { display: grid; gap: var(--s-2); }
.game-review__block h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--text-2); }
.game-review__howto { margin: 0; font-size: 14px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.game-review__genres { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.game-review__reason { display: grid; gap: var(--s-2); }
.game-review__reason label { font-size: 13px; font-weight: 600; }
.game-review__reason textarea { min-height: 0; }
.game-review__reason textarea[aria-invalid="true"] { border-color: var(--danger); }
.game-review__err { margin: 0; font-size: 12.5px; color: var(--danger); }
.game-review__actions { display: flex; justify-content: flex-end; gap: var(--s-2); }
.game-review__stale { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); margin: 0; }
.notice { margin: 0; }
.game-review__chip { display: inline-flex; align-items: center; height: 26px; padding: 0 10px; border-radius: var(--r-pill); font-size: 12px; font-weight: 600; white-space: nowrap; }
.game-review__chip--success { background: var(--success-soft); color: var(--success); }
.game-review__chip--warning { background: color-mix(in srgb, var(--warning-text) 14%, var(--surface)); color: var(--warning-text); }
:lang(ko) .game-review { word-break: keep-all; }
:lang(ja) .game-review { word-break: auto-phrase; }
@media (max-width: 760px) {
  .game-review { padding: var(--s-4); }
  .game-review__actions .btn { flex: 1; min-height: var(--h-lg); }
}
</style>
