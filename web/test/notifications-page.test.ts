import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';
import { i18n, applyLocale } from '../src/lib/i18n';
const mock = vi.hoisted(() => ({ request: vi.fn(), push: { state: 'off' as string, enable: vi.fn(async () => 'on'), disable: vi.fn(async () => 'off') } }));
vi.mock('../src/lib/community', async original => ({ ...await original<object>(), communityRequest: mock.request }));
vi.mock('../src/lib/session', () => ({ useSession: () => ({ me: { accountNumId: 1 }, accessToken: async () => 'fixture' }) }));
vi.mock('../src/lib/push', () => ({ pushSupported: () => true, pushConfig: async () => ({ enabled: true, publicKey: 'k' }), pushState: async () => mock.push.state, enablePush: mock.push.enable, disablePush: mock.push.disable }));
import NotificationsPage from '../src/pages/NotificationsPage.vue';
import {leave,useNotifications} from '../src/lib/notifications';

// 通知頁：清單、全部標為已讀、站內／按讚／推播開關，以及一句 Discord 引導（綁定或開私訊）。
let app: App, el: HTMLDivElement, router: Router;
let view: { link: { name: string; state: string } | null; preferences: Record<string, number> };
let items: { id: string; kind: string; path: string; created_at: number; read_at: number | null; actor?: unknown; card?: unknown; extra?: unknown }[];
const settle = async () => { await nextTick(); await new Promise(r => setTimeout(r, 0)); };
beforeEach(async () => {
  vi.clearAllMocks(); await applyLocale('zh-Hant'); mock.push.state = 'off';
  view = { link: null, preferences: { public_badges: 0, public_level: 0, notifications: 1, like_notifications: 1, discord_dm: 0, case_access: 0 } };
  items = [{ id: 'n1', kind: 'comment_reply', path: '/cards/12', created_at: 1700000000000, read_at: null, actor: { handle: 'abcdefgh', name: '小雨' }, card: { id: 12, name: '雨夜書店' }, extra: {} }];
  mock.request.mockImplementation(async (path: string, _token?: string, method = 'GET', body?: Record<string, unknown>) => {
    if (path.startsWith('/me/community/notifications?')) return { items: structuredClone(items) };
    if (path.endsWith('/read-all')) { for (const n of items) n.read_at = n.read_at ?? 1; return { ok: true }; }
    if (path === '/me/community/preferences') { for (const [k, v] of Object.entries(body ?? {})) view.preferences[{ notifications: 'notifications', likeNotifications: 'like_notifications' }[k] ?? k] = v ? 1 : 0; return { enabled: true, invite: null, xp: 0, level: 0, badges: [], xpEnabled: true, ...view }; }
    if (path === '/me/community') return { enabled: true, invite: null, xp: 0, level: 0, badges: [], xpEnabled: true, ...view };
    return { ok: true };
  });
  const pinia = createPinia(); setActivePinia(pinia);
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:locale(en|ja)?/me/notifications', component: NotificationsPage }, { path: '/:pathMatch(.*)*', component: { template: '<div />' } }] });
  await router.push('/me/notifications');
  el = document.createElement('div'); document.body.append(el);
  app = createApp(RouterView).use(router).use(i18n).use(pinia); app.mount(el); await settle(); await settle();
});
afterEach(() => { app?.unmount(); el.remove(); });

it('updates localized card names on the same page without reloading settings or reading notices', async () => {
  const page = el.querySelector('.notices');
  items[0].card = { id: 12, name: 'Rainy Bookshop' };
  await applyLocale('en');
  await router.push('/en/me/notifications'); await settle();
  expect(el.querySelector('.notices')).toBe(page);
  expect(el.querySelector('.notices__item')!.textContent).toContain('Rainy Bookshop');
  expect(document.title).toContain(i18n.global.t('nav.notifications'));
  expect(el.querySelector('.notices__item--unread')).not.toBeNull();
  expect(mock.request.mock.calls.map(([path]) => path)).toEqual([
    '/me/community/notifications?lang=zh-Hant', '/me/community', '/me/community/notifications?lang=en',
  ]);
});

it('retains the list on a failed language switch and retries in the active language', async () => {
  mock.request.mockRejectedValueOnce(new Error('offline'));
  await applyLocale('en');
  await router.push('/en/me/notifications'); await settle();
  expect(el.querySelector('.notices__item')!.textContent).toContain('雨夜書店');
  const retry = el.querySelector<HTMLButtonElement>('[role=alert] button');
  expect(retry).not.toBeNull();
  items[0].card = { id: 12, name: 'Rainy Bookshop' };
  retry!.click(); await settle();
  expect(el.querySelector('[role=alert]')).toBeNull();
  expect(el.querySelector('.notices__item--unread')!.textContent).toContain('Rainy Bookshop');
  expect(mock.request).toHaveBeenLastCalledWith('/me/community/notifications?lang=en', 'fixture');
});

