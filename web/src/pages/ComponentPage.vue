<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import CardTile from "@/components/CardTile.vue";
import GamesCrumb from "@/components/GamesCrumb.vue";
import ReadmeView from "@/components/ReadmeView.vue";
import ComponentReportDialog from "@/components/ComponentReportDialog.vue";
import { ApiError } from "@/lib/api";
import { adultTagsVisible } from "@/lib/adult-consent";
import { gamesOpen } from "@/lib/features";
import { cliSiteUrl } from "@/lib/agent-setup";
import {
  ADD_SOURCE_ERRORS, COMPONENTS_PATH, addSource, componentPath, fetchComponent, fetchOtherComponent, formatBytes,
  installCommand, platformSourceOf, sourceCommand, sourcePagePath, sourceReadError, type ComponentDetail, type PlatformSource,
} from "@/lib/games";
import { loginPath } from "@/lib/login-return";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import { RATING_NAMES, type Rating } from "../../../shared/content-rating";

/**
 * 組件頁（ui.md §3.3、spec §5）。兩種網址：
 * - /components/official｜community/:name：平台源，公開。
 * - /components/gh/:owner/:repo/:name：其他源，要登入（平台替帳號去 GitHub 讀）。
 *   沒加入那個源時是預覽：看得到內容，但「加進卡片」換成「加入這個源」，不給安裝指令。
 * 版面：窄螢幕依序是頁首、加進卡片、截圖與內容、資訊表；寬螢幕（≥861）右欄黏著「加進卡片」與資訊表。
 * 社群源與其他源的組件才有檢舉（官方源由團隊審核）。
 */
const CLI_SITE = cliSiteUrl();
const route = useRoute();
const { t } = useI18n();
const { locale, lp } = useLocalePath();
const session = useSession();

const platform = computed<PlatformSource | null>(() => {
  const s = route.params.source;
  return s === "official" || s === "community" ? s : null;
});
const owner = computed(() => String(route.params.owner ?? ""));
const repo = computed(() => String(route.params.repo ?? ""));
const name = computed(() => String(route.params.name ?? ""));
// 組件與源的接口只認五語代碼（zh-Hant、zh-Hans…），收到 zh 會當成不認得的語言退回英文，所以送介面語言而不是卡片用的 contentLang
const lang = computed(() => locale.value);

const detail = ref<ComponentDetail | null>(null);
const loading = ref(true);
const notFound = ref(false);
const failure = ref<{ key: string; retry: boolean } | null>(null);
const version = ref("");
const signedOut = computed(() => !platform.value && session.ready && !session.me);

let generation = 0;
async function load(wanted?: string) {
  const id = ++generation;
  loading.value = true;
  notFound.value = false;
  failure.value = null;
  try {
    let got: ComponentDetail;
    if (platform.value) {
      got = await fetchComponent(`${platform.value}/${name.value}`, { version: wanted, lang: lang.value });
    } else {
      if (!session.ready) return;
      if (!session.me) { detail.value = null; return; }
      const token = await session.accessToken();
      if (!token) return;
      got = await fetchOtherComponent(owner.value, repo.value, name.value, lang.value, token);
    }
    if (id !== generation) return;
    detail.value = got;
    version.value = got.version;
  } catch (err) {
    if (id !== generation) return;
    detail.value = null;
    const code = err instanceof ApiError ? err.code : "";
    if (err instanceof ApiError && err.status === 404 && (platform.value || code === "not_found")) notFound.value = true;
    else if (platform.value) failure.value = { key: "games.comp.error.title", retry: true };
    else failure.value = sourceReadError(code);
  } finally {
    // 登入狀態還沒讀到時維持載入中（冷開連結），讀到後 watch 會再進來一次
    if (id === generation) loading.value = !platform.value && !session.ready;
  }
}
/* 同一個組件換語言或登入狀態：保留已選的版本；換到別的組件才回到最新版。
   「同一個組件」看路由參數，不看整條路徑：換語言時網址的語言前綴會變 */
