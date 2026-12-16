<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import AddSourceDialog from "@/components/AddSourceDialog.vue";
import ComponentTile from "@/components/ComponentTile.vue";
import SourceGuideDialog from "@/components/SourceGuideDialog.vue";
import { ApiError } from "@/lib/api";
import { confirmDialog } from "@/lib/confirm";
import {
  COMPONENT_KINDS, ENGINES, GAMES_PATH, fetchComponents, fetchMySources, fetchOtherSourceComponents, removeSource,
  sourceCommand, sourcePagePath, sourceReadError, type ComponentItem, type ComponentKind, type Engine, type OtherSource, type PlatformSource,
} from "@/lib/games";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";

/**
 * 組件目錄（/games/components，ui.md §3）。
 * - 種類一排、源一排（全部源、官方源、社群源、其他源；其他源再展開成自己加的各個源）、引擎選單。
 *   窄螢幕（<600）源那一排換成一個選單，「＋ 新增源」放在選單最後一項。
 * - 選了單一個源，上面多一塊源的說明（官方／社群：說明＋源頁＋提交組件；其他源：倉庫、分享、移除）。
 * - 其他源是使用者自己加的 GitHub 倉庫，一個讀不到只影響它自己，其他照常列出。
 * - 條件都寫進網址：?kind=&src=&engine=。src 是 official、community、other，或 gh:擁有者/倉庫。
 */
const PAGE = 60;
const route = useRoute();
const router = useRouter();
const { locale, lp } = useLocalePath();
const { t } = useI18n();
const session = useSession();

type SrcSel = "all" | PlatformSource | "other" | { owner: string; repo: string };
const kind = computed<ComponentKind | undefined>(() => (COMPONENT_KINDS as readonly string[]).includes(String(route.query.kind)) ? route.query.kind as ComponentKind : undefined);
const engine = computed<Engine | undefined>(() => (ENGINES as readonly string[]).includes(String(route.query.engine)) ? route.query.engine as Engine : undefined);
const srcSel = computed<SrcSel>(() => {
  const s = String(route.query.src ?? "");
  if (s === "official" || s === "community" || s === "other") return s;
  const m = /^gh:([^/]+)\/([^/]+)$/.exec(s);
  return m ? { owner: m[1]!, repo: m[2]! } : "all";
});
const srcKey = (s: SrcSel) => typeof s === "string" ? s : `gh:${s.owner}/${s.repo}`;
const sameSource = (a: OtherSource, s: SrcSel) => typeof s !== "string" && a.owner === s.owner && a.repo === s.repo;

const sources = ref<OtherSource[]>([]);
const platform = ref<ComponentItem[]>([]);
const others = ref<ComponentItem[]>([]);
const failures = ref<{ source: OtherSource; key: string; retry: boolean }[]>([]);
const loading = ref(true);
const error = ref(false);
let generation = 0;

const selectedOther = computed(() => sources.value.find((s) => sameSource(s, srcSel.value)) ?? null);
const othersInScope = computed(() => {
  const s = srcSel.value;
  if (s === "official" || s === "community") return [];
  if (s === "all" || s === "other") return sources.value;
  return sources.value.filter((x) => sameSource(x, s));
});

async function readAll<T>(read: (offset: number) => Promise<{ items: T[]; hasNext: boolean }>): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0, i = 0; i < 5; i++) {
    const page = await read(offset);
    out.push(...page.items);
    if (!page.hasNext || !page.items.length) break;
    offset += page.items.length;
  }
  return out;
}

