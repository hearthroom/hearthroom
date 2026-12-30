/**
 * 作者頁置頂卡片（任務 2026-12-30-author-pin-cards）：我的主頁「作品」分區的卡片選單、已滿框、
 * 寫入失敗復原、游標翻頁，以及訪客作者頁的排序參數與置頂標記。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive, ref, type App } from 'vue';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';
import { i18n } from '../src/lib/i18n';

const fixture = vi.hoisted(() => ({
  session: {
    me: { accountNumId: 7 }, ready: true, displayName: 'Author', avatarUrl: '', wallet: { score: 0, tempScore: 0, plans: [] },
    profile: { handle: 'author01', memberSince: 0, bio: '', cover: '', followingVisibility: 'hidden', followersVisibility: 'count', followers: 3, following: 2, tipLinks: [], identities: [] },
    accessToken: async () => 'tok', logout: vi.fn(),
  } as any,
}));
vi.mock('../src/lib/session', () => ({ useSession: () => reactive(fixture.session) }));
vi.mock('../src/lib/review', () => ({ useReviewer: () => ({ reviewer: false, blogWriter: false, pending: 0 }) }));
vi.mock('../src/lib/notifications', () => ({ useNotifications: () => ({ unread: 0 }) }));
vi.mock('../src/lib/track', () => ({ track: () => {}, currentSurface: () => 'me', setSurface: () => {} }));
vi.mock('../src/lib/community', async (o) => ({ ...(await o<object>()), communityRequest: async (path: string) => (path.endsWith('/badges')
  ? { items: [], featured: [], public: false }
  : { enabled: true, invite: null, link: { name: 'x', state: 'synced' }, xp: 0, level: 0, badges: [], xpEnabled: true, preferences: {} }) }));
vi.mock('../src/lib/campaign', async (o) => ({ ...(await o<object>()), fetchPublicCampaigns: async () => ({ items: [] }) }));
vi.mock('../src/lib/work-visibility-capability', () => ({ useWorkVisibilityCapability: () => ref(false), useWorkVisibilityKnown: () => ref(true) }));
import { useSession } from '../src/lib/session';
import { setNsfwViewer } from '../src/lib/api';
import MePage from '../src/pages/MePage.vue';
import AuthorPage from '../src/pages/AuthorPage.vue';

const t = i18n.global.t;
const card = (id: string, pinned = false) => ({
  id, num: Number(id), zone: 'zh-Hant', name: `Card ${id}`, summary: '', avatarUrl: null, tags: [], talkNum: 0,
  featured: false, author: { name: 'Author', avatar: null, handle: 'author01' }, ...(pinned ? { pinned: true } : {}),
});
const pinned = (id: string) => ({ id, name: `Card ${id}`, avatarUrl: null });

/** 假伺服端：pins 是作者存的順序；卡片清單照它排（和正式伺服端一樣只回看得到的） */
let pins: string[] = [], shown: string[] = [], hasNext = false;
let puts: { expectedIds: string[]; cardIds: string[] }[] = [];
let lists: URLSearchParams[] = [];
let writeReply: ((body: { cardIds: string[] }) => Response | null) | null = null;
let cursorBroken = false;
/** 有多語卡名：沒帶 lang 時伺服端照瀏覽器語言挑 */
let multilingual = false;
const localized = (id: string, params: URLSearchParams) => `${params.get('lang') ?? 'browser'} ${id}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const page = (params: URLSearchParams) => {
  const second = Number(params.get('offset') ?? 0) > 0;
  const order = second ? ['900001'] : [...pins.filter((p) => shown.includes(p)), ...shown.filter((s) => !pins.includes(s))];
  return { items: order.map((id) => card(id, pins.includes(id))), total: null, hasNext: !second && hasNext, limit: 23, offset: Number(params.get('offset') ?? 0), sort: 'new',
    ...(!second && hasNext ? { nextCursor: 'next-1' } : {}), ...(second ? { previousCursor: 'prev-1' } : {}) };
};

beforeEach(() => {
  pins = []; shown = ['100001', '100002', '100003', '100004', '100005']; hasNext = false; puts = []; lists = []; writeReply = null; cursorBroken = false; multilingual = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'https://site.test');
    if (url.pathname.endsWith('/me/card-pins')) {
      if (init?.method !== 'PUT') return json({ pins: pins.map((id) => (multilingual ? { ...pinned(id), name: localized(id, url.searchParams) } : pinned(id))), limit: 3 });
      const body = JSON.parse(String(init.body));
      puts.push(body);
      const refused = writeReply?.(body);
      if (refused) return refused;
      pins = body.cardIds;
      return json({ pins: pins.map(pinned), limit: 3 });
    }
    if (url.pathname.endsWith('/cards') && url.searchParams.has('author')) {
      lists.push(url.searchParams);
      if (cursorBroken && url.searchParams.has('cursor')) return json({ error: 'invalid_cursor' }, 400);
      const reply = page(url.searchParams);
      return json(multilingual ? { ...reply, items: reply.items.map((c) => ({ ...c, name: localized(c.id, url.searchParams) })) } : reply);
    }
    if (url.pathname.includes('/authors/')) return json({ handle: 'author01', name: 'Author', avatar: null, joinedAt: 0, cardCount: 5, talkTotal: 0, followers: 0, following: 0 });
    return json({ error: 'not_found' }, 404);
  }));
});

let app: App | null = null, el: HTMLDivElement | null = null, router: Router;
const settle = async () => { for (let i = 0; i < 12; i++) { await nextTick(); await new Promise((r) => setTimeout(r, 0)); } };
async function mount(at = '/me') {
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/me', component: MePage }, { path: '/:locale/me', component: MePage }, { path: '/authors/:handle', component: AuthorPage }, { path: '/:p(.*)*', component: { template: '<div/>' } }] });
  await router.push(at); await router.isReady();
  el = document.createElement('div'); document.body.append(el);
  app = createApp(RouterView).use(createPinia()).use(router).use(i18n);
  app.mount(el); await settle();
  return el;
}
afterEach(() => { app?.unmount(); app = null; el = null; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const names = () => [...el!.querySelectorAll('.card__name')].map((n) => n.textContent!.trim().replace('Card ', ''));
const trigger = (id: string) => el!.querySelector<HTMLButtonElement>(`[data-pin-menu="${id}"] > button`)!;
const open = async (id: string) => { trigger(id).click(); await settle(); return [...el!.querySelectorAll<HTMLButtonElement>(`[data-pin-menu="${id}"] [role="menuitem"]`)]; };
const choose = async (id: string, label: string) => {
  const item = (await open(id)).find((b) => b.textContent!.trim() === label);
  expect(item, `${label} in menu of ${id}`).toBeTruthy();
  item!.click(); await settle();
};
const labels = async (id: string) => { const out = (await open(id)).map((b) => b.textContent!.trim()); trigger(id).click(); await settle(); return out; };
const toast = () => document.querySelector('.toast')?.textContent?.trim() ?? '';
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

describe('我的主頁作品分區', () => {
  it('讀作品帶 profile=1，置頂卡帶標記；每張卡有自己的選單', async () => {
    pins = ['100003'];
    await mount();
    expect(lists[0]!.get('profile')).toBe('1');
    expect(names()).toEqual(['100003', '100001', '100002', '100004', '100005']);
    expect([...el!.querySelectorAll('.card__pin')].map((n) => n.textContent!.trim())).toEqual([t('pins.mark')]);
    expect(el!.querySelectorAll('[data-pin-menu]')).toHaveLength(5);
    expect(trigger('100001').getAttribute('aria-label')).toBe(t('pins.more', { name: 'Card 100001' }));
  });

  it('置頂：送出完整順序、卡移到最前、提示已置頂、焦點回到這張卡', async () => {
    pins = ['100003'];
    await mount();
    await choose('100004', t('pins.pin'));
    expect(puts).toEqual([{ expectedIds: ['100003'], cardIds: ['100004', '100003'] }]);
    expect(names().slice(0, 2)).toEqual(['100004', '100003']);
    expect(toast()).toContain(t('pins.pinned'));
    expect(document.activeElement).toBe(trigger('100004'));
  });

  it('選單內容照位置；往後移、往前移、取消置頂各送一次完整順序', async () => {
    pins = ['100001', '100002', '100003'];
    await mount();
    expect(await labels('100001')).toEqual([t('pins.later'), t('pins.unpin')]);
    expect(await labels('100002')).toEqual([t('pins.earlier'), t('pins.later'), t('pins.unpin')]);
    expect(await labels('100003')).toEqual([t('pins.earlier'), t('pins.unpin')]);
    expect(await labels('100004')).toEqual([t('pins.pin')]);
    await choose('100001', t('pins.later'));
    expect(puts.at(-1)).toEqual({ expectedIds: ['100001', '100002', '100003'], cardIds: ['100002', '100001', '100003'] });
    expect(el!.querySelector('[aria-live="polite"]')!.textContent).toBe(t('pins.moved', { name: 'Card 100001', n: 2 }));
    expect(document.activeElement).toBe(trigger('100001'));
    await choose('100003', t('pins.earlier'));
    expect(puts.at(-1)!.cardIds).toEqual(['100002', '100003', '100001']);
    await choose('100003', t('pins.unpin'));
    expect(puts.at(-1)!.cardIds).toEqual(['100002', '100001']);
    expect(toast()).toContain(t('pins.unpinned'));
    expect(document.activeElement).toBe(trigger('100003'));
  });

  it('看不到的置頂卡仍佔名額；往前往後跳過它，和看得到的那張對調', async () => {
    pins = ['100001', '999999', '100002'];
    await mount();
    expect(await labels('100002')).toEqual([t('pins.earlier'), t('pins.unpin')]);
    await choose('100002', t('pins.earlier'));
    expect(puts.at(-1)).toEqual({ expectedIds: ['100001', '999999', '100002'], cardIds: ['100002', '999999', '100001'] });
  });

  it('滿 3 張時按置頂先開框、不送出；選一張換掉就接手它的位置', async () => {
    pins = ['100001', '100002', '100003'];
    await mount();
    await choose('100004', t('pins.pin'));
    expect(puts).toEqual([]);
    const box = dialog()!;
    expect(box.textContent).toContain(t('pins.fullTitle'));
    expect(box.textContent).toContain(t('pins.fullHint', { limit: 3, name: 'Card 100004' }));
    const rows = [...box.querySelectorAll<HTMLButtonElement>('[data-replace]')];
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['100001', '100002', '100003'].map((id) => t('pins.replaceName', { name: `Card ${id}` })));
    expect(document.activeElement).toBe(rows[0]);
    rows[1]!.click(); await settle();
    expect(puts).toEqual([{ expectedIds: ['100001', '100002', '100003'], cardIds: ['100001', '100004', '100003'] }]);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(trigger('100004'));
  });

  it('開已滿框時收掉上一次的「已置頂」', async () => {
    pins = ['100001', '100002'];
    await mount();
    await choose('100003', t('pins.pin'));
    expect(toast()).toContain(t('pins.pinned'));
    await choose('100004', t('pins.pin'));
    expect(dialog()).not.toBeNull();
    expect(toast()).toBe('');
  });

  it('框按取消或 Esc 不送出，焦點回原本的選單鈕', async () => {
    pins = ['100001', '100002', '100003'];
    await mount();
    await choose('100004', t('pins.pin'));
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
    expect(dialog()).toBeNull();
    expect(puts).toEqual([]);
    expect(document.activeElement).toBe(trigger('100004'));
  });

  it('伺服端回已滿：用回應裡的清單開框，畫面回到原樣', async () => {
    pins = ['100001'];
    await mount();
    writeReply = () => json({ error: 'pins_full', pins: ['100002', '100003', '100005'].map(pinned), limit: 3 }, 409);
    const before = lists.length;
    await choose('100004', t('pins.pin'));
    expect(lists.length).toBeGreaterThan(before);
    expect([...dialog()!.querySelectorAll('[data-replace]')]).toHaveLength(3);
    expect(dialog()!.textContent).toContain('Card 100005');
    expect(names()[0]).toBe('100001');
    expect(toast()).toBe('');
  });

  it.each([
    ['順序已變更', 409, 'pins_changed'],
    ['不能置頂', 403, 'pin_unavailable'],
    ['伺服器錯誤', 500, 'boom'],
  ])('%s：回到原樣、提示沒有儲存、重新讀一次', async (_name, status, error) => {
    pins = ['100001'];
    await mount();
    const before = lists.length;
    writeReply = () => json({ error, pins: [pinned('100001')], limit: 3 }, status);
    await choose('100004', t('pins.pin'));
    expect(names()).toEqual(['100001', '100002', '100003', '100004', '100005']);
    expect(toast()).toContain(t('library.saveFailed'));
    expect(lists.length).toBeGreaterThan(before);
  });

  it('上一筆還在存時再按一次：等它存完照最新順序送出，不丟掉', async () => {
    pins = ['100001'];
    await mount();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const real = globalThis.fetch;
    let held = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT' && !held) { held = true; await gate; }
      return real(input, init);
    }));
    await choose('100002', t('pins.pin'));
    await choose('100003', t('pins.pin'));
    expect(puts).toEqual([]);
    release(); await settle(); await settle();
    expect(puts).toEqual([
      { expectedIds: ['100001'], cardIds: ['100002', '100001'] },
      { expectedIds: ['100002', '100001'], cardIds: ['100003', '100002', '100001'] },
    ]);
  });

  it('置頂清單讀不到：卡片照樣顯示、不放選單，可以重試', async () => {
    const real = globalThis.fetch;
    let broken = true;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      (broken && String(input).includes('/me/card-pins') ? json({ error: 'boom' }, 500) : real(input, init))));
    await mount();
    expect(names()).toHaveLength(5);
    expect(el!.querySelectorAll('[data-pin-menu]')).toHaveLength(0);
    broken = false;
    el!.querySelector<HTMLButtonElement>('.notice--error button')!.click(); await settle();
    expect(el!.querySelectorAll('[data-pin-menu]')).toHaveLength(5);
  });

  it('選單：方向鍵移動、Esc 關閉並回到按鈕、點外面關閉', async () => {
    pins = ['100001', '100002'];
    await mount();
    const items = await open('100001');
    expect(document.activeElement).toBe(items[0]);
    items[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
    items[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
    expect(el!.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger('100001'));
    await open('100001');
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); await settle();
    expect(el!.querySelector('[role="menu"]')).toBeNull();
  });

  it('翻頁帶伺服端給的游標和 offset；游標失效回第 1 頁', async () => {
    hasNext = true;
    await mount();
    const next = () => [...el!.querySelectorAll<HTMLButtonElement>('.pager button')];
    next()[1]!.click(); await settle();
    expect(lists.at(-1)!.get('cursor')).toBe('next-1');
    expect(lists.at(-1)!.get('offset')).toBe('23');
    cursorBroken = true;
    await router.replace({ query: { page: '2', cursor: 'stale' } }); await settle();
    expect(router.currentRoute.value.query).toEqual({});
    expect(lists.at(-1)!.get('offset')).toBe('0');
    expect(lists.at(-1)!.has('cursor')).toBe(false);
    expect(el!.querySelector('.notice--error')).toBeNull();
  });

  it('上一頁帶伺服端給的 previousCursor 和 offset', async () => {
    hasNext = true;
    await mount('/me?page=3&cursor=here');
    el!.querySelectorAll<HTMLButtonElement>('.pager button')[0]!.click(); await settle();
    expect(lists.at(-1)!.get('cursor')).toBe('prev-1');
    expect(lists.at(-1)!.get('offset')).toBe('23');
  });

  it('作品清單照站內語言，框裡的卡名和清單上是同一個名字', async () => {
    const before = i18n.global.locale.value;
    i18n.global.locale.value = 'en';
    try {
      multilingual = true;
      pins = ['100001', '100002', '100003'];
      await mount('/en/me');
      const onList = (id: string) => trigger(id).closest('.card')!.querySelector('.card__name')!.textContent!.trim();
      expect(lists.at(-1)!.get('lang')).toBe('en');
      expect(onList('100001')).toBe('en 100001');
      await choose('100004', t('pins.pin'));
      const box = dialog()!;
      expect([...box.querySelectorAll('.pins__name')].map((n) => n.textContent!.trim())).toEqual(pins.map(onList));
      expect(box.textContent).toContain(t('pins.fullHint', { limit: 3, name: onList('100004') }));
    } finally {
      i18n.global.locale.value = before;
    }
  });

  it('置頂清單的讀與寫都帶本人身分和語系；看得到成人內容時帶 nsfw=1', async () => {
    const calls = () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u).includes('/me/card-pins'))
      .map(([u, init]) => ({ params: new URL(String(u), 'https://site.test').searchParams, auth: new Headers(init?.headers).get('Authorization'), method: init?.method ?? 'GET' }));
    await mount();
    await choose('100004', t('pins.pin'));
    expect(calls().map((c) => c.method)).toEqual(['GET', 'PUT']);
    for (const c of calls()) {
      expect(c.auth).toBe('Bearer tok');
      expect(c.params.get('lang')).toBeTruthy();
      expect(c.params.has('nsfw')).toBe(false);
    }
    app!.unmount(); app = null; document.body.innerHTML = ''; vi.mocked(fetch).mockClear(); pins = [];
    setNsfwViewer(async () => 'tok');
    try {
      await mount();
      await choose('100004', t('pins.pin'));
      expect(calls().map((c) => c.params.get('nsfw'))).toEqual(['1', '1']);
    } finally {
      setNsfwViewer(null);
    }
  });

  it('換排序清掉游標', async () => {
    hasNext = true;
    await mount('/me?page=2&cursor=prev-1');
    [...el!.querySelectorAll<HTMLButtonElement>('[role="radio"]')][1]!.click(); await settle();
    expect(router.currentRoute.value.query.cursor).toBeUndefined();
    expect(lists.at(-1)!.has('cursor')).toBe(false);
  });

  it('換帳號：清掉游標回第 1 頁，重讀新帳號的作品與置頂清單', async () => {
    hasNext = true;
    pins = ['100001'];
    await mount('/me?page=2&cursor=next-1');
    const session = useSession() as unknown as { profile: typeof fixture.session.profile };
    const before = vi.mocked(fetch).mock.calls.filter(([u]) => String(u).includes('/me/card-pins')).length;
    const original = fixture.session.profile;
    session.profile = { ...original, handle: 'author02' };
    await settle();
    expect(router.currentRoute.value.query).toEqual({});
    expect(lists.at(-1)!.get('author')).toBe('author02');
    expect(lists.at(-1)!.get('offset')).toBe('0');
    expect(lists.at(-1)!.has('cursor')).toBe(false);
    expect(vi.mocked(fetch).mock.calls.filter(([u]) => String(u).includes('/me/card-pins')).length).toBeGreaterThan(before);
    session.profile = original;
  });

  it('在第 2 頁置頂：存好後回第 1 頁，焦點跟著這張卡', async () => {
    hasNext = true;
    shown = ['100001', '900001'];
    await mount('/me?page=2&cursor=next-1');
    await choose('900001', t('pins.pin'));
    expect(router.currentRoute.value.query.page).toBeUndefined();
    expect(router.currentRoute.value.query.cursor).toBeUndefined();
    expect(names()[0]).toBe('900001');
    expect(document.activeElement).toBe(trigger('900001'));
  });
});

describe('訪客作者頁', () => {
  it('帶 profile=1，置頂卡帶標記、沒有選單', async () => {
    pins = ['100002'];
    await mount('/authors/author01');
    expect(lists[0]!.get('profile')).toBe('1');
    expect(names()[0]).toBe('100002');
    expect(el!.querySelectorAll('.card__pin')).toHaveLength(1);
    expect(el!.querySelectorAll('[data-pin-menu]')).toHaveLength(0);
  });

  it('舊書籤的游標失效：用取代的方式回第 1 頁，不顯示錯誤', async () => {
    cursorBroken = true;
    await mount('/authors/author01?offset=24&cursor=old');
    expect(router.currentRoute.value.query).toEqual({});
    expect(el!.querySelector('.notice--error')).toBeNull();
    expect(names().length).toBeGreaterThan(0);
  });
});
