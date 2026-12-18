<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import AuthorList from "@/components/AuthorList.vue";
import CardGrid from "@/components/CardGrid.vue";
import { fetchAuthors, fetchBoard, fetchFandoms, fetchTags, searchTags } from "@/lib/api";
import SearchSuggest from "@/components/SearchSuggest.vue";
import { cardFandom, fandomLabel } from "@/lib/fandom";
import type { FandomItem } from "@/lib/api";
import { contentLang, defaultZone, pageTitle } from "@/lib/i18n";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import DiscoveryTags from "@/components/DiscoveryTags.vue";
import { selectedTags, toggleTag } from "@/lib/discovery";
import { catalogTag, isAdultTag, isAdultTagName, tagLabel } from "../../../shared/tag-catalog";
import { adultTagsVisible, viewerAdult } from "@/lib/adult-consent";
import type { TagPage, AuthorPage } from "@/lib/api";
import MascotSay from "@/components/MascotSay.vue";
import { adultUnavailable } from "@/lib/country-region";
import type { CardPage, CommunityCard } from "@/lib/types";
import { WALLET_PAGE } from "@/lib/topup";

const route = useRoute();
const router = useRouter();
const { locale, lp } = useLocalePath();
const session = useSession();
const { t } = useI18n();

const q = computed(() => (typeof route.query.q === "string" ? route.query.q.trim() : ""));
const draft = ref(q.value);
/* 焦點自己接：換頁後 router 會先把焦點放到 main，瀏覽器的 autofocus 就不生效了 */
const box = ref<InstanceType<typeof SearchSuggest> | null>(null);
onMounted(() => { void nextTick(() => box.value?.focus()); });
/** 預設搜目前語言那一區；明說 all 才跨語區。 */
const allZones = computed(() => route.query.zone === "all");
const kind = computed(() => (route.query.kind === "authors" || route.query.kind === "tags" ? route.query.kind : "cards"));
const offset = computed(() => Number(route.query.offset ?? 0) || 0);
const zone = computed(() => (allZones.value ? "all" : defaultZone(locale.value)));

const selected = computed(() => selectedTags(route.query.tag));
/** 原作篩選（卡片頁的原作連結、建議清單、熱門原作都走這裡） */
const fandom = computed(() => (typeof route.query.fandom === "string" ? route.query.fandom.trim() : ""));
const filtersOpen = ref(false);
const PERIODS = ["all", "week", "month", "quarter", "year"];
const period = computed(() => typeof route.query.period === "string" && PERIODS.includes(route.query.period) ? route.query.period : "all");
/**
 * 有關鍵字時預設按相關度（名字命中的排前面）；只篩類型或時間時沒有相關度可言，退回最熱。
 * 評分排序住在這裡：首頁分頁列 2026-11-03 起不放它（站方：手機兩行已滿，「評分放篩選」）。
 */