async function load() {
  const id = ++generation;
  loading.value = true;
  error.value = false;
  failures.value = [];
  // 組件與源的接口只認五語代碼（zh-Hant、zh-Hans…），收到 zh 會當成不認得的語言退回英文，所以送介面語言而不是卡片用的 contentLang
  const lang = locale.value;
  const s = srcSel.value;
  try {
    const token = (session.me ? await session.accessToken() : null) ?? "";
    // 自己的源讀失敗不拖垮官方與社群目錄：沿用上次的清單（第一次就是空的）
    const mine = token ? await fetchMySources(token).then((r) => r.items, () => sources.value) : [];
    if (id !== generation) return;
    sources.value = mine;
    const wantPlatform = s === "all" || s === "official" || s === "community";
    const platformRead = wantPlatform
      ? readAll((offset) => fetchComponents({ ...(s === "all" ? {} : { source: s }), kind: kind.value, engine: engine.value, lang, offset, limit: PAGE }))
      : Promise.resolve([]);
    const scope = othersInScope.value;
    const otherReads = scope.map((src) => src.status === "blocked"
      ? Promise.reject(new ApiError(403, "", "source_blocked"))
      : fetchOtherSourceComponents(src, { kind: kind.value, engine: engine.value, lang }, token));
    const [p, ...rest] = await Promise.allSettled([platformRead, ...otherReads]);
    if (id !== generation) return;
    if (p!.status === "rejected") throw p!.reason;
    platform.value = p!.value as ComponentItem[];
    others.value = rest.flatMap((r) => r.status === "fulfilled" ? r.value as ComponentItem[] : []);
    failures.value = rest.flatMap((r, i) => r.status === "rejected" ? [{ source: scope[i]!, ...sourceReadError(r.reason instanceof ApiError ? r.reason.code : "") }] : []);
  } catch {
    if (id === generation) { error.value = true; platform.value = []; others.value = []; }
  } finally {
    if (id === generation) loading.value = false;
  }
}
watch(() => [srcKey(srcSel.value), kind.value, engine.value, locale.value, session.me?.accountNumId ?? null], load, { immediate: true });

const items = computed(() => [...platform.value, ...others.value]);
const showSource = computed(() => srcSel.value === "all" || srcSel.value === "other");
const filtered = computed(() => !!kind.value || !!engine.value);
/** 手機上分類列要橫向捲動：從網址帶分類進來時，選中的那格捲進視窗；block 用 nearest，不帶著整頁捲。 */
const kindRow = ref<HTMLElement | null>(null);
watch([kind, kindRow], () => {
  kindRow.value?.querySelector<HTMLElement>(".kindchip.is-on")?.scrollIntoView({ inline: "nearest", block: "nearest" });
}, { flush: "post" });
/** 全空：官方源、社群源都還沒有組件，也沒加任何源，也沒篩選——整頁只放一塊說明 */
const emptyAll = computed(() => !loading.value && !error.value && srcSel.value === "all" && !filtered.value && !items.value.length && !sources.value.length);
const singleFailure = computed(() => typeof srcSel.value !== "string" ? failures.value[0] ?? null : null);

function navigate(patch: Record<string, string | undefined>) {
  const next: Record<string, string | string[]> = { ...(route.query as Record<string, string | string[]>) };
  for (const [k, v] of Object.entries(patch)) { if (v === undefined || v === "" || v === "all") delete next[k]; else next[k] = v; }
  void router.push({ query: next });
}
const setSource = (s: SrcSel) => navigate({ src: srcKey(s) });

const adding = ref(false);
const guiding = ref(false);
const announce = ref("");
function onAdded(source: OtherSource) {
  adding.value = false;
  announce.value = t("games.src.add.ok", { name: source.name });
  if (sameSource(source, srcSel.value)) void load();
  else setSource({ owner: source.owner, repo: source.repo });
}
function onSelect(e: Event) {
  const el = e.target as HTMLSelectElement;
  if (el.value === "__add") { el.value = srcKey(srcSel.value); adding.value = true; return; }
  navigate({ src: el.value });
}

async function remove(source: OtherSource) {
  const ok = await confirmDialog({ title: t("games.src.remove.title"), message: `${source.name}\n${t("games.src.remove.body")}`, confirmText: t("games.src.remove.ok"), danger: true });
  if (!ok) return;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("signed_out");
    await removeSource(source.owner, source.repo, token);
    navigate({ src: "other" });
    if (srcSel.value === "other") void load();
  } catch {
    await confirmDialog({ message: t("games.src.removeFail"), single: true });
  }
}