const componentKey = computed(() => [platform.value, owner.value, repo.value, name.value].join("/"));
watch(() => [componentKey.value, lang.value, session.ready, session.me?.accountNumId ?? null] as const,
  (now, before) => void load(before && now[0] === before[0] ? version.value || undefined : undefined), { immediate: true });
/** 換版本：平台源才有多個版本 */
function pickVersion(v: string) {
  if (!detail.value || v === detail.value.version) return;
  void load(v);
}

const c = computed(() => detail.value);
const m = computed(() => detail.value?.manifest);
const preview = computed(() => !!c.value && c.value.source.kind === "other" && !c.value.added);
const community = computed(() => !!c.value && c.value.source.kind !== "official");
const sourceLabel = computed(() => {
  const s = c.value?.source;
  if (!s) return "";
  return s.kind === "other" ? s.name : t(`games.src.${s.kind}`);
});
const sourceTo = computed(() => c.value ? lp(sourcePagePath(c.value.source)) : "");
const ratingLabel = computed(() => {
  const r = c.value?.rating as Rating | undefined;
  if (!r || r === "G" || !RATING_NAMES[r]) return "";
  return RATING_NAMES[r][locale.value as keyof (typeof RATING_NAMES)[typeof r]] ?? RATING_NAMES[r]["zh-Hant"];
});
const engineLabel = computed(() => c.value ? t(`games.home.engine.${c.value.engine}`) : "");
const repoUrl = computed(() => {
  const hit = /^github:([^/]+)\/(.+)$/.exec(c.value?.repo ?? "");
  return hit ? `https://github.com/${hit[1]}/${hit[2]}` : "";
});
/* 直達現在看的這一版的資料夾，不是倉庫首頁 */
const codeUrl = computed(() => {
  const b = c.value?.readmeBase;
  return b?.dir ? `https://github.com/${b.owner}/${b.repo}/tree/${b.commit}/${b.dir}` : repoUrl.value;
});
const issuesUrl = computed(() => c.value?.issues ?? (repoUrl.value ? `${repoUrl.value}/issues` : ""));
const counterpart = computed(() => {
  const o = c.value?.counterpart;
  return o ? { to: lp(componentPath(o)), text: t(`games.cp.other.${o.source.kind}${o.newer ? ".newer" : ""}`, { version: o.version }) } : null;
});
/** 整張卡的範本沒有 entry：`component add` 裝不進別的卡，不給安裝指令；清單只列了一部分檔案，檔案數與大小也不顯示 */
const wholeCard = computed(() => c.value?.kind === "template" && !m.value?.entry);
const files = computed(() => wholeCard.value ? [] : m.value?.files ?? []);
const totalBytes = computed(() => files.value.reduce((sum, f) => sum + (f.bytes || 0), 0));
const capabilities = computed(() => m.value?.requires?.capabilities ?? []);
const deps = computed(() => Object.entries(m.value?.requires?.components ?? {}).map(([id, range]) => {
  const platformDep = /^(official|community)\//.test(id);
  return { id, range, to: platformDep ? lp(componentPath({ id, source: { kind: platformSourceOf(id) } })) : "" };
}));
const commands = computed(() => m.value?.provides?.commands ?? []);
const events = computed(() => m.value?.provides?.events ?? []);
const versions = computed(() => c.value?.versions.length ? c.value.versions.map((v) => v.version) : c.value ? [c.value.version] : []);
const demoTo = computed(() => c.value?.demoCard ? lp(`/cards/${c.value.demoCard}`) : "");
/** 其他源的圖片平台不審：看的人沒開成人內容時只留文字（渲染時就略過圖）。官方源與社群源照常顯示 */
const readmeImages = computed(() => !!platform.value || adultTagsVisible(session));
/** 訪客的語言沒有 README、退回 README.md 時，在上方標一句；英文訪客不標（README.md 多半就是英文） */
const readmeNote = computed(() => {
  if (c.value?.readmeLang !== "default" || lang.value === "en") return "";
  let language: string | undefined;
  try { language = new Intl.DisplayNames([lang.value], { type: "language" }).of(lang.value); } catch { language = undefined; }
  return language ? t("games.cp.readme.fallback", { language }) : t("games.cp.readme.fallbackPlain");
});
/** 讓瀏覽器挑對漢字字形；README.md 不知道是什麼語言，只有官方源確定是英文 */
const readmeLangAttr = computed(() => {
  const l = c.value?.readmeLang;
  if (l && l !== "default") return l;
  return l === "default" && platform.value === "official" ? "en" : undefined;
});

