/**
 * 主頁「私密」分區與關注名單彈窗（任務 2026-11-29-profile-private-tab）：
 * 分區列換成 作品／私密／收藏（／最近對話）、私密分區唯讀列出還沒公開的卡並可篩選、
 * 上方「關注」開名單彈窗而不是切分區、舊的 ?tab=following 落回作品。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive, ref, type App } from 'vue';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';
import { i18n } from '../src/lib/i18n';
import { ApiError } from '../src/lib/api';

const fixture = vi.hoisted(() => ({
  community: vi.fn(), mine: vi.fn(), own: vi.fn(), sharing: true, known: null as null | { value: boolean },
  session: {
    me: { accountNumId: 7 }, ready: true, displayName: 'Author', avatarUrl: '', wallet: { score: 0, tempScore: 0, plans: [] },
    profile: { handle: 'author01', memberSince: 0, bio: '', cover: '', followingVisibility: 'hidden', followersVisibility: 'count', followers: 3, following: 2, tipLinks: [], identities: [{ provider: 'arkolink', externalId: 7, linkedAt: 0 }] },
    accessToken: async () => 'tok', logout: vi.fn(),
  } as any,
}));
vi.mock('../src/lib/session', () => ({ useSession: () => reactive(fixture.session) }));
vi.mock('../src/lib/review', () => ({ useReviewer: () => ({ reviewer: false, blogWriter: false, pending: 0 }) }));
vi.mock('../src/lib/notifications', () => ({ useNotifications: () => ({ unread: 0 }) }));
vi.mock('../src/lib/track', () => ({ track: () => {}, currentSurface: () => 'me', setSurface: () => {} }));
vi.mock('../src/lib/community', async (o) => ({ ...(await o<object>()), communityRequest: fixture.community }));
vi.mock('../src/lib/api', async (o) => ({
  ...(await o<object>()),
  fetchAuthor: async () => ({ cardCount: 5, talkTotal: 30 }),
  fetchBoard: async () => ({ items: [], total: 0, hasNext: false, limit: 23, offset: 0, sort: 'new' }),
  fetchMyCards: fixture.mine, fetchOwnFollowList: fixture.own,
}));
vi.mock('../src/lib/campaign', async (o) => ({ ...(await o<object>()), fetchPublicCampaigns: async () => ({ items: [] }) }));
vi.mock('../src/lib/connections', () => ({ accountToken: async () => 'harbor-tok', connectAccount: vi.fn() }));
vi.mock('../src/lib/work-visibility-capability', () => ({ useWorkVisibilityCapability: () => ref(fixture.sharing), useWorkVisibilityKnown: () => (fixture.known ??= ref(true)) }));
vi.mock('../src/lib/card-pins', async (o) => ({ ...(await o<object>()), fetchPins: async () => ({ pins: [], limit: 3 }) }));
import MePage from '../src/pages/MePage.vue';

const t = i18n.global.t;
let app: App | null = null, el: HTMLDivElement | null = null, router: Router;
const settle = async () => { for (let i = 0; i < 8; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); } };
const card = (n: number, access: 'private' | 'unlisted', extra: Record<string, unknown> = {}) => ({
  roleId: `role-${n}`, num: 100 + n, name: `Card ${n}`, summary: 'S', avatarUrl: null, zone: 'all', visibility: '', talkNum: 0, registered: false,
  workVisibility: { access }, ...extra,
});
const minePage = (items: unknown[], total = items.length, hasNext = false) => ({ items, total, registeredTotal: 0, quota: {}, page: 1, pageSize: 24, hasNext });
async function mount(at = '/me') {
  fixture.community.mockImplementation(async (path: string) => (path.endsWith('/badges')
    ? { items: [], featured: [], public: false }
    : { enabled: true, invite: null, link: { name: 'x', state: 'synced' }, xp: 0, level: 0, badges: [], xpEnabled: true, preferences: {} }));
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/me', component: MePage }, { path: '/:p(.*)*', component: { template: '<div/>' } }] });
  await router.push(at); await router.isReady();
  el = document.createElement('div'); document.body.append(el);
  app = createApp(RouterView).use(createPinia()).use(router).use(i18n);
  app.mount(el); await settle();
  return el;
}
beforeEach(() => { fixture.sharing = true; fixture.known = null; fixture.mine.mockReset(); fixture.own.mockReset(); });
afterEach(() => { app?.unmount(); el?.remove(); app = null; el = null; document.body.innerHTML = ''; vi.clearAllMocks(); });
const tabs = (root: Element) => [...root.querySelectorAll('[role="tab"]')].map((b) => b.textContent!.trim());

it('puts 私密 right after 作品, locks it, and drops the 關注 tab', async () => {
  const root = await mount();
  const names = tabs(root);
  expect(names[0]).toContain(t('profile.tabs.works'));
  expect(names[1]).toBe(t('profile.tabs.private'));
  expect(names[2]).toBe(t('profile.tabs.saved'));
  expect(names.some((n) => n === t('profile.stat.following'))).toBe(false);
  const privateTab = root.querySelectorAll('[role="tab"]')[1]!;
  expect(privateTab.querySelector(`[aria-label="${t('profile.onlyYou')}"]`)).not.toBeNull();
});

it('hides 私密 when card visibility is not available', async () => {
  fixture.sharing = false;
  const root = await mount('/me?tab=private');
  expect(tabs(root).includes(t('profile.tabs.private'))).toBe(false);
  expect(root.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain(t('profile.tabs.works'));
  expect(fixture.mine).not.toHaveBeenCalled();
});

it('lists both kinds of unpublished cards read-only, and filters through the URL', async () => {
  fixture.mine.mockResolvedValue(minePage([card(1, 'private', { editedAt: Date.now() - 3 * 86400000 }), card(2, 'unlisted')], 30, true));
  const root = await mount('/me?tab=private');
  expect(fixture.mine).toHaveBeenLastCalledWith('harbor-tok', expect.objectContaining({ provider: 'arkolink', page: 1, pageSize: 24, access: 'nonpublic', fresh: true }));
  const tiles = root.querySelectorAll('.pcard');
  expect(tiles).toHaveLength(2);
  expect(tiles[0]!.querySelector('.pcard__access')!.textContent).toBe(t('visibility.short.private'));
  expect(tiles[1]!.querySelector('.pcard__access')!.textContent).toBe(t('visibility.short.unlisted'));
  expect(tiles[0]!.querySelector('a')!.getAttribute('href')).toBe('/cards/101');
  expect(tiles[0]!.querySelector('.pcard__meta')).not.toBeNull();
  expect(tiles[1]!.querySelector('.pcard__meta')).toBeNull();
  expect(root.querySelectorAll('.pcard button')).toHaveLength(0);
  expect(root.querySelector('a[href="/mine"]')).not.toBeNull();

  const seg = [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(seg.map((b) => b.textContent)).toEqual([t('mine.filter.all'), t('visibility.short.private'), t('visibility.short.unlisted')]);
  await router.replace({ query: { tab: 'private', page: '2' } }); await settle();
  expect(fixture.mine).toHaveBeenLastCalledWith('harbor-tok', expect.objectContaining({ page: 2, access: 'nonpublic', fresh: false }));
  seg[2]!.click(); await settle();
  expect(router.currentRoute.value.query).toMatchObject({ tab: 'private', access: 'unlisted' });
  expect(router.currentRoute.value.query.page).toBeUndefined();
  expect(fixture.mine).toHaveBeenLastCalledWith('harbor-tok', expect.objectContaining({ page: 1, access: 'unlisted', fresh: false }));

  (root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[0]!).click(); await settle();
  expect(router.currentRoute.value.query.access).toBeUndefined();
  (root.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!).click(); await settle();
  expect(fixture.mine).toHaveBeenLastCalledWith('harbor-tok', expect.objectContaining({ page: 1, access: 'nonpublic', fresh: true }));
});

it('starts a fresh inventory read after replacing the Harbor account', async () => {
  fixture.mine.mockResolvedValueOnce(minePage([card(1, 'private')]));
  const root = await mount('/me?tab=private');
  const identities = fixture.session.profile.identities;
  let finishRead!: (page: ReturnType<typeof minePage>) => void;
  fixture.mine.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
  try {
    reactive(fixture.session).profile.identities = [{ provider: 'arkolink', externalId: 8, linkedAt: 0 }];
    await settle();
    expect(fixture.mine).toHaveBeenCalledTimes(2);
    expect(fixture.mine).toHaveBeenLastCalledWith('harbor-tok', expect.objectContaining({ access: 'nonpublic', fresh: true }));
    expect(root.querySelector('.pcard')).toBeNull();
    finishRead(minePage([card(2, 'unlisted')]));
    await settle();
    expect(root.querySelector('.pcard a')!.getAttribute('href')).toBe('/cards/102');
  } finally {
    reactive(fixture.session).profile.identities = identities;
  }
});

it('forces a fresh read after returning from card management', async () => {
  fixture.mine.mockResolvedValueOnce(minePage([card(1, 'private')])).mockResolvedValueOnce(minePage([card(1, 'unlisted')]));
  const root = await mount('/me?tab=private&access=private');
  expect(root.querySelector('.pcard__access')!.textContent).toBe(t('visibility.short.private'));
  await router.push('/mine');
  await router.push('/me?tab=private');
  await settle();
  expect(fixture.mine).toHaveBeenLastCalledWith('harbor-tok', expect.objectContaining({ access: 'nonpublic', fresh: true }));
  expect(root.querySelector('.pcard__access')!.textContent).toBe(t('visibility.short.unlisted'));
});

it('refreshes once if a cached inventory contains a card that was deleted', async () => {
  fixture.mine.mockResolvedValueOnce(minePage([card(1, 'private'), card(2, 'unlisted')]))
    .mockRejectedValueOnce(new ApiError(404, 'Not found', 'card_not_found'))
    .mockResolvedValueOnce(minePage([card(2, 'unlisted')]));
  const root = await mount('/me?tab=private');
  await router.replace({ query: { tab: 'private', access: 'unlisted' } });
  await settle();
  expect(fixture.mine.mock.calls.map(([, options]) => options.fresh)).toEqual([true, false, true]);
  expect(root.querySelectorAll('.pcard')).toHaveLength(1);
  expect(root.querySelector('.pcard a')!.getAttribute('href')).toBe('/cards/102');
});

it('surfaces a failed permission check and only rereads after the author retries', async () => {
  fixture.mine.mockResolvedValueOnce(minePage([card(1, 'private')]))
    .mockRejectedValueOnce(new ApiError(403, 'Forbidden', 'not_the_author'))
    .mockResolvedValueOnce(minePage([]));
  const root = await mount('/me?tab=private');
  await router.replace({ query: { tab: 'private', access: 'unlisted' } });
  await settle();
  expect(fixture.mine.mock.calls.map(([, options]) => options.fresh)).toEqual([true, false]);
  expect(root.querySelector('.pcard')).toBeNull();
  root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  await settle();
  expect(fixture.mine.mock.calls.map(([, options]) => options.fresh)).toEqual([true, false, true]);
});

it('shows the empty panel with 建立新卡 only when there are no unpublished cards at all', async () => {
  fixture.mine.mockResolvedValue(minePage([]));
  const root = await mount('/me?tab=private');
  expect(root.textContent).toContain(t('profile.privateEmptyTitle'));
  expect(root.querySelector('[role="radiogroup"]')).toBeNull();
  expect([...root.querySelectorAll('.empty a')].map((a) => a.textContent!.trim())).toContain(t('profile.createCard'));
  app!.unmount(); el!.remove();
  const filtered = await mount('/me?tab=private&access=unlisted');
  expect(filtered.textContent).toContain(t('mine.filterEmpty'));
  expect(filtered.querySelector('[role="radiogroup"]')).not.toBeNull();
  [...filtered.querySelectorAll<HTMLButtonElement>('.empty button')].find((b) => b.textContent === t('mine.clearFilters'))!.click(); await settle();
  expect(router.currentRoute.value.query.access).toBeUndefined();
});

it('opens the 關注 list in a dialog from the stats row instead of switching tabs', async () => {
  fixture.own.mockResolvedValue({ total: 2, unlisted: 0, items: [{ handle: 'writer01', name: 'Writer', avatar: '' }], hasNext: false, offset: 0, limit: 30 });
  const root = await mount('/me?tab=saved');
  const following = [...root.querySelectorAll<HTMLButtonElement>('.hero__stats button')].find((b) => b.textContent!.includes(t('profile.stat.following')))!;
  following.click(); await settle();
  expect(router.currentRoute.value.query.tab).toBe('saved');
  expect(fixture.own).toHaveBeenCalledWith('tok', 'following', 0);
  expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain('Writer');
});

it('sends an old ?tab=following link to 作品', async () => {
  const root = await mount('/me?tab=following');
  expect(root.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain(t('profile.tabs.works'));
});

it('waits for the visibility switch on a direct ?tab=private link, then reads the cards once', async () => {
  fixture.known = ref(false);
  fixture.mine.mockResolvedValue(minePage([card(1, 'private')]));
  const root = await mount('/me?tab=private');
  expect(fixture.mine).not.toHaveBeenCalled();
  expect(root.textContent).not.toContain(t('mine.filterEmpty'));
  expect(root.querySelector('[role="tab"][aria-selected="true"]')!.textContent!.trim()).toBe(t('profile.tabs.private'));
  fixture.known.value = true; await settle();
  expect(fixture.mine).toHaveBeenCalledTimes(1);
  expect(root.querySelectorAll('.pcard')).toHaveLength(1);
});
