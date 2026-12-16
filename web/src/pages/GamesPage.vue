<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import CardGrid from "@/components/CardGrid.vue";
import GameTagPicker from "@/components/GameTagPicker.vue";
import { fetchBoard } from "@/lib/api";
import { boardContinuations, createBoardStream } from "@/lib/board-stream";
import { adultTagsVisible, viewerAdult } from "@/lib/adult-consent";
import { selectedTags, toggleTag } from "@/lib/discovery";
import { COMPONENTS_PATH, fetchGameTagCounts, guideDocUrl } from "@/lib/games";
import { useGameTags } from "@/lib/game-tags";
import { contentLang, defaultZone } from "@/lib/i18n";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import type { Sort } from "@/lib/types";
import { gameTagIndex, gameTagName, type GameTagLocale } from "../../../shared/game-tags";
import { RATINGS, RATING_NAMES, type Rating } from "../../../shared/content-rating";
import { TAG_CATALOG, isAdultTag, tagLabel } from "../../../shared/tag-catalog";

/**
 * 遊戲榜（/games，ui.md §2）。跟首頁榜單同一個排版，但只列遊戲卡，篩選換成遊戲類型：
 * - 排序只有日、週、月、最熱、最新五個；「最新」不標名次（那是時間序，不是排行）。名次用中性圈，不用金銀銅（CardGrid gameZone）。
 * - 遊戲類型列：依張數取前 8 個，已選的排最前面；「更多」開選擇彈層，裡面另有站上的標籤組（遊戲專區裡叫「題材標籤」）。
 * - 寬螢幕右側放「做一張遊戲卡」面板；窄螢幕改成榜單上方一列入口，不另開側欄。
 * - 篩選都寫進網址（?sort=&gtag=&tag=&rating=），分享出去看得到同一份。
 * 一頁 24 張、往下捲接著讀。跟首頁同一支榜單串流（board-stream）：日榜讀完接週榜、月榜、最熱，哪一榜空了都往下接，
 *   直到有卡的榜（owner 12/16）；手動選的日、週、月榜或有篩選時，讀完直接接最熱。空的榜不畫，只留一句說明（owner 12/17）。
 * - 排序列與類型列任何情況都留著；整個專區都沒有遊戲時，空態只取代榜單那一塊。
 */
const SORTS: Sort[] = ["day", "week", "month", "hot", "new"];
const MENU_RATINGS = RATINGS.filter((r) => r !== "R");
const PAGE = 24;
const TOP_GENRES = 8;

const route = useRoute();
const router = useRouter();
const { locale, lp } = useLocalePath();
const { t } = useI18n();
const session = useSession();
const catalog = useGameTags();

const sort = computed<Sort>(() => {
  const s = route.query.sort;
  return typeof s === "string" && (SORTS as string[]).includes(s) ? (s as Sort) : "day";
});
/** 網址上的遊戲類型：數字代號原樣；還要對照目錄（不認得的、成人向而沒開的不送、不畫），見 gtags */
const urlGtags = computed(() => selectedTags(route.query.gtag).filter((x) => /^\d+$/.test(x)));
const maxRating = computed<Rating | undefined>(() => (MENU_RATINGS as readonly string[]).includes(String(route.query.rating)) ? route.query.rating as Rating : undefined);

const stream = createBoardStream(fetchBoard);
const feed = stream.state;
let generation = 0;
const sentinel = ref<HTMLElement | null>(null);
const first = computed(() => feed.first?.items ?? []);
const items = computed(() => [feed.first, feed.week, feed.month, feed.hot].flatMap((part) => part?.items ?? []));
const error = computed(() => !!feed.error);
const done = computed(() => feed.done);
const served = computed(() => (feed.last ?? feed.first)?.adult);

const adult = computed(() => viewerAdult(session) ? adultTagsVisible(session) : !!served.value);
const index = computed(() => catalog.value ? gameTagIndex(catalog.value) : null);
/**
 * 實際生效的篩選。別人分享的連結可能帶成人向類型或已不存在的代號：沒開成人內容的人送出去會被拒、
 * 畫面上又看不到那顆，無從取消——所以先濾掉，畫面與請求都只用濾過的。
 */