const copied = ref<"" | "link" | "cmd">("");
let copyTimer = 0;
async function copy(kindOf: "link" | "cmd", source: OtherSource) {
  const text = kindOf === "link"
    ? new URL(lp(sourcePagePath({ kind: "other", owner: source.owner, repo: source.repo, name: source.name })), location.origin).href
    : sourceCommand(source.owner, source.repo);
  try { await navigator.clipboard.writeText(text); } catch { window.prompt("", text); return; }
  copied.value = kindOf;
  clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => { copied.value = ""; }, 1600);
}
const platformPanel = computed(() => srcSel.value === "official" || srcSel.value === "community" ? srcSel.value : null);
</script>

<template>
  <div class="page comps-page">
    <nav class="crumb" :aria-label="$t('games.comp.crumb.games')">
      <RouterLink :to="lp(GAMES_PATH)">{{ $t("games.comp.crumb.games") }}</RouterLink>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
      <span aria-current="page">{{ $t("games.comp.title") }}</span>
    </nav>
    <header class="zone-head">
      <h1>{{ $t("games.comp.title") }}</h1>
      <p class="lede">{{ $t("games.comp.lede") }}</p>
    </header>
    <p class="sr-only" role="status">{{ announce }}</p>

    <section v-if="emptyAll" class="comps-empty panel">
      <img class="comps-empty__img" src="/mascot/chuchu-sleep.webp" alt="" width="120" height="120" />
      <h2 class="comps-empty__title">{{ $t("games.comp.emptyAll.title") }}</h2>
      <p class="comps-empty__body">{{ $t("games.comp.emptyAll.body") }}</p>
      <div class="comps-empty__act"><RouterLink class="btn btn--primary btn--lg" :to="lp(GAMES_PATH)">{{ $t("games.comp.emptyAll.cta") }}</RouterLink></div>
    </section>

    <template v-else>
      <div ref="kindRow" class="kindrow" role="group" :aria-label="$t('games.comp.title')">
        <button type="button" class="kindchip" :class="{ 'is-on': !kind }" :aria-pressed="!kind" @click="navigate({ kind: undefined })">{{ $t("games.comp.kind.all") }}</button>
        <button v-for="k in COMPONENT_KINDS" :key="k" type="button" class="kindchip" :class="{ 'is-on': kind === k }" :aria-pressed="kind === k" @click="navigate({ kind: k })">{{ $t(`games.comp.kind.${k}`) }}</button>
      </div>

      <!-- 窄螢幕：源收成一個選單 -->
      <label class="srcsel">
        <span class="srcsel__lab">{{ $t("games.src.label") }}</span>
        <select :value="srcKey(srcSel)" @change="onSelect">
          <option value="all">{{ $t("games.src.all") }}</option>
          <option value="official">{{ $t("games.src.official") }}</option>
          <option value="community">{{ $t("games.src.community") }}</option>
          <optgroup :label="$t('games.src.other')">
            <option value="other">{{ $t("games.src.otherAll") }}</option>
            <option v-for="s in sources" :key="`${s.owner}/${s.repo}`" :value="`gh:${s.owner}/${s.repo}`">{{ s.name }}</option>
          </optgroup>
          <option value="__add">＋ {{ $t("games.src.add") }}</option>
        </select>
      </label>
      <div class="srcrow" role="group" :aria-label="$t('games.src.label')">
        <div class="srcrow__scroll">
          <span class="srcrow__label">{{ $t("games.src.label") }}</span>
          <button v-for="s in (['all', 'official', 'community'] as const)" :key="s" type="button" class="kindchip" :class="{ 'is-on': srcSel === s }" :aria-pressed="srcSel === s" @click="setSource(s)">{{ $t(`games.src.${s}`) }}</button>
          <button type="button" class="kindchip" :class="{ 'is-on': srcSel === 'other' || typeof srcSel !== 'string' }" :aria-pressed="srcSel === 'other' || typeof srcSel !== 'string'" @click="setSource('other')">{{ $t("games.src.other") }}</button>
        </div>
        <button type="button" class="kindchip kindchip--add" aria-haspopup="dialog" @click="adding = true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{{ $t("games.src.add") }}
        </button>
      </div>
      <div v-if="(srcSel === 'other' || typeof srcSel !== 'string') && sources.length" class="srcsub" role="group" :aria-label="$t('games.src.other')">
        <button type="button" class="kindchip kindchip--sub" :class="{ 'is-on': srcSel === 'other' }" :aria-pressed="srcSel === 'other'" @click="setSource('other')">{{ $t("games.src.otherAll") }}</button>
        <button v-for="s in sources" :key="`${s.owner}/${s.repo}`" type="button" class="kindchip kindchip--sub" :class="{ 'is-on': sameSource(s, srcSel) }" :aria-pressed="sameSource(s, srcSel)" @click="setSource({ owner: s.owner, repo: s.repo })">{{ s.name }}</button>
      </div>

      <section v-if="platformPanel" class="panel srcpanel" :aria-label="$t(`games.src.${platformPanel}`)">
        <div class="srcpanel__top">
          <h2 class="srcpanel__name">{{ $t(`games.src.${platformPanel}`) }}</h2>
          <span class="srcpanel__act">
            <RouterLink class="btn btn--ghost btn--sm" :to="lp(sourcePagePath({ kind: platformPanel }))">{{ $t("games.src.page.open") }}</RouterLink>
            <button type="button" class="btn btn--sm" aria-haspopup="dialog" @click="guiding = true">{{ $t("games.src.submit") }}</button>
          </span>
        </div>
        <p>{{ $t(`games.src.desc.${platformPanel}`) }}</p>
      </section>
      <section v-else-if="selectedOther" class="panel srcpanel" :aria-label="selectedOther.name">
        <div class="srcpanel__top">
          <h2 class="srcpanel__name">{{ selectedOther.name }}</h2>
          <span class="srcpanel__act">
            <RouterLink class="btn btn--ghost btn--sm" :to="lp(sourcePagePath({ kind: 'other', owner: selectedOther.owner, repo: selectedOther.repo, name: selectedOther.name }))">{{ $t("games.src.page.open") }}</RouterLink>
            <button type="button" class="btn btn--ghost btn--sm srcpanel__rm" @click="remove(selectedOther)">{{ $t("games.src.remove") }}</button>
          </span>
        </div>
        <p>{{ selectedOther.title && selectedOther.title !== `${selectedOther.owner}/${selectedOther.repo}` ? selectedOther.title : $t("games.src.desc.third") }}</p>
        <span class="srcpanel__repo">github:{{ selectedOther.owner }}/{{ selectedOther.repo }}</span>
        <div class="srcpanel__share">
          <span class="srcpanel__sharelab">{{ $t("games.src.share") }}</span>
          <span class="srcpanel__shbtns">
            <button type="button" class="btn btn--sm" @click="copy('link', selectedOther)">{{ copied === "link" ? $t("games.cp.get.copied") : $t("games.src.share.link") }}</button>
            <button type="button" class="btn btn--sm" @click="copy('cmd', selectedOther)">{{ copied === "cmd" ? $t("games.cp.get.copied") : $t("games.src.share.cmd") }}</button>
          </span>
        </div>
      </section>

      <div class="count-row">
        <span class="count-row__start">
          <label class="pillsel">
            <span class="sr-only">{{ $t("games.home.engine.label") }}</span>
            <select :value="engine ?? ''" @change="navigate({ engine: ($event.target as HTMLSelectElement).value || undefined })">
              <option value="">{{ $t("games.home.engine.all") }}</option>
              <option v-for="e in ENGINES" :key="e" :value="e">{{ $t(`games.home.engine.${e}`) }}</option>
            </select>
          </label>
          <button type="button" class="linkbtn" aria-haspopup="dialog" @click="guiding = true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>{{ $t("games.src.help") }}
          </button>
        </span>
        <p class="subtle count">{{ !loading && !error && items.length ? $t("games.comp.count", { n: items.length }, items.length) : "" }}</p>
      </div>

      <div v-if="loading" class="cgrid" aria-hidden="true"><div v-for="i in 6" :key="i" class="ghost ctile-ghost" /></div>
      <p v-if="loading" class="sr-only" role="status">{{ $t("games.comp.listLoading") }}</p>
      <div v-else-if="error" class="notice notice--error stack" role="alert">
        <p class="stack__title">{{ $t("games.comp.error.title") }}</p>
        <button type="button" class="btn" @click="load">{{ $t("home.retry") }}</button>
      </div>
      <div v-else-if="singleFailure" class="notice notice--error stack" role="alert">
        <p class="stack__title">{{ $t("games.src.err.title") }}</p>
        <p class="stack__body">{{ $t(singleFailure.key) }}</p>
        <button v-if="singleFailure.retry" type="button" class="btn" @click="load">{{ $t("home.retry") }}</button>
      </div>
      <template v-else>
        <ul v-if="items.length" class="cgrid">
          <ComponentTile v-for="c in items" :key="`${c.source.kind === 'other' ? c.source.owner + '/' + c.source.repo + ':' : ''}${c.id}`" :item="c" :show-source="showSource" />
        </ul>
        <section v-else-if="typeof srcSel !== 'string' && !filtered" class="comps-empty panel"><p class="comps-empty__body">{{ $t("games.src.empty") }}</p></section>
        <section v-else class="comps-empty panel">
          <h2 class="comps-empty__title">{{ $t("games.comp.empty.title") }}</h2>
          <p class="comps-empty__body">{{ $t("games.comp.empty.body") }}</p>
          <div class="comps-empty__act"><button type="button" class="btn" @click="navigate({ kind: undefined, engine: undefined, src: undefined })">{{ $t("home.clear") }}</button></div>
        </section>
        <div v-for="f in failures" :key="`${f.source.owner}/${f.source.repo}`" class="notice notice--error stack srcfail" role="alert">
          <p class="stack__title">{{ f.source.name }} · {{ $t("games.src.err.title") }}</p>
          <p class="stack__body">{{ $t(f.key) }}</p>
        </div>
      </template>
    </template>

    <AddSourceDialog v-if="adding" @close="adding = false" @added="onAdded" />
    <SourceGuideDialog v-if="guiding" @close="guiding = false" />
  </div>
