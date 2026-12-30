<script setup lang="ts">
import { stageAvailable } from "@stage-site";
/**
 * 主頁分區。「作品」只放已發布的卡——就是訪客看到的樣子；草稿、審核、額度、編輯都留在「我的卡片」
 * （owner 2026-10-19：主頁不是第二個我的卡片）。私密、收藏、最近對話只有自己看得到，標一把鎖。
 * 「私密」唯讀列出還沒公開的卡（僅自己＋有連結）；關注名單改由上方統計列開彈窗（任務 2026-11-29-profile-private-tab）。
 * 分區、頁碼與篩選記在網址上（?tab=&page=&access=），重新整理或分享連結都回到同一個位置。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import AccountIcon from '@/components/AccountIcon.vue';
import ActionToast from '@/components/ActionToast.vue';
import CardGrid from '@/components/CardGrid.vue';
import CoverImg from '@/components/CoverImg.vue';
import PinMenu from '@/components/profile/PinMenu.vue';
import PinReplaceDialog from '@/components/profile/PinReplaceDialog.vue';
import PrivateCardTile from '@/components/profile/PrivateCardTile.vue';
import { useCardPins } from '@/components/profile/use-card-pins';
import { useSession } from '@/lib/session';
import { useLocalePath } from '@/lib/use-locale';
import { DEFAULT_PROVIDER, can } from '@/lib/provider';
import { ApiError, fetchBoard, fetchMyCards, type MyCard } from '@/lib/api';
import { accountToken } from '@/lib/connections';
import { fetchConversations, libraryRequest, type ConversationSummary } from '@/lib/library';
import { useWorkVisibilityCapability, useWorkVisibilityKnown } from '@/lib/work-visibility-capability';
import { platformPath } from '@/lib/connection-ui';
import { displayName } from '@/lib/display-name';
import { contentLang } from '@/lib/i18n';
import { hueFrom, relativeTime } from '@/lib/format';
import type { CommunityCard } from '@/lib/types';

const props = defineProps<{ works: number | null }>();
const session = useSession();
const route = useRoute(), router = useRouter();
const { lp, locale } = useLocalePath();
const { t } = useI18n();

const TABS = ['works', 'private', 'saved', 'recent'] as const;
type Tab = (typeof TABS)[number];
const PRIVATE: Tab[] = ['private', 'saved', 'recent'];
/* 「私密」靠可見度功能讀卡（只有 Harbor 帳號有）：功能沒開就不出現這一格 */
const sharing = useWorkVisibilityCapability(), sharingKnown = useWorkVisibilityKnown();
const harbor = computed(() => session.profile?.identities.find(i => i.provider === DEFAULT_PROVIDER));
const availableTabs = computed<readonly Tab[]>(() => TABS.filter(key => (key !== 'recent' || stageAvailable) && (key !== 'private' || (sharing.value && !!harbor.value))));
// 網址直接進「私密」時，功能開關還在讀就先停在私密（顯示載入），讀回來不支援才退回作品
const tab = computed<Tab>(() => {
  const wanted = route.query.tab as Tab;
  if (wanted === 'private' && !sharingKnown.value) return 'private';
  return availableTabs.value.includes(wanted) ? wanted : 'works';
});
const privateAccount = computed(() => tab.value === 'private' && sharingKnown.value ? harbor.value?.externalId : undefined);
const page = computed(() => Math.max(1, Math.floor(Number(route.query.page) || 1)));
const sort = computed(() => (route.query.sort === 'hot' ? 'hot' : 'new'));
const ACCESS = ['nonpublic', 'private', 'unlisted'] as const;
type Access = (typeof ACCESS)[number];
const access = computed<Access>(() => (ACCESS.includes(route.query.access as Access) ? (route.query.access as Access) : 'nonpublic'));
/** 作品頁第一格放「建立新卡」，一頁 23 張卡＋它＝24 格，欄數 2／3／4／6 都排得滿 */
const WORKS_PAGE = 23, LIST_PAGE = 24;
function go(next: Partial<{ tab: Tab; page: number; sort: 'new' | 'hot'; access: Access; cursor: string }>) {
  const nextTab = next.tab ?? tab.value;
  const changedTab = !!next.tab && next.tab !== tab.value;
  // 換分區就回第一頁、排序與篩選回預設；排序只記在作品分區，篩選只記在私密分區
  const nextSort = nextTab === 'works' ? next.sort ?? (changedTab ? 'new' : sort.value) : 'new';
  const nextAccess = nextTab === 'private' ? next.access ?? (changedTab ? 'nonpublic' : access.value) : 'nonpublic';
  const nextPage = next.page ?? 1;
  // 作品頁的游標只跟著翻頁走；換分區、排序、篩選都丟掉
  const keptCursor = nextTab === 'works' && nextPage > 1 ? next.cursor : undefined;
  const moved = router.replace({ query: { ...route.query, cursor: keptCursor, tab: nextTab === 'works' ? undefined : nextTab, page: nextPage > 1 ? String(nextPage) : undefined, sort: nextSort === 'hot' ? 'hot' : undefined, access: nextAccess === 'nonpublic' ? undefined : nextAccess } });
  // 切分區不動捲動位置（路由 keepScrollOnQuery）；翻頁時分頁鈕在底下，捲回分區列的頂端，但已經看得到就不動
  if (next.page && area.value && area.value.getBoundingClientRect().top < 0) area.value.scrollIntoView({ block: 'start' });
  return moved;
}
const area = ref<HTMLElement | null>(null);
const cursor = computed(() => (typeof route.query.cursor === 'string' ? route.query.cursor : undefined));
const cursors = ref<{ next?: string; previous?: string }>({});

