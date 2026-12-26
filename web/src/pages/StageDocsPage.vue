<script setup lang="ts">
/**
 * 舞台 API：總覽（/developers/stage）與各主題（/developers/stage/<主題>）。
 *
 * 內容由工具產生，不在這裡改（docs/stage），這頁負責目錄、搜尋與固定連結。搜尋第一次用到時才載入全部主題，
 * 有輸入時結果取代正文；選了結果就回到正文並捲到那一項。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import NotFoundPage from "@/pages/NotFoundPage.vue";
import { pageTitle } from "@/lib/i18n";
import { developerLocale } from "@/lib/developer-docs";
import type { TocItem } from "@/lib/markdown-toc";
import { useLocalePath } from "@/lib/use-locale";
import { excerpt, loadStageTopic, renderStageTopic, searchStage, stageDocLocale, stageEntries, stageTopics, type StageHit } from "@/lib/stage-docs";

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
const source = computed(() => stageDocLocale(locale.value));
const topics = computed(() => stageTopics(source.value));
const topicId = computed(() => String(route.params.topic ?? ""));
const topic = computed(() => topics.value.find((item) => item.id === topicId.value));
const missing = computed(() => !!topicId.value && !topic.value);
const translated = computed(() => developerLocale(locale.value) === source.value);

const { lp } = useLocalePath();
const pathOf = (id: string) => lp(id ? `/developers/stage/${id}` : "/developers/stage");

const page = shallowRef<{ html: string; toc: TocItem[] } | null>(null);
const loadError = ref(false);
const article = ref<HTMLElement | null>(null);
const tocOpen = ref(true);
const narrow = () => !!window.matchMedia?.("(max-width: 900px)").matches;
const activeId = ref("");
let observer: IntersectionObserver | undefined;
const query = ref("");
/** 開始搜尋時讀到哪裡：清掉搜尋就回到那裡，選了結果則不回。 */
let leftAt = -1;
let generation = 0;

function observeHeadings() {
  observer?.disconnect();
  const headings = [...(article.value?.querySelectorAll<HTMLElement>("h2[id], h3[id]") ?? [])];
  if (!headings.length || typeof IntersectionObserver === "undefined") return;
  observer = new IntersectionObserver((entries) => {
    const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (hit) activeId.value = (hit.target as HTMLElement).id;
  }, { rootMargin: "-72px 0px -70% 0px", threshold: 0 });
  for (const heading of headings) observer.observe(heading);
}

function scrollToHash() {
  let id = route.hash.slice(1);
  try { id = decodeURIComponent(id); } catch { /* 壞掉的錨點對不到任何標題 */ }
  const target = id ? document.getElementById(id) : null;
  if (target && article.value?.contains(target)) target.scrollIntoView();
}

watch([topicId, source, () => locale.value], async () => {
  const current = ++generation;
  document.title = pageTitle(topic.value ? `${topic.value.title} · ${t("developers.stage.title")}` : t("developers.stage.title"));
  loadError.value = false;
  activeId.value = "";
  page.value = null;
  if (!topic.value) return;
  try {
    const text = await loadStageTopic(source.value, topic.value.id);
    if (current !== generation) return;
    page.value = renderStageTopic(text, t("readme.code.copy"), pathOf);
    await nextTick();
    if (current !== generation) return;
    observeHeadings();
    scrollToHash();
  } catch {
    if (current === generation) loadError.value = true;
  }
}, { immediate: true });
// 換主題、換小節、按返回都回到正文；搜尋結果蓋著的時候換了網址，看起來會像沒反應
watch(() => route.fullPath, () => {
  leftAt = -1;
  query.value = "";
  // 手機的目錄蓋在正文上，選好就收起來
  if (narrow()) tocOpen.value = false;
  void nextTick(scrollToHash);
});

