import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';
import { i18n, applyLocale } from '../src/lib/i18n';
const mock = vi.hoisted(() => ({ request: vi.fn(), ready: false, me: { accountNumId: 1 } as { accountNumId: number } | null }));
vi.mock('../src/lib/community', async original => ({ ...await original<object>(), communityRequest: mock.request }));
vi.mock('../src/lib/session', () => ({ useSession: () => ({ get me() { return mock.me; }, ready: mock.ready, accessToken: async () => 'fixture' }) }));
import NotificationBell from '../src/components/NotificationBell.vue';
import { noticeDetail, noticeText, useNotifications } from '../src/lib/notifications';
import type { CommunityNotice } from '../src/lib/community';

// 頁首鈴鐺：未讀數來自摘要輪詢，打開才載清單；每一則都說得出誰、哪張卡，點了先標已讀並預覽，再按前往。
const notice = (over: Partial<CommunityNotice> = {}): CommunityNotice => ({ id: 'n1', kind: 'comment_reply', path: '/cards/12', created_at: 1700000000000, read_at: null, actor: { handle: 'abcdefgh', name: '小雨' }, card: { id: 12, name: '雨夜書店' }, extra: { comment: 'c1' }, ...over });
let app: App, el: HTMLDivElement, router: Router, items: CommunityNotice[];
const settle = async () => { await nextTick(); await new Promise(r => setTimeout(r, 0)); };
beforeEach(async () => {
  vi.clearAllMocks(); mock.me = reactive({ accountNumId: 1 }); await applyLocale('zh-Hant');
  items = [notice(), notice({ id: 'n2', kind: 'followed_work', path: '/cards/13', read_at: 5, actor: { handle: 'author01', name: '月光' }, card: { id: 13, name: '第二張' }, extra: null })];
  mock.request.mockImplementation(async (path: string, _token: string, method = 'GET') => {
    if (path.startsWith('/announcements')) return { items: [] };
    if (path.includes('/summary')) return { unread: items.filter(n => !n.read_at).length };
    if (path.endsWith('/read-all')) { for (const n of items) n.read_at = n.read_at ?? 1; return { ok: true }; }
    if (path.endsWith('/read')) return { ok: true };
    if (method === 'GET') return { items: structuredClone(items) };
    return {};
  });
  const pinia = createPinia(); setActivePinia(pinia);
  router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }] });
  await router.push('/');
  el = document.createElement('div'); el.id = 'app'; document.body.append(el);
  app = createApp({ components: { NotificationBell, RouterView }, template: '<NotificationBell /><RouterView />' }).use(router).use(i18n).use(pinia); app.mount(el); await settle();
});
afterEach(() => { app?.unmount(); el.remove(); });

it('isolates the whole app before the first frame and restores focus on Escape', async () => {
  const trigger = el.querySelector<HTMLButtonElement>('.bell__btn')!;
  trigger.focus();
  trigger.click();
  expect(el.inert).toBe(true);
  await nextTick();
  const panel = document.querySelector<HTMLElement>('.bell__panel')!;
  expect(panel.closest('[inert]')).toBeNull();
  panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  expect(el.inert).toBe(false);
  expect(document.activeElement).toBe(trigger);
});

it.each([false, true])('restores the original inert state (%s) when unmounted while open', async (inert) => {
  el.inert = inert;
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click();
  await settle();
  expect(document.querySelector('.bell__panel')).not.toBeNull();
  expect(el.inert).toBe(true);
  app.unmount();
  expect(el.inert).toBe(inert);
});

it('releases the background when navigating away with the bell open', async () => {
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click();
  await settle();
  expect(el.inert).toBe(true);
  await router.push('/cards/12');
  await nextTick();
  expect(document.querySelector('.bell__panel')).toBeNull();
  expect(el.inert).toBe(false);
});

