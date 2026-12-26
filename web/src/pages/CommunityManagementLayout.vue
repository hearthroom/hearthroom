<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';
import { useReviewer } from '@/lib/review';
import { useSession } from '@/lib/session';
import { campaignsCached, clearCampaignsCache } from '@/lib/campaign';
import { useLocalePath } from '@/lib/use-locale';
import { useI18n } from 'vue-i18n';
import { siteName } from '../../../shared/site-name';
import ReviewBadge from '@/components/ReviewBadge.vue';
import { REPORT_QUEUE_API } from '@/lib/card-reports';
import { communityRequest } from '@/lib/community';
import { eventsOpen, roomsOpen, roomsPending } from '@/lib/features';
import { useRoomModerationMessages } from '@/lib/games-messages';
import { fetchRoomQueue } from '@/lib/room-moderation';
import { revealInScroller } from '@/lib/scroll-reveal';
const NotFoundPage = defineAsyncComponent(() => import('@/pages/NotFoundPage.vue'));
const route = useRoute();
const reviewer = useReviewer();
const session = useSession();
const { lp } = useLocalePath();
/**
 * 前三個分頁對「作品」，「留言」對卡片底下的留言；「成員」對「人」（補充包、活動徽章）。發補充包跟審卡同一個權限等級，所以每個審核人都看得到。
 * 「分享活動」審分享獎勵的申請，每個審核人（含 AI 帳號）都看得到。
 * 「發放」只給真人應用管理員：canEdit 由活動列表帶回，進工作台時讀一次，讀不到就當沒有（服務端仍逐次檢查）。
 * 「賽事」只給賽事預覽成員裡的審核人；只有應用管理員能改（服務端判）。
 * 「運營設定」每個審核人都看得到，只有應用管理員能改（服務端判）。
 * 「房間檢舉」給真人審核員：聯機房間開著，或還有沒處理完的案件時才出現（AI 帳號讀佇列會被拒，就不顯示）。
 * 「部落格」給供應商那邊本站應用的 owner／admin（不必是審核人；寫入時服務端每次再問一次）。
 */
const sections = [
  { key: 'reviews', path: '/review' },
  { key: 'reports', path: '/review/card-reports' },
  { key: 'cases', path: '/review/cases' },
  { key: 'cards', path: '/review/cards' },
  { key: 'comments', path: '/review/comments' },
  { key: 'campaign', path: '/review/campaign' },
  { key: 'members', path: '/review/members' },
  { key: 'history', path: '/review/history' },
  { key: 'settings', path: '/review/settings' },
] as const;
const canPay = ref(false);
const pendingReports = ref<number | null>(null);
/** 待處理的房間檢舉；null 是讀不到或沒有資格 */
const pendingRooms = ref<number | null>(null);
const roomsAsked = ref(false);
const roomTextReady = useRoomModerationMessages();
watch([() => route.path, () => reviewer.reviewer, () => session.me?.accountNumId], async () => {
  if (!reviewer.reviewer) return;
  const routeKey = route.path;
  const account = session.me?.accountNumId;
  try {
    const token = await session.accessToken();
    const result = token && await communityRequest<{ pending: number }>(REPORT_QUEUE_API + '/count', token);
    if (result && routeKey === route.path && account === session.me?.accountNumId) pendingReports.value = result.pending;
  } catch { /* The queue can still be opened. */ }
}, { immediate: true });
watch([() => route.path, () => reviewer.reviewer, () => session.me?.accountNumId], async () => {
  if (!reviewer.reviewer) { pendingRooms.value = null; return; }
  const routeKey = route.path;
  const account = session.me?.accountNumId;
  let next: number | null = null;
  try {
    const token = await session.accessToken();
    const queue = token && await fetchRoomQueue(token, 'open', 0, 1);
    if (queue) next = (queue.total ?? queue.items.length) + (queue.blockedCount ?? 0);
  } catch { /* 讀不到就不顯示；直接打網址時頁面會說明原因 */ }
  if (routeKey === route.path && account === session.me?.accountNumId) { pendingRooms.value = next; roomsAsked.value = true; }
}, { immediate: true });
onMounted(async () => {
  try { const token = await session.accessToken(); if (token) canPay.value = (await campaignsCached(token)).canEdit; } catch { /* 讀不到就不顯示發放分頁 */ }
});
// 工作台各頁共用的活動列表只活到離開工作台
onBeforeUnmount(clearCampaignsCache);
const blog = { key: 'blog', path: '/review/blog' } as const;
// 不是審核人的應用管理員只看得到部落格：分享活動與發放的服務端閘門都要審核人身分，給了分頁也打不開。
const visible = computed(() => {
  const list: { key: string; path: string }[] = reviewer.reviewer === false ? [] : [...sections];
  if (list.length && roomTextReady.value && pendingRooms.value !== null && (roomsOpen.value || pendingRooms.value > 0 || route.meta.managementTab === 'roomReports'))
    list.splice(list.findIndex((s) => s.key === 'reports') + 1, 0, { key: 'roomReports', path: '/review/rooms' });
  if (canPay.value && list.length) list.splice(list.findIndex((s) => s.key === 'campaign') + 1, 0, { key: 'payouts', path: '/review/payouts' });
  if (eventsOpen.value && reviewer.reviewer) list.splice(list.findIndex((s) => s.key === 'members'), 0, { key: 'events', path: '/review/events' });
  // 審核統計只給管理員；AI 仲裁給所有審核員（owner 2026-11-24「能審卡的人都能給 AI 打標」），兩格相鄰
  if (list.length && (reviewer.role === 'manager' || reviewer.role === 'owner')) list.push({ key: 'reviewStats', path: '/review/stats' });
  if (list.length) list.push({ key: 'aiReview', path: '/review/ai' });
  if (reviewer.blogWriter) list.push(blog);
  return list;
});
/** 沒開的功能跟亂打的網址看到同一頁：整頁的找不到頁，不套工作台 */
const closed = computed(() => route.meta.feature === 'events' && !eventsOpen.value);
/** 房間檢舉：開關關著時，還有沒處理完的、或正在看某一件才開得出來；問到之前先不畫，免得閃一下 */
const roomsShut = computed(() => route.meta.managementTab !== 'roomReports' || roomsOpen.value || route.query.case ? ''
  : roomsPending.value || (reviewer.reviewer && !roomsAsked.value) ? 'asking' : pendingRooms.value === 0 ? 'shut' : '');