it('keeps the latest language when requests finish out of order and the header polls', async () => {
  const store = useNotifications();
  let finish!: (result: unknown) => void;
  mock.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const english = store.load('en'); await settle();
  items[0].card = { id: 12, name: '雨夜の書店' };
  let finishJapanese!: () => void;
  mock.request.mockImplementationOnce(() => new Promise(resolve => { finishJapanese = () => resolve({ items }); }));
  const japanese = store.load('ja'); await settle();
  await store.refresh('ja', async () => ({ unread: 3 }));
  finishJapanese(); await japanese;
  finish({ items: [] }); await english; await settle();
  expect(el.querySelector('.notices__item')?.textContent).toContain('雨夜の書店');
  expect(store.unread).toBe(3);
  expect(store.busy).toBe(false);
});

it('does not let a previous language clear the current loading state or report an obsolete error', async () => {
  const store = useNotifications();
  const snapshot = structuredClone(items);
  let fail!: () => void, finish!: () => void;
  mock.request.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('late')); }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ items: snapshot }); }));
  const english = store.load('en'); await settle();
  const japanese = store.load('ja'); await settle();
  fail(); await english;
  expect(store.failed).toBe(false);
  expect(store.busy).toBe(true);
  await store.readAll();
  finish(); await japanese;
  expect(store.busy).toBe(false);
  expect(store.unread).toBe(0);
  expect(store.items[0].read_at).not.toBeNull();
});

it('opens a frozen update log from its notification anchor without marking it as a card click',async()=>{
 items=[{id:'log-1',kind:'followed_work',path:'/cards/12?version=v1',created_at:1700000000000,read_at:null,actor:{handle:'abcdefgh',name:'作者'},card:{id:12,name:'合成卡'},extra:{event:'update',version:'v1',note:'<script>literal changelog</script>\n第二行'}}];
 await useNotifications().load('zh-Hant');await router.push('/me/notifications#notice-log-1');await settle();
 const log=el.querySelector<HTMLElement>('.notices__log')!;
 expect(log.textContent).toContain('<script>literal changelog</script>');expect(log.querySelector('script')).toBeNull();
 expect(log.classList.contains('notices__log--preview')).toBe(false);
 el.querySelector<HTMLButtonElement>('.notices__update button')!.click();await settle();
 expect(router.currentRoute.value.path).toBe('/me/notifications');expect(items[0].read_at).toBeNull();
});