// ---- 加進卡片 ----
const tab = ref<"cli" | "ai">("cli");
const cmd = computed(() => c.value ? installCommand(c.value.id, version.value || c.value.version) : "");
const prompt = computed(() => c.value ? t("games.cp.get.prompt", { id: c.value.id, version: version.value || c.value.version }) : "");
const codeEl = ref<HTMLElement | null>(null);
const copied = ref(false);
const copyFailed = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
async function copy() {
  copyFailed.value = false;
  try {
    await navigator.clipboard.writeText(tab.value === "cli" ? cmd.value : prompt.value);
    copied.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => { copied.value = false; }, 1800);
  } catch {
    copyFailed.value = true;
    // 拿不到剪貼簿：把字選起來，手動複製一步就好
    await nextTick();
    const el = codeEl.value;
    if (el) { const range = document.createRange(); range.selectNodeContents(el); const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(range); }
  }
}
watch(tab, () => { copied.value = false; copyFailed.value = false; });

// ---- 預覽：加入這個源 ----
const adding = ref(false);
const addError = ref("");
async function addThisSource() {
  if (adding.value) return;
  adding.value = true;
  addError.value = "";
  try {
    const token = await session.accessToken();
    if (!token) return;
    await addSource(`github:${owner.value}/${repo.value}`, token);
    await load();
  } catch (err) {
    addError.value = ADD_SOURCE_ERRORS[err instanceof ApiError ? err.code : ""] ?? "games.src.add.err.unreachable";
  } finally {
    adding.value = false;
  }
}
const loginTo = computed(() => lp(loginPath(route.fullPath)));

// ---- 截圖 ----
const shotTrack = ref<HTMLElement | null>(null);
const shot = ref(0);
function onShotScroll() {
  const el = shotTrack.value;
  if (el && el.clientWidth) shot.value = Math.round(el.scrollLeft / el.clientWidth);
}
function goShot(step: number) {
  const el = shotTrack.value;
  const n = c.value?.screenshots.length ?? 0;
  if (!el || !n) return;
  const next = Math.min(n - 1, Math.max(0, shot.value + step));
  el.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
}

const filesOpen = ref(false);

// ---- 檢舉 ----
const reporting = ref(false);
const reported = ref(false);
watch(() => c.value?.id, () => { reported.value = false; filesOpen.value = false; shot.value = 0; });
/** 檢舉送的是倉庫位置（github:o/r），官方、社群、其他源都一樣（介面 §3） */
const reportSource = computed(() => c.value?.repo ?? "");

const crumbs = computed(() => [
  { label: t("componentLibrary.title"), to: lp(COMPONENTS_PATH) },
  { label: c.value?.title ?? name.value },
]);
onBeforeUnmount(() => { generation++; clearTimeout(timer); });
</script>

