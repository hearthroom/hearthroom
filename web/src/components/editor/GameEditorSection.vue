<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import GameTagPicker from "@/components/GameTagPicker.vue";
import { GAME_TAGS_AUTHOR_MAX, gameTagIndex, gameTagName } from "../../../../shared/game-tags";
import { useGameTags } from "@/lib/game-tags";
import { HOW_TO_PLAY_MAX_LINES, fitHowToPlay, howToPlayLines } from "@/lib/game-submit";

/**
 * 遊戲投稿的三個欄位（投稿區 GameSubmitSection 裡畫，2026-12-16 ui.md §3.3）：
 * - 試玩步驟：必填，最多 3 行、不得有空白行（上游就是這樣驗的）；只給審核員看。
 * - 遊戲類型：必選，最多 20 個，從 429 個標籤裡挑，作為玩家投票的起始票；
 * - 宣傳圖：選填。由卡片資料夾的設定檔或 CLI 設定，這裡只預覽與左右排序（不上傳、不刪除），順序在儲存後生效。
 * 狀態都由編輯頁持有；這裡只送出改過的整份值。
 */
const props = defineProps<{
  howTo: string;
  /** 送出時試玩步驟是空的：標紅並說明 */
  howToAlert: boolean;
  tags: number[];
  images: string[];
  adult: boolean;
  /** 送出時遊戲類型是空的：標紅並說明 */
  tagsAlert: boolean;
  /** 上游拒收的那張宣傳圖（用網址認，作者再排序也標在同一張）與原因；原因頂端錯誤列已經念過，這裡只標在圖下 */
  badImage: { src: string; message: string } | null;
}>();
const emit = defineEmits<{ "update:howTo": [string]; "update:tags": [number[]]; "update:images": [string[]] }>();
const { locale } = useI18n();
const catalog = useGameTags();
const picking = ref(false);
const opener = ref<HTMLButtonElement | null>(null);
const PROMO_MAX = 8;

const chips = computed(() => {
  const c = catalog.value;
  if (!c) return [];
  const byId = gameTagIndex(c);
  return props.tags.map((id) => ({ id, name: byId.has(id) ? gameTagName(byId.get(id)!, String(locale.value)) : `#${id}` }));
});

function toggle(id: number) {
  const has = props.tags.includes(id);
  if (!has && props.tags.length >= GAME_TAGS_AUTHOR_MAX) return;
  emit("update:tags", has ? props.tags.filter((t) => t !== id) : [...props.tags, id]);
}
function move(i: number, by: -1 | 1) {
  const j = i + by;
  if (j < 0 || j >= props.images.length) return;
  const next = [...props.images];
  [next[i], next[j]] = [next[j], next[i]];
  emit("update:images", next);
  // 移到頭尾後原本那顆鈕會停用：焦點跟著那張圖走，鍵盤使用者可以繼續按
  void nextTick(() => {
    const btn = document.querySelector<HTMLButtonElement>(`[data-promo-move="${j}:${by}"]`) ?? document.querySelector<HTMLButtonElement>(`[data-promo-move="${j}:${-by}"]`);
    btn?.focus();
  });
}
/** 已經三行就不再換行；貼上超過三行時，多出的行併進第三行，不丟字 */
function onHowToKey(event: KeyboardEvent) {
  if (event.key === "Enter" && !event.isComposing && howToPlayLines(props.howTo) >= HOW_TO_PLAY_MAX_LINES) event.preventDefault();
}
function onHowToInput(event: Event) {
  const el = event.target as HTMLTextAreaElement;
  const fitted = fitHowToPlay(el.value);
  if (fitted !== el.value) el.value = fitted;
  emit("update:howTo", fitted);
}
function closePicker() {
  picking.value = false;
  void nextTick(() => opener.value?.focus());
}
const LEFT = "M19 12H5m5-5-5 5 5 5";
const RIGHT = "M5 12h14m-5-5 5 5-5 5";
</script>

