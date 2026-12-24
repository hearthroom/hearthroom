<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import ComponentTile from "@/components/ComponentTile.vue";
import GamesCrumb from "@/components/GamesCrumb.vue";
import ReadmeView from "@/components/ReadmeView.vue";
import { ApiError } from "@/lib/api";
import { adultTagsVisible } from "@/lib/adult-consent";
import type { ReadmeBase } from "@/lib/card-readme";
import { confirmDialog } from "@/lib/confirm";
import {
  ADD_SOURCE_ERRORS, COMPONENTS_PATH, addSource, fetchComponents, fetchMySources, fetchOtherSource, fetchPlatformSource,
  removeSource, safeContact, sourceCommand, sourcePagePath, sourceReadError, type ComponentItem, type PlatformSource,
} from "@/lib/games";
import { loginPath } from "@/lib/login-return";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";

/**
 * 源的頁面（ui.md §3.4、spec §5）：
 * - /components/sources/official｜community：平台源，公開；說明、README、組件列表、「提交組件」連到該源的投稿說明。
 * - /components/sources/gh/:owner/:repo：使用者自己加的其他源。要登入才讀（平台替帳號去 GitHub 讀）。
 *   打開只讀不寫：沒加入的是預覽，按「加入」才寫進帳號設定；已加入的可以移除。這個網址就是分享出去的「加入連結」。
 * 其他源的 README 是別人寫的：看的人沒開成人內容時只留文字、不畫圖（平台不審其他源的圖片）。
 * 狀態：載入、平台源、已加入、預覽、未登入、讀不到（找不到／GitHub 限流／預覽次數用完）、已封鎖。
 */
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
// 組件與源的接口只認五語代碼（zh-Hant、zh-Hans…），收到 zh 會當成不認得的語言退回英文，所以送介面語言而不是卡片用的 contentLang
const lang = computed(() => locale.value);

type Head = { title: string; repo: string; contact?: string; readme: string | null; submitUrl?: string; base?: ReadmeBase };
const head = ref<Head | null>(null);
/** 官方與社群源回 `github:o/r`＋commit；少了任一個就不換相對路徑（照原樣畫） */
function readmeBaseOf(repo: string, commit: string | undefined, media?: string): ReadmeBase | undefined {
  const m = /^github:([^/]+)\/([^/]+)$/.exec(repo);
  return m && commit ? { owner: m[1], repo: m[2], commit, media } : undefined;
}
const contact = computed(() => safeContact(head.value?.contact));
const components = ref<ComponentItem[]>([]);
const added = ref(false);
const loading = ref(true);
/** 讀不到時的文案槽與能不能重試；blocked 另外標，因為它還可能要給「移除」 */
const failure = ref<{ key: string; retry: boolean; code: string } | null>(null);
const listedBlocked = ref(false);
const busy = ref(false);
const addError = ref("");
const signedOut = computed(() => !platform.value && session.ready && !session.me);
const adult = computed(() => adultTagsVisible(session));