<template>
  <div class="page cpage">
    <GamesCrumb :items="crumbs" />

    <section v-if="notFound" class="panel cpage-empty">
      <img class="cpage-empty__img" src="/mascot/suki-fail.webp" alt="" width="120" height="120" />
      <h1 class="cpage-empty__title">{{ $t("games.cp.notfound.title") }}</h1>
      <p class="cpage-empty__body">{{ $t("games.cp.notfound.body") }}</p>
      <RouterLink class="btn btn--primary" :to="lp(COMPONENTS_PATH)">{{ $t("games.cp.notfound.cta") }}</RouterLink>
    </section>

    <section v-else-if="signedOut" class="panel cpage-login">
      <h1 class="cpage-login__title">{{ `${owner}/${repo}` }}</h1>
      <p class="cpage-hint">{{ $t("games.src.add.login") }}</p>
      <code class="gcmd">{{ sourceCommand(owner, repo) }}</code>
      <RouterLink class="btn btn--primary" :to="loginTo">{{ $t("nav.login") }}</RouterLink>
    </section>

    <div v-else-if="failure" class="notice notice--error cpage-notice" role="alert">
      <p class="cpage-notice__title">{{ $t(platform ? failure.key : "games.src.err.title") }}</p>
      <p v-if="!platform" class="cpage-notice__body">{{ $t(failure.key) }}</p>
      <button v-if="failure.retry" type="button" class="btn btn--sm" @click="load()">{{ $t("home.retry") }}</button>
    </div>

    <template v-else-if="loading && !c">
      <p class="sr-only" role="status">{{ $t("games.comp.loading") }}</p>
      <div class="cpage-ghosts" aria-hidden="true">
        <div class="ghost cpage-ghost--title" />
        <div class="ghost cpage-ghost--line" />
        <div class="ghost cpage-ghost--block" />
      </div>
    </template>

    <template v-else-if="c && m">
      <header class="cp-head">
        <div>
          <h1>{{ c.title }}</h1>
          <div class="cid">{{ c.id }}</div>
        </div>
        <p class="sum">{{ c.summary }}</p>
        <div class="cp-chips">
          <RouterLink class="chip-src" :class="{ 'chip-src--official': c.source.kind === 'official' }" :to="sourceTo"><span>{{ sourceLabel }}</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg></RouterLink>
          <RouterLink v-if="counterpart" class="chip-src chip-src--twin" :to="counterpart.to"><span>{{ counterpart.text }}</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg></RouterLink>
          <span class="plain-chip">v{{ c.version }}</span>
          <span v-if="c.license" class="plain-chip">{{ c.license }}</span>
          <span v-if="ratingLabel" class="plain-chip">{{ ratingLabel }}</span>
        </div>
        <div class="cp-act">
          <RouterLink v-if="demoTo" class="btn" :to="demoTo">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 5v14l11-7L7 5Z" /></svg>
            {{ $t("games.cp.try") }}
          </RouterLink>
          <a v-if="codeUrl" class="btn btn--ghost" :href="codeUrl" target="_blank" rel="noopener noreferrer">
            {{ $t("games.cp.repo") }}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
          </a>
        </div>
      </header>

      <div class="cp-layout">
        <div class="cp-main">
          <section v-if="c.screenshots.length" class="shots" :aria-label="c.title">
            <div ref="shotTrack" class="shots__track" tabindex="0" @scroll.passive="onShotScroll">
              <div v-for="(src, i) in c.screenshots" :key="src" class="shots__item" role="group" :aria-label="`${i + 1} / ${c.screenshots.length}`">
                <img :src="src" alt="" :loading="i ? 'lazy' : 'eager'" decoding="async" />
              </div>
            </div>
            <div v-if="c.screenshots.length > 1" class="shots__nav">
              <span aria-live="polite">{{ shot + 1 }} / {{ c.screenshots.length }}</span>
              <span class="shots__btns">
                <button type="button" class="btn btn--icon btn--sm" :aria-label="$t('games.cp.shots.prev')" :disabled="shot === 0" @click="goShot(-1)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
                </button>
                <button type="button" class="btn btn--icon btn--sm" :aria-label="$t('games.cp.shots.next')" :disabled="shot >= c.screenshots.length - 1" @click="goShot(1)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                </button>
              </span>
            </div>
          </section>

          <section v-if="c.readme?.trim()" class="sec">
            <h2>{{ $t("games.src.readme.title") }}</h2>
            <p v-if="readmeNote" class="cp-readme-note">{{ readmeNote }}</p>
            <div class="cp-readme" :lang="readmeLangAttr">
              <ReadmeView variant="docs" :source="c.readme ?? undefined" :base="c.readmeBase" :images="readmeImages" :drop-title="c.title" />
            </div>
          </section>

          <section v-if="commands.length || events.length" class="sec">
            <h2>{{ $t("games.cp.provides.title") }}</h2>
            <dl class="dl-two">
              <div v-if="commands.length" class="pair">
                <dt>{{ $t("games.cp.provides.commands") }}</dt>
                <dd><span v-for="x in commands" :key="x" class="mono-chip">{{ x }}</span></dd>
              </div>
              <div v-if="events.length" class="pair">
                <dt>{{ $t("games.cp.provides.events") }}</dt>
                <dd><span v-for="x in events" :key="x" class="mono-chip">{{ x }}</span></dd>
              </div>
            </dl>
          </section>

          <section v-if="capabilities.length" class="sec">
            <h2>{{ $t("games.cp.requires.title") }}</h2>
            <p v-if="capabilities.includes('cardTools')" class="notice cp-note" role="note">{{ $t("games.cp.requires.note") }}</p>
            <div v-if="capabilities.length" class="cp-chips">
              <span v-for="k in capabilities" :key="k" class="plain-chip">{{ $t(`games.cp.cap.${k}`) }}</span>
            </div>
          </section>

          <section v-if="files.length" class="sec">
            <h2>{{ $t("games.cp.files.title") }}</h2>
            <p class="secnote">{{ $t("games.cp.files.summary", { n: files.length, size: formatBytes(totalBytes, locale) }, files.length) }}</p>
            <button type="button" class="btn btn--sm" :aria-expanded="filesOpen" aria-controls="cp-files" @click="filesOpen = !filesOpen">{{ $t("games.cp.files.toggle") }}</button>
            <ul v-if="filesOpen" id="cp-files" class="filelist">
              <li v-for="f in files" :key="f.path"><span>{{ f.path }}</span><span>{{ formatBytes(f.bytes, locale) }}</span></li>
            </ul>
          </section>

          <section v-if="gamesOpen && c.usingCards.length" class="sec">
            <h2>{{ $t("games.cp.cards.title") }}</h2>
            <p class="secnote">{{ $t("games.cp.cards.note") }}</p>
            <ul class="rail">
              <li v-for="card in c.usingCards" :key="card.id" class="rail__item"><CardTile :card="card" /></li>
            </ul>
          </section>
        </div>

        <div class="cp-aside">
          <section v-if="preview" class="panel getpanel cp-get" :aria-label="$t('games.src.link.title')">
            <h2>{{ $t("games.src.link.title") }}</h2>
            <p class="hint">{{ $t("games.cp.preview.hint") }}</p>
            <button type="button" class="btn btn--primary btn--lg" :disabled="adding" :aria-busy="adding || undefined" @click="addThisSource">
              {{ adding ? $t("games.src.add.checking") : $t("games.src.add.submit") }}
            </button>
            <p v-if="addError" class="fielderr" role="alert">{{ $t(addError) }}</p>
            <RouterLink class="link cp-srclink" :to="sourceTo">{{ $t("games.src.page.open") }}</RouterLink>
          </section>
          <section v-else-if="!wholeCard" class="panel getpanel cp-get" aria-labelledby="cp-get-title">
            <h2 id="cp-get-title">{{ $t("games.cp.get.title") }}</h2>
            <div class="seg" role="tablist">
              <button type="button" class="seg__item" :class="{ 'seg__item--on': tab === 'cli' }" role="tab" :aria-selected="tab === 'cli'" @click="tab = 'cli'">{{ $t("games.cp.get.tab.cli") }}</button>
              <button type="button" class="seg__item" :class="{ 'seg__item--on': tab === 'ai' }" role="tab" :aria-selected="tab === 'ai'" @click="tab = 'ai'">{{ $t("games.cp.get.tab.ai") }}</button>
            </div>
            <div ref="codeEl" class="code" tabindex="0" role="tabpanel">{{ tab === "cli" ? cmd : prompt }}</div>
            <p class="hint">
              <template v-if="tab === 'cli'">{{ $t("games.cp.get.cliHint") }} <a class="link" :href="CLI_SITE" target="_blank" rel="noopener noreferrer">{{ $t("games.cp.get.cliInstall") }}</a></template>
              <template v-else>{{ $t("games.cp.get.aiHint") }}</template>
            </p>
            <button type="button" class="btn btn--primary btn--lg" @click="copy">
              <svg v-if="!copied" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></svg>
              {{ copied ? $t("games.cp.get.copied") : $t("games.cp.get.copy") }}
            </button>
            <p v-if="copyFailed" class="note" role="status">{{ $t("games.cp.get.copyFail") }}</p>
          </section>

          <section class="panel cp-info">
            <dl class="dl">
              <div>
                <dt>{{ $t("games.cp.version.label") }}</dt>
                <dd>
                  <label v-if="versions.length > 1" class="pillsel">
                    <span class="sr-only">{{ $t("games.cp.version.label") }}</span>
                    <select :value="c.version" :disabled="loading" @change="pickVersion(($event.target as HTMLSelectElement).value)">
                      <option v-for="(v, i) in versions" :key="v" :value="v">v{{ v }}{{ i === 0 ? ` · ${$t("games.cp.version.latest")}` : "" }}</option>
                    </select>
                  </label>
                  <span v-else>v{{ c.version }}</span>
                </dd>
              </div>
              <div v-if="c.license"><dt>{{ $t("games.cp.meta.license") }}</dt><dd>{{ c.license }}</dd></div>
              <div v-if="totalBytes"><dt>{{ $t("games.cp.meta.size") }}</dt><dd>{{ formatBytes(totalBytes, locale) }}</dd></div>
              <div><dt>{{ $t("games.cp.meta.kind") }}</dt><dd>{{ $t(`games.comp.kind.${c.kind}`) }}</dd></div>
              <div><dt>{{ $t("games.cp.meta.engine") }}</dt><dd>{{ engineLabel }}</dd></div>
              <div v-if="deps.length">
                <dt>{{ $t("games.cp.requires.deps") }}</dt>
                <dd class="dd--col">
                  <span v-for="d in deps" :key="d.id" class="dep">
                    <RouterLink v-if="d.to" class="link" :to="d.to">{{ d.id }}</RouterLink><span v-else>{{ d.id }}</span>
                    <span class="mono-chip">{{ d.range }}</span>
                  </span>
                </dd>
              </div>
              <div>
                <dt>{{ $t("games.src.label") }}</dt>
                <dd><RouterLink class="link" :to="sourceTo">{{ sourceLabel }}</RouterLink></dd>
              </div>
              <div v-if="issuesUrl">
                <dt><span class="sr-only">{{ $t("games.cp.issues") }}</span></dt>
                <dd><a class="link" :href="issuesUrl" target="_blank" rel="noopener noreferrer">{{ $t("games.cp.issues") }}</a></dd>
              </div>
              <div v-if="community">
                <dt><span class="sr-only">{{ $t("games.cp.report") }}</span></dt>
                <dd>
                  <!-- 送出後用 aria-disabled 不用 disabled：關掉彈層時焦點要能回到這顆鈕（disabled 的鈕拿不到焦點，會掉到 body） -->
                  <button type="button" class="btn btn--ghost btn--sm" :class="{ 'creport-btn--sent': reported }" :aria-disabled="reported || undefined" aria-haspopup="dialog" @click="reported || (reporting = true)">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5" /></svg>
                    {{ reported ? $t("games.cp.report.sent") : $t("games.cp.report") }}
                  </button>
                </dd>
              </div>
            </dl>
          </section>
        </div>
      </div>

      <ComponentReportDialog
        v-if="reporting"
        :component="c.id"
        :source="reportSource"
        :version="c.version"
        @sent="reported = true"
        @close="reporting = false"
      />
    </template>
  </div>