const copyStatus = ref("");
async function copyCode(button: HTMLElement) {
  const code = button.parentElement?.querySelector("code")?.textContent ?? "";
  let done = true;
  try { await navigator.clipboard.writeText(code); } catch { done = false; }
  copyStatus.value = button.textContent = t(done ? "readme.code.copied" : "readme.code.copyFailed");
  window.setTimeout(() => { button.textContent = t("readme.code.copy"); copyStatus.value = ""; }, 1600);
}

/** 主題之間的連結在站內換頁，不重新載入。 */
function onArticleClick(event: MouseEvent) {
  const copy = (event.target as HTMLElement).closest?.<HTMLElement>(".stage-copy");
  if (copy) return void copyCode(copy);
  const href = (event.target as HTMLElement).closest?.("a")?.getAttribute("href") ?? "";
  if (!href.startsWith(`${pathOf("")}/`) || event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
  event.preventDefault();
  void router.push(href);
}

const typed = computed(() => query.value.trim());
const entries = shallowRef<{ source: string; items: StageHit[] } | null>(null);
const searchFailed = ref(false);
async function prepareSearch() {
  const wanted = source.value;
  if (entries.value?.source === wanted) return;
  searchFailed.value = false;
  try {
    const all = await Promise.all(topics.value.map(async (item) => stageEntries(item, await loadStageTopic(wanted, item.id))));
    if (wanted === source.value) entries.value = { source: wanted, items: all.flat() };
  } catch { searchFailed.value = true; }
}
watch([typed, source], ([q]) => { if (q) void prepareSearch(); });
watch(typed, (now, was) => {
  if (now && !was) {
    leftAt = window.scrollY;
    if (narrow()) tocOpen.value = false;
    void nextTick(() => window.scrollTo(0, 0));
  } else if (!now && leftAt >= 0) {
    const back = leftAt;
    leftAt = -1;
    void nextTick(() => window.scrollTo(0, back));
  }
});
const hits = computed(() => (entries.value?.source === source.value ? searchStage(entries.value.items, typed.value) : null));
const hitPath = (hit: StageHit) => pathOf(hit.topic) + (hit.id ? `#${hit.id}` : "");
/** 結果就是目前的網址時路由不會變，自己收起搜尋；開新分頁時留著。 */
function openHit(event: MouseEvent) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
  leftAt = -1;
  query.value = "";
  void nextTick(scrollToHash);
}

onMounted(() => { if (narrow()) tocOpen.value = false; });
onBeforeUnmount(() => { generation++; observer?.disconnect(); });
const reload = () => window.location.reload();
</script>

