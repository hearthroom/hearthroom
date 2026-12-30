<script setup lang="ts">
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import CommunityName from "@/components/CommunityName.vue";
import CommunityBadgeList from "@/components/CommunityBadgeList.vue";
import WornBadges from "@/components/WornBadges.vue";
import { skinOf, usePublicAppearance } from "@/lib/community-appearance";
import CosmeticBanner from "@/components/CosmeticBanner.vue";
import LibraryToggle from "@/components/LibraryToggle.vue";
import TipPlatformIcon from "@/components/TipPlatformIcon.vue";
import AccountIcon from "@/components/AccountIcon.vue";
import ProfileStats from "@/components/profile/ProfileStats.vue";
import FollowListDialog from "@/components/profile/FollowListDialog.vue";
import { tipPlatform } from "../../../shared/tip-links";
import { profileCover, profileCoverUrl } from "../../../shared/profile-covers";
import { track } from "@/lib/track";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import CardGrid from "@/components/CardGrid.vue";
import NotFoundPage from "@/pages/NotFoundPage.vue";
import { ApiError, fetchAuthor, fetchBoard } from "@/lib/api";
import { dateOnly } from "@/lib/format";
import { contentLang, pageTitle } from "@/lib/i18n";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import type { Author, CardPage } from "@/lib/types";

const route = useRoute();
const router = useRouter();
const { locale } = useLocalePath();
const session = useSession();
const { t } = useI18n();
const author = ref<Author | null>(null);
const page = ref<CardPage | null>(null);
const loading = ref(true);
const missing = ref(false);
const error = ref("");
const offset = computed(() => Number(route.query.offset ?? 0) || 0);
const LIMIT = 24;
/** 社群等級（綁了 Discord 才有）：放在名字下面那一行，跟展示徽章分開 */
const identity = usePublicAppearance(() => author.value?.handle ?? undefined);
const level = computed(() => identity.value?.level ?? null);
/** 作者戴的橫幅取代封面；作者的網站主題只套在這一頁（data-skin 的配色由主題樣式提供） */
const look = computed(() => identity.value?.appearance);

async function load() {
  loading.value = !page.value;
  missing.value = false;
  error.value = "";
  const handle = String(route.params.handle ?? "");
  try {
    const [profile, board] = await Promise.all([
      fetchAuthor(handle),
      fetchBoard({ author: handle, profile: 1, sort: "new", limit: LIMIT, offset: offset.value,...(typeof route.query.cursor==='string'?{cursor:route.query.cursor}:{}), lang: contentLang(locale.value) }),
    ]);
    author.value = profile;
    page.value = board;
    document.title = pageTitle(profile.name);
  } catch (err) {
    // 置頂順序變了、或是舊書籤：游標作廢，取代掉這一筆回第 1 頁（按返回才不會再撞一次）
    if (err instanceof ApiError && err.code === "invalid_cursor") void router.replace({ query: { ...route.query, offset: undefined, cursor: undefined } });
    else if (err instanceof ApiError && err.status === 404) missing.value = true;
    else error.value = err instanceof Error ? err.message : t("state.loadFailed");
  } finally {
    loading.value = false;
  }
}
// ---- 關注／粉絲名單：作者公開名單才可點；開著時作者改成不公開，名單通知後重讀數字 ----
const list = ref<{ kind: "following" | "followers"; from: HTMLElement } | null>(null);
function openList(kind: "following" | "followers", from: HTMLElement) { list.value = { kind, from }; }
async function refreshCounts() {
  const handle = author.value?.handle;
  if (!handle) return;
  try { const fresh = await fetchAuthor(handle); if (author.value?.handle === handle) author.value = { ...author.value, ...fresh }; } catch { /* 名單裡已經說明了，數字等下次開頁 */ }
}
function followChanged(active: boolean) {
  if (author.value) author.value = { ...author.value, followers: Math.max(0, (author.value.followers ?? 0) + (active ? 1 : -1)) };
}
function go(offset: number,cursor?:string) {
  router.push({ query: {...(offset>0?{offset:String(offset)}:{}),...(cursor?{cursor}:{})} });
}
watch(() => route.params.handle, () => { author.value = null; page.value = null; list.value = null; load(); }, { immediate: true });
watch([() => route.query.offset,() =>route.query.cursor], load);
function reloadViewer(){if(route.query.cursor!==undefined||offset.value)go(0);else void load();}
watch(locale,reloadViewer);
// 開關改了要重讀；身分剛載好、發現本來就開著（undefined → true）也要——第一次讀多半比身分早到
watch(() => session.profile?.showNsfw, (now, before) => { if (now !== before && (now === true || before !== undefined)) reloadViewer(); });
</script>