let generation = 0;
async function load() {
  const id = ++generation;
  loading.value = true;
  failure.value = null;
  addError.value = "";
  listedBlocked.value = false;
  try {
    if (platform.value) {
      const [page, list] = await Promise.all([
        fetchPlatformSource(platform.value, lang.value),
        fetchComponents({ source: platform.value, lang: lang.value, limit: 60 }),
      ]);
      if (id !== generation) return;
      head.value = { title: t(`games.src.${platform.value}`), repo: page.repo, contact: page.contact, readme: page.readme, submitUrl: page.submitUrl, base: readmeBaseOf(page.repo, page.commit, page.readmeMedia) };
      components.value = list.items;
      added.value = true;
    } else {
      if (!session.ready) return;
      if (!session.me) { head.value = null; components.value = []; return; }
      const token = await session.accessToken();
      if (!token) return;
      const page = await fetchOtherSource(owner.value, repo.value, lang.value, token);
      if (id !== generation) return;
      head.value = { title: page.title || `${page.owner}/${page.repo}`, repo: `github:${page.owner}/${page.repo}`, contact: page.contact, readme: page.readme, base: { owner: page.owner, repo: page.repo, commit: page.commit } };
      components.value = page.components;
      added.value = page.added;
    }
  } catch (err) {
    if (id !== generation) return;
    const code = err instanceof ApiError ? err.code : "";
    failure.value = { ...sourceReadError(code), code };
    head.value = null;
    components.value = [];
    if (code === "source_blocked") void checkListed(id);
    // 改了代號只會發生在已加入的源：一定在清單裡，直接給移除（移除後頁面回到預覽，可再加入）
    if (code === "source_changed") listedBlocked.value = true;
  } finally {
    // 登入狀態還沒讀到時維持載入中（冷開連結），讀到後 watch 會再進來一次
    if (id === generation) loading.value = !platform.value && !session.ready;
  }
}
/** 被封鎖的源若還在自己的清單裡，給「移除」 */
async function checkListed(id: number) {
  try {
    const token = await session.accessToken();
    if (!token) return;
    const mine = await fetchMySources(token);
    if (id === generation) listedBlocked.value = mine.items.some((s) => s.owner === owner.value && s.repo === repo.value);
  } catch { /* 不知道就不給移除，清單頁也能移除 */ }
}
watch(() => [route.path, lang.value, session.ready, session.me?.accountNumId ?? null], () => void load(), { immediate: true });

async function add() {
  if (busy.value) return;
  busy.value = true;
  addError.value = "";
  try {
    const token = await session.accessToken();
    if (!token) return;
    await addSource(`github:${owner.value}/${repo.value}`, token);
    await load();
  } catch (err) {
    const code = err instanceof ApiError ? err.code : "";
    addError.value = ADD_SOURCE_ERRORS[code] ?? "games.src.add.err.unreachable";
  } finally {
    busy.value = false;
  }
}
async function remove() {
  const ok = await confirmDialog({
    title: t("games.src.remove.title"), subject: head.value?.title ?? `${owner.value}/${repo.value}`,
    message: t("games.src.remove.body"), confirmText: t("games.src.remove.ok"), cancelText: t("games.cp.report.cancel"), danger: true,
  });
  if (!ok) return;
  busy.value = true;
  try {
    const token = await session.accessToken();
    if (!token) return;
    await removeSource(owner.value, repo.value, token);
    await load();
  } catch {
    addError.value = "games.src.removeFail";
  } finally {
    busy.value = false;
  }
}

const title = computed(() => head.value?.title ?? (platform.value ? t(`games.src.${platform.value}`) : `${owner.value}/${repo.value}`));
const repoUrl = computed(() => {
  const m = /^github:([^/]+)\/(.+)$/.exec(head.value?.repo ?? (platform.value ? "" : `github:${owner.value}/${repo.value}`));
  return m ? `https://github.com/${m[1]}/${m[2]}` : "";
});
const repoLabel = computed(() => platform.value ? "" : `github:${owner.value}/${repo.value}`);
/** 其他源的 README 沒開成人內容時不畫圖（渲染時就略過圖） */
const readmeImages = computed(() => !!platform.value || adult.value);
const command = computed(() => sourceCommand(owner.value, repo.value));
const shareLink = computed(() => new URL(lp(sourcePagePath({ kind: "other", owner: owner.value, repo: repo.value, name: "" })), location.origin).href);
const loginTo = computed(() => lp(loginPath(route.fullPath)));
const crumbs = computed(() => [
  { label: t("componentLibrary.title"), to: lp(COMPONENTS_PATH) },
  { label: title.value },
]);
/** 預覽次數用完時仍可直接加入（文案也這樣說）；被封鎖的不給加 */
const canAdd = computed(() => !platform.value && !!session.me && !added.value && failure.value?.code !== "source_blocked" && (!!head.value || failure.value?.code === "preview_limit"));
const canRemove = computed(() => !platform.value && !!session.me && ((added.value && !!head.value) || listedBlocked.value));

