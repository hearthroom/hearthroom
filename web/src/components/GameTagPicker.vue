<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { wrapTab } from "@/lib/focus-trap";
import { useGameTags } from "@/lib/game-tags";
import { ADULT_TAG_KEYS, TAG_CATALOG, tagLabel } from "../../../shared/tag-catalog";
import { gameTagName, popularGameTags, searchGameTags, visibleGameTags, type GameTag, type GameTagLocale } from "../../../shared/game-tags";

/**
 * 遊戲類型選擇彈層，三種用法共用一個樣子（ui.md §4.3）：
 * - filter：遊戲榜的「更多」。上面是遊戲類型，下面是站上現有的標籤組（在遊戲專區裡顯示成「題材標籤」，owner 12/14）。
 * - vote：卡片頁為類型投票。每顆後面標票數，熱門依票數排；沒登入、沒玩過的整組不能按，原因寫在標題下。
 * - author：編輯頁作者選類型，上限 20。
 * 沒有搜尋字時列出熱門 40 個（已選但不在熱門裡的排最前面）；有搜尋字時在全部 429 個裡比對五種語言。
 * 成人類型只有開了成人內容的人看得到。勾選即時生效，「完成」只是關掉。
 */
const props = withDefaults(defineProps<{
  mode: "filter" | "vote" | "author";
  selected: number[];
  adult: boolean;
  limit?: number;
  /** vote：每個類型目前的票數 */
  votes?: Record<number, number>;
  /** vote：不能投的原因 */
  blocked?: "login" | "played" | null;
  /** filter：已選的題材標籤鍵 */
  themes?: string[];
  busy?: number | null;
}>(), { limit: Infinity, votes: () => ({}), blocked: null, themes: () => [], busy: null });
const emit = defineEmits<{ toggle: [id: number]; theme: [key: string]; close: [] }>();

const { locale } = useI18n();
const lang = computed(() => locale.value as GameTagLocale);
const catalog = useGameTags();
const query = ref("");
const box = ref<HTMLElement | null>(null);
const search = ref<HTMLInputElement | null>(null);
let opener: HTMLElement | null = null;

const voteOf = (id: number) => props.votes[id] ?? 0;
const tags = computed<GameTag[]>(() => {
  const c = catalog.value;
  if (!c) return [];
  const q = query.value.trim();
  if (q) return searchGameTags(c, q, props.adult);
  const popular = popularGameTags(c, props.adult);
  const visible = new Map(visibleGameTags(c, props.adult).map((t) => [t.id, t]));
  const extra = props.selected.filter((id) => !popular.some((t) => t.id === id)).map((id) => visible.get(id)).filter((t): t is GameTag => !!t);
  const base = props.mode === "vote" ? [...popular].sort((a, b) => voteOf(b.id) - voteOf(a.id)) : popular;
  return [...extra, ...base];
});
const themeEntries = computed(() => {
  if (props.mode !== "filter") return [];
  const q = query.value.trim().toLowerCase();
  return TAG_CATALOG.filter((x) => (props.adult || !ADULT_TAG_KEYS.has(x.key)) && (!q || tagLabel(x, locale.value).toLowerCase().includes(q)));
});
const full = computed(() => props.selected.length >= props.limit);
const disabled = (id: number) => props.blocked !== null || (props.busy !== null && props.busy !== id) || (!props.selected.includes(id) && full.value);
const title = computed(() => `games.genre.picker.${props.mode}`);
const hint = computed(() => {
  if (props.mode === "vote") return props.blocked === "login" ? "games.genre.login" : props.blocked === "played" ? "games.genre.played" : "games.genre.limit";
  return props.mode === "author" ? "games.genre.author.hint" : "";
});