const gtags = computed(() => {
  const idx = index.value;
  if (!idx) return [];
  return urlGtags.value.filter((id) => { const tag = idx.get(Number(id)); return !!tag && (adult.value || !tag.adult); });
});
const themes = computed(() => selectedTags(route.query.tag).filter((tag) => adult.value || !isAdultTag(tag)));
const filtered = computed(() => gtags.value.length > 0 || themes.value.length > 0 || !!maxRating.value);
/** 網址有類型而目錄還沒載入：先別讀（不然會先讀一次沒篩選的榜） */
const waitingCatalog = computed(() => urlGtags.value.length > 0 && !index.value);
const loading = computed(() => feed.loading || waitingCatalog.value);
/** 沒帶排序也沒篩選：日榜、週榜、月榜、最熱一路接下去（跟首頁的預設榜單一樣） */
const defaultFeed = computed(() => route.query.sort === undefined && !filtered.value);
const continuations = computed(() => boardContinuations(feed, defaultFeed.value, sort.value));
const query = () => ({
  game: 1 as const, zone: defaultZone(locale.value), sort: sort.value, gtag: gtags.value, tag: themes.value,
  ...(maxRating.value ? { rating: maxRating.value } : {}), lang: contentLang(locale.value), limit: PAGE,
});

async function loadMore() {
  const id = generation;
  await stream.next();
  // 一頁讀完尾端還在視窗附近時，觀察器不會再觸發一次（沒有進出變化），自己接著讀
  await nextTick();
  if (id === generation && !feed.error && !feed.done && !feed.loading && sentinel.value && sentinel.value.getBoundingClientRect().top < window.innerHeight + 400) void loadMore();
}
function reload() {
  generation++;
  stream.reset(query(), defaultFeed.value);
  if (waitingCatalog.value) return;
  void loadMore();
}
watch(() => [waitingCatalog.value, sort.value, gtags.value.join(","), themes.value.join(","), maxRating.value, locale.value, session.me?.accountNumId ?? null, session.profile?.showNsfw ?? null], reload, { immediate: true });

/** 類型列：張數最多的前 8 個；已選的永遠在最前面（點了不會跑掉） */
const counts = ref<Record<string, number>>({});
/* 換分級或登入／成人設定改變就重抓；較慢的舊回應不蓋掉新的 */
let countsAsked = 0;
watch(() => [maxRating.value, session.me?.accountNumId ?? null, session.profile?.showNsfw ?? null] as const, ([rating]) => {
  const asked = ++countsAsked;
  void fetchGameTagCounts(rating).then((c) => { if (asked === countsAsked) counts.value = c; }, () => { if (asked === countsAsked) counts.value = {}; });
}, { immediate: true });
const lang = computed(() => locale.value as GameTagLocale);
const genreRow = computed(() => {
  const idx = index.value;
  if (!idx) return [];
  const top = Object.entries(counts.value).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([id]) => Number(id));
  const ids = [...new Set([...gtags.value.map(Number), ...top])].filter((id) => { const tag = idx.get(id); return tag && (adult.value || !tag.adult); });
  return ids.slice(0, Math.max(TOP_GENRES, gtags.value.length)).map((id) => ({ id, name: gameTagName(idx.get(id)!, lang.value) }));
});
/** 「更多」後面的數字：選了幾個不在列上的條件（列上看不到的才需要提醒） */
const hiddenPicks = computed(() => themes.value.length + gtags.value.filter((id) => !genreRow.value.some((g) => String(g.id) === id)).length);
const themeNames = computed(() => themes.value.map((key) => { const entry = TAG_CATALOG.find((x) => x.key === key); return { key, label: entry ? tagLabel(entry, locale.value) : key }; }));

const ratingOptions = computed(() => MENU_RATINGS.map((r) => {
  const name = RATING_NAMES[r][locale.value as keyof typeof RATING_NAMES[typeof r]] ?? RATING_NAMES[r]["zh-Hant"];
  return { value: r, label: r === "G" ? name : t("board.rating.upTo", { level: name }) };
}));

function navigate(patch: Record<string, string | string[] | undefined>) {
  const next: Record<string, string | string[]> = { ...(route.query as Record<string, string | string[]>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) delete next[k];
    else next[k] = v;
  }
  void router.push({ query: next });
}
const toggleGenre = (id: number) => navigate({ gtag: toggleTag(gtags.value, String(id)) });
const toggleTheme = (key: string) => navigate({ tag: toggleTag(themes.value, key) });
const clear = () => navigate({ gtag: undefined, tag: undefined, rating: undefined });
const picking = ref(false);