const copied = ref<"" | "link" | "cmd">("");
const copyFailed = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
async function copy(kind: "link" | "cmd") {
  copyFailed.value = false;
  try {
    await navigator.clipboard.writeText(kind === "link" ? shareLink.value : command.value);
    copied.value = kind;
    clearTimeout(timer);
    timer = setTimeout(() => { copied.value = ""; }, 1800);
  } catch {
    copyFailed.value = true;
  }
}
onBeforeUnmount(() => { generation++; clearTimeout(timer); });
</script>

<template>
  <div class="page spage">
    <GamesCrumb :items="crumbs" />

    <header class="spage__head">
      <div class="spage__title">
        <h1>{{ title }}</h1>
        <a v-if="repoLabel && repoUrl" class="link spage__repo" :href="repoUrl" target="_blank" rel="noopener noreferrer">{{ repoLabel }}</a>
        <p v-if="platform" class="spage__lede">{{ $t(`games.src.desc.${platform}`) }}</p>
        <p v-if="contact" class="spage__meta">
          <span class="subtle">{{ $t("games.srcpage.contact") }}</span>
          <a class="link" :href="contact.href" target="_blank" rel="noopener noreferrer nofollow">{{ contact.label }}</a>
        </p>
      </div>
      <div class="spage__act">
        <span v-if="added && head && !platform" class="spage__added">{{ $t("games.srcpage.added") }}</span>
        <button v-if="canAdd" type="button" class="btn btn--primary" :disabled="busy" :aria-busy="busy || undefined" @click="add">
          {{ busy ? $t("games.src.add.checking") : $t("games.src.add.submit") }}
        </button>
        <button v-if="canRemove" type="button" class="btn btn--danger" :disabled="busy" @click="remove">{{ $t("games.src.remove") }}</button>
        <a v-if="platform && head?.submitUrl" class="btn btn--sm" :href="head.submitUrl" target="_blank" rel="noopener noreferrer">{{ $t("games.src.submit") }}</a>
      </div>
    </header>
    <p v-if="addError" class="fielderr" role="alert">{{ $t(addError) }}</p>

    <section v-if="signedOut" class="panel spage__login">
      <p class="spage__hint">{{ $t("games.src.add.login") }}</p>
      <code class="gcmd">{{ command }}</code>
      <RouterLink class="btn btn--primary" :to="loginTo">{{ $t("nav.login") }}</RouterLink>
    </section>

    <template v-else-if="loading && !head">
      <p class="sr-only" role="status">{{ $t("games.src.loading") }}</p>
      <div class="ghost spage__ghost-readme" aria-hidden="true" />
      <div class="spage__ghosts" aria-hidden="true"><div v-for="i in 4" :key="i" class="ghost" /></div>
    </template>

    <div v-else-if="failure" class="notice notice--error spage__notice" role="alert">
      <p class="spage__notice-title">{{ $t(failure.code === "source_blocked" && !listedBlocked ? "games.src.add.err.blocked" : "games.src.err.title") }}</p>
      <p v-if="!(failure.code === 'source_blocked' && !listedBlocked)" class="spage__notice-body">{{ $t(failure.key) }}</p>
      <button v-if="failure.retry" type="button" class="btn btn--sm" @click="load">{{ $t("home.retry") }}</button>
    </div>

    <template v-else-if="head">
      <section v-if="head.readme?.trim()" class="spage__sec">
        <h2 class="spage__h">{{ $t("games.src.readme.title") }}</h2>
        <div class="spage__readme">
          <ReadmeView variant="docs" :source="head.readme ?? undefined" :base="head.base" :images="readmeImages" :drop-title="head.title" />
        </div>
      </section>

      <section class="spage__sec" aria-labelledby="spage-comps">
        <h2 id="spage-comps" class="spage__h">
          {{ $t("games.srcpage.comps") }}<span class="subtle"> · {{ $t("games.comp.count", { n: components.length }, components.length) }}</span>
        </h2>
        <ul v-if="components.length" class="cgrid">
          <ComponentTile v-for="c in components" :key="c.id" :item="c" />
        </ul>
        <p v-else class="panel spage__empty">{{ $t("games.src.empty") }}</p>
      </section>

      <section v-if="!platform" class="spage__sec spage__share" aria-labelledby="spage-share">
        <h2 id="spage-share" class="spage__h">{{ $t("games.src.share") }}</h2>
        <code class="gcmd">{{ command }}</code>
        <div class="spage__shbtns">
          <button type="button" class="btn btn--sm" @click="copy('link')">{{ copied === "link" ? $t("games.cp.get.copied") : $t("games.src.share.link") }}</button>
          <button type="button" class="btn btn--sm" @click="copy('cmd')">{{ copied === "cmd" ? $t("games.cp.get.copied") : $t("games.src.share.cmd") }}</button>
        </div>
        <p v-if="copyFailed" class="spage__hint" role="status">{{ $t("games.cp.get.copyFail") }}</p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.spage__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--s-3); margin-bottom: var(--s-4); }