</template>

<style scoped>
.cp-head { display: grid; gap: var(--s-3); margin-bottom: var(--s-5); }
.cp-head h1 { margin: 0; font-size: 26px; font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
@media (max-width: 640px) { .cp-head h1 { font-size: 22px; } }
.cid { margin-top: var(--s-1); font: 12px/1.4 ui-monospace, "SF Mono", Menlo, monospace; color: var(--text-3); overflow-wrap: anywhere; }
.sum { margin: 0; max-width: 70ch; font-size: 15px; line-height: 1.6; color: var(--text-2); overflow-wrap: anywhere; }
.cp-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.cp-act { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.cp-act .btn svg { width: 14px; height: 14px; }
.plain-chip, .chip-src { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--s-2); border-radius: 6px; background: var(--surface-2); font-size: 12px; font-weight: 500; color: var(--text-2); white-space: nowrap; }
.chip-src { position: relative; gap: 2px; padding-inline-end: 4px; text-decoration: none; max-width: 14em; }
.chip-src span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
/* 旁邊的版本與授權標籤不能點，箭頭讓手機上也看得出這兩顆是連結 */
.chip-src svg { flex: none; width: 12px; height: 12px; }
/* chip 只有 22 高：用偽元素把點擊區撐到 30 */
/* 寬度上限是給第三方源名稱的；同名組件的標籤要看得到整個版號與新舊 */
.chip-src--twin { max-width: 100%; }
.chip-src::after { content: ""; position: absolute; inset: -4px 0; }
.chip-src:hover { color: var(--accent-text); }
.chip-src--official { background: var(--accent-tint); color: var(--accent-text); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent); }