const sortsEl = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | undefined;
/* 尾端標記跟著 ref 換觀察對象，不只在掛載時觀察一次 */
watch(sentinel, (el, before) => {
  if (typeof IntersectionObserver === "undefined") return;
  observer ??= new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting) && !error.value && !picking.value && !waitingCatalog.value) void loadMore(); }, { rootMargin: "400px" });
  if (before) observer.unobserve(before);
  if (el) observer.observe(el);
}, { immediate: true, flush: "post" });
onBeforeUnmount(() => { generation++; observer?.disconnect(); });

/** 整個專區都沒有遊戲：沒篩選，而且一路接到最熱（或直接看最熱、最新）也是空的 */
const zoneEmpty = computed(() => done.value && !error.value && !items.value.length && !filtered.value);
const componentsPath = computed(() => lp(COMPONENTS_PATH));
/** 投稿遊戲：任何卡都能投稿，作者在「我的卡片」挑一張，到編輯頁的發布分區投稿（未登入先登入） */
const submitPath = computed(() => lp("/mine"));
/** 「怎麼做遊戲卡」：說明站部署讀回前不顯示（guideDocUrl 回 null） */
const guideUrl = computed(() => guideDocUrl("games", String(locale.value)));
</script>

<template>
  <div class="page games-page">
    <header class="zone-head">
      <h1>{{ $t("games.home.title") }}</h1>
    </header>

    <div class="games-layout">
      <div class="games-main">
        <RouterLink class="panel entry-row" :to="componentsPath">
          <span class="entry-row__ico" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></svg>
          </span>
          <span class="entry-row__txt">{{ $t("games.home.rowText") }}</span>
          <svg class="entry-row__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </RouterLink>

        <div ref="sortsEl" class="sorts" role="group" :aria-label="$t('board.sorts')">
          <button v-for="s in SORTS" :key="s" type="button" class="sorts__item" :class="{ 'sorts__item--on': sort === s }" :aria-pressed="sort === s" @click="navigate({ sort: s === 'day' ? undefined : s })">
            {{ $t(`board.sort.${s}`) }}
          </button>
        </div>

        <div class="genrerow" role="group" :aria-label="$t('games.genre.title')">
          <div class="genrerow__scroll">
            <button v-for="g in genreRow" :key="g.id" type="button" class="gchip" :class="{ 'is-on': gtags.includes(String(g.id)) }" :aria-pressed="gtags.includes(String(g.id))" @click="toggleGenre(g.id)">{{ g.name }}</button>
            <button v-for="x in themeNames" :key="x.key" type="button" class="gchip is-on" :aria-label="$t('games.genre.remove', { name: x.label })" @click="toggleTheme(x.key)">{{ x.label }} <span aria-hidden="true">×</span></button>
          </div>
          <button type="button" class="gchip gchip--more" aria-haspopup="dialog" @click="picking = true">
            {{ $t("games.genre.more") }}<template v-if="hiddenPicks"> · {{ hiddenPicks }}</template>
          </button>
        </div>

        <div class="count-row">
          <p class="subtle count">{{ sort !== "day" && done && items.length ? $t("board.count", { n: items.length }) : "" }}</p>
          <label class="rating-filter">
            <span class="sr-only">{{ $t("board.rating.label") }}</span>
            <select :value="maxRating ?? ''" @change="navigate({ rating: ($event.target as HTMLSelectElement).value || undefined })">
              <option value="">{{ $t("board.rating.all") }}</option>
              <option v-for="o in ratingOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </label>
        </div>

        <CardGrid
          v-if="first.length || (loading && !feed.first)"
          data-board-list
          game-zone
          :cards="first"
          :loading="loading && !feed.first"
          :ranked="sort !== 'new'"
        />
        <template v-for="part in continuations" :key="part.sort">
          <!-- 上一段的結尾說明：在分隔線上方，屬於上一段 -->
          <p class="subtle more__lead" data-board-end :data-board-end-before="part.sort">{{ $t(part.endKey) }}</p>
          <section class="more" data-board-more :data-board-segment="part.sort">
            <h2 class="more__title">{{ $t(`board.sort.${part.sort}`) }}</h2>
            <CardGrid data-board-list game-zone :cards="part.items" />
          </section>
        </template>
        <section v-if="zoneEmpty" class="games-empty panel" data-games-zone-empty>
          <img class="games-empty__img" src="/mascot/suki-wave.webp" alt="" width="120" height="120" />
          <h2 class="games-empty__title">{{ $t("games.home.empty.first.title") }}</h2>
          <p class="games-empty__body">{{ $t("games.home.empty.first.body") }}</p>
          <div class="games-empty__act">
            <RouterLink class="btn btn--primary btn--lg" :to="submitPath" data-games-submit>{{ $t("games.submit.cta") }}</RouterLink>
            <RouterLink class="link" :to="componentsPath">{{ $t("games.home.empty.first.cta") }}</RouterLink>
            <a v-if="guideUrl" class="link" :href="guideUrl" target="_blank" rel="noopener">{{ $t("games.side.guide") }}</a>
          </div>
        </section>
        <section v-else-if="done && !error && !items.length" class="games-empty panel" role="status" data-games-board-empty>
          <h2 class="games-empty__title">{{ $t("games.home.empty.filtered.title") }}</h2>
          <p class="games-empty__body">{{ $t("games.home.empty.filtered.body") }}</p>
          <div class="games-empty__act"><button type="button" class="btn" @click="clear">{{ $t("home.clear") }}</button></div>
        </section>

        <div ref="sentinel" class="stream-tail">
          <div v-if="error" class="notice notice--error" role="alert">
            <p>{{ $t(items.length ? "home.appendError" : "home.firstError") }}</p>
            <button type="button" class="btn" @click="loadMore">{{ $t("home.retry") }}</button>
          </div>
          <template v-else-if="loading && items.length">
            <p class="sr-only" role="status">{{ $t("home.loading") }}</p>
            <div class="tail-skeleton" aria-hidden="true"><div v-for="i in 4" :key="i" class="ghost" /></div>
          </template>
          <div v-else-if="done && items.length" class="stream-end" role="status">
            <p>{{ $t("home.end") }}</p>
            <button type="button" class="btn btn--ghost" @click="sortsEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })">{{ $t("home.top") }}</button>
          </div>
        </div>
      </div>

      <aside class="games-side">
        <section class="panel entry-panel">
          <h2>{{ $t("games.side.title") }}</h2>
          <p>{{ $t("games.side.body") }}</p>
          <div class="entry-panel__act">
            <RouterLink class="btn" :to="submitPath" data-games-submit>{{ $t("games.submit.cta") }}</RouterLink>
            <RouterLink class="link" :to="componentsPath">{{ $t("games.side.cta") }}</RouterLink>
            <a v-if="guideUrl" class="link" :href="guideUrl" target="_blank" rel="noopener">{{ $t("games.side.guide") }}</a>
          </div>
        </section>
      </aside>
    </div>

    <GameTagPicker
      v-if="picking"
      mode="filter"
      :selected="gtags.map(Number)"
      :themes="themes"
      :adult="adult"
      @toggle="toggleGenre"
      @theme="toggleTheme"
      @close="picking = false"
    />
  </div>