.spage__title { display: grid; gap: var(--s-1); flex: 1 1 260px; min-width: 0; }
.spage__title h1 { margin: 0; font-size: 26px; font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
@media (max-width: 640px) { .spage__title h1 { font-size: 22px; } }
.spage__repo { justify-self: start; font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 13px; overflow-wrap: anywhere; }
.spage__lede { margin: 0; font-size: 14px; color: var(--text-2); line-height: 1.6; overflow-wrap: anywhere; }
.spage__meta { margin: 0; display: flex; flex-wrap: wrap; gap: var(--s-1) var(--s-2); font-size: 13px; overflow-wrap: anywhere; }
.spage__act { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.spage__added { display: inline-flex; align-items: center; height: var(--h-sm); padding: 0 var(--s-3); border-radius: var(--r-pill); background: var(--success-soft); color: var(--text); font-size: 13px; }
.fielderr { margin: 0 0 var(--s-4); font-size: 13px; color: var(--danger); }

.spage__login { display: grid; gap: var(--s-3); justify-items: start; padding: var(--s-4); }
.spage__hint { margin: 0; font-size: 13px; color: var(--text-2); line-height: 1.6; overflow-wrap: anywhere; }
.gcmd { display: block; max-width: 100%; box-sizing: border-box; padding: var(--s-2) var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; user-select: all; }

.spage__notice { display: grid; gap: var(--s-2); justify-items: start; }
.spage__notice p { margin: 0; }
.spage__notice-title { font-weight: 600; }
.spage__notice-body { color: var(--text-2); }

.spage__sec { margin-bottom: var(--s-6); }
.spage__h { margin: 0 0 var(--s-3); font-size: 16px; font-weight: 600; }
/* README 是程式文件：面板用 --surface，程式碼、表格、行內碼落在 --surface-2 上（組件頁同一套，ui.md §3） */
.spage__readme { padding: var(--s-5); border-radius: var(--r-lg); background: var(--surface); box-shadow: inset 0 0 0 1px var(--line), var(--shadow-sm); }
@media (max-width: 640px) { .spage__readme { padding: var(--s-4); } }
.spage__empty { margin: 0; padding: var(--s-5); text-align: center; font-size: 13px; color: var(--text-2); }
.spage__share { display: grid; gap: var(--s-2); justify-items: start; }
.spage__share .spage__h { margin-bottom: var(--s-1); }
.spage__share .gcmd { width: 100%; }
.spage__shbtns { display: flex; flex-wrap: wrap; gap: var(--s-2); }

.cgrid { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s-3); margin: 0; padding: 0; list-style: none; }
@media (min-width: 600px) { .cgrid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-4); } }
@media (min-width: 1080px) { .cgrid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }

.spage__ghost-readme { height: 120px; margin-bottom: var(--s-5); border-radius: var(--r-lg); }
.spage__ghosts { display: grid; gap: var(--s-3); }
.spage__ghosts .ghost { height: 96px; border-radius: var(--r-md); }
:lang(ko) .spage__lede, :lang(ko) .spage__hint, :lang(ko) .spage__notice { word-break: keep-all; }
:lang(ja) .spage__lede, :lang(ja) .spage__hint, :lang(ja) .spage__notice { word-break: auto-phrase; }
</style>