<template>
  <NotFoundPage v-if="missing" :title="$t('author.notFound.title')" :hint="$t('author.notFound.hint')" />

  <div v-else class="page" :data-skin="skinOf(look?.theme)">
    <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>

    <!-- 作者選的主頁封面（站內場景圖），往下淡出成同色系，跟「我的」主頁同一張臉 -->
    <div v-if="author && !error" class="cover" :style="{ '--hue': profileCover(author.cover).hue }" aria-hidden="true">
      <CosmeticBanner v-if="look?.banner" :item="look.banner" class="cover__banner" />
      <img v-else :src="profileCoverUrl(author.cover)" alt="" />
    </div>
    <header v-if="!error && author" class="who panel rise">
      <CommunityAvatar :handle="author.handle ?? undefined" :src="author.avatar" :name="author.name" class="who__face" />
      <div class="who__text">
        <p class="eyebrow">{{ $t("author.eyebrow") }}</p>
        <!-- 桌機：名字和展示徽章同一行，放不下時整排落到名字下一行；手機上這層拆開（display: contents），各自排進格線 -->
        <div class="who__head">
          <h1 class="who__name display"><CommunityName :handle="author.handle ?? undefined" :name="author.name" :official="author.official" /></h1>
          <!-- 名字旁只放作者選來展示的徽章；全部徽章在獨立的徽章頁，主頁主體是卡片 -->
          <WornBadges v-if="author.handle" :key="author.handle" :handle="author.handle" class="who__worn" />
        </div>
        <p class="subtle who__id">
          <span class="mono">@{{ author.handle }}</span>
          <CommunityBadgeList v-if="level !== null" :badges="[]" :level="level" class="who__level" />
          <span class="who__joined"><AccountIcon name="calendar" />{{ $t("me.since", { date: dateOnly(Math.floor(author.joinedAt / 1000)) }) }}</span>
        </p>
        <p v-if="author.bio" class="who__bio">{{ author.bio }}</p>
        <!-- 打賞連結：每一條直接連到那個平台，錢在那邊付 -->
        <ul v-if="author.tips?.length" class="who__tips" :aria-label="$t('tips.title')">
          <li v-for="tip in author.tips" :key="tip.url">
            <a :href="tip.url" target="_blank" rel="noopener noreferrer nofollow" class="who__tip" @click="track('tip_click', { subject: tip.platform })">
              <TipPlatformIcon :platform="tip.platform" class="who__tip-icon" />{{ tipPlatform(tip.platform).name }}
            </a>
          </li>
        </ul>
      </div>
      <LibraryToggle v-if="author.handle && author.handle !== session.profile?.handle" kind="following" :target="author.handle" @changed="followChanged" />
      <!-- 整個頁首的摘要，獨占最後一列：不打斷作者自己選的簡介與打賞（ui.md §3.2） -->
      <ProfileStats
        class="who__stats"
        :works="author.cardCount"
        :chats="author.talkTotal"
        :followers="author.followers ?? 0"
        :following="author.following === undefined ? 0 : author.following"
        :following-open="author.followingVisibility === 'list'"
        :followers-open="author.followersVisibility === 'list'"
        @open="openList"
      />
    </header>
    <div v-else-if="!error" class="ghost who--ghost" aria-hidden="true" />
    <FollowListDialog
      v-if="list && author?.handle"
      :kind="list.kind"
      :handle="author.handle"
      :total="(list.kind === 'followers' ? author.followers : author.following) ?? 0"
      :opener="list.from"
      @close="list = null"
      @not-public="refreshCounts"
    />

    <CardGrid
      :cards="page?.items ?? []"
      :loading="loading && !page"
      :busy="loading"
      show-zone
      :empty-title="$t('author.empty.title')"
      :empty-hint="$t('author.empty.hint')"
    />
    <nav v-if="page && (page.offset > 0 || page.hasNext)" class="pager">
      <button class="btn btn--sm" :disabled="page.offset === 0" @click="go(Math.max(0, page.offset - page.limit),page.previousCursor)">← {{ $t("pager.prev") }}</button>
      <span class="subtle">
        {{ page.total === null
          ? $t("pager.page", { n: Math.floor(page.offset / page.limit) + 1 })
          : $t("pager.pageOf", { n: Math.floor(page.offset / page.limit) + 1, total: Math.ceil(page.total / page.limit) }) }}
      </span>
      <button class="btn btn--sm" :disabled="!page.hasNext" @click="go(page.offset + page.limit,page.nextCursor)">{{ $t("pager.next") }} →</button>
    </nav>
  </div>
</template>