</template>

<style scoped>
.games-page { max-width: 2400px; width: calc(100% - 2 * clamp(16px, 2.5vw, 64px)); padding-inline: 0; --board-columns: 2; }
.games-page :deep(.grid), .games-page .tail-skeleton { grid-template-columns: repeat(var(--board-columns), minmax(0, 1fr)); }
@media (min-width: 600px) { .games-page { --board-columns: 3; } }
@media (min-width: 820px) { .games-page { --board-columns: 4; } }
@media (min-width: 1440px) { .games-page { --board-columns: 5; } }
@media (min-width: 1920px) { .games-page { --board-columns: 6; } }

.zone-head { margin-bottom: var(--s-4); }
.zone-head h1 { margin: 0; font-size: 26px; font-weight: 700; line-height: 1.25; }
@media (max-width: 640px) {
  .zone-head { margin-bottom: var(--s-3); }
  .zone-head h1 { font-size: 22px; }
}

.games-main { min-width: 0; }
.games-side { display: none; }
@media (min-width: 1080px) {
  .games-layout { display: grid; grid-template-columns: minmax(0, 1fr) 264px; gap: var(--s-5); align-items: start; }
  .games-side { display: block; position: sticky; top: calc(var(--header-h) + var(--s-4)); }
  .entry-row { display: none !important; }
}
.entry-panel { padding: var(--s-4); display: grid; gap: var(--s-3); }
.entry-panel h2 { margin: 0; font-size: 15px; font-weight: 600; }
.entry-panel p { margin: 0; font-size: 13px; color: var(--text-2); line-height: 1.6; }
.entry-panel__act { display: grid; gap: var(--s-2); justify-items: start; }