</template>

<style scoped>
.comps-page { max-width: var(--page); }
.crumb { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: var(--s-3); font-size: 13px; color: var(--text-3); }
.crumb a { color: var(--text-2); text-decoration: none; }
.crumb a:hover { color: var(--accent-text); }
.crumb svg { width: 12px; height: 12px; }
.zone-head { margin-bottom: var(--s-4); }
.zone-head h1 { margin: 0; font-size: 26px; font-weight: 700; line-height: 1.25; }
.lede { margin: var(--s-1) 0 0; font-size: 14px; color: var(--text-2); overflow-wrap: anywhere; }
@media (max-width: 640px) { .zone-head h1 { font-size: 22px; } .lede { font-size: 13px; } }

/* 捲動列貼邊：容器不留左右邊距，邊距放在內層（DESIGN §5） */
.kindrow { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; margin: 0 calc(-1 * var(--s-4)) var(--s-3); padding: 0 var(--s-4) 2px; }
.kindrow::-webkit-scrollbar, .srcrow__scroll::-webkit-scrollbar, .srcsub::-webkit-scrollbar { display: none; }
.kindchip {
  flex: none; display: inline-flex; align-items: center; gap: 4px; height: var(--h-sm); padding: 0 14px;
  border: 0; border-radius: var(--r-pill); background: var(--surface-2); color: var(--text-2);
  font: inherit; font-size: 13px; white-space: nowrap; cursor: pointer;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.kindchip:hover { color: var(--text); background: var(--border); }
.kindchip.is-on { background: var(--accent-tint); color: var(--accent-text); font-weight: 600; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent); }
.kindchip--add { background: transparent; box-shadow: inset 0 0 0 1px var(--line-strong); }
.kindchip--add svg { width: 14px; height: 14px; }
.kindchip--sub { font-size: 12px; background: transparent; box-shadow: inset 0 0 0 1px var(--line); }

