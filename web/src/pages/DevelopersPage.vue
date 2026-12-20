<script setup lang="ts">
/**
 * 開發者文件：總覽（依介面語言載入）加社群與接入兩份 API 參考。
 *
 * 文件住在倉庫裡、跟程式碼同一次提交改（test/developers-page.test.ts 守著），這頁只是它的視窗——
 * 不另外維護一份站上的版本。左邊是目錄：總覽的 h2／h3，接著參考的每個分組與端點；
 * 捲到哪一節就亮哪一條；窄螢幕時目錄收成頂端一個可展開的區塊。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import communitySpec from "../../../docs/community-openapi.json";
import integrationSpec from "../../../docs/integration-openapi.json";
import ApiReference from "@/components/ApiReference.vue";
import { pageTitle } from "@/lib/i18n";
import { renderDoc, type TocItem } from "@/lib/markdown-toc";
import { groupByTag, type OpenApiDocument } from "@/lib/openapi";
import { SITE } from "@/lib/site";

import { apiDocCopy, developerLocale, documentTranslator, ENGLISH_DEVELOPER_COPY, loadDeveloperCopy, mapDocumentation } from '@/lib/developer-docs';

const { t, locale } = useI18n();
const content = shallowRef(ENGLISH_DEVELOPER_COPY);
const ready = ref(developerLocale(locale.value) === 'en');
const loadError = ref(false);
const copy = computed(() => apiDocCopy(t));
const translate = computed(() => documentTranslator(content.value.dictionary));
const sources = [
  { id: "community", title: "Hearthroom Community API", file: "community-openapi.json", doc: communitySpec as unknown as OpenApiDocument },
  { id: "integration", title: "Service integration API", file: "integration-openapi.json", doc: integrationSpec as unknown as OpenApiDocument },
];
const references = computed(() => sources.map(reference => ({
  ...reference, title: translate.value(reference.title), doc: mapDocumentation(reference.doc, translate.value),
})));
const rendered = computed(() => renderDoc(content.value.overview));
const sourceUrl = (file: string) => `${SITE.repoUrl}/blob/main/docs/${file}`;

/** Each reference owns its anchors, including shared tag names and security sections. */
const toc = computed<TocItem[]>(() => {
  const items: TocItem[] = [...rendered.value.toc];
  for (const reference of references.value) {
    const { id, title, doc } = reference;
    items.push({ level: 2, id: `${id}-api`, text: title });
    for (const g of groupByTag(doc)) {
      items.push({ level: 2, id: `${id}-tag-${g.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, text: translate.value(g.name) });
      for (const e of g.endpoints) items.push({ level: 3, id: `${id}-${e.id}`, text: `${e.method.toUpperCase()} ${e.path}` });
    }
    if (Object.keys(doc).some((k) => k.startsWith("x-"))) items.push({ level: 2, id: `${id}-notes`, text: copy.value.notes });
    items.push({ level: 2, id: `${id}-security-schemes`, text: copy.value.security });
  }
  return items;
});

const article = ref<HTMLElement | null>(null);
/** 目錄預設展開；窄螢幕例外——一百多條目錄會把第一屏全占掉 */
const tocOpen = ref(true);
const activeId = ref("");
let observer: IntersectionObserver | undefined;

let generation = 0;
async function observeHeadings() {
  observer?.disconnect();
  await nextTick();
  const headings = [...(article.value?.querySelectorAll<HTMLElement>("h2[id], h3[id]") ?? [])];
  if (!headings.length || typeof IntersectionObserver === "undefined") return;
  observer = new IntersectionObserver(
    (entries) => {
      const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (hit) activeId.value = (hit.target as HTMLElement).id;
    },
    { rootMargin: "-72px 0px -70% 0px", threshold: 0 },
  );
  for (const heading of headings) observer.observe(heading);
}
watch(locale, async code => {
  const current = ++generation;
  ready.value = false;
  loadError.value = false;
  document.title = pageTitle(t("developers.title"));
  try {
    const loaded = await loadDeveloperCopy(code);
    if (current !== generation) return;
    content.value = loaded;
    activeId.value = "";
    ready.value = true;
    await observeHeadings();
    if (current !== generation) return;
    // A lazy locale chunk can finish after the browser's initial hash navigation.
    let id = location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch { /* A malformed hash has no matching heading. */ }
    const target = id ? document.getElementById(id) : null;
    if (target && article.value?.contains(target)) target.scrollIntoView();
  } catch {
    if (current === generation) loadError.value = true;
  }
}, { immediate: true });
onMounted(() => {
  if (window.matchMedia?.("(max-width: 900px)").matches) tocOpen.value = false;
  if (ready.value) void observeHeadings();
});
onBeforeUnmount(() => { generation++; observer?.disconnect(); });
const reload = () => window.location.reload();

</script>

<template>
  <div class="page page--doc">
    <div v-if="loadError" class="doc-load" role="alert">
      <p>{{ t("developers.loadError") }}</p>
      <button type="button" class="btn" @click="reload">{{ t("developers.reload") }}</button>
    </div>
    <p v-else-if="!ready" class="subtle" role="status">{{ t("developers.loading") }}</p>
    <div v-else class="doc-layout">
      <aside class="toc">
        <details class="toc__fold" :open="tocOpen">
          <summary class="toc__title eyebrow">{{ $t("developers.toc") }}</summary>
          <nav :aria-label="$t('developers.toc')">
            <ul class="toc__list">
              <li v-for="item in toc" :key="item.id" :class="[`toc__item--h${item.level}`, { 'toc__item--on': activeId === item.id }]">
                <a :href="`#${item.id}`" class="toc__link">{{ item.text }}</a>
              </li>
            </ul>
          </nav>
          <a v-for="reference in references" :key="reference.id" :href="sourceUrl(reference.file)" target="_blank" rel="noopener" class="toc__source subtle">{{ reference.title }} · {{ $t("developers.source") }}</a>
          <!-- 給幫作者看文件的 AI：站點索引在 /llms.txt（這一頁本身也有 .md 孿生檔，在 <head> 裡） -->
          <a href="/llms.txt" class="toc__source subtle">{{ $t("developers.agents") }}</a>
        </details>
      </aside>

      <div ref="article" class="doc-body">
        <article class="doc doc--md" v-html="rendered.html" />
        <section v-for="reference in references" :key="reference.id" class="doc doc--ref">
          <h2 :id="`${reference.id}-api`">{{ reference.title }}</h2>
          <p class="subtle">{{ t("developers.referenceIntro", { version: reference.doc.info.version, count: Object.keys(reference.doc.paths).length }) }}</p>
          <ApiReference :doc="reference.doc" :copy="copy" :translate="translate" :id-prefix="`${reference.id}-`" />
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page--doc { max-width: 1180px; }
.doc-layout { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: var(--s-7); align-items: start; }

/* ---- 目錄 ---- */
.toc { position: sticky; top: calc(var(--header-h) + var(--s-4)); max-height: calc(100vh - var(--header-h) - var(--s-6)); overflow-y: auto; }
.toc__fold > summary { list-style: none; cursor: default; }
.toc__fold > summary::-webkit-details-marker { display: none; }
.toc__title { margin: 0 0 var(--s-2); padding-left: 12px; }
.toc__list { list-style: none; margin: 0; padding: 0; border-left: 1px solid var(--line); }
.toc__link {
  display: block; padding: 4px 12px; margin-left: -1px; border-left: 2px solid transparent;
  font-size: 13px; line-height: 1.4; color: var(--text-2);
  transition: color var(--dur) var(--ease), border-color var(--dur) var(--ease);
  overflow-wrap: anywhere;
}
.toc__item--h3 .toc__link { padding-left: 24px; font-size: 12px; color: var(--text-3); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.toc__link:hover { color: var(--text); }
.toc__item--on > .toc__link { color: var(--accent-text); border-left-color: var(--accent); font-weight: 600; }
.toc__source { display: block; margin-top: var(--s-4); padding-left: 12px; }

/* ---- 正文（表格樣式只給 Markdown 總覽：參考區的欄位表自己排版，display:block 會把它壓成一字一行） ---- */
.doc-body { min-width: 0; }
.page--doc:lang(ko) { word-break: keep-all; }
.doc { max-width: 80ch; font-size: 15px; }
.doc--ref { max-width: none; margin-top: var(--s-6); }
.doc :deep(h1) { font-size: clamp(24px, 3vw, 32px); line-height: 1.25; margin: 0 0 var(--s-4); letter-spacing: -0.01em; }
.doc :deep(h2), .doc--ref > h2 { font-size: 20px; line-height: 1.3; margin: var(--s-7) 0 var(--s-3); padding-top: var(--s-4); border-top: 1px solid var(--line); scroll-margin-top: calc(var(--header-h) + var(--s-4)); }
.doc :deep(h3) { font-size: 16px; margin: var(--s-5) 0 var(--s-2); scroll-margin-top: calc(var(--header-h) + var(--s-4)); }
.doc :deep(h1:first-child) { margin-top: 0; }
.doc :deep(p) { margin: 0 0 var(--s-3); line-height: 1.8; }
.doc :deep(ul), .doc :deep(ol) { margin: 0 0 var(--s-3); padding-left: 1.4em; }
.doc :deep(li) { line-height: 1.8; margin: 2px 0; }
.doc :deep(a) { color: var(--accent-text); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: color-mix(in srgb, var(--accent) 45%, transparent); }
.doc :deep(a:hover) { text-decoration-color: currentColor; }
.doc :deep(strong) { font-weight: 600; }
.doc :deep(code) { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.88em; padding: 1px 6px; border-radius: 5px; background: var(--surface-2); box-shadow: 0 0 0 1px var(--line); }
.doc :deep(pre) { margin: 0 0 var(--s-4); padding: var(--s-3) var(--s-4); overflow-x: auto; border-radius: var(--r-md); background: var(--surface-2); box-shadow: 0 0 0 1px var(--line); font-size: 13px; line-height: 1.6; }
.doc :deep(pre code) { padding: 0; background: none; box-shadow: none; font-size: inherit; }
.doc :deep(blockquote) { margin: 0 0 var(--s-3); padding: var(--s-2) var(--s-4); border-left: 3px solid var(--accent); background: var(--accent-tint); border-radius: 0 var(--r-sm) var(--r-sm) 0; color: var(--text-2); }
.doc :deep(hr) { border: 0; border-top: 1px solid var(--line); margin: var(--s-6) 0; }
.doc--md :deep(table) { display: block; overflow-x: auto; border-collapse: collapse; width: 100%; font-size: 13.5px; margin: var(--s-2) 0 var(--s-4); }
.doc--md :deep(th), .doc--md :deep(td) { padding: 8px 12px; border: 1px solid var(--line); text-align: left; vertical-align: top; line-height: 1.6; }
.doc--md :deep(th) { background: var(--surface-2); font-weight: 600; }
.doc--md :deep(td:first-child), .doc--md :deep(th:first-child) { white-space: nowrap; }
.doc--md :deep(td:first-child code) { white-space: normal; overflow-wrap: anywhere; }
.doc--md :deep(tr:nth-child(even) td) { background: color-mix(in srgb, var(--surface-2) 45%, transparent); }

@media (max-width: 900px) {
  .doc-layout { grid-template-columns: minmax(0, 1fr); gap: var(--s-4); }
  .toc { position: static; max-height: none; }
  .toc__fold { padding: var(--s-3) var(--s-4); background: var(--surface); border-radius: var(--r-lg); box-shadow: 0 0 0 1px var(--line); }
  .toc__fold > summary { cursor: pointer; padding-left: 0; display: flex; align-items: center; justify-content: space-between; }
  .toc__fold > summary::after { content: ""; width: 8px; height: 8px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(-45deg); transition: transform var(--dur) var(--ease); }
  .toc__fold[open] > summary::after { transform: rotate(45deg); }
  .toc__fold:not([open]) .toc__title { margin-bottom: 0; }
  .toc__source { padding-left: 0; }
}
</style>