.cp-layout { display: flex; flex-direction: column; gap: var(--s-4); }
.cp-main { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s-5); min-width: 0; order: 2; }
.cp-aside { display: contents; }
.cp-get { order: 1; }
.cp-info { order: 3; }
@media (min-width: 861px) {
  .cp-layout { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: var(--s-5); align-items: start; }
  .cp-main { order: 0; }
  .cp-aside { display: grid; gap: var(--s-4); position: sticky; top: calc(var(--header-h) + var(--s-4)); }
  .cp-get, .cp-info { order: 0; }
}

.sec h2 { margin: 0 0 var(--s-3); font-size: 16px; font-weight: 600; }
.secnote { margin: calc(-1 * var(--s-2)) 0 var(--s-3); font-size: 12px; color: var(--text-3); }
.cp-note { margin: 0 0 var(--s-3); font-size: 13px; line-height: 1.6; }
.cp-readme-note { margin: 0 0 var(--s-2); font-size: 13px; line-height: 1.6; color: var(--text-2); }
/* README 是程式文件：面板用 --surface，程式碼、表格、行內碼落在 --surface-2 上才分得出層次（ui.md §3） */
.cp-readme { padding: var(--s-5); border-radius: var(--r-lg); background: var(--surface); box-shadow: inset 0 0 0 1px var(--line), var(--shadow-sm); }
@media (max-width: 640px) { .cp-readme { padding: var(--s-4); } }