const { locale } = useI18n();
const brand = computed(() => siteName(String(locale.value)));
// 窄螢幕的分頁列是橫向捲動：作用中的分頁沒有完整落在列裡就捲進來，不被右緣切掉。
// 分頁的寬度會在之後才定下來（待處理數徽章、字型），所以分頁一改變大小就再對一次，不只在換頁時量一次。
const navEl = ref<HTMLElement | null>(null);
function revealActiveTab() {
  const nav = navEl.value;
  const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
  if (nav && active) revealInScroller(nav, active);
}
let navObserver: ResizeObserver | null = null;
watch([navEl, () => route.meta.managementTab, () => visible.value.length], async ([nav]) => {
  await nextTick();
  navObserver?.disconnect();
  navObserver = null;
  if (nav && typeof ResizeObserver !== 'undefined') {
    navObserver = new ResizeObserver(() => revealActiveTab());
    navObserver.observe(nav);
    for (const item of nav.children) navObserver.observe(item);
  }
  revealActiveTab();
}, { immediate: true });
onBeforeUnmount(() => navObserver?.disconnect());
</script>
<template>
  <RouterView v-if="closed" />
  <NotFoundPage v-else-if="roomsShut === 'shut'" />
  <template v-else-if="roomsShut" />
  <!-- 卡片審核每天要進出很多次：手機上收起站名、大標與說明，只留分頁條，第一張卡不必捲（2026-11-02 體檢 R6） -->
  <div v-else class="page community-management" :class="{ 'community-management--compact': ['reviews','reports','roomReports','cases','history','cards'].includes(String(route.meta.managementTab)) }">
    <header class="management-head">
      <p class="eyebrow">{{ brand }}</p>
      <h1 class="display">{{ $t('moderation.title') }}</h1>
      <p class="subtle">{{ $t('moderation.intro') }}</p>
    </header>
    <nav ref="navEl" class="management-nav" :aria-label="$t('moderation.title')">
      <RouterLink v-for="section in visible" :key="section.key" :to="lp(section.path)" custom v-slot="{ href, navigate }">
        <a :href="href" class="management-nav__item" :class="{ 'management-nav__item--active': route.meta.managementTab === section.key }" :aria-current="route.meta.managementTab === section.key ? 'page' : undefined" @click="navigate">
          {{ $t(`moderation.tab.${section.key}`) }}
          <ReviewBadge v-if="section.key === 'reviews'" :count="reviewer.pendingReviews" />
          <ReviewBadge v-if="section.key === 'reports'" :count="pendingReports ?? 0" />
          <ReviewBadge v-if="section.key === 'roomReports'" :count="pendingRooms ?? 0" />
          <ReviewBadge v-if="section.key === 'cases'" :count="reviewer.pendingCases" />
          <ReviewBadge v-if="section.key === 'comments'" :count="reviewer.pendingComments" />
        </a>
      </RouterLink>
    </nav>
    <RouterView />
  </div>
</template>
<style scoped>
.management-head { margin-bottom: var(--s-5); }
.management-head h1 { font-size: clamp(24px, 3vw, 32px); margin: var(--s-1) 0 var(--s-2); }
.management-nav { display: flex; gap: var(--s-2); flex-wrap: wrap; padding: var(--s-1); margin-bottom: var(--s-5); background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--r-md); }
.management-nav__item { display: flex; align-items: center; justify-content: center; min-height: 44px; padding: var(--s-2) var(--s-4); border-radius: var(--r-sm); color: var(--text-2); font-size: 14px; font-weight: 600; text-align: center; white-space: nowrap; }
.management-nav__item:hover { color: var(--text); background: var(--surface); }
.management-nav__item--active { color: var(--accent-text); background: var(--surface); box-shadow: 0 1px 3px var(--line); }
@media (max-width: 600px) { .community-management--compact .management-head { display: none; } .community-management--compact .management-nav { margin-bottom: var(--s-4); } }
/* 窄螢幕：分頁橫向捲動，分頁不會落單一格；內容捲到容器邊緣才消失 */
@media (max-width: 600px) { .management-nav { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; } .management-nav::-webkit-scrollbar { display: none; } .management-nav__item { flex: 0 0 auto; padding-inline: var(--s-3); } }
</style>