<style scoped>
/* 作者的主題：底色鋪滿整個視窗（左右用陰影延伸、上下切齊，下方用最小高度補滿），不在內容下面或兩側露出看的人自己的紙色 */
.page[data-skin] { min-height: 100dvh; box-shadow: 0 0 0 100vmax var(--hr-page-bg); clip-path: inset(0 -100vmax); }
.who {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-5);
  padding: var(--s-5); margin-bottom: var(--s-5);
}
.who--ghost { height: 112px; border-radius: var(--r-lg); margin-bottom: var(--s-5); }
.who__face { width: 64px; height: 64px; border-radius: var(--r-pill); object-fit: cover; flex: none; font-size: 24px; }
/* 簡介兩行截斷：頭部再長，第一排卡片也要在手機首屏內（徽章第一期 ui.md §3.1） */
.who__bio {white-space:pre-wrap;overflow-wrap:anywhere;max-width:40rem;margin:var(--s-2) 0 0;display:-webkit-box;-webkit-line-clamp:2;line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
/* 展示列是子元件的根節點（不帶這一頁的 scope），選擇器要用 :deep */
.who__head { display: flex; flex-wrap: wrap; align-items: center; column-gap: var(--s-4); min-width: 0; }
.who__head > .who__name { flex: 0 1 auto; min-width: 0; }
:deep(.who__worn) { flex: 1 1 16rem; min-width: 0; }
/* 名字最多兩行，再長就省略：CommunityName 外層是 inline-flex，省略要加在名字文字那一層 */
.who__name :deep(.community-name > span:first-child) { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.who__level { display: inline-flex; vertical-align: middle; }
/* 社群等級在作者頁是次要資訊：和展示徽章同高同字級的中性標籤，不用強調色（美術總監 2026-11-03） */
.who__level :deep(.community-badge--level) { height: 28px; min-height: 28px; padding: 0 10px 0 7px; gap: 5px; background: var(--surface-2); color: var(--text-2); border-color: var(--line-strong); font-size: 12.5px; font-weight: 600; line-height: 1; }
.who__level :deep(.community-badge--level svg) { width: 16px; height: 16px; }
.who__tips { display: flex; flex-wrap: wrap; gap: var(--s-2); margin: var(--s-3) 0 0; padding: 0; list-style: none; }
.who__tip {
  display: inline-flex; align-items: center; gap: var(--s-2); height: var(--h-md); padding: 0 var(--s-3) 0 4px;
  border: 1px solid var(--line-strong); border-radius: var(--r-pill); background: var(--surface);
  font-size: 13px; font-weight: 600; color: var(--text); transition: border-color var(--dur) var(--ease), background var(--dur) var(--ease);
}
.who__tip:hover { border-color: var(--accent); background: var(--accent-tint); }
.who__tip-icon { width: 28px; height: 28px; }
.who__text { min-width: 0; margin-right: auto; flex: 1 1 20rem; }
.who__name { font-size: clamp(20px, 2.6vw, 26px); }
.who__id { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--s-3); margin: 4px 0 0; }
.who__joined { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.who__joined svg { width: 15px; height: 15px; }
.who__stats { flex: 1 0 100%; }
.cover { position: relative; height: 160px; margin-bottom: calc(var(--s-6) * -1); border-radius: var(--r-lg) var(--r-lg) 0 0; overflow: hidden; }
.cover img { width: 100%; height: 100%; object-fit: cover; object-position: right 40%; }
.cover::after { content: ""; position: absolute; inset: 0; background: linear-gradient(180deg, transparent 40%, color-mix(in srgb, hsl(var(--hue) 44% 89%) 85%, transparent) 90%, hsl(var(--hue) 44% 89%)); }
:root[data-mode="dark"] .cover::after { background: linear-gradient(180deg, transparent 40%, color-mix(in srgb, hsl(var(--hue) 24% 19%) 85%, transparent) 90%, hsl(var(--hue) 24% 19%)); }
.cover + .who { position: relative; }
.cover__banner { height: 100%; }
@media (max-width: 640px) {
  .cover { height: 96px; }
  /* 手機：頭像｜名字＋@handle，其下展示列、簡介、關注、數字各佔滿一列；「作者」小標省掉 */
  .who { display: grid; grid-template-columns: 56px minmax(0, 1fr); align-items: start; gap: var(--s-2) var(--s-3); padding: var(--s-4); }
  .who > * { min-width: 0; }
  .who__face { width: 56px; height: 56px; grid-row: 1 / 3; }
  .who__text { display: contents; }
  .who .eyebrow { display: none; }
  .who__name { grid-column: 2; grid-row: 1; align-self: end; font-size: 22px; }
  .who__id { grid-column: 2; grid-row: 2; margin: 0; }
  .who__head { display: contents; }
  .who > .who__text > .who__head > :deep(.who__worn), .who__bio, .who__tips { grid-column: 1 / -1; }
  .who__bio { margin: 0; }
  .who > .library-toggle { grid-column: 1 / -1; }
  .who > .library-toggle :deep(.btn) { width: 100%; }
  .who__joined { flex-basis: 100%; }
  .who__stats { grid-column: 1 / -1; margin-top: var(--s-4); }
}
</style>