.shots__track { display: flex; gap: var(--s-3); overflow-x: auto; scroll-snap-type: x mandatory; scrollbar-width: none; border-radius: var(--r-lg); }
.shots__track::-webkit-scrollbar { display: none; }
.shots__item { flex: 0 0 100%; min-width: 0; scroll-snap-align: center; aspect-ratio: 16 / 9; border-radius: var(--r-lg); overflow: hidden; background: var(--surface-2); box-shadow: 0 0 0 1px var(--line); }
.shots__item img { width: 100%; height: 100%; object-fit: cover; display: block; }
.shots__nav { display: flex; align-items: center; justify-content: space-between; margin-top: var(--s-2); font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; }
.shots__btns { display: flex; gap: 6px; }
.shots__btns svg { width: 16px; height: 16px; }

.dl-two { display: grid; gap: var(--s-2); margin: 0; }
.pair { display: grid; gap: var(--s-1); }
.pair dt { font-size: 12px; color: var(--text-3); }
.pair dd { margin: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.mono-chip { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--s-2); border-radius: 6px; background: var(--surface-2); font: 12px/1 ui-monospace, "SF Mono", Menlo, monospace; color: var(--text-2); }
.filelist { margin: var(--s-2) 0 0; padding: 0; list-style: none; font: 12px/1.5 ui-monospace, "SF Mono", Menlo, monospace; }
.filelist li { display: flex; justify-content: space-between; gap: var(--s-3); padding: 6px 0; border-top: 1px solid var(--line); color: var(--text-2); }
.filelist li span:first-child { min-width: 0; overflow-wrap: anywhere; }
.filelist li span:last-child { flex: none; font-variant-numeric: tabular-nums; }
.rail { display: flex; gap: var(--s-3); margin: 0; padding: 0 0 var(--s-1); list-style: none; overflow-x: auto; scroll-snap-type: x proximity; scrollbar-width: none; }
.rail::-webkit-scrollbar { display: none; }
.rail__item { flex: 0 0 156px; min-width: 0; scroll-snap-align: start; }