<template>
  <NotFoundPage v-if="missing" />
  <div v-else class="page page--doc">
    <div class="doc-layout">
      <aside class="toc stage-toc">
        <label class="stage-search">
          <span class="sr-only">{{ $t("developers.stage.search") }}</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4" /></svg>
          <input v-model="query" type="search" autocomplete="off" class="input" maxlength="64" :placeholder="$t('developers.stage.search')" data-testid="stage-search" @focus="prepareSearch" @keydown.esc="query = ''" />
        </label>
        <details class="toc__fold" :open="tocOpen" @toggle="tocOpen = ($event.target as HTMLDetailsElement).open">
          <summary class="toc__title eyebrow"><span class="stage-toc__wide">{{ $t("developers.stage.title") }}</span><span class="stage-toc__narrow">{{ $t("developers.stage.topics") }}</span></summary>
          <nav :aria-label="$t('developers.stage.title')">
            <ul class="toc__list">
              <li class="toc__item--h2" :class="{ 'toc__item--on': !topic }"><RouterLink :to="pathOf('')" class="toc__link">{{ $t("developers.stage.overview") }}</RouterLink></li>
              <li v-for="item in topics" :key="item.id" class="toc__item--h2" :class="{ 'toc__item--on': item.id === topicId }">
                <RouterLink :to="pathOf(item.id)" class="toc__link">{{ item.title }}</RouterLink>
                <ul v-if="item.id === topicId && page" class="stage-sections">
                  <li v-for="section in page.toc" :key="section.id" :class="[`stage-section--h${section.level}`, { 'toc__item--on': activeId === section.id }]">
                    <a :href="`#${section.id}`" class="toc__link">{{ section.text }}</a>
                  </li>
                </ul>
              </li>
            </ul>
          </nav>
          <a :href="topic ? `${pathOf(topic.id)}.md` : `${pathOf('')}-full.md`" class="toc__source subtle">{{ $t(topic ? "developers.stage.markdown" : "developers.stage.markdownAll") }}</a>
        </details>
      </aside>

      <div class="doc-body">
        <section v-if="typed" class="doc" :aria-label="$t('developers.stage.results')" aria-live="polite">
          <p v-if="searchFailed" class="subtle">{{ $t("developers.loadError") }}</p>
          <p v-else-if="hits && !hits.length" class="subtle">{{ $t("developers.stage.noResults", { q: typed }) }}</p>
          <ul v-else-if="hits" class="stage-list">
            <li v-for="hit in hits" :key="`${hit.topic}#${hit.id}`">
              <RouterLink :to="hitPath(hit)" class="stage-card" @click="openHit">
                <strong>{{ hit.title }}</strong>
                <span class="stage-card__topic">{{ hit.topicTitle }}</span>
                <span class="subtle">{{ excerpt(hit.text, typed) }}</span>
              </RouterLink>
            </li>
          </ul>
        </section>
        <div v-show="!typed">
          <span class="sr-only" role="status">{{ copyStatus }}</span>
          <p v-if="!translated" class="subtle stage-note">{{ $t("developers.stage.languages") }}</p>
          <div v-if="loadError" role="alert">
            <p>{{ $t("developers.loadError") }}</p>
            <button type="button" class="btn" @click="reload">{{ $t("developers.reload") }}</button>
          </div>
          <article v-else-if="topic && page" ref="article" class="doc doc--md" @click="onArticleClick" v-html="page.html" />
          <p v-else-if="topic" class="subtle" role="status">{{ $t("developers.loading") }}</p>
          <article v-else class="doc">
            <h1>{{ $t("developers.stage.title") }}</h1>
            <p>{{ $t("developers.stage.lead") }}</p>
            <ul class="stage-list">
              <li v-for="item in topics" :key="item.id">
                <RouterLink :to="pathOf(item.id)" class="stage-card"><strong>{{ item.title }}</strong><span class="subtle">{{ item.summary.replace(/`/g, "") }}</span></RouterLink>
              </li>
            </ul>
          </article>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped src="./doc-page.css"></style>
<style scoped>
.stage-note { margin: 0 0 var(--s-4); }
@media (min-width: 901px) { .stage-toc__narrow { display: none; } }
.stage-search { position: relative; display: block; margin-bottom: var(--s-4); }
.stage-search svg { position: absolute; left: 12px; top: 50%; translate: 0 -50%; color: var(--text-3); pointer-events: none; }
.stage-search .input { width: 100%; padding-left: 36px; }
.stage-sections { list-style: none; margin: 0 0 var(--s-2); padding: 0; }
.stage-sections .toc__link { padding-left: 24px; font-size: 12.5px; }
.stage-section--h3 .toc__link { padding-left: 36px; font-size: 12px; color: var(--text-3); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.stage-section--h3.toc__item--on .toc__link { color: var(--accent-text); }
.stage-list.stage-list { list-style: none; margin: var(--s-4) 0 0; padding: 0; display: grid; gap: var(--s-2); }
.stage-card.stage-card { display: grid; gap: 2px; padding: var(--s-3) var(--s-4); border-radius: var(--r-md); background: var(--surface); box-shadow: 0 0 0 1px var(--line); color: var(--text); text-decoration: none; line-height: 1.6; overflow-wrap: anywhere; }
.stage-card:hover { box-shadow: 0 0 0 1px var(--border-strong); }
.stage-card__topic { font-size: 12px; color: var(--text-3); }
.doc :deep(pre code.language-ts) { white-space: pre-wrap; overflow-wrap: anywhere; }
.doc :deep(h3) { font-size: 20px; margin: var(--s-6) 0 var(--s-3); padding-top: var(--s-5); border-top: 1px solid var(--line); }
.doc :deep(h2 + h3) { margin-top: var(--s-5); padding-top: 0; border-top: 0; }
.doc :deep(h3 code) { font-size: 1em; padding: 0; background: none; box-shadow: none; color: var(--text); overflow-wrap: anywhere; }
.doc :deep(h4) { font-size: 14px; font-weight: 600; margin: var(--s-5) 0 var(--s-2); color: var(--text-2); }
.doc :deep(.stage-code) { position: relative; }
.doc :deep(.stage-code pre) { padding-top: 44px; }
.doc :deep(.stage-copy) { position: absolute; top: 6px; right: 6px; }
.doc :deep(tr[id]) { scroll-margin-top: calc(var(--header-h) + var(--s-4)); }
.doc :deep(tr:target td), .doc :deep(tr:target:nth-child(even) td) { background: var(--accent-tint); }
@media (max-width: 900px) {
  /* 主題很長：搜尋和目錄固定在頁首下面一列，讀到哪裡都能換主題；打開的目錄蓋在正文上、在自己裡面捲，列高固定，正文不會跟著移動 */
  .stage-toc { position: sticky; top: calc(var(--header-h) + env(safe-area-inset-top, 0px)); z-index: 2; display: flex; flex-wrap: wrap; align-content: flex-start; gap: var(--s-2); height: calc(var(--h-lg) + 2 * var(--s-2)); overflow: visible; margin: 0 calc(-1 * var(--s-4)); padding: var(--s-2) var(--s-4); }
  /* 跟頁首同一層玻璃；放在偽元素上，免得模糊把打開的目錄關在這一列裡 */
  .stage-toc::before { content: ""; position: absolute; inset: 0; z-index: -1; background: color-mix(in srgb, var(--surface) 84%, transparent); -webkit-backdrop-filter: blur(14px) saturate(1.5); backdrop-filter: blur(14px) saturate(1.5); box-shadow: 0 1px 0 var(--line); }
  .stage-search { flex: 1 1 0; min-width: 0; margin: 0; }
  .stage-search .input { height: var(--h-lg); font-size: 16px; }
  .stage-toc .toc__fold { flex: none; padding: 0; }
  .stage-toc .toc__fold > summary { min-height: var(--h-lg); gap: var(--s-2); margin: 0; padding: 0 var(--s-4); white-space: nowrap; }
  .stage-toc .toc__fold[open] { flex: 1 1 100%; max-height: calc(100dvh - var(--header-h) - env(safe-area-inset-top, 0px) - 96px); overflow-y: auto; overscroll-behavior: contain; padding-bottom: var(--s-4); }
  .stage-toc .toc__fold[open] > :not(summary) { margin-inline: var(--s-4); }
  .stage-toc .toc__link { padding-block: 10px; }
  .stage-toc__wide { display: none; }
  .doc :deep(h2), .doc :deep(h3), .doc :deep(tr[id]) { scroll-margin-top: calc(var(--header-h) + env(safe-area-inset-top, 0px) + var(--h-lg) + var(--s-6)); }
  .doc--md :deep(td:first-child), .doc--md :deep(th:first-child) { white-space: normal; }
  .doc--md :deep(td:first-child code) { overflow-wrap: normal; word-break: normal; }
  .doc--md :deep(th), .doc--md :deep(td) { padding: 8px; }
  /* 四欄以上擠在手機寬度會變成一行兩三個字：撐開，讓表格自己左右捲 */
  .doc--md :deep(tr:has(> :nth-child(4)) > *) { min-width: 8.5em; }
}
</style>