const cards = ref<CommunityCard[]>([]), chats = ref<ConversationSummary[]>([]), mine = ref<MyCard[]>([]);
const loading = ref(true), failed = ref(false), hasNext = ref(false), total = ref<number | null>(null);
/** 私密分區的骨架：預期 200ms 內回來的不顯示 */
const showSkeleton = ref(false);
let sequence = 0, skeletonTimer: ReturnType<typeof setTimeout> | undefined;
let loadedPrivateAccount: number | undefined;
async function load(forceFresh = false) {
  const seq = ++sequence;
  const account = privateAccount.value;
  if (account !== loadedPrivateAccount) {
    mine.value = [];
    loadedPrivateAccount = undefined;
    if (tab.value === 'private') total.value = null;
  }
  loading.value = true; failed.value = false; hasNext.value = false;
  clearTimeout(skeletonTimer); showSkeleton.value = false;
  skeletonTimer = setTimeout(() => { if (seq === sequence && loading.value) showSkeleton.value = true; }, 200);
  // 私密分區要等功能開關與 Harbor 帳號都讀回來才讀：先停在載入，讀回來時下面的 watch 會再叫一次
  if (tab.value === 'private' && account === undefined) return;
  try {
    const handle = session.profile?.handle;
    if (tab.value === 'works') {
      if (!handle) return;
      try {
        const result = await fetchBoard({ author: handle, profile: 1, sort: sort.value, limit: WORKS_PAGE, offset: (page.value - 1) * WORKS_PAGE, ...(cursor.value ? { cursor: cursor.value } : {}), lang: contentLang(locale.value) });
        if (seq === sequence) { cards.value = result.items; hasNext.value = result.hasNext; total.value = result.total; cursors.value = { next: result.nextCursor, previous: result.previousCursor }; }
      } catch (error) {
        // 置頂順序變了、或是舊書籤：游標作廢，回第 1 頁重讀
        if (seq !== sequence || !(error instanceof ApiError) || error.code !== 'invalid_cursor') throw error;
        go({ page: 1 });
      }
      return;
    }
    if (account !== undefined) {
      // 進私密欄時重抓作者清單；同次停留可讀原始清單快取，權限仍由 Worker 即時核對。
      const token = await accountToken(DEFAULT_PROVIDER, account);
      if (seq !== sequence) return;
      if (!token) throw new Error('auth');
      const fresh = forceFresh || loadedPrivateAccount !== account;
      const options = { provider: DEFAULT_PROVIDER, page: page.value, pageSize: LIST_PAGE, access: access.value } as const;
      const result = await fetchMyCards(token, { ...options, fresh }).catch((error: unknown) => {
        // 舊清單可能還含剛刪除的卡。讓 Worker 重抓清單後再驗一次權限。
        if (seq !== sequence || fresh || !(error instanceof ApiError) || error.status !== 404 || error.code !== 'card_not_found') throw error;
        return fetchMyCards(token, { ...options, fresh: true });
      });
      if (seq === sequence) {
        loadedPrivateAccount = account;
        mine.value = result.items; hasNext.value = result.hasNext; total.value = result.total;
      }
      return;
    }
    const token = await session.accessToken();
    if (!token) throw new Error('auth');
    if (tab.value === 'recent') {
      const result = await fetchConversations(token, contentLang(locale.value), page.value);
      if (seq === sequence) { chats.value = result.conversations; hasNext.value = result.hasNextPage; }
    } else {
      const result = await libraryRequest<{ items: CommunityCard[]; hasNext: boolean }>(`favorites?offset=${(page.value - 1) * LIST_PAGE}&lang=${contentLang(locale.value)}`, token);
      if (seq === sequence) { cards.value = result.items; hasNext.value = result.hasNext; }
    }
  } catch { if (seq === sequence) failed.value = true; }
  finally { if (seq === sequence) { loading.value = false; showSkeleton.value = false; clearTimeout(skeletonTimer); } }
}
let loaded = Promise.resolve();
watch([tab, page, sort, access, cursor, locale, () => session.profile?.handle, privateAccount], () => { loaded = load(); }, { immediate: true });