it('shows the unread count from the summary poll and tells the server the interface language', async () => {
  await useNotifications().refresh('zh-Hant'); await settle();
  expect(el.querySelector('.bell__count')!.textContent).toBe('1');
  expect(mock.request.mock.calls[0][0]).toBe('/me/community/notifications/summary?lang=zh-Hant');
  expect(el.querySelector('button')!.getAttribute('aria-label')).toBe(i18n.global.t('announcements.label', { count: 1 }));
});
it('opens a list that names who did what on which card, marks a picked notice read and leaves through its link', async () => {
  await useNotifications().refresh('zh-Hant');
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
  const links = [...document.querySelectorAll<HTMLButtonElement>('.bell__item')];
  expect(links.map(a => a.textContent!.trim())).toEqual([expect.stringContaining('小雨 回覆了你在「雨夜書店」的留言'), expect.stringContaining('月光 發佈或更新了「第二張」')]);
  expect(links[0].classList.contains('bell__item--unread')).toBe(true);
  expect(links[1].classList.contains('bell__item--unread')).toBe(false);
  expect(document.querySelector<HTMLAnchorElement>('.bell__all')!.getAttribute('href')).toBe('/me/notifications');
  links[0].click(); await settle();
  expect(router.currentRoute.value.path).toBe('/');
  expect(document.querySelector('.bell__detail')?.textContent).toContain('雨夜書店');
  expect(document.querySelector('.bell__detail .bell__meta small')?.textContent).toBe(
    new Date(items[0].created_at).toLocaleString('zh-Hant', { dateStyle: 'medium', timeStyle: 'short' })
  );
  document.querySelector<HTMLAnchorElement>('.bell__cta')!.click(); await settle();
  expect(router.currentRoute.value.path).toBe('/cards/12');
  expect(mock.request).toHaveBeenCalledWith('/me/community/notifications/read', 'fixture', 'POST', { id: 'n1' });
  expect(document.querySelector('.bell__panel')).toBeNull();
  expect(el.querySelector('.bell__count')).toBeNull();
});
it('clears everything with one action and explains an empty list', async () => {
  await useNotifications().refresh('zh-Hant');
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
  [...document.querySelectorAll('button')].find(b => b.textContent!.trim() === i18n.global.t('notifications.readAll'))!.click(); await settle();
  expect(mock.request).toHaveBeenCalledWith('/me/community/notifications/read-all', 'fixture', 'POST');
  expect(el.querySelector('.bell__count')).toBeNull();
  expect(document.querySelectorAll('.bell__item--unread')).toHaveLength(0);
  items = []; useNotifications().items = []; await settle();
  expect(document.body.textContent).toContain(i18n.global.t('notifications.empty'));
});
it('writes each notice in the reader language and falls back to the plain label without detail', async () => {
  await applyLocale('en');
  expect(noticeText(notice())).toBe('小雨 replied to your comment on “雨夜書店”');
  expect(noticeText(notice({ kind: 'review_result', actor: null, extra: { status: 'rejected' } }))).toBe('“雨夜書店” did not pass review this time');
  expect(noticeText(notice({ kind: 'review_result', actor: null, extra: { status: 'approved' } }))).toBe('“雨夜書店” passed review');
  expect(noticeText(notice({ kind: 'comment_like', extra: { count: 3 } }))).toBe('小雨 and 2 others liked your comment on “雨夜書店”');
  expect(noticeText(notice({ kind: 'comment_like', extra: { count: 1 } }))).toBe('小雨 liked your comment on “雨夜書店”');
  expect(noticeText(notice({ actor: null, card: null }))).toBe(i18n.global.t('community.notices.comment_reply'));
  expect(noticeText({ id: 'x', kind: 'registration_pack', path: '/mine', created_at: 1, read_at: null })).toBe(i18n.global.t('community.notices.registration_pack'));
  await applyLocale('ja');
  expect(noticeText(notice({ kind: 'followed_work' }))).toBe('小雨 さんが『雨夜書店』を公開・更新しました');
});
it('says whether it was an update, what the reviewer wrote, how many listings and which claim', async () => {
  await applyLocale('en');
  expect(noticeText(notice({ kind: 'review_result', actor: null, extra: { status: 'approved', kind: 're' } }))).toBe('Your update to “雨夜書店” passed review');
  // 通過並附改進建議：仍是通過，另說還有地方可以更好
  expect(noticeText(notice({ kind: 'review_result', actor: null, extra: { status: 'approved', suggestions: ['opening.no_reply_hook'] } }))).toBe(i18n.global.t('reviewV2.author.noticeApprovedSuggest', { card: '“雨夜書店”' }));
  expect(noticeText(notice({ kind: 'review_result', actor: null, extra: { status: 'approved', kind: 're', suggestions: ['opening.no_reply_hook'] } }))).toBe(i18n.global.t('reviewV2.author.noticeUpdateApprovedSuggest', { card: '“雨夜書店”' }));
  expect(noticeText(notice({ kind: 'review_result', actor: null, extra: { status: 'rejected', kind: 're', note: null } }))).toBe('Your update to “雨夜書店” did not pass review this time');
  expect(noticeText(notice({ kind: 'followed_work', extra: { event: 'update' } }))).toBe('小雨 updated “雨夜書店”');
  expect(noticeText({ id: 'x', kind: 'registration_pack', path: '/mine', created_at: 1, read_at: null, extra: { granted: 2 } })).toBe('You can now list 2 more beyond your weekly quota');
  await applyLocale('zh-Hant');
  expect(noticeText(notice({ kind: 'review_result', actor: null, extra: { status: 'rejected', kind: 'first', note: '開場太短，\n請補一段。' } }))).toBe('「雨夜書店」這次沒有通過審核，審核員說：開場太短， 請補一段。');
  expect(noticeText(notice({ kind: 'followed_work', extra: { event: 'new' } }))).toBe('小雨 發佈了「雨夜書店」');
  expect(noticeText(notice({ kind: 'review_reminder', actor: null, extra: null }))).toBe('你認領的「雨夜書店」即將到期，請繼續審核或放回待審清單');
  expect(noticeText(notice({ kind: 'review_hold_released', actor: { name: 'Mika', handle: null }, extra: { reason: '分級沒問題' } } as never))).toBe('Mika 解除了你對「雨夜書店」的冷凍，理由：分級沒問題');
  expect(noticeText(notice({ kind: 'review_hold_released', actor: null, card: null, extra: { reason: '分級沒問題' } }))).toBe(i18n.global.t('community.notices.review_hold_released'));
  expect(noticeText(notice({ kind: 'review_reminder_expired', actor: null, card: null, extra: null }))).toBe(i18n.global.t('community.notices.review_reminder_expired'));
});