it('lists every notice with who and which card, offers mark-all-read, and points unlinked members at Discord linking', async () => {
  expect(el.querySelector('h1')!.textContent).toBe(i18n.global.t('nav.notifications'));
  const item = el.querySelector<HTMLAnchorElement>('.notices__item')!;
  expect(item.textContent).toContain('小雨 回覆了你在「雨夜書店」的留言');
  expect(item.getAttribute('href')).toBe('/cards/12');
  expect(item.classList.contains('notices__item--unread')).toBe(true);
  const readAll = [...el.querySelectorAll('button')].find(b => b.textContent!.trim() === i18n.global.t('notifications.readAll'))!;
  readAll.click(); await settle();
  expect(mock.request).toHaveBeenCalledWith('/me/community/notifications/read-all', 'fixture', 'POST');
  expect(el.querySelector('.notices__item--unread')).toBeNull();
  expect(el.textContent).toContain(i18n.global.t('notifications.discordUnlinked'));
  expect(el.querySelector<HTMLAnchorElement>('.notices__discord a')!.getAttribute('href')).toBe('/me/community');
  expect(el.querySelector('.notices__discord a')!.textContent).toContain(i18n.global.t('notifications.discordGoLink'));
});
it('flips the site, like and browser switches from this page', async () => {
  const toggles = () => [...el.querySelectorAll<HTMLButtonElement>('.notices__toggle')];
  expect(toggles().map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false']);
  toggles()[1].click(); await settle();
  expect(mock.request).toHaveBeenCalledWith('/me/community/preferences', 'fixture', 'PATCH', { likeNotifications: false });
  expect(toggles()[1].getAttribute('aria-pressed')).toBe('false');
  toggles()[2].click(); await settle();
  expect(mock.push.enable).toHaveBeenCalledWith(expect.any(Function), 'zh-Hant', { enabled: true, publicKey: 'k' });
  expect(toggles()[2].getAttribute('aria-pressed')).toBe('true');
});
it('tells linked members whether Discord reminders are on and sends them to the Discord settings', async () => {
  view.link = { name: 'Linked', state: 'synced' }; view.preferences.discord_dm = 1;
  await router.push('/'); await router.push('/me/notifications'); await settle(); await settle();
  expect(el.textContent).toContain(i18n.global.t('notifications.discordOn'));
  expect(el.querySelector('.notices__discord a')!.textContent).toContain(i18n.global.t('notifications.discordGoSettings'));
  view.preferences.discord_dm = 0;
  await router.push('/'); await router.push('/me/notifications'); await settle(); await settle();
  expect(el.textContent).toContain(i18n.global.t('notifications.discordOff'));
});

it('shows a Arkolink account notice on top with its deadline and action, leaving for the console in the same tab', async () => {
  const appeal = 'https://console.arkolink.com/appeal/n0123456789abcdef0123';
  items.push({ id: 'p1', kind: 'enforcement_notice', path: appeal, created_at: 1600000000000, read_at: null, actor: null, card: null, extra: { deadline: '2026-11-29T15:59:59.000Z' } });
  await useNotifications().load('zh-Hant'); await settle();
  const first = el.querySelector<HTMLAnchorElement>('.notices__item')!;
  expect(first.getAttribute('href')).toBe(appeal);
  expect(first.getAttribute('rel')).toBe('noopener');
  expect(first.classList.contains('notices__item--pinned')).toBe(true);
  expect(first.querySelector('.notices__title')!.textContent).toBe('Arkolink 帳號處置通知');
  expect(first.querySelector('.notices__body')!.textContent).toBe('你的推薦碼出現異常，我們已採取處置。2026-11-29 23:59（台北時間）前可以申訴。');
  expect(first.querySelector('.notices__cta')!.textContent).toBe('查看處置');
  const to = vi.spyOn(leave, 'to').mockImplementation(() => {});
  first.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); await settle();
  expect(mock.request).toHaveBeenCalledWith('/me/community/notifications/read', 'fixture', 'POST', { id: 'p1' });
  expect(to).toHaveBeenCalledWith(appeal);
  expect(router.currentRoute.value.path).toBe('/me/notifications');
  expect(first.classList.contains('notices__item--pinned')).toBe(false);
  to.mockRestore();
});

it('opens the anchored author notice, renders plain text and unpins in chronological order on read',async()=>{
  items.push({id:'letter',kind:'author_compensation',path:'/me/notifications',created_at:1,read_at:null,
    extra:{copy:{'zh-Hant':{title:'通知標題',body:'<b>合成全文</b>'}}}});
  await useNotifications().load('zh-Hant'); await settle();
  const first=el.querySelector<HTMLAnchorElement>('.notices__item')!;
  expect(first.classList.contains('notices__item--pinned')).toBe(true);
  expect(first.textContent).toContain('<b>合成全文</b>');
  expect(first.querySelector('b')).toBeNull();
  expect(first.getAttribute('href')).toBe('/me/notifications#notice-letter');
  expect(mock.request.mock.calls.some(([path])=>path.endsWith('/read'))).toBe(false);
  first.click(); await settle(); await settle();
  expect(mock.request).toHaveBeenCalledWith('/me/community/notifications/read','fixture','POST',{id:'letter'});
  expect(el.querySelector('.notices__item--pinned')).toBeNull();
  expect(el.querySelector('.notices__item')!.textContent).toContain('小雨');
  expect(first.textContent).toContain('通知標題');
});

it('retries a failed read only on explicit reopen and clears the alert after success', async () => {
  items.push({id:'letter',kind:'author_compensation',path:'/me/notifications',created_at:1,read_at:null,
    extra:{copy:{'zh-Hant':{title:'通知標題',body:'合成全文'}}}});
  const store=useNotifications();
  await store.load('zh-Hant'); await settle();
  const reads=()=>mock.request.mock.calls.filter(([path])=>path.endsWith('/read')).length;
  mock.request.mockRejectedValueOnce(new Error('offline'));
  await router.push('/me/notifications#notice-letter'); await settle();
  expect(el.querySelector('[role=alert]')).not.toBeNull();
  expect(el.querySelector('.notices__item--pinned')).not.toBeNull();
  await store.load('zh-Hant'); await settle();
  expect(reads()).toBe(1);
  await router.push('/me/notifications#notice-letter'); await settle();
  expect(reads()).toBe(2);
  expect(el.querySelector('[role=alert]')).toBeNull();
  expect(el.querySelector('.notices__item--pinned')).toBeNull();
});