const pins = useCardPins({
  cards,
  token: () => session.accessToken(),
  async reload(firstPage) {
    if (firstPage && area.value && area.value.getBoundingClientRect().top < 0) area.value.scrollIntoView({ block: 'start' });
    if (firstPage && (page.value > 1 || cursor.value)) {
      // 換頁由上面的 watch 重讀；等它讀完，焦點才有卡可以跟
      await go({ page: 1 });
      await nextTick();
      await loaded;
    } else await load();
    await nextTick();
  },
});
// 只有看作品時讀置頂清單；換帳號時丟掉前一個人的清單與游標
watch([() => session.profile?.handle, () => tab.value === 'works', locale], ([handle, works], [before] = [undefined, false, '']) => {
  if (before && handle !== before) { pins.reset(); if (cursor.value || page.value > 1) go({ page: 1 }); }
  if (handle && works) void pins.load();
}, { immediate: true });
const { state: pinState, readFailed: pinsFailed, message: pinMessage, announcement: pinAnnouncement, replacing } = pins;
onBeforeUnmount(() => {
  sequence++;
  clearTimeout(skeletonTimer);
});
const time = (chat: ConversationSummary) => { const v = Date.parse(chat.lastChatTime || chat.createTime || ''); return Number.isFinite(v) ? relativeTime(v) : ''; };
const range = computed(() => (tab.value !== 'works' && tab.value !== 'private') || total.value === null
  ? t('pager.page', { n: page.value })
  : t('pager.pageOf', { n: page.value, total: Math.max(1, Math.ceil(total.value / (tab.value === 'works' ? WORKS_PAGE : LIST_PAGE))) }));
/** 一張未公開的卡都沒有（不是篩選後沒有）：只留提示句，主行動在空態面板裡 */
const noPrivate = computed(() => tab.value === 'private' && !loading.value && !failed.value && access.value === 'nonpublic' && total.value === 0);
const tabIcon = (k: Tab) => (k === 'works' ? 'cards' : k === 'private' ? 'eyeOff' : k === 'saved' ? 'heart' : 'chat');
const createTo = computed(() => lp(can('editor') ? '/create' : '/mine'));
</script>