onMounted(async () => {
  if (document.activeElement instanceof HTMLElement) opener = document.activeElement;
  await nextTick();
  search.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => opener?.focus());
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @click.self="emit('close')">
      <section ref="box" class="modal gpick-modal panel" role="dialog" aria-modal="true" aria-labelledby="gpick-title"
        @keydown.esc.prevent.stop="emit('close')" @keydown.tab="wrapTab($event, box)">
        <h2 id="gpick-title" class="modal__title">{{ $t(title) }}</h2>
        <input ref="search" v-model="query" class="input" type="search" autocomplete="off" :placeholder="$t('games.genre.search')" :aria-label="$t('games.genre.search')" />
        <p v-if="hint" class="gpick-hint" :role="blocked ? 'note' : undefined">{{ $t(hint, { n: limit }) }}</p>
        <div class="gpick-body">
          <h3 v-if="!query.trim()" class="gpick-h">{{ $t("games.genre.popular") }}</h3>
          <h3 v-else-if="mode === 'filter'" class="gpick-h">{{ $t("games.genre.title") }}</h3>
          <p v-if="catalog && !tags.length" class="gpick-none" role="status">{{ $t("games.genre.none") }}</p>
          <ul class="gpick" role="group" :aria-label="$t('games.genre.title')">
            <li v-for="t in tags" :key="t.id">
              <button type="button" class="gpick__item" :class="{ 'is-on': selected.includes(t.id) }" :aria-pressed="selected.includes(t.id)" :disabled="disabled(t.id)" :aria-busy="busy === t.id || undefined" @click="emit('toggle', t.id)">
                <span>{{ gameTagName(t, lang) }}</span>
                <i v-if="mode === 'vote'">{{ $t("games.genre.votes", { n: voteOf(t.id) }, voteOf(t.id)) }}</i>
              </button>
            </li>
          </ul>
          <template v-if="themeEntries.length">
            <h3 class="gpick-h">{{ $t("games.tags.theme.label") }}</h3>
            <ul class="gpick" role="group" :aria-label="$t('games.tags.theme.label')">
              <li v-for="x in themeEntries" :key="x.key">
                <button type="button" class="gpick__item" :class="{ 'is-on': themes.includes(x.key) }" :aria-pressed="themes.includes(x.key)" @click="emit('theme', x.key)">
                  <span>{{ tagLabel(x, locale) }}</span>
                </button>
              </li>
            </ul>
          </template>
        </div>
        <div class="modal__actions">
          <button type="button" class="btn btn--primary" @click="emit('close')">{{ $t("games.genre.done") }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.gpick-modal { width: min(560px, 100%); grid-template-rows: auto auto auto minmax(0, 1fr) auto; }
.modal__title { margin: 0; overflow-wrap: anywhere; }
.gpick-hint { margin: 0; font-size: 13px; color: var(--text-2); line-height: 1.6; overflow-wrap: anywhere; }
.gpick-body { display: grid; gap: var(--s-2); align-content: start; min-height: 0; max-height: 46dvh; overflow-y: auto; overscroll-behavior: contain; padding-block: 2px; }
.gpick-h { margin: var(--s-1) 0 0; font-size: 12px; font-weight: 500; color: var(--text-3); }
.gpick-none { margin: 0; font-size: 13px; color: var(--text-2); }
.gpick { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--s-2); }
.gpick__item {
  display: inline-flex; align-items: center; gap: var(--s-2); min-height: var(--h-md); padding: 0 14px;
  border: 0; border-radius: var(--r-pill); background: var(--surface-2); color: var(--text-2);
  font: inherit; font-size: 13px; text-align: start; cursor: pointer;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.gpick__item:hover:not(:disabled) { color: var(--text); background: var(--border); }
.gpick__item i { font-style: normal; font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; white-space: nowrap; }
.gpick__item.is-on { background: var(--accent-tint); color: var(--accent-text); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent); }
.gpick__item.is-on i { color: inherit; opacity: 0.75; }
.gpick__item:disabled { opacity: 0.45; cursor: default; }
.gpick__item[aria-busy="true"] { opacity: 0.7; }
:lang(ko) .gpick-hint, :lang(ko) .gpick__item { word-break: keep-all; }
:lang(ja) .gpick-hint { word-break: auto-phrase; }
</style>