const APPEAL = 'https://console.arkolink.com/appeal/n0123456789abcdef0123';
const platform = (over: Partial<CommunityNotice> = {}): CommunityNotice => ({ id: 'p1', kind: 'enforcement_notice', path: APPEAL, created_at: 1600000000000, read_at: null, actor: null, card: null, extra: { deadline: '2026-11-29T15:59:59.000Z' }, ...over });
it('words Arkolink account notices with the email deadline in every language', async () => {
  const result = (decision: string) => platform({ kind: 'enforcement_result', extra: { decision } });
  await applyLocale('zh-Hant');
  expect(noticeText(platform())).toBe('Arkolink 帳號處置通知');
  expect(noticeDetail(platform())).toEqual({ body: '你的推薦碼出現異常，我們已採取處置。2026-11-29 23:59（台北時間）前可以申訴。', cta: '查看處置' });
  expect(noticeText(result('maintained'))).toBe('申訴結果：維持原處置');
  expect(noticeDetail(result('maintained'))).toEqual({ body: '點開查看我們的回覆。', cta: '' });
  await applyLocale('zh-Hans');
  expect(noticeDetail(platform())!.body).toBe('你的推荐码出现异常，我们已采取处置。2026-11-29 23:59（北京时间）前可以申诉。');
  await applyLocale('en');
  expect(noticeDetail(platform())).toEqual({ body: 'We found unusual activity on your referral code and took action. You can appeal until 2026-11-29 23:59 (UTC+8).', cta: 'View details' });
  expect(noticeText(result('revoked'))).toBe('Appeal result: the action was withdrawn');
  await applyLocale('ja');
  expect(noticeDetail(platform())!.body).toBe('紹介コードに異常が見つかり、対応を行いました。2026-11-29 23:59（UTC+8）まで異議を申し立てられます。');
  await applyLocale('ko');
  expect(noticeDetail(platform())!.body).toBe('추천 코드에서 이상 징후를 발견해 조치했어요. 2026-11-29 23:59 (UTC+8)까지 이의를 신청할 수 있어요.');
  expect(noticeText(result('revoked'))).toBe('이의 신청 결과: 조치 취소');
});
it('pins an unread Arkolink notice on top, links it off-site and marks it read before leaving', async () => {
  items.push(platform());
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
  const links = [...document.querySelectorAll<HTMLButtonElement>('.bell__item')];
  expect(links[0].classList.contains('bell__item--pinned')).toBe(true);
  expect(links[0].textContent).toContain('2026-11-29 23:59（台北時間）');
  expect(links.slice(1).some(a => a.classList.contains('bell__item--pinned'))).toBe(false);
  links[0].click(); await settle();
  const cta = document.querySelector<HTMLAnchorElement>('.bell__cta')!;
  expect(cta.getAttribute('href')).toBe(APPEAL);
  expect(cta.rel).toContain('noopener');
  expect(cta.target).toBe('_blank');
  expect(cta.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  expect(cta.textContent).toContain('前往申訴');
  expect(mock.request).toHaveBeenCalledWith('/me/community/notifications/read', 'fixture', 'POST', { id: 'p1' });
  expect(router.currentRoute.value.path).toBe('/');
});
it('treats a read Arkolink notice like any other, by time and without the stripe', async () => {
  items.push(platform({ read_at: 9 }));
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
  const links = [...document.querySelectorAll<HTMLButtonElement>('.bell__item')];
  expect(links.map(a => a.dataset.key)).toEqual(['n1','n2','p1']);
  expect(links[2].classList.contains('bell__item--pinned')).toBe(false);
});
it('formats card comment digest notifications across all five languages and navigates to #comments', async () => {
  const digest = (count = 3, over: Partial<CommunityNotice> = {}) =>
    notice({ id: 'd1', kind: 'card_comments', path: '/cards/12#comments', actor: null, extra: { count }, ...over });
  await applyLocale('zh-Hant');
  expect(noticeText(digest(3))).toBe('「雨夜書店」有 3 則新評論');
  await applyLocale('zh-Hans');
  expect(noticeText(digest(3))).toBe('「雨夜書店」有 3 条新评论');
  await applyLocale('en');
  expect(noticeText(digest(1))).toBe('“雨夜書店” has 1 new comment');
  expect(noticeText(digest(3))).toBe('“雨夜書店” has 3 new comments');
  await applyLocale('ja');
  expect(noticeText(digest(3))).toBe('『雨夜書店』に新しいコメントが 3 件あります');
  await applyLocale('ko');
  expect(noticeText(digest(3))).toBe('“雨夜書店”에 새 댓글이 3개 달렸습니다');
  expect(noticeText(digest(3, { card: null }))).toBe(i18n.global.t('community.notices.card_comments', { count: 3 }, 3));
});

// 審卡 V2：新的駁回帶理由代碼、沒有審核員的話；通知說是哪幾項，路徑是結果頁
it('names the reject reasons for a coded rejection and keeps the note wording for old ones', async () => {
  await applyLocale('zh-Hant');
  const coded = (extra: Record<string, unknown>) => notice({ kind: 'review_result', actor: null, path: '/mine/reviews/s1', extra: { status: 'rejected', ...extra } });
  expect(noticeText(coded({ kind: 'first', reasons: ['opening.too_short', 'character.setting_thin'] }))).toBe('「雨夜書店」這次沒有通過審核：開場太短、設定太少');
  expect(noticeText(coded({ kind: 're', reasons: ['rating.mismatch'] }))).toBe('「雨夜書店」的更新這次沒有通過審核：分級不符');
  expect(noticeText(coded({ kind: 'first', reasons: ['opening.too_short', 'opening.no_reply_hook', 'other'] }))).toBe('「雨夜書店」這次沒有通過審核：開場太短等 3 項');
  // 空陣列或認不出的代碼照舊
  expect(noticeText(coded({ kind: 'first', reasons: [], note: '開場太短' }))).toBe('「雨夜書店」這次沒有通過審核，審核員說：開場太短');
  expect(noticeText(coded({ kind: 'first', reasons: ['no.such_code'] }))).toBe(i18n.global.t('community.noticeText.review_rejected', { card: '「雨夜書店」' }));
  await applyLocale('en');
  expect(noticeText(coded({ kind: 'first', reasons: ['opening.too_short', 'character.setting_thin'] }))).toBe('“雨夜書店” did not pass review this time: Opening too short, Not enough detail');
});

it('keeps addressed author notices pinned through preview and renders the complete localized letter', async () => {
  const copy = Object.fromEntries(['zh-Hant','zh-Hans','en','ja','ko'].map(lang=>[lang,{title:'Title '+lang,body:'Body '+lang}]));
  items.push(notice({id:'letter',kind:'author_compensation',path:'/me/notifications',created_at:1,extra:{copy},actor:null,card:null}));
  for (const lang of ['zh-Hant','zh-Hans','en','ja','ko'] as const) {
    await applyLocale(lang); await settle();
    el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
    const first = document.querySelector<HTMLButtonElement>('.bell__item')!;
    expect(first.classList.contains('bell__item--pinned')).toBe(true);
    expect(first.textContent).toContain('Title '+lang);
    expect(document.querySelector('.bell__detail')?.textContent).toContain('Body '+lang);
    expect(document.querySelector('.bell__cta')?.getAttribute('href')).toContain('/me/notifications#notice-letter');
    if (lang !== 'ko') document.querySelector<HTMLButtonElement>('.bell__close')!.click();
    await settle();
  }
  await new Promise(r=>setTimeout(r,1050));
  expect(mock.request.mock.calls.some(([path])=>path.endsWith('/read'))).toBe(false);
  const row = document.querySelector<HTMLButtonElement>('[data-key="letter"]')!;
  let finish!: () => void;
  mock.request.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  row.click(); await settle();
  expect(row.classList.contains('bell__item--pinned')).toBe(true);
  finish(); await settle();
  expect(row.classList.contains('bell__item--pinned')).toBe(false);
  expect(document.querySelector('.bell__item')?.getAttribute('data-key')).toBe('n1');
});

it('keeps an addressed letter unread and pinned when its read request fails', async () => {
  items = [notice({id:'letter',kind:'author_compensation',path:'/me/notifications',actor:null,card:null,
    extra:{copy:{'zh-Hant':{title:'信件',body:'內文'}}}})];
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
  mock.request.mockRejectedValueOnce(new Error('offline'));
  document.querySelector<HTMLButtonElement>('[data-key="letter"]')!.click(); await settle();
  expect(useNotifications().unread).toBe(1);
  expect(document.querySelector('.bell__item--pinned')).not.toBeNull();
  expect(document.querySelector('.bell__state[role=alert]')).not.toBeNull();
});

it('applies a successful read to the current list after a concurrent bell reload but not another session', async () => {
  items = [notice({id:'letter',kind:'author_compensation',path:'/me/notifications',created_at:1,actor:null,card:null})];
  const store = useNotifications();
  for (const reset of [false,true]) {
    await store.load('zh-Hant');
    let finish!: () => void;
    mock.request.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const pending = store.readLetter(store.items[0]);
    await settle();
    if (reset) { mock.me!.accountNumId++; await settle(); expect(store.items).toHaveLength(0); }
    await store.load('zh-Hant');
    finish(); await pending;
    expect(store.unread).toBe(reset ? 1 : 0);
    expect(store.items[0].read_at === null).toBe(reset);
  }
});

it.each(['personal', 'news', 'models'])('keeps the %s preview unread until the reader clicks the selected row', async tab => {
  const id = tab === 'personal' ? 'n1' : tab;
  const request = mock.request.getMockImplementation()!;
  mock.request.mockImplementation((path, ...args) => path.startsWith('/announcements?')
    ? Promise.resolve({ items: tab === 'personal' ? [] : [{ id, category: tab, startsAt: Date.now(), title: tab, body: [], unread: true }] })
    : request(path, ...args));
  vi.useFakeTimers();
  try {
    el.querySelector<HTMLButtonElement>('.bell__btn')!.click();
    await vi.advanceTimersByTimeAsync(0);
    if (tab !== 'personal') document.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`)!.click();
    await nextTick();
    await vi.advanceTimersByTimeAsync(2000);
    const row = document.querySelector<HTMLButtonElement>('.bell__item[aria-current="true"]')!;
    expect(row.dataset.key).toBe(id);
    expect(row.querySelector('.bell__dot')).not.toBeNull();
    const reads = () => mock.request.mock.calls.filter(([path]) => path.endsWith('/read'));
    expect(reads()).toHaveLength(0);
    row.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads().map(([path, , method, body]) => [path, method, body])).toEqual([
      [tab === 'personal' ? '/me/community/notifications/read' : '/me/announcements/read', 'POST', { id }],
    ]);
    expect(row.querySelector('.bell__dot')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
it('shows guests two tabs, keeps read marks local and scoped to the active category',async()=>{
  mock.me=null;
  const announcements=['news','models'].map(category=>({category,id:category,startsAt:Date.now(),endsAt:null,title:category,summary:'News',body:[{type:'paragraph',text:'Message'}],unread:true}));
  mock.request.mockImplementation(async()=>({items:structuredClone(announcements)}));
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
  expect(document.querySelectorAll('[role=tab]')).toHaveLength(2);
  expect(document.querySelector('.bell__detail .bell__cta')).toBeNull();
  expect(document.querySelector('.targeted')).toBeNull();
  expect(el.querySelector('.bell__count')?.textContent).toBe('2');
  document.querySelector<HTMLButtonElement>('.bell__action')!.click(); await settle();
  expect(el.querySelector('.bell__count')?.textContent).toBe('1');
  expect(mock.request.mock.calls.some(([path])=>path.startsWith('/me/'))).toBe(false);
  expect(localStorage.getItem('hearthroom.announcementReads')).toContain('news');
  localStorage.removeItem('hearthroom.announcementReads');
});
it('keeps the old list on failure and retries without consuming unread items',async()=>{
  const show=async()=>{el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();};
  await show();
  document.querySelector<HTMLButtonElement>('.bell__close')!.click();await settle();
  mock.request.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
  await show();
  expect(document.querySelector('.bell__state[role=alert]')).not.toBeNull();
  expect(document.querySelectorAll('.bell__item')).toHaveLength(2);
  expect(useNotifications().items[0].read_at).toBeNull();
  document.querySelector<HTMLButtonElement>('.bell__item')!.click();await settle();
  expect(useNotifications().items[0].read_at).toBeNull();
  document.querySelector<HTMLButtonElement>('.bell__state button')!.click();await settle();
  expect(document.querySelector('.bell__state[role=alert]')).toBeNull();
  expect(document.querySelector('.bell__detail')?.textContent).toContain('雨夜書店');
});
it('renders twenty at first and exposes the original update log beyond page one',async()=>{
  items=Array.from({length:21},(_,i)=>notice({id:'log'+i,kind:'followed_work',extra:{event:'update',note:'Full update'}}));
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
  expect(document.querySelectorAll('.bell__item')).toHaveLength(20);
  document.querySelector<HTMLButtonElement>('.bell__list .btn')!.click();await settle();
  expect(document.querySelectorAll('.bell__item')).toHaveLength(21);
  document.querySelector<HTMLButtonElement>('[data-key="log20"]')!.click();await settle();
  expect(document.querySelector('.bell__log')?.getAttribute('href')).toBe('/me/notifications#notice-log20');
  expect(mock.request).toHaveBeenCalledWith('/me/community/notifications/read','fixture','POST',{id:'log20'});
});
it('respects a tab chosen while loading and traps global shortcuts',async()=>{
  let finish!:()=>void;
  const pending = new Promise<void>(resolve=>finish=resolve);
  mock.request.mockImplementationOnce(async()=>{await pending;return {items:[]};});
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await nextTick();
  const models=document.querySelector<HTMLButtonElement>('[data-tab=models]')!;
  models.click();finish(); await settle();
  expect(models.getAttribute('aria-selected')).toBe('true');
  const global=vi.fn();document.addEventListener('keydown',global);
  models.dispatchEvent(new KeyboardEvent('keydown',{key:'/',bubbles:true}));
  document.removeEventListener('keydown',global);expect(global).not.toHaveBeenCalled();
});

it.each([true, false])('honors the page entry decision and restores focus after a popup (eligible %s)', async (eligible) => {
  app.unmount();
  mock.ready = true;
  mock.me = null;
  const previous = document.createElement('button');
  document.body.append(previous);
  previous.focus();
  localStorage.setItem('hearthroom.pwa.days', '["2020-01-01"]');
  const item = { category: 'news', id: 'entry', popup: true, startsAt: Date.now(), unread: true, title: 'News', body: [] };
  mock.request.mockImplementation(async () => ({ items: [{ ...item }] }));
  try {
    app = createApp(NotificationBell, { claimEntry: () => eligible }).use(router).use(i18n).use(createPinia());
    app.mount(el);
    await settle();
    expect(!!document.querySelector('.bell__panel.is-popup')).toBe(eligible);
    expect(el.inert).toBe(eligible);
    if (eligible) {
      const close = document.querySelector<HTMLButtonElement>('.bell__close')!;
      expect(document.activeElement).toBe(close);
      close.click();
      await settle();
      expect(el.inert).toBe(false);
      expect(document.activeElement).toBe(previous);
    } else {
      expect(el.querySelector('.bell__count')?.textContent).toBe('1');
    }
  } finally {
    mock.ready = false;
    previous.remove();
    localStorage.removeItem('hearthroom.pwa.days');
    localStorage.removeItem('hearthroom.announcementReads');
  }
});

it('returns to the phone list after a failed read, reload and second open', async () => {
  app.unmount();
  items = [notice({ id: 'retry', kind: 'author_compensation', path: '/me/notifications',
    extra: { copy: { 'zh-Hant': { title: '作者信', body: '全文' } } }, actor: null, card: null })];
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const layers = [0];
  const push = vi.spyOn(history, 'pushState').mockImplementation(state => { layers.push(state.announcementLayer); });
  const back = vi.spyOn(history, 'back').mockImplementation(() => {
    layers.pop();
    window.dispatchEvent(new PopStateEvent('popstate', { state: { announcementLayer: layers.at(-1) } }));
  });
  const click = async (selector: string) => {
    document.querySelector<HTMLButtonElement>(selector)!.click();
    await settle();
  };
  try {
    app = createApp(NotificationBell).use(router).use(i18n).use(createPinia());
    app.mount(el);
    await settle();
    await click('.bell__btn');
    mock.request.mockRejectedValueOnce(new Error('read failed'));
    await click('[data-key="retry"]');
    expect(document.querySelector('.bell__state[role=alert]')).not.toBeNull();
    expect(layers).toEqual([0, 1]);
    await click('.bell__state .btn');
    await click('[data-key="retry"]');
    expect(layers).toEqual([0, 1, 2]);
    await click('.bell__back');
    expect(layers).toEqual([0, 1]);
    expect(document.querySelector('.bell__panel')).not.toBeNull();
    expect(document.querySelector('.bell__back')).toBeNull();
    expect(el.inert).toBe(true);
    history.back();
    await settle();
    expect(document.querySelector('.bell__panel')).toBeNull();
    expect(el.inert).toBe(false);
  } finally {
    push.mockRestore();
    back.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('opens an exclusion with the way to appeal, and an award with a link to the event', async () => {
  const award = (id: string, kind: string, extra: object, path = '/events?editions=xmas-2026') => platform({ id, kind, path, extra: { event: 'xmas-2026', ...extra } });
  items.push(award('x', 'event_award_excluded', { reason: '重複報名', deadline: Date.now() + 86_400_000 }, 'https://discord.gg/fixture'), award('a', 'event_award', { rank: 1, credits: 1_515_000, entry: true }));
  el.querySelector<HTMLButtonElement>('.bell__btn')!.click(); await settle();
  const row = (id: string) => document.querySelector<HTMLButtonElement>(`.bell__item[data-key="${id}"]`)!;
  expect(document.querySelector('.bell__item')).toBe(row('x'));
  expect(row('x').classList.contains('bell__item--pinned')).toBe(true);
  row('x').click(); await settle();
  expect(document.querySelector('.bell__state')).toBeNull();
  expect(document.querySelector('.bell__detail')!.textContent).toContain('原因：重複報名。');
  expect(document.querySelector<HTMLAnchorElement>('.bell__cta')!.getAttribute('href')).toBe('https://discord.gg/fixture');
  row('a').click(); await settle();
  expect(document.querySelector('.bell__detail')!.textContent!.replace(/\u00a0/g, ' ')).toContain('含參賽獎共獲得 1,515,000 積分。');
  expect(document.querySelector<HTMLAnchorElement>('.bell__cta')!.getAttribute('href')).toBe('/events?editions=xmas-2026');
});