<template>
  <section ref="area" class="tabs-area" :aria-label="$t('profile.tabs.label')">
    <div role="tablist" class="tabbar" :aria-label="$t('profile.tabs.label')">
      <button v-for="k in availableTabs" :key="k" role="tab" type="button" class="tab" :class="{ 'tab--on': tab === k }" :aria-selected="tab === k" @click="go({ tab: k })">
        <span class="tab__icon"><AccountIcon :name="tabIcon(k)" /></span>
        {{ $t('profile.tabs.' + k) }}
        <span v-if="k === 'works' && works !== null" class="tab__count">{{ works }}</span>
        <AccountIcon v-if="PRIVATE.includes(k)" name="lock" class="tab__lock" :aria-label="$t('profile.onlyYou')" :title="$t('profile.onlyYou')" />
      </button>
    </div>

    <template v-if="tab === 'works'">
      <div class="toolbar">
        <span class="toolbar__hint"><AccountIcon name="eye" /><span>{{ $t('profile.worksHint') }}</span></span>
        <div class="seg" role="radiogroup" :aria-label="$t('profile.sortNew')">
          <button type="button" role="radio" class="seg__item" :class="{ 'seg__item--on': sort === 'new' }" :aria-checked="sort === 'new'" @click="go({ sort: 'new' })">{{ $t('profile.sortNew') }}</button>
          <button type="button" role="radio" class="seg__item" :class="{ 'seg__item--on': sort === 'hot' }" :aria-checked="sort === 'hot'" @click="go({ sort: 'hot' })">{{ $t('profile.sortHot') }}</button>
        </div>
        <RouterLink :to="lp('/mine')" class="btn btn--sm toolbar__manage">{{ $t('profile.manageCards') }}<AccountIcon name="arrow" /></RouterLink>
      </div>
      <p v-if="failed" class="notice notice--error" role="alert">{{ $t('library.loadFailed') }} <button class="btn btn--sm" @click="load()">{{ $t('library.retry') }}</button></p>
      <p v-else-if="pinsFailed" class="notice notice--error" role="alert">{{ $t('library.loadFailed') }} <button class="btn btn--sm" @click="pins.load()">{{ $t('library.retry') }}</button></p>
      <div v-if="!failed" class="works">
        <CardGrid :cards="cards" :loading="loading && !cards.length" :busy="loading" :empty-title="$t('profile.worksEmpty')" :empty-hint="$t('profile.worksEmptyHint')">
          <template v-if="pinState" #card-menu="{ card }">
            <PinMenu :card-id="card.id" :name="displayName(card.name, locale)" :actions="pins.actions(card)" @select="(action) => pins.act(card, action)" />
          </template>
          <template #lead>
            <RouterLink :to="createTo" class="create"><span class="create__plus"><AccountIcon name="plus" /></span><strong>{{ $t('profile.createCard') }}</strong><span>{{ $t('profile.createHint') }}</span></RouterLink>
          </template>
        </CardGrid>
      </div>
    </template>


    <template v-else-if="tab === 'private'">
      <div class="toolbar toolbar--private">
        <span class="toolbar__hint"><AccountIcon name="lock" /><span>{{ $t('profile.onlyYou') }} · {{ $t('profile.privateHint') }}</span></span>
        <template v-if="!noPrivate">
          <div class="seg" role="radiogroup" :aria-label="$t('mine.filter.label')">
            <button v-for="a in ACCESS" :key="a" type="button" role="radio" class="seg__item" :class="{ 'seg__item--on': access === a }" :aria-checked="access === a" @click="go({ access: a })">{{ a === 'nonpublic' ? $t('mine.filter.all') : $t(`visibility.short.${a}`) }}</button>
          </div>
          <RouterLink :to="lp('/mine')" class="btn btn--sm toolbar__manage">{{ $t('profile.manageCards') }}<AccountIcon name="arrow" /></RouterLink>
        </template>
      </div>
      <p v-if="failed" class="notice notice--error" role="alert">{{ $t('library.loadFailed') }} <button class="btn btn--sm" @click="load(true)">{{ $t('library.retry') }}</button></p>
      <div v-else-if="loading && !mine.length" class="pgrid" :aria-busy="true"><template v-if="showSkeleton"><div v-for="n in 8" :key="n" class="ghost pgrid__ghost" aria-hidden="true" /></template></div>
      <div v-else-if="noPrivate" class="empty panel">
        <p class="empty__title">{{ $t('profile.privateEmptyTitle') }}</p>
        <p class="empty__hint muted">{{ $t('profile.privateEmptyHint') }}</p>
        <RouterLink :to="createTo" class="btn btn--primary"><AccountIcon name="plus" />{{ $t('profile.createCard') }}</RouterLink>
      </div>
      <div v-else-if="!mine.length" class="empty panel">
        <p class="empty__title">{{ $t('mine.filterEmpty') }}</p>
        <button type="button" class="btn" @click="go({ access: 'nonpublic' })">{{ $t('mine.clearFilters') }}</button>
      </div>
      <div v-else class="pgrid" :aria-busy="loading || undefined">
        <PrivateCardTile v-for="(card, i) in mine" :key="card.num ?? card.roleId" :card="card" :eager="i < 6" />
      </div>
    </template>

    <template v-else>
      <p class="toolbar toolbar__hint"><AccountIcon name="lock" /><span>{{ $t('profile.onlyYou') }} · {{ $t(`library.${tab === 'saved' ? 'favorites' : 'conversations'}Hint`) }}</span></p>
      <p v-if="failed" class="notice notice--error" role="alert">{{ $t('library.loadFailed') }} <button class="btn btn--sm" @click="load()">{{ $t('library.retry') }}</button></p>
      <CardGrid v-else-if="tab === 'saved'" :cards="cards" :loading="loading && !cards.length" :busy="loading" :empty-title="$t('library.favoritesEmpty')" :empty-hint="$t('library.favoritesHint')" />
      <div v-else-if="loading" class="rows" aria-hidden="true"><div v-for="n in 4" :key="n" class="ghost rows-ghost" /></div>
      <div v-else-if="!chats.length" class="empty panel"><p class="empty__title">{{ $t('library.conversationsEmpty') }}</p><RouterLink class="btn" :to="lp('/')">{{ $t('library.discover') }}</RouterLink></div>
      <div v-else class="rows">
        <a v-for="chat in chats" :key="`${chat.provider}:${chat.conversationRoleId}`" :href="platformPath(lp(`/play/${encodeURIComponent(chat.cardNumber ?? chat.conversationRoleId)}?resume=${encodeURIComponent(chat.conversationId)}`), chat.provider)" class="row panel">
          <CoverImg v-if="chat.roleAvatar" class="row__avatar" :src="chat.roleAvatar" loading="lazy" /><span v-else class="row__avatar mono" :style="{ '--h': hueFrom(chat.roleName) }"><AccountIcon name="cards" /></span>
          <span class="row__body"><strong>{{ chat.conversationTitle || displayName(chat.roleName, locale) || $t('library.untitled') }}</strong><span v-if="chat.conversationTitle" class="muted">{{ displayName(chat.roleName, locale) }}</span></span>
          <time v-if="time(chat)" class="row__time">{{ time(chat) }}</time>
          <span class="btn btn--sm">{{ $t('library.resume') }}</span>
        </a>
      </div>
    </template>

    <p class="sr-only" aria-live="polite">{{ pinAnnouncement }}</p>
    <PinReplaceDialog v-if="replacing && pinState" :pins="pinState.pins" :limit="pinState.limit" :name="displayName(replacing.name, locale)" @replace="pins.replace" @cancel="pins.cancel" />
    <ActionToast v-if="pinMessage" :message="pinMessage" @dismiss="pinMessage = ''" />

    <nav v-if="!loading && !failed && (page > 1 || hasNext)" class="pager" :aria-label="$t('profile.tabs.' + tab)">
      <button class="btn btn--sm" :disabled="page === 1" @click="go({ page: page - 1, cursor: cursors.previous })">← {{ $t('pager.prev') }}</button>
      <span class="subtle">{{ range }}</span>
      <button class="btn btn--sm" :disabled="!hasNext" @click="go({ page: page + 1, cursor: cursors.next })">{{ $t('pager.next') }} →</button>
    </nav>
  </section>