const sort = computed(() => {
  const s = route.query.sort;
  if (s === "new" || s === "hot" || s === "score") return s;
  // 清掉關鍵字後網址裡可能還留著 relevance：沒有關鍵字就當最熱，選單才不會指著一個不存在的選項
  return q.value ? "relevance" : "hot";
});
/** 成人內容關著的成員：結果少的時候提一句，他才知道不是站上沒有，是沒開。訪客不提（無法確認年齡）。 */
/** Arkolink 的點數兌換碼（HH 加 32 個 base32 字元，常見帶橫線）：有人拿到碼不知道去哪輸入就貼進搜尋框 */
const voucher = computed(() => /^HH[A-Z2-7]{32}$/.test(q.value.toUpperCase().replace(/[-\s]/g, "")));
// 地區選了中國大陸：那裡不提供成人內容、設定頁也沒有開關，不提
const adultOff = computed(() => !!session.me && !!session.profile && !session.profile.showNsfw && !adultUnavailable(session.profile) && cards.value?.adult === false);
const hasQuery = computed(() => !!q.value || !!fandom.value || selected.value.length > 0 || kind.value !== "cards" || period.value !== "all" || route.query.sort !== undefined);
const tagResults = ref<TagPage | null>(null);
/** 沒開成人內容：成人類型（篩選、已選的籤、標籤結果、熱門標籤）都不畫；伺服器那邊也不拿它篩卡 */
const adultTags = computed(() => viewerAdult(session) ? adultTagsVisible(session) : !!cards.value?.adult);
const unlocked = computed(() => session.profile?.unlockedTags ?? []);
function showFilter(tag: string) {
  const entry = catalogTag(tag);
  return (adultTags.value || !isAdultTag(tag)) && entry?.discovery !== "hidden" &&
    (entry?.discovery !== "locked" || unlocked.value.includes(entry.key));
}
const shownSelected = computed(() => selected.value.filter(showFilter));
const shownTagResults = computed(() => tagResults.value && !adultTags.value ? tagResults.value.items.filter(x => !isAdultTagName(x.tag)) : tagResults.value?.items ?? []);
const shownTags = computed(() => tags.value.filter(x => showFilter(x.tag)));
const selectedLabel = (tag: string) => { const entry = catalogTag(tag); return entry ? tagLabel(entry, locale.value) : tag; };
const cards = ref<CardPage | null>(null);
const authors = ref<AuthorPage | null>(null);
const loading = ref(false);
const error = ref("");
/** 沒輸入字時給人一排熱門類型當起點；結果很少時底下接一排熱門卡，畫面不會只剩一張卡配一片空白 */
const tags = ref<{ tag: string; n: number }[]>([]);
const fandoms = ref<FandomItem[]>([]);
/** 籤上的字：清單裡有這個鍵就用它的名字，沒有就用結果裡第一張卡的，再沒有就把鍵照出 */
const fandomChip = computed(() => { const hit = fandoms.value.find((x) => x.key === fandom.value); if (hit) return fandomLabel(hit.labels, locale.value) || hit.fandom; const first = cards.value?.items[0]; return first?.fandom ? cardFandom(first, locale.value) : fandom.value.replace(/^wd:/, ""); });
const hot = ref<CommunityCard[]>([]);

let loadId = 0;
async function load() {
  const id = ++loadId;
  document.title = pageTitle(q.value ? `${q.value} · ${t("search.title")}` : t("search.title"));
  if (!hasQuery.value || voucher.value) { cards.value = null; authors.value = null; tagResults.value = null; error.value = ""; loading.value = false; return; }
  loading.value = true;
  error.value = "";
  try {
    // 三種結果一起抓，分頁數字維持同一組關鍵字與語區。
    const [c, a, tg] = await Promise.all([
      fetchBoard({ zone: zone.value, q: q.value, tag: selected.value, fandom: fandom.value || undefined, period: period.value, sort: sort.value, offset: kind.value === "cards" ? offset.value : 0, lang: contentLang(locale.value) }),
      fetchAuthors({ zone: zone.value, q: q.value, offset: kind.value === "authors" ? offset.value : 0 }),
      searchTags(zone.value, q.value, kind.value === "tags" ? offset.value : 0),
    ]);
    if (id !== loadId) return;
    cards.value = c;
    tagResults.value = tg;
    authors.value = a;
  } catch (err) {
    if (id !== loadId) return;
    error.value = err instanceof Error ? err.message : t("state.loadFailed");
  } finally {
    if (id === loadId) loading.value = false;
  }
}
let sideId = 0;
async function loadSide() {
  const id = ++sideId;
  const z = defaultZone(locale.value);
  const [tg, fd, hb] = await Promise.all([
    fetchTags(z).catch(() => []),
    fetchFandoms(z, "", contentLang(locale.value)).catch(() => []),
    fetchBoard({ zone: z, sort: "hot", limit: 4, lang: contentLang(locale.value) }).then((b) => b.items).catch(() => []),
  ]);
  if (id !== sideId) return;
  tags.value = tg.slice(0, 12);
  fandoms.value = fd.slice(0, 12);
  hot.value = hb;
}