.srcrow { display: flex; align-items: center; gap: 6px; margin-bottom: var(--s-3); }
.srcrow__scroll { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: none; }
.srcrow__label, .srcsel__lab { flex: none; margin-inline-end: 2px; font-size: 12px; color: var(--text-3); }
.srcsub { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; margin: calc(-1 * var(--s-1)) 0 var(--s-3); padding-inline-start: var(--s-3); }
.srcsel { display: none; align-items: center; gap: 6px; max-width: 100%; height: var(--h-sm); padding-inline-start: var(--s-3); margin-bottom: var(--s-3); border: 1px solid var(--line); border-radius: var(--r-pill); color: var(--text-2); }
.srcsel select { min-width: 0; height: 100%; padding: 0 var(--s-5) 0 0; border: 0; background: transparent; color: var(--text); font: inherit; font-size: 13px; text-overflow: ellipsis; cursor: pointer; }
@media (max-width: 599px) { .srcrow, .srcsub { display: none; } .srcsel { display: inline-flex; } }

.srcpanel { display: grid; gap: var(--s-2); padding: var(--s-3) var(--s-4); margin-bottom: var(--s-3); }
.srcpanel__top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-3); }
.srcpanel__name { margin: 0; min-width: 0; font-size: 15px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
.srcpanel__act, .srcpanel__shbtns { display: flex; flex-wrap: wrap; gap: var(--s-2); }
.srcpanel p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--text-2); overflow-wrap: anywhere; }
.srcpanel__repo { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--text-2); overflow-wrap: anywhere; }
.srcpanel__share { display: grid; gap: 6px; justify-items: start; }
.srcpanel__sharelab { font-size: 12px; color: var(--text-3); }
.srcpanel__rm { color: var(--danger); }