<template>
  <div class="game-edit">
    <div class="field" data-game-howto>
      <label class="game-edit__label" for="game-howto">
        {{ $t("games.submit.howto.label") }}<span class="game-edit__req">{{ $t("games.tags.required") }}</span>
        <span class="game-edit__n">{{ howToPlayLines(howTo) }} / {{ HOW_TO_PLAY_MAX_LINES }}</span>
      </label>
      <textarea id="game-howto" class="input game-edit__howto" autocomplete="off" rows="3" :value="howTo" :aria-invalid="howToAlert || undefined"
                :aria-describedby="howToAlert ? 'game-howto-err game-howto-hint' : 'game-howto-hint'" @keydown="onHowToKey" @input="onHowToInput" />
      <p v-if="howToAlert" id="game-howto-err" class="game-edit__err">{{ $t("games.submit.howto.err") }}</p>
      <p id="game-howto-hint" class="subtle hint">{{ $t("games.submit.howto.hint", { n: HOW_TO_PLAY_MAX_LINES }) }}</p>
    </div>

    <div class="field" :class="{ 'game-edit__field--bad': tagsAlert }" data-game-genres>
      <span class="game-edit__label" id="game-genre-label">
        {{ $t("games.tags.genre.label") }}<span class="game-edit__req">{{ $t("games.tags.required") }}</span>
        <span class="game-edit__n">{{ tags.length }} / {{ GAME_TAGS_AUTHOR_MAX }}</span>
      </span>
      <p class="subtle hint">{{ $t("games.genre.author.hint", { n: GAME_TAGS_AUTHOR_MAX }) }}</p>
      <p v-if="!tags.length" class="subtle hint">{{ $t("games.genre.empty") }}</p>
      <ul v-else class="game-edit__chips" aria-labelledby="game-genre-label">
        <li v-for="c in chips" :key="c.id">
          <button type="button" class="chip game-edit__chip" :aria-label="$t('games.genre.remove', { name: c.name })" @click="toggle(c.id)">
            {{ c.name }}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>
          </button>
        </li>
      </ul>
      <div>
        <button ref="opener" type="button" class="btn btn--sm" :aria-invalid="tagsAlert || undefined" :aria-describedby="tagsAlert ? 'game-genre-err' : undefined" @click="picking = true">
          {{ $t("games.genre.add") }}
        </button>
      </div>
      <p v-if="tagsAlert" id="game-genre-err" class="game-edit__err">{{ $t("games.tags.genre.err") }}</p>
      <p class="subtle hint">{{ $t("games.tags.submitnote") }}</p>
    </div>

    <section class="game-edit__promo" aria-labelledby="promo-h" data-game-promo>
      <div class="game-edit__head">
        <h3 id="promo-h">{{ $t("games.card.promo.title") }}</h3>
        <span v-if="images.length" class="game-edit__n">{{ $t("games.card.promo.count", { n: images.length, max: PROMO_MAX }) }}</span>
      </div>
      <p v-if="!images.length" class="subtle hint">{{ $t("games.submit.promo.optional") }}</p>
      <template v-else>
      <p class="subtle hint">{{ $t("games.card.promo.note") }}</p>
      <ul class="ptgrid">
        <li v-for="(src, i) in images" :key="src" class="pt" :class="{ 'pt--bad': badImage?.src === src }">
          <div class="pt__img">
            <img :src="src" alt="" loading="lazy" decoding="async" />
            <span class="pt__n">{{ i + 1 }}</span>
          </div>
          <div class="pt__bar">
            <button type="button" class="pt__btn" :data-promo-move="`${i}:-1`" :aria-label="$t('games.card.promo.moveL', { i: i + 1 })" :disabled="i === 0" @click="move(i, -1)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="LEFT" /></svg>
            </button>
            <button type="button" class="pt__btn" :data-promo-move="`${i}:1`" :aria-label="$t('games.card.promo.moveR', { i: i + 1 })" :disabled="i === images.length - 1" @click="move(i, 1)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="RIGHT" /></svg>
            </button>
          </div>
          <p v-if="badImage?.src === src" class="pt__err">{{ badImage.message }}</p>
        </li>
      </ul>
      <p class="subtle hint">{{ $t("games.card.promo.rules") }}</p>
      <p class="notice notice--info" role="note">{{ $t("games.card.promo.review") }}</p>
      </template>
    </section>

    <GameTagPicker v-if="picking" mode="author" :selected="tags" :adult="adult" :limit="GAME_TAGS_AUTHOR_MAX" @toggle="toggle" @close="closePicker" />
  </div>
</template>

<style scoped>
.game-edit { display: grid; gap: var(--s-5); }
.game-edit__label { display: flex; align-items: baseline; gap: 4px; font-weight: 600; font-size: 14px; }
.game-edit__req { font-weight: 400; font-size: 12px; color: var(--text-3); }
/* 沒選類型時「新增類型」那顆框紅：它就是要去按的地方 */
.game-edit__field--bad .btn { box-shadow: inset 0 0 0 1px var(--danger); }
.game-edit__n { margin-left: auto; font-weight: 400; font-size: 13px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.game-edit .hint { margin: 0; }
.game-edit .field { display: grid; gap: var(--s-2); }
.game-edit__chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
.game-edit__chip { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.game-edit__chip svg { width: 12px; height: 12px; color: var(--text-3); }
/* 三行高，不套 .input 的 textarea 預設最小高 140 */
.game-edit__howto { min-height: 0; height: auto; resize: vertical; line-height: 1.7; padding-block: 8px; }
.game-edit__howto[aria-invalid="true"] { border-color: var(--danger); }
.game-edit__err, .pt__err { margin: 0; font-size: 12.5px; color: var(--danger); }
.game-edit__promo { display: grid; gap: var(--s-2); }
.game-edit__head { display: flex; align-items: baseline; gap: 8px; }
.game-edit__head h3 { margin: 0; font-size: 14px; font-weight: 600; }
.notice { margin: 0; }
.ptgrid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: var(--s-3); }
.pt { display: grid; gap: 6px; align-content: start; min-width: 0; }
.pt__img { position: relative; aspect-ratio: 16 / 9; border-radius: var(--r-sm); overflow: hidden; background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--line); }
.pt__img img { display: block; width: 100%; height: 100%; object-fit: cover; }
.pt--bad .pt__img { box-shadow: inset 0 0 0 2px var(--danger); }
/* 疊在作者的圖上：固定半透明黑底才讀得到 */
.pt__n { position: absolute; left: 6px; top: 6px; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; display: grid; place-items: center; background: rgba(16, 16, 19, 0.7); color: #fff; font-size: 12px; font-variant-numeric: tabular-nums; }
.pt__bar { display: inline-flex; justify-self: center; gap: 2px; padding: 2px; border-radius: var(--r-md); background: var(--surface-2); }
.pt__btn { width: 44px; height: 44px; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--text-2); display: grid; place-items: center; cursor: pointer; }
.pt__btn:hover:not(:disabled) { background: var(--border); color: var(--text); }
.pt__btn svg { width: 18px; height: 18px; }
.pt__btn:disabled { opacity: 0.35; cursor: default; }
@media (min-width: 701px) { .pt__btn { width: 36px; height: var(--h-sm); } }
</style>
