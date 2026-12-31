/**
 * 「我的卡片」的置頂（任務 2026-12-31-mine-page-pin）：卡片「⋯」裡的置頂／取消置頂、已滿替換、
 * 寫入失敗復原、清單讀不到。跟主頁「作品」分區讀寫同一份清單，但這一頁的卡片順序不動。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '../src/lib/i18n';

const mocks = vi.hoisted(() => ({ fetchMyCards: vi.fn(), openVisibility: (_changed: (value: unknown) => void) => {} }));
vi.mock('../src/lib/api', async (o) => ({ ...(await o<object>()), fetchMyCards: mocks.fetchMyCards }));
vi.mock('../src/lib/track', () => ({ track: () => {}, currentSurface: () => 'mine', setSurface: () => {} }));
vi.mock('../src/lib/work-visibility-capability', async () => {
  const { ref } = await import('vue');
  return { useWorkVisibilityCapability: () => ref(true), useWorkVisibilityKnown: () => ref(true) };
});
vi.mock('../src/lib/connections', async (o) => ({ ...(await o<object>()), accountToken: vi.fn(async () => 'tok') }));
vi.mock('../src/components/AuthorVisibility.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ emits: ['changed'], setup(_, { emit, expose }) {
    expose({ open: () => mocks.openVisibility((value) => emit('changed', value)) });
    return () => h('div');
  } }) };
});

import { useSession } from '../src/lib/session';
import MyCardsPage from '../src/pages/MyCardsPage.vue';

const t = i18n.global.t;
const visibility = (extra: Record<string, unknown> = {}) => ({
  access: 'public', effectiveAccess: 'public', review: 'none', update: 'none', everPublic: true, revisionState: 'same',
  restorable: false, restoreReason: 'none', draftChanged: false, restriction: 'none', policyRevision: '1', approvalRevision: '1', actions: [], syncState: 'complete', ...extra,
});
const mine = (num: number, extra: Record<string, unknown> = {}) => ({
  roleId: `r${num}`, num, detailId: String(num), provider: 'arkolink', zone: 'zh', name: `Card ${num}`, summary: '', avatarUrl: null, visibility: '',
  talkNum: 0, registered: true, status: 'approved', rating: null, workVisibility: visibility(), ...extra,
});
const list = (items: unknown[]) => ({
  items, total: items.length, registeredTotal: items.length, page: 1, pageSize: 24, hasNext: false,
  quota: { limit: 3, used: 0, weekStart: 0, weekEnd: 1, packRemaining: 0 },
});

let pins: string[] = [], puts: { expectedIds: string[]; cardIds: string[] }[] = [];
let readStatus = 200, writeStatus = 200, gate: Promise<void> | null = null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const pinList = () => ({ pins: pins.map((id) => ({ id, name: `Card ${id}`, avatarUrl: null })), limit: 3 });

beforeEach(() => {
  pins = []; puts = []; readStatus = 200; writeStatus = 200; gate = null;
  mocks.fetchMyCards.mockReset().mockResolvedValue(list([mine(100001), mine(100002), mine(100003), mine(100004)]));
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!new URL(String(input), 'https://site.test').pathname.endsWith('/me/card-pins')) return json({ error: 'not_found' }, 404);
    if (init?.method !== 'PUT') return readStatus === 200 ? json(pinList()) : json({ error: 'visibility_sync_pending' }, readStatus);
    const body = JSON.parse(String(init.body));
    puts.push(body);
    await gate;
    if (writeStatus !== 200) return json({ error: 'pin_unavailable' }, writeStatus);
    pins = body.cardIds;
    return json(pinList());
  }));
});

let app: App | null = null, el: HTMLDivElement;
const settle = async () => { for (let i = 0; i < 12; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); } };
async function mount(profile: Record<string, unknown> = {}) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<div/>' } }] });
  await router.push('/mine');
  const pinia = createPinia(); setActivePinia(pinia);
  const session = useSession();
  session.me = { accountNumId: 7, nickName: 'Author', avatar: '' } as never;
  session.profile = { handle: 'author01', identities: [{ provider: 'arkolink', externalId: 7 }], ...profile } as never;
  session.ready = true;
  session.accessToken = async () => 'tok';
  el = document.createElement('div'); document.body.append(el);
  app = createApp(MyCardsPage).use(pinia).use(router).use(i18n);
  app.mount(el); await settle();
}
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const names = () => [...el.querySelectorAll('.card__name')].map((n) => n.textContent!.trim().replace('Card ', ''));
const trigger = (num: number) => el.querySelector<HTMLButtonElement>(`[data-pin-menu="${num}"] > button`)!;
const open = async (num: number) => { trigger(num).click(); await settle(); return [...el.querySelectorAll<HTMLButtonElement>(`[data-pin-menu="${num}"] [role="menuitem"]`)]; };
const items = async (num: number) => { const out = (await open(num)).map((b) => b.textContent!.trim()); trigger(num).click(); await settle(); return out; };
const choose = async (num: number, label: string) => {
  const item = (await open(num)).find((b) => b.textContent!.trim() === label);
  expect(item, `${label} in menu of ${num}`).toBeTruthy();
  item!.click(); await settle();
};
const toast = () => document.querySelector('.toast')?.textContent?.trim() ?? '';
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

describe('我的卡片的置頂', () => {
  it('只有目前能置頂的卡出現「置頂」，「公開範圍」每張都在', async () => {
    mocks.fetchMyCards.mockResolvedValue(list([
      mine(100001),
      mine(100002, { workVisibility: visibility({ access: 'private', effectiveAccess: 'owner' }) }),
      mine(100003, { status: 'pending', workVisibility: visibility({ access: 'private', effectiveAccess: 'owner', review: 'pending' }) }),
      mine(100004, { workVisibility: visibility({ restriction: 'suspended', effectiveAccess: 'denied' }) }),
      mine(100005, { registered: false, status: undefined, workVisibility: visibility({ access: 'private', effectiveAccess: 'owner' }) }),
      mine(100006, { rating: 'R' }),
      mine(100007, { workVisibility: visibility({ access: 'unlisted', effectiveAccess: 'link' }) }),
      mine(100008, { workVisibility: visibility({ update: 'pending' }) }),
      // 按公開範圍篩選那條路不帶 status
      mine(100009, { status: undefined }),
    ]));
    await mount({ showNsfw: false });
    expect(await items(100001)).toEqual([t('pins.pin'), t('visibility.menu')]);
    for (const num of [100002, 100003, 100004, 100005, 100006, 100007]) expect(await items(num), String(num)).toEqual([t('visibility.menu')]);
    for (const num of [100008, 100009]) expect(await items(num), String(num)).toEqual([t('pins.pin'), t('visibility.menu')]);
  });

  it('開了成人內容的作者，限制級卡也能置頂', async () => {
    mocks.fetchMyCards.mockResolvedValue(list([mine(100006, { rating: 'R' })]));
    await mount({ showNsfw: true, ageVerified: true });
    expect(await items(100006)).toEqual([t('pins.pin'), t('visibility.menu')]);
  });

  it('置頂送出完整順序、卡片順序不動、提示已置頂；再開選單變成取消置頂', async () => {
    pins = ['100002'];
    await mount();
    expect(await items(100002)).toEqual([t('pins.unpin'), t('visibility.menu')]);
    await choose(100003, t('pins.pin'));
    expect(puts).toEqual([{ expectedIds: ['100002'], cardIds: ['100003', '100002'] }]);
    expect(names()).toEqual(['100001', '100002', '100003', '100004']);
    expect(toast()).toContain(t('pins.pinned'));
    expect(document.activeElement).toBe(trigger(100003));
    await choose(100003, t('pins.unpin'));
    expect(puts.at(-1)).toEqual({ expectedIds: ['100003', '100002'], cardIds: ['100002'] });
    expect(toast()).toContain(t('pins.unpinned'));
    expect(names()).toEqual(['100001', '100002', '100003', '100004']);
  });

  it('滿 3 張時先開框，選一張換掉', async () => {
    pins = ['100001', '100002', '100003'];
    await mount();
    await choose(100004, t('pins.pin'));
    expect(puts).toEqual([]);
    expect(dialog()!.textContent).toContain(t('pins.fullHint', { limit: 3, name: 'Card 100004' }));
    dialog()!.querySelectorAll<HTMLButtonElement>('[data-replace]')[1]!.click(); await settle();
    expect(puts).toEqual([{ expectedIds: ['100001', '100002', '100003'], cardIds: ['100001', '100004', '100003'] }]);
    expect(dialog()).toBeNull();
    expect(names()).toEqual(['100001', '100002', '100003', '100004']);
  });

  it('寫入中不能重複按；沒存成功就回到原樣並提示', async () => {
    let release!: () => void;
    gate = new Promise((r) => { release = r; });
    writeStatus = 403;
    await mount();
    await choose(100001, t('pins.pin'));
    const again = (await open(100002))[0]!;
    expect(again.textContent!.trim()).toBe(t('pins.pin'));
    expect(again.disabled).toBe(true);
    release(); await settle();
    expect(puts).toHaveLength(1);
    expect(toast()).toContain(t('library.saveFailed'));
    expect(await items(100001)).toEqual([t('pins.pin'), t('visibility.menu')]);
    expect(names()).toEqual(['100001', '100002', '100003', '100004']);
  });

  it('置頂清單讀不到：不出現置頂，公開範圍照常可開', async () => {
    readStatus = 503;
    await mount();
    expect(await items(100001)).toEqual([t('visibility.menu')]);
    expect(toast()).toBe('');
  });

  it('選單打開時焦點在第一項，方向鍵可走，Esc 回到「⋯」', async () => {
    await mount();
    const [pin, scope] = await open(100001);
    expect(document.activeElement).toBe(pin);
    const press = async (key: string) => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); await settle(); };
    await press('ArrowDown');
    expect(document.activeElement).toBe(scope);
    await press('Escape');
    expect(el.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger(100001));
  });

  it('改了公開範圍後重讀置頂清單', async () => {
    pins = ['100001'];
    mocks.openVisibility = (changed) => { pins = []; changed(visibility({ access: 'private', effectiveAccess: 'owner' })); };
    await mount();
    await choose(100001, t('visibility.menu'));
    expect(await items(100001)).toEqual([t('visibility.menu')]);
    await choose(100002, t('pins.pin'));
    expect(puts).toEqual([{ expectedIds: [], cardIds: ['100002'] }]);
  });

  it('公開範圍沒有讓置頂失效時不重讀清單', async () => {
    pins = ['100001'];
    mocks.openVisibility = (changed) => {
      changed(visibility({ syncState: 'changing' }));
      changed(visibility());
    };
    await mount();
    const reads = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).includes('/me/card-pins') && init?.method !== 'PUT').length;
    expect(reads()).toBe(1);
    await choose(100001, t('visibility.menu'));
    await choose(100002, t('visibility.menu'));
    expect(reads()).toBe(1);
  });
});