.entry-row { display: flex; align-items: center; gap: var(--s-3); min-height: 56px; padding: var(--s-2) var(--s-4); margin-bottom: var(--s-3); color: var(--text); text-decoration: none; }
.entry-row__ico { width: 32px; height: 32px; flex: none; border-radius: var(--r-sm); background: var(--accent-tint); color: var(--accent-text); display: grid; place-items: center; }
.entry-row__ico svg { width: 18px; height: 18px; }
.entry-row__txt { flex: 1; min-width: 0; font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.entry-row__chev { width: 16px; height: 16px; flex: none; color: var(--text-3); }

/* 分頁列：跟首頁榜單同一套（BoardPage .sorts） */
.sorts { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; margin-bottom: var(--s-3); scroll-margin-top: 76px; }
.sorts__item {
  height: var(--h-sm); padding: 0 6px; border: 0; border-radius: var(--r-pill);
  background: transparent; font-size: 15px; font-weight: 600; color: var(--text-2); cursor: pointer;
  transition: color var(--dur) var(--ease), background var(--dur) var(--ease);
}
.sorts__item:hover { color: var(--text); }
.sorts__item--on { color: var(--accent-text); background: var(--accent-tint); }
@media (min-width: 641px) {
  .sorts { gap: 4px; margin-bottom: var(--s-4); }
  .sorts__item { height: var(--h-md); padding: 0 12px; font-size: 16px; }
}

/* 類型列：只有籤捲動，「更多」在捲動區外，永遠看得到 */
.genrerow { display: flex; align-items: center; gap: 6px; margin-bottom: var(--s-3); }
.genrerow__scroll { display: flex; gap: 6px; flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: none; }
.genrerow__scroll::-webkit-scrollbar { display: none; }
.gchip {
  flex: none; display: inline-flex; align-items: center; gap: 4px; height: var(--h-sm); padding: 0 12px;
  border: 0; border-radius: var(--r-pill); background: var(--surface-2); color: var(--text-2);
  font: inherit; font-size: 13px; white-space: nowrap; cursor: pointer;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.gchip:hover { color: var(--text); background: var(--border); }
.gchip.is-on { background: var(--accent-tint); color: var(--accent-text); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent); }
.gchip--more { background: transparent; box-shadow: inset 0 0 0 1px var(--line-strong); }

.count-row { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); margin-bottom: var(--s-3); }
.count { margin: 0; font-variant-numeric: tabular-nums; }
.rating-filter select {
  height: var(--h-sm); padding: 0 var(--s-6) 0 var(--s-3); border: 1px solid var(--line); border-radius: var(--r-pill);
  background: var(--surface); color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer;
}
.rating-filter select:hover { border-color: var(--line-strong); color: var(--text); }

.more__lead { margin: var(--s-6) 0 var(--s-3); }
.more { padding-top: var(--s-5); border-top: 1px solid var(--line); }
.more__title { margin: 0 0 var(--s-3); font-size: 15px; font-weight: 600; color: var(--text-2); }
.games-empty { display: grid; justify-items: center; gap: var(--s-2); padding: var(--s-7) var(--s-5); text-align: center; }
.games-empty__img { width: 120px; height: 120px; object-fit: contain; }
.games-empty__title { margin: 0; font-size: 16px; font-weight: 600; }
.games-empty__body { margin: 0; max-width: 36em; font-size: 13.5px; color: var(--text-2); line-height: 1.6; overflow-wrap: anywhere; }
.games-empty__act { display: grid; gap: var(--s-2); justify-items: center; margin-top: var(--s-2); }

.stream-tail { min-height: 1px; margin-top: var(--s-5); }
.stream-tail .notice { display: grid; gap: var(--s-2); justify-items: start; }
.stream-tail .notice p { margin: 0; }
@media (pointer: coarse) { .stream-tail .notice .btn { height: var(--h-lg); } }
.stream-end { text-align: center; padding: var(--s-6); color: var(--text-2); }
.tail-skeleton { display: grid; gap: var(--s-4); }
.tail-skeleton .ghost { aspect-ratio: 3 / 5.3; }
:lang(ko) .games-empty__body, :lang(ko) .entry-row__txt, :lang(ko) .entry-panel h2, :lang(ko) .entry-panel p { word-break: keep-all; }
:lang(ja) .games-empty__body, :lang(ja) .entry-row__txt, :lang(ja) .entry-panel h2, :lang(ja) .entry-panel p { word-break: auto-phrase; }
</style>