.count-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2); margin-bottom: var(--s-3); }
.count-row__start { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.count { margin: 0; font-variant-numeric: tabular-nums; }
.pillsel select {
  height: var(--h-sm); max-width: 100%; padding: 0 var(--s-6) 0 var(--s-3); border: 1px solid var(--line); border-radius: var(--r-pill);
  background: var(--surface); color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer;
}
.pillsel select:hover { border-color: var(--line-strong); color: var(--text); }
.linkbtn { display: inline-flex; align-items: center; gap: 4px; min-height: var(--h-sm); padding: 0 var(--s-1); border: 0; background: none; color: var(--accent-text); font: inherit; font-size: 13px; cursor: pointer; }
.linkbtn svg { width: 14px; height: 14px; }

.cgrid { display: grid; grid-template-columns: 1fr; gap: var(--s-3); margin: 0; padding: 0; list-style: none; }
@media (min-width: 600px) { .cgrid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-4); } }
@media (min-width: 1080px) { .cgrid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.ctile-ghost { height: 104px; border-radius: var(--r-md); }

.stack { display: grid; gap: var(--s-2); justify-items: start; }
.stack p { margin: 0; }
.stack__title { font-weight: 600; }
.stack__body { color: var(--text-2); }
.srcfail { margin-top: var(--s-3); }
.comps-empty { display: grid; justify-items: center; gap: var(--s-2); padding: var(--s-7) var(--s-5); text-align: center; }
.comps-empty__img { width: 120px; height: 120px; object-fit: contain; }
.comps-empty__title { margin: 0; font-size: 16px; font-weight: 600; }
.comps-empty__body { margin: 0; max-width: 36em; font-size: 13px; line-height: 1.6; color: var(--text-2); overflow-wrap: anywhere; }
.comps-empty__act { margin-top: var(--s-2); }
:lang(ko) .lede, :lang(ko) .srcpanel p, :lang(ko) .comps-empty__body, :lang(ko) .stack__body { word-break: keep-all; }
:lang(ja) .lede, :lang(ja) .srcpanel p, :lang(ja) .comps-empty__body, :lang(ja) .stack__body { word-break: auto-phrase; }
</style>