</template>

<style scoped>
/* 單欄 minmax(0,1fr)：不換行的長句（提示句、卡名）不能把整欄撐得比螢幕寬 */
.tabs-area { scroll-margin-top: calc(var(--header-h) + 48px); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--s-4); min-width: 0; }
.tabbar { position: sticky; top: calc(var(--header-h) + 8px); z-index: 3; display: flex; gap: 4px; padding: 6px; overflow-x: auto; border-radius: var(--r-lg); background: color-mix(in srgb, var(--surface-2) 84%, transparent); backdrop-filter: saturate(180%) blur(16px); box-shadow: 0 0 0 1px var(--line); scrollbar-width: none; container-type: inline-size; }
.tabbar::-webkit-scrollbar { display: none; }
.tab { display: inline-flex; flex: none; align-items: center; gap: 8px; height: 44px; padding: 0 14px 0 10px; border: 0; border-radius: var(--r-md); background: none; font: inherit; font-size: 14.5px; font-weight: 500; color: var(--text-2); white-space: nowrap; cursor: pointer; }
.tab:hover { background: color-mix(in srgb, var(--text) 5%, transparent); color: var(--text); }
.tab__icon { display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--r-sm); color: var(--text-3); }
.tab__icon svg { width: 15px; height: 15px; }
.tab--on { background: var(--surface); color: var(--text); font-weight: 650; box-shadow: 0 0 0 1px var(--line), 0 4px 12px -6px rgba(16, 16, 24, 0.25); }
.tab--on .tab__icon { background: var(--accent-grad); color: var(--on-accent); }
.tab__count { min-width: 22px; height: 20px; padding: 0 6px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--text) 7%, transparent); font-size: 12px; font-weight: 600; line-height: 20px; text-align: center; color: var(--text-3); font-variant-numeric: tabular-nums; }
.tab--on .tab__count { background: var(--accent-tint); color: var(--accent-text); }
.tab__lock { width: 12px !important; height: 12px !important; color: var(--text-3); }
@container (max-width: 720px) { .tab__icon { display: none; } .tab { padding: 0 12px; } }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3); margin: 0; }
.toolbar__hint { display: inline-flex; flex: 1; align-items: center; gap: 8px; min-width: 0; font-size: 13px; color: var(--text-3); }
.toolbar__hint > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.toolbar__hint svg { width: 15px; height: 15px; flex: none; }
.toolbar__manage svg { width: 14px; height: 14px; }
/* 私密的提示句較長：放得下就和篩選同一列，放不下自己一列（省略號），篩選與管理鈕換到下一列、管理鈕靠右 */
.toolbar--private .toolbar__hint { flex: 1 1 auto; }
.toolbar--private .toolbar__manage { margin-left: auto; }
.seg { display: flex; flex: none; padding: 3px; border-radius: var(--r-pill); background: var(--surface-2); }
.seg__item { height: 28px; padding: 0 12px; border: 0; border-radius: var(--r-pill); background: none; font: inherit; font-size: 13px; color: var(--text-2); cursor: pointer; white-space: nowrap; }
.seg__item:not(.seg__item--on):is(:hover, :active) { color: var(--text); }
.seg__item--on { background: var(--text); color: var(--surface); }
/* 主欄比整頁窄：照容器寬度排欄，不照視窗 */
.works :deep(.grid) { grid-template-columns: repeat(auto-fill, minmax(172px, 1fr)); }
/* 私密分區跟作品同一套格線；一頁 24 張、沒有「建立新卡」那一格 */
.pgrid { display: grid; gap: var(--s-5) var(--s-4); grid-template-columns: repeat(auto-fill, minmax(172px, 1fr)); }
.pgrid__ghost { aspect-ratio: 3 / 5.3; border-radius: var(--r-md); }
.create { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; min-width: 0; min-height: 260px; padding: var(--s-4); border-radius: var(--r-md); text-align: center; color: var(--text-2); background: repeating-linear-gradient(135deg, transparent 0 10px, color-mix(in srgb, var(--accent) 4%, transparent) 10px 20px), color-mix(in srgb, var(--accent) 5%, var(--surface)); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--accent) 35%, transparent); }
.create:hover { box-shadow: inset 0 0 0 1.5px var(--accent), var(--shadow-md); }
.create__plus { display: grid; place-items: center; width: 52px; height: 52px; border-radius: 16px; background: var(--accent-grad); color: var(--on-accent); }
.create__plus svg { width: 24px; height: 24px; }
.create strong { font-size: 15px; color: var(--text); }
.create span:last-child { font-size: 12px; line-height: 1.5; color: var(--text-3); }
.rows { display: grid; gap: var(--s-3); }
.rows-ghost { height: 76px; border-radius: var(--r-md); }
.row { display: flex; align-items: center; gap: var(--s-3); padding: var(--s-3) var(--s-4); color: inherit; }
.row__avatar { flex: none; width: 44px; height: 58px; border-radius: var(--r-sm); object-fit: cover; display: grid; place-items: center; }
.row__body { display: grid; gap: 2px; flex: 1; min-width: 0; }
.row__body strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row__time { font-size: 12px; color: var(--text-3); white-space: nowrap; }
.empty { display: grid; justify-items: center; gap: var(--s-3); padding: var(--s-7) var(--s-5); text-align: center; }
.empty__title { margin: 0; font-weight: 600; }
.empty__hint { margin: 0; }
.empty .btn svg { width: 16px; height: 16px; }
.pager { display: flex; align-items: center; justify-content: center; gap: var(--s-4); }
@media (max-width: 700px) { .tabbar { top: calc(var(--header-h) + 4px); } .tab { height: 38px; } .works :deep(.grid), .pgrid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
