import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';
import { i18n } from '../src/lib/i18n';
const mocks = vi.hoisted(() => ({
  summary: { reviewer: true, pending: 5, reviews: 2, cases: 3, role: 'reviewer' },
  queue: vi.fn(async () => ({ items: [] })),
  rooms: { fail: true, total: 0, blockedCount: 0 },
  moderation: vi.fn(async (_path: string) => ({ items: [], hasNext: false })),
}));
vi.mock('../src/lib/session', () => ({ useSession: () => ({ me: { accountNumId: 7 }, accessToken: async () => 'synthetic' }) }));
vi.mock('../src/lib/api', async (original) => ({
  ...await original<object>(), fetchReviewMe: async () => mocks.summary, fetchReviewQueue: mocks.queue,
  // 留言與運營設定分頁：只驗分頁本身，不打網路
  fetchCommentQueue: async () => ({ total: 0, items: [] }), fetchCommentStats: async () => ({ held: 0, openReports: 0, removed7d: 0, medianHandleMs7d: null, holdReasons7d: {} }),
  fetchKeywords: async () => ({ items: [] }), fetchSettings: async () => ({ settings: { commentNewAccountDays: null, commentMaxLinks: null, commentReportFoldThreshold: null }, canEdit: false }),
}));
vi.mock('../src/lib/community', async (original) => ({
  ...await original<object>(),
  communityRequest: async (path: string) => {
    if (path.startsWith('/moderation/room-reports?')) {
      if (mocks.rooms.fail) throw new Error('agent_not_allowed');
      return { items: [], hasNext: false, total: mocks.rooms.total, blockedCount: mocks.rooms.blockedCount };
    }
    if (path === '/moderation/capabilities') return { moderationV2: false };
    if (path.endsWith('/count')) return { pending: 4 };
    if (path.endsWith('/settings')) return { canEdit: false, hours: { minor: 12, other: 72 } };
    if (path.endsWith('/stats')) return { pending: 4, priority: 1, dueSoon: 0, overdue: 0, closed: 0, medianMs: null };
    return { items: [], hasNext: false };
  },
}));
vi.mock('../src/lib/moderation', () => ({ moderationRequest: mocks.moderation }));
vi.mock('../src/lib/campaign', async (original) => ({ ...await original<object>(), fetchCampaigns: async () => ({ items: [], canEdit: false }), campaignsCached: async () => ({ items: [], canEdit: false }), fetchQueue: async () => ({ total: 0, items: [] }) }));
vi.mock('../src/pages/ReviewDetailPage.vue', () => ({ default: { template: '<h2>Review detail fixture</h2>' } }));
import { useReviewer } from '../src/lib/review';
import { setEventsForTest, setRoomsForTest } from '../src/lib/features';
import { router as siteRouter } from '../src/router';
let app: App, host: HTMLElement, router: Router;
beforeEach(async () => {
  host = document.createElement('div'); document.body.append(host);
  router = createRouter({ history: createMemoryHistory(), routes: siteRouter.options.routes });
  await router.push('/review');
  app = createApp({ render: () => h(RouterView) }).use(createPinia()).use(router).use(i18n);
  app.mount(host);
  await vi.waitFor(() => expect(mocks.queue).toHaveBeenCalled());
});
afterEach(() => { app?.unmount(); host?.remove(); vi.clearAllMocks(); });
const links = () => [...host.querySelectorAll<HTMLAnchorElement>('.management-nav a')];
it('keeps card review, reports, cases, works, comments, share campaign, members, history and settings inside one management workspace with separate counts', async () => {
  expect(host.querySelectorAll('h1')).toHaveLength(1);
  expect(host.querySelector('h1')!.textContent).toBe(i18n.global.t('moderation.title'));
  expect(links().map(a => a.getAttribute('href'))).toEqual(['/review', '/review/card-reports', '/review/cases', '/review/cards', '/review/comments', '/review/campaign', '/review/members', '/review/history', '/review/settings', '/review/ai']);
  await vi.waitFor(() => expect(links()[0]!.querySelector('.review-badge')?.textContent).toBe('2'));
  await vi.waitFor(() => expect(links()[1]!.querySelector('.review-badge')?.textContent).toBe('4'));
  expect(links()[2]!.querySelector('.review-badge')?.textContent).toBe('3');
  const shell = host.querySelector('.community-management');
  for (const [index, path] of ['/review', '/review/card-reports', '/review/cases', '/review/cards', '/review/comments', '/review/campaign', '/review/members', '/review/history', '/review/settings'].entries()) {
    await router.push(path); await nextTick();
    if (['reports','cases','cards','history'].includes(String(router.currentRoute.value.meta.managementTab))) expect(router.currentRoute.value.meta.petQuiet).toBe(true);
    expect(host.querySelector('.community-management')).toBe(shell);
    expect(host.querySelectorAll('h1')).toHaveLength(1);
    expect(links().filter(a => a.getAttribute('aria-current') === 'page')).toEqual([links()[index]]);
    expect(host.querySelector('a[href="/review/manage"]')).toBeNull();
  }
  await vi.waitFor(() => expect(mocks.moderation.mock.calls.map(c => c[0])).toContain('/cases?history=1&offset=0'));
  await router.push('/review/submission1'); await nextTick();
  expect(host.textContent).toContain('Review detail fixture');
  expect(host.querySelector('.community-management')).toBe(shell);
  expect(links()[0]!.getAttribute('aria-current')).toBe('page');
});
it('shows room reports to people who may read them while rooms are open or a report is still waiting', async () => {
  const room = () => links().find(a => a.getAttribute('href') === '/review/rooms');
  const visit = async (path: string) => { await router.push(path); await new Promise(r => setTimeout(r, 20)); await nextTick(); };
  // AI 帳號讀佇列會被拒：開關開著也不顯示
  setRoomsForTest(true); await visit('/review/comments');
  expect(room()).toBeUndefined();
  mocks.rooms.fail = false; await visit('/review/members');
  expect(room()!.textContent).toContain('房間檢舉');
  // 開關關掉：沒有案件就收起，還有沒處理的就留著
  setRoomsForTest(false); await visit('/review/comments');
  expect(room()).toBeUndefined();
  mocks.rooms.total = 3; await visit('/review/members');
  expect(room()!.querySelector('.review-badge')!.textContent).toBe('3');
  mocks.rooms.fail = true; mocks.rooms.total = 0; setRoomsForTest(null);
});
it('answers a typed /review/rooms like any unknown address while rooms are closed and nothing waits', async () => {
  const visit = async (path: string) => { await router.push(path); await new Promise(r => setTimeout(r, 30)); await nextTick(); };
  mocks.rooms.fail = false; mocks.rooms.total = 0; setRoomsForTest(false);
  await visit('/review/rooms');
  await vi.waitFor(() => expect(host.textContent).toContain(i18n.global.t('notFound.back')));
  expect(host.querySelector('.community-management')).toBeNull();
  mocks.rooms.blockedCount = 2;
  await visit('/review/members');
  expect(host.querySelector('a[href="/review/rooms"] .review-badge')?.textContent).toBe('2');
  await visit('/review/rooms');
  expect(host.querySelector('.community-management')).not.toBeNull();
  mocks.rooms.blockedCount = 0;
  // 還有沒處理完的、或正在看某一件：開關關著也要能處理完
  await visit('/review/rooms?case=g1');
  expect(host.querySelector('.community-management')).not.toBeNull();
  mocks.rooms.total = 1; await visit('/review/members'); await visit('/review/rooms');
  expect(host.querySelector('.community-management')).not.toBeNull();
  mocks.rooms.total = 0; setRoomsForTest(true); await visit('/review/members'); await visit('/review/rooms');
  expect(host.querySelector('.community-management')).not.toBeNull();
  mocks.rooms.fail = true; setRoomsForTest(null);
});
it('keeps legacy management bookmarks and all navigation in the selected language', async () => {
  await router.push('/en/review/manage?from=bookmark#pending'); await nextTick();
  expect(router.currentRoute.value.fullPath).toBe('/en/review/cases?from=bookmark#pending');
  expect(links().map(a => a.getAttribute('href'))).toEqual(['/en/review', '/en/review/card-reports', '/en/review/cases', '/en/review/cards', '/en/review/comments', '/en/review/campaign', '/en/review/members', '/en/review/history', '/en/review/settings', '/en/review/ai']);
  expect(router.currentRoute.value.meta.auth).toBe(true);
});
it('opens the Members tab for any reviewer, between works and history', async () => {
  await router.push('/review/members'); await nextTick();
  expect(links().filter(a => a.getAttribute('aria-current') === 'page').map(a => a.getAttribute('href'))).toEqual(['/review/members']);
  expect(host.querySelectorAll('h1')).toHaveLength(1);
});

it('the Events tab is there only for a reviewer whose events feature is open', async () => {
  const at = () => links().findIndex(a => a.getAttribute('href') === '/review/events');
  expect(at()).toBe(-1);
  setEventsForTest(true); await nextTick();
  expect(links()[at() - 1]!.getAttribute('href')).toBe('/review/campaign');
  expect(links()).toHaveLength(11);
  // 進得了工作台但不是審核人（例如只寫部落格）的人沒有這一格
  mocks.summary.reviewer = false;
  await useReviewer().refresh(); await nextTick();
  expect(at()).toBe(-1);
  mocks.summary.reviewer = true;
  setEventsForTest(null);
});