const sparse = computed(() => !!q.value && !selected.value.length && period.value === "all" && !error.value && !loading.value && kind.value === "cards" && cards.value !== null && cards.value.items.length < 4 && cards.value.offset === 0);
const hotShown = computed(() => {
  const seen = new Set(cards.value?.items.map((c) => c.roleId) ?? []);
  return hot.value.filter((c) => !seen.has(c.roleId));
});

function navigate(patch: Record<string, string | string[] | undefined>) {
  const query: Record<string, string | string[]> = { ...(route.query as Record<string, string | string[]>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === "") delete query[k];
    else query[k] = v;
  }
  if (!("offset" in patch)) delete query.offset;
  router.push({ query });
}
/** 純數字就是卡號（玩家在別處拿到的那個短號）：直接開那張卡，不當關鍵字搜 */
function submit() {
  const q = draft.value.trim();
  if (/^#?[1-9]\d{0,11}$/.test(q)) { router.push(lp(`/cards/${q.replace(/^#/, "")}`)); return; }
  navigate({ q });
}
function searchTag(tag: string) { navigate({ kind: undefined, q: undefined, tag: [tag] }); }
function searchFandom(name: string) { navigate({ kind: undefined, q: undefined, fandom: name }); }

/** 結果數不確定（有篩選又還有下一頁）時只說「這一頁以上」，不假裝知道總數 */
const countLabel = (page: { total: number | null; hasNext: boolean; limit: number; items: unknown[] } | null | undefined) => {
  if (!page) return "";
  if (page.total !== null) return String(page.total);
  return page.hasNext ? `${page.limit}+` : String(page.items.length);
};

watch([() => route.query, locale], load, { immediate: true });
/** 不想看的類型：結果由伺服器過濾；這裡只在結果上方提一句，人才知道為什麼少了卡 */
const hidden = computed(() => session.profile?.hiddenTags ?? []);
watch(() => hidden.value.join(","), (now, before) => { if (now !== before && (now !== "" || before !== undefined)) { load(); loadSide(); } });
watch([() => !!session.profile?.showNsfw, () => unlocked.value.join(",")], () => {
  ++loadId;
  cards.value = null;
  hot.value = [];
  if (offset.value) navigate({ offset: undefined });
  else void load();
  void loadSide();
});
watch(locale, loadSide, { immediate: true });
watch(q, (v) => { draft.value = v; });
</script>

<template>
  <div class="page page--search">
    <form class="search__form" role="search" @submit.prevent="submit">
      <button v-if="kind === 'cards'" class="btn btn--lg search__filter" :class="{ 'search__filter--on': selected.length || filtersOpen }" type="button" :aria-expanded="filtersOpen" aria-controls="search-filters" @click="filtersOpen = !filtersOpen">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16M8 4v6M16 14v6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
        {{ $t('search.filter') }}<span v-if="selected.length">{{ selected.length }}</span>
      </button>
      <div class="search__field">
      <svg class="search__icon" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="1.7" />
        <path d="M12.8 12.8 17 17" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
      </svg>
      <SearchSuggest ref="box" v-model="draft" input-class="search__input" :placeholder="$t('search.placeholder')" :label="$t('search.title')" @submit="submit" />
      </div>
      <button class="btn btn--primary btn--lg search__go" type="submit">{{ $t("board.search.submit") }}</button>
    </form>

      <div class="bar">
        <div class="seg">
          <button class="seg__item" :class="{ 'seg__item--on': kind === 'cards' }" :aria-pressed="kind === 'cards'" @click="navigate({ kind: undefined })">
            {{ $t("search.cards") }}<span class="seg__n">{{ countLabel(cards) }}</span>
          </button>
          <button class="seg__item" :class="{ 'seg__item--on': kind === 'authors' }" :aria-pressed="kind === 'authors'" @click="navigate({ kind: 'authors' })">
            {{ $t("search.users") }}<span class="seg__n">{{ authors ? (authors.hasNext ? `${authors.limit}+` : String(authors.items.length)) : "" }}</span>
          </button>
          <button class="seg__item" :class="{ 'seg__item--on': kind === 'tags' }" :aria-pressed="kind === 'tags'" @click="navigate({ kind: 'tags' })">{{ $t('search.tags') }}<span class="seg__n">{{ tagResults ? (tagResults.hasNext ? `${tagResults.offset + tagResults.limit}+` : String(tagResults.offset + tagResults.items.length)) : '' }}</span></button>
        </div>
        <div class="bar__options">
          <template v-if="kind === 'cards'">
            <label class="sr-only" for="search-period">{{ $t('search.period') }}</label>
            <span class="search__select-wrap">
              <select id="search-period" name="period" class="search__select" :value="period" :title="$t('search.periodHint')" @change="navigate({ period: ($event.target as HTMLSelectElement).value })">
                <option v-for="p in PERIODS" :key="p" :value="p">{{ $t(`search.period.${p}`) }}</option>
              </select>
            </span>
            <label class="sr-only" for="search-sort">{{ $t('board.sorts') }}</label>
            <span class="search__select-wrap">
              <select id="search-sort" name="sort" class="search__select" :value="sort" @change="navigate({ sort: ($event.target as HTMLSelectElement).value })">
                <option v-if="q" value="relevance">{{ $t('board.sort.relevance') }}</option><option value="hot">{{ $t('board.sort.hot') }}</option><option value="new">{{ $t('board.sort.new') }}</option><option value="score">{{ $t('board.sort.score') }}</option>
              </select>
            </span>
          </template>
        <div class="seg">
          <button class="seg__item" :class="{ 'seg__item--on': !allZones }" :aria-pressed="!allZones" @click="navigate({ zone: undefined })">{{ $t("search.zone.current") }}</button>
          <button class="seg__item" :class="{ 'seg__item--on': allZones }" :aria-pressed="allZones" @click="navigate({ zone: 'all' })">{{ $t("search.zone.all") }}</button>
        </div>
        </div>
      </div>

      <div v-if="kind === 'cards' && filtersOpen" id="search-filters" class="search__filters panel">
        <p class="muted">{{ $t('search.matchAll') }}</p>
        <DiscoveryTags :selected="selected" :hidden="hidden" :unlocked="unlocked" :adult="adultTags" @change="navigate({ tag: $event.length ? $event : undefined })" />
      </div>
      <div v-if="kind === 'cards' && fandom" class="search__selected">
        <span class="subtle">{{ $t("card.fandom") }}</span>
        <button class="tagchip is-on" data-fandom-chip @click="navigate({ fandom: undefined })">{{ fandomChip }} <span aria-hidden="true">×</span></button>
      </div>
      <div v-if="kind === 'cards' && selected.some(tag => adultTags || !isAdultTag(tag)) && (!filtersOpen || !shownSelected.length)" class="search__selected">
        <button v-for="tag in shownSelected" :key="tag" class="tagchip" @click="navigate({ tag: toggleTag(selected, tag) })">{{ selectedLabel(tag) }} <span aria-hidden="true">×</span></button>
        <button class="btn btn--sm" @click="navigate({ tag: undefined })">{{ $t('search.clear') }}</button>
      </div>
    <p v-if="voucher" class="notice search__voucher">
      {{ $t("search.voucher") }} <a :href="WALLET_PAGE" target="_blank" rel="noopener">{{ $t("search.voucher.link") }} ↗</a>
    </p>
    <template v-if="hasQuery && !voucher">
      <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
      <p v-if="kind === 'cards' && cards?.partial" class="muted search__hidden search__partial">{{ $t("search.partial") }}</p>
      <p v-if="kind === 'cards' && hidden.length" class="muted search__hidden">
        <RouterLink :to="lp('/settings/content') + '#hidden'">{{ $t("board.hidden", { n: hidden.length }) }}</RouterLink>
      </p>
      <p v-if="kind === 'cards' && adultOff && cards && cards.items.length < 4 && !loading" class="muted search__hidden search__adult">
        {{ $t("search.adultHidden") }} <RouterLink :to="lp('/settings/content')">{{ $t("search.adultHidden.link") }}</RouterLink>
      </p>

      <template v-if="kind === 'cards'">
        <CardGrid
          discovery
          :cards="cards?.items ?? []"
          :loading="loading && !cards"
          :busy="loading"
          :show-zone="allZones"
          :empty-title="q || fandom ? $t('search.empty', { q: q || fandomChip }) : $t('board.empty.search.title')"
          :empty-hint="$t('board.empty.search.hint')"
          :empty-mascot="q || fandom ? { src: '/mascot/suki-hoard.webp', line: $t('mascot.say.searchEmpty') } : undefined"
        />
        <nav v-if="cards && (cards.offset > 0 || cards.hasNext)" class="pager">
          <button class="btn btn--sm" :disabled="cards.offset === 0" @click="navigate({ offset: String(Math.max(0, cards.offset - cards.limit)) })">← {{ $t("pager.prev") }}</button>
          <span class="subtle">{{ $t("pager.page", { n: Math.floor(cards.offset / cards.limit) + 1 }) }}</span>
          <button class="btn btn--sm" :disabled="!cards.hasNext" @click="navigate({ offset: String(cards.offset + cards.limit) })">{{ $t("pager.next") }} →</button>
        </nav>
        <section v-if="sparse && hotShown.length" class="also">
          <h2 class="also__title">{{ $t("search.alsoHot") }}</h2>
          <CardGrid :cards="hotShown" discovery />
        </section>
      </template>
      <template v-else-if="kind === 'authors'">
        <div v-if="loading && !authors" class="ghosts"><div v-for="i in 6" :key="i" class="ghost" /></div>
        <div v-else-if="!authors?.items.length" class="empty panel">
          <MascotSay class="empty__mascot" src="/mascot/suki-hoard.webp" :size="156" />
          <p class="empty__title">{{ $t("search.empty", { q }) }}</p>
          <p class="empty__hint muted">{{ $t("board.empty.search.hint") }}</p>
          <p class="empty__say">{{ $t("mascot.say.searchEmpty") }}</p>
        </div>
        <AuthorList v-else :authors="authors.items" />
        <nav v-if="authors && (authors.offset > 0 || authors.hasNext)" class="pager">
          <button class="btn btn--sm" :disabled="authors.offset === 0" @click="navigate({ offset: String(Math.max(0, authors.offset - authors.limit)) })">← {{ $t("pager.prev") }}</button>
          <span class="subtle">{{ $t("pager.page", { n: Math.floor(authors.offset / authors.limit) + 1 }) }}</span>
          <button class="btn btn--sm" :disabled="!authors.hasNext" @click="navigate({ offset: String(authors.offset + authors.limit) })">{{ $t("pager.next") }} →</button>
        </nav>
      </template>
      <template v-else>
        <div v-if="loading && !tagResults" class="ghosts"><div v-for="i in 3" :key="i" class="ghost" /></div>
        <div v-else-if="!shownTagResults.length" class="empty panel"><MascotSay class="empty__mascot" src="/mascot/suki-hoard.webp" :size="156" /><p class="empty__title">{{ $t('search.empty', { q }) }}</p><p class="muted">{{ $t('board.empty.search.hint') }}</p><p class="empty__say">{{ $t('mascot.say.searchEmpty') }}</p></div>
        <div v-else class="search__tag-results" :aria-busy="loading">
          <button v-for="x in shownTagResults" :key="x.tag" class="search__tag-result panel" @click="searchTag(x.tag)"><span># {{ x.tag }}</span><span class="muted">{{ $t('board.count', { n: x.n }) }} →</span></button>
        </div>
        <nav v-if="tagResults && (tagResults.offset > 0 || tagResults.hasNext)" class="pager">
          <button class="btn btn--sm" :disabled="tagResults.offset === 0" @click="navigate({ offset: String(Math.max(0, tagResults.offset - tagResults.limit)) })">← {{ $t('pager.prev') }}</button>
          <span class="subtle">{{ $t('pager.page', { n: Math.floor(tagResults.offset / tagResults.limit) + 1 }) }}</span>
          <button class="btn btn--sm" :disabled="!tagResults.hasNext" @click="navigate({ offset: String(tagResults.offset + tagResults.limit) })">{{ $t('pager.next') }} →</button>
        </nav>
      </template>
    </template>

    <template v-else>
      <section v-if="shownTags.length" class="zero">
        <h2 class="also__title">{{ $t("search.popular") }}</h2>
        <div class="zero__tags">
          <button v-for="x in shownTags" :key="x.tag" class="tagchip" @click="searchTag(x.tag)">{{ x.tag }}<span class="tagchip__n">{{ x.n }}</span></button>
        </div>
      </section>
      <section v-if="fandoms.length" class="zero" data-fandoms>
        <h2 class="also__title">{{ $t("search.fandoms") }}</h2>
        <div class="zero__tags">
          <button v-for="x in fandoms" :key="x.key" class="tagchip" @click="searchFandom(x.key)">{{ fandomLabel(x.labels, locale) || x.fandom }}<span class="tagchip__n">{{ x.n }}</span></button>
        </div>
      </section>
      <section v-if="hot.length" class="also">
        <h2 class="also__title">{{ $t("search.alsoHot") }}</h2>
        <CardGrid :cards="hot" discovery />
      </section>
      <p v-if="!tags.length && !fandoms.length && !hot.length" class="muted search__hint">{{ $t("search.hint") }}</p>
    </template>
  </div>
</template>

<style scoped>
/* 根節點不能叫 .search：App.vue 為手機隱藏頁首搜尋框的 scoped 規則會打到子元件根節點，整頁消失 */
.page--search { max-width: 1100px; }
.search__form { position: relative; display: flex; gap: var(--s-2); margin-bottom: var(--s-4); }
.search__icon { position: absolute; left: 16px; top: 50%; width: 18px; height: 18px; transform: translateY(-50%); color: var(--text-3); pointer-events: none; }
/* 輸入框住在 SearchSuggest 裡：scoped 規則要用 :deep 才打得到 */
.search__field :deep(.search__input) {
  width: 100%; min-width: 0; height: var(--h-lg); padding: 0 var(--s-4) 0 46px;
  font: inherit; font-size: 16px; color: var(--text);
  background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-pill);
  box-shadow: var(--shadow-sm);
  transition: border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.search__field :deep(.search__input):focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.search__field :deep(.search__input)::-webkit-search-cancel-button { -webkit-appearance: none; }
.search__go { flex: none; }
/* 窄螢幕上輸入框只剩中間一截：建議清單撐到整個版面寬，不然只有兩百多 px，卡名會被截掉 */
@media (max-width: 640px) {
  .search__field :deep(.suggest__list) { left: 50%; right: auto; width: calc(100vw - 32px); max-width: 520px; transform: translateX(-50%); }
}
.search__field { position: relative; flex: 1; min-width: 0; }
.search__filter { gap: var(--s-2); }
.search__filter svg { width: 1.15em; height: 1.15em; }
.search__filter--on { color: var(--accent-text); border-color: var(--accent); }
.bar__options { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); margin-left: auto; }
.search__select-wrap { position: relative; display: inline-flex; max-width: 100%; color: var(--text-3); }
.search__select-wrap::after {
  content: ""; position: absolute; inset-inline-end: var(--s-4); top: 50%;
  width: 6px; height: 6px; border-inline-end: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor;
  transform: translateY(-70%) rotate(45deg); pointer-events: none;
}
.search__select {
  appearance: none; -webkit-appearance: none; max-width: 100%; height: var(--h-md);
  padding: 0 var(--s-6) 0 var(--s-3); color: var(--text); background: var(--surface);
  border: 1px solid var(--line-strong); border-radius: var(--r-pill);
  font: inherit; font-size: 13px; font-weight: 500; cursor: pointer;
  transition: background var(--dur) var(--ease), border-color var(--dur) var(--ease);
}
.search__select:hover { background: var(--surface-2); border-color: var(--border-strong); }
.search__select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
/* 彈出清單用站內樣式（styles/base.css）；箭頭已經由外框畫了 */
@supports (appearance: base-select) {
  @media (hover: hover) and (pointer: fine) {
    .search__select { appearance: base-select; }
    .search__select::picker-icon { display: none; }
  }
}
.search__select-wrap:focus-within { color: var(--text); }
.search__filters { padding: var(--s-4); margin-bottom: var(--s-4); }
.search__filters p { margin-bottom: var(--s-2); font-size: 13px; }
.search__filters :deep(.discovery-tags) { margin-bottom: 0; }
.search__selected { display: flex; flex-wrap: wrap; gap: var(--s-2); margin-bottom: var(--s-4); }
.search__tag-results { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: var(--s-3); }
.search__tag-result { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); padding: var(--s-4); color: var(--text); font: inherit; cursor: pointer; text-align: start; }
.search__tag-result > span { overflow-wrap: anywhere; }
.search__tag-result:hover { border-color: var(--accent); }
@media (max-width: 640px) {
  .bar__options { margin-left: 0; width: 100%; }
  .search__form { gap: var(--s-2); }
  .search__filter, .search__go { padding-inline: var(--s-3); }
  .search__filter svg { display: none; }
  .search__select, .seg__item, .tagchip, .search__selected .btn { min-height: var(--h-lg); }
  .bar__options .seg__item { min-height: calc(var(--h-lg) - 6px); }
}

.bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--s-3); margin-bottom: var(--s-4); }
.seg__n { margin-left: 6px; font-size: 11.5px; color: var(--text-3); font-variant-numeric: tabular-nums; }
.seg__item--on .seg__n { color: var(--text-2); }
.ghosts { display: grid; gap: 6px; }
.ghosts .ghost { height: 62px; }
.empty { padding: var(--s-8) var(--s-5); text-align: center; }
.empty__title { font-size: 16px; font-weight: 600; margin-bottom: var(--s-2); }
.empty__hint { font-size: 13.5px; }
.empty__mascot { margin-bottom: var(--s-3); }
.empty__say { margin: var(--s-3) 0 0; font-size: 13px; color: var(--text-3); }
.search__hint { padding: var(--s-7) 0; text-align: center; font-size: 13.5px; }

.zero { display: grid; gap: var(--s-3); margin-bottom: var(--s-6); }
.zero__tags { display: flex; flex-wrap: wrap; gap: 6px; }
.tagchip {
  display: inline-flex; align-items: center; gap: 5px;
  height: var(--h-sm); padding: 0 12px; white-space: nowrap;
  background: var(--surface); border: 0; border-radius: var(--r-pill);
  box-shadow: 0 0 0 1px var(--line);
  font-size: 13px; font-weight: 500; color: var(--text-2); cursor: pointer;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.tagchip:hover { color: var(--text); box-shadow: 0 0 0 1px var(--line-strong); }
.tagchip__n { font-size: 11px; color: var(--text-3); font-variant-numeric: tabular-nums; }

.also { display: grid; gap: var(--s-3); margin-top: var(--s-6); }
.also__title { font-size: 14px; font-weight: 600; }
.zero .also__title { margin: 0; }
.page--search .zero + .also { margin-top: 0; }
.search__hidden { margin: 0 0 var(--s-3); font-size: 13px; }
.search__hidden a { color: inherit; text-decoration: underline dashed; text-underline-offset: 3px; }
</style>