.getpanel { display: grid; gap: var(--s-3); padding: var(--s-4); }
.getpanel h2 { margin: 0; font-size: 15px; font-weight: 600; }
.getpanel .seg { display: flex; width: 100%; box-sizing: border-box; }
.getpanel .seg__item { flex: 1; min-width: 0; padding: 0 var(--s-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.code { padding: var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); font: 12px/1.65 ui-monospace, "SF Mono", Menlo, monospace; color: var(--text); overflow-wrap: anywhere; user-select: all; max-height: 150px; overflow: auto; }
.hint { margin: 0; font-size: 12px; line-height: 1.6; color: var(--text-2); overflow-wrap: anywhere; }
.getpanel .btn--primary { width: 100%; justify-content: center; }
.getpanel .btn--primary svg { width: 16px; height: 16px; }
.note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--text-3); }
.fielderr { margin: 0; font-size: 13px; color: var(--danger); }
.cp-srclink { justify-self: start; font-size: 13px; }

.cp-info { padding: var(--s-4); }
.dl { display: grid; margin: 0; }
.dl > div { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: var(--s-3); padding: 10px 0; border-top: 1px solid var(--line); font-size: 13px; }
.dl > div:first-child { border-top: 0; padding-top: 0; }
.dl > div:last-child { padding-bottom: 0; }
.dl dt { color: var(--text-3); overflow-wrap: anywhere; }
.dl dd { margin: 0; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-1) 6px; overflow-wrap: anywhere; }
.dd--col { flex-direction: column; align-items: flex-start !important; }
.dep { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.dl .btn svg { width: 14px; height: 14px; }
.pillsel select {
  height: var(--h-sm); max-width: 100%; padding: 0 var(--s-6) 0 var(--s-3); border: 1px solid var(--line); border-radius: var(--r-pill);
  background: var(--surface); color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer;
}
.pillsel select:hover { border-color: var(--line-strong); color: var(--text); }

.gcmd { display: block; max-width: 100%; box-sizing: border-box; padding: var(--s-2) var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; user-select: all; }
.cpage-login { display: grid; gap: var(--s-3); justify-items: start; padding: var(--s-4); }
.cpage-login__title { margin: 0; font-size: 20px; font-weight: 700; overflow-wrap: anywhere; }
.cpage-hint { margin: 0; font-size: 13px; color: var(--text-2); line-height: 1.6; }
.cpage-notice { display: grid; gap: var(--s-2); justify-items: start; }
.cpage-notice p { margin: 0; }
.cpage-notice__title { font-weight: 600; }
.cpage-notice__body { color: var(--text-2); }
.cpage-empty { display: grid; justify-items: center; gap: var(--s-2); padding: var(--s-7) var(--s-5); text-align: center; }
.cpage-empty__img { width: 120px; height: 120px; object-fit: contain; }
.cpage-empty__title { margin: 0; font-size: 16px; font-weight: 600; }
.cpage-empty__body { margin: 0 0 var(--s-2); font-size: 13px; color: var(--text-2); }
.cpage-ghosts { display: grid; gap: var(--s-3); }
.cpage-ghost--title { height: 32px; width: 50%; }
.cpage-ghost--line { height: 18px; width: 80%; }
.cpage-ghost--block { height: 220px; border-radius: var(--r-lg); }
:lang(ko) .sum, :lang(ko) .hint, :lang(ko) .cp-note, :lang(ko) .cpage-hint { word-break: keep-all; }
:lang(ja) .sum, :lang(ja) .hint, :lang(ja) .cp-note, :lang(ja) .cpage-hint { word-break: auto-phrase; }
.creport-btn--sent { opacity: 0.45; cursor: not-allowed; }
</style>
