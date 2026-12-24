/**
 * 社群管理的賽事頁：列表、建立與改時間、分組、移出卡片、結束試辦。
 * 最要緊的三件事：預覽以外的審核人看不到任何痕跡；別人剛改過的不會被無聲蓋掉；收掉一屆或移出一張卡之前說清楚作者的卡會怎樣。
 * 伺服器是假 fetch：calls 記下真的送出去的請求，handle 可以改寫單一回應。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { DAY_MS, releaseSchedule } from '../../shared/card-events';
import ConfirmDialog from '../src/components/ConfirmDialog.vue';
import { epochToZoned, zonedToEpoch } from '../src/lib/campaign';
import { setEventsForTest } from '../src/lib/features';
import { applyLocale, i18n } from '../src/lib/i18n';
import { useReviewer } from '../src/lib/review';
import zhHant from '../src/locales/zh-Hant.json';
import zhHans from '../src/locales/zh-Hans.json';
import en from '../src/locales/en.json';
import ja from '../src/locales/ja.json';
import ko from '../src/locales/ko.json';

vi.mock('../src/lib/session', () => ({ useSession: () => ({ me: { accountNumId: 7 }, profile: {}, ready: true, accessToken: async () => 'synthetic' }) }));
vi.mock('../src/lib/api', async (original) => ({
  ...(await original<typeof import('../src/lib/api')>()),
  fetchReviewMe: async () => ({ reviewer: true, pending: 0, reviews: 0, cases: 0, comments: 0, role: 'reviewer' }),
}));
import { router as siteRouter } from '../src/router';

// 這兩頁點進去才載入；先載好，機器忙的時候才不會把載入時間算進每個案例等畫面的一秒裡。
beforeAll(() => Promise.all([import('../src/pages/ReviewEventsPage.vue'), import('../src/pages/ReviewEventEditPage.vue')]), 60_000);

const ZONE = 'Asia/Taipei';
const MINUTE = 60_000;
/** 整分，跟 datetime-local 一樣；另有一個案例專門測帶秒的 */
const T = Math.floor(Date.now() / MINUTE) * MINUTE;
const TITLE = { 'zh-Hant': '試辦賽', 'zh-Hans': '试办赛', en: 'Trial contest', ja: '試験大会', ko: '시범 대회' };
type Entry = Record<string, unknown> & { roleId: string };
const event = (over: Record<string, any> = {}) => {
  const groups = (over.releases ?? releaseSchedule(T + 5 * DAY_MS, 7, 4)).map((releaseAt: number, i: number) => ({ no: i + 1, releaseAt }));
  return {
    id: 'cup', kind: 'contest', entryMode: 'signup', state: 'draft', rehearsal: true, title: TITLE, intro: {}, bannerKey: null,
    signupFrom: T + DAY_MS, signupUntil: T + 3 * DAY_MS, contentUntil: T + 4 * DAY_MS, windowFrom: null, windowUntil: null, perAuthor: 1, scoreDays: 28, revision: 4,
    groups, releases: groups.map((g: { releaseAt: number }) => g.releaseAt), ...over,
  };
};
/** 報名截止、第一組還沒放出：可以分組的時候 */
const closed = (over: Record<string, any> = {}) => event({ state: 'open', signupFrom: T - 4 * DAY_MS, signupUntil: T - DAY_MS, contentUntil: T + DAY_MS, releases: releaseSchedule(T + 2 * DAY_MS, 7, 4), ...over });
const entry = (roleId: string, over: Record<string, unknown> = {}): Entry => ({ roleId, name: `卡片${roleId}`, author: '作者甲', adult: false, review: 'approved', group: null, state: 'entered', ...over });

type Call = { method: string; path: string; body: any };
let calls: Call[], handle: (c: Call) => { status: number; body: unknown } | undefined, canEdit: boolean, current: any, entries: Entry[];
const ok = (body: unknown) => ({ status: 200, body });
const refuse = (status: number, error: string, more = {}) => ({ status, body: { error, ...more } });
const API = '/v1/review/card-events';
const writes = () => calls.filter((c) => c.method !== 'GET' && c.path.startsWith(API));

let app: App, host: HTMLElement, router: ReturnType<typeof createRouter>;
async function mount(path = '/review/events/cup') {
  host = document.body.appendChild(document.createElement('div'));
  router = createRouter({ history: createMemoryHistory(), routes: siteRouter.options.routes });
  await router.push(path);
  app = createApp({ render: () => [h(RouterView), h(ConfirmDialog)] }).use(createPinia()).use(router).use(i18n);
  app.mount(host);
  await useReviewer().refresh();
}
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T & HTMLElement>(sel)!;
const seen = (sel: string) => vi.waitFor(() => { expect(host.querySelector(sel), sel).not.toBeNull(); return $(sel); });
async function open(over?: Record<string, unknown>, list: Entry[] = []) { if (over) current = over; entries = list; await mount(); await seen('[data-event-form]'); }
const t = (k: string, p: Record<string, unknown> = {}) => i18n.global.t(k, p);
const field = (name: string) => $<HTMLInputElement>(`[data-field="${name}"]`);
async function fill(name: string, value: string) { const el = field(name); el.value = value; el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input')); await nextTick(); }
async function press(action: string, within = '') { $<HTMLButtonElement>(`${within} [data-action="${action}"]`).click(); await nextTick(); }
const dialog = () => document.querySelector<HTMLElement>('[role=alertdialog]');
async function confirm(reason?: string) {
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  const box = dialog()!.querySelector<HTMLTextAreaElement>('textarea, input');
  if (reason !== undefined) { box!.value = reason; box!.dispatchEvent(new Event('input')); await nextTick(); }
  dialog()!.querySelector<HTMLButtonElement>('[data-confirm]')!.click();
  await vi.waitFor(() => expect(dialog()).toBeNull());
}
const releases = () => [...host.querySelectorAll<HTMLInputElement>('[data-field^="release."]')].map((i) => i.value);
const zoned = (ms: number) => epochToZoned(ms, ZONE);
const pick = async (roleId: string, group: string) => { const el = $<HTMLSelectElement>(`[data-entry="${roleId}"] select`); el.value = group; el.dispatchEvent(new Event('change')); await nextTick(); };
const picked = (roleId: string) => $<HTMLSelectElement>(`[data-entry="${roleId}"] select`).value;

beforeEach(async () => {
  await applyLocale('zh-Hant');
  setEventsForTest(true);
  calls = []; canEdit = true; current = event(); entries = []; handle = () => undefined;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const call = { method: init.method ?? 'GET', path: url.split('?')[0]!, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body };
    calls.push(call);
    const res = handle(call)
      ?? (call.method === 'GET' && call.path === API ? ok({ canEdit, items: [current] })
        : call.method === 'GET' && call.path === `${API}/cup` ? ok({ canEdit, event: current, entries })
          : call.path === '/v1/moderation/campaigns' ? ok({ items: [], canEdit: false })
            : refuse(404, 'not_found'));
    return new Response(JSON.stringify(res.body), { status: res.status });
  }));
});
afterEach(() => { app?.unmount(); document.body.innerHTML = ''; setEventsForTest(null); vi.unstubAllGlobals(); });

describe('who sees it', () => {
  const tabs = () => [...host.querySelectorAll('.management-nav a')].map((a) => a.getAttribute('href'));
  it('the tab shows only when the feature is open', async () => {
    const before = ['/review', '/review/card-reports', '/review/cases', '/review/cards', '/review/comments', '/review/campaign', '/review/members', '/review/history', '/review/settings', '/review/ai'];
    setEventsForTest(false);
    await mount('/review/members');
    expect(tabs()).toEqual(before);
    setEventsForTest(null);
    await nextTick();
    expect(tabs()).toEqual(before);
    setEventsForTest(true);
    await nextTick();
    expect(tabs()).toEqual([...before.slice(0, 6), '/review/events', ...before.slice(6)]);
    expect($('.management-nav a[href="/review/events"]').textContent).toContain(t('moderation.tab.events'));
  });

  it.each(['/review/events', '/review/events/cup', '/review/events/new'])('%s is the ordinary not-found page outside the preview, and asks the server nothing about events', async (path) => {
    setEventsForTest(false);
    await mount(path);
    await vi.waitFor(() => expect(host.textContent).toContain(t('notFound.title')));
    expect(calls.filter((c) => c.path.startsWith(API))).toEqual([]);
    // 跟亂打的網址一樣是整頁的找不到頁，不套工作台
    expect([host.querySelector('.community-management'), host.querySelectorAll('h1').length]).toEqual([null, 1]);
  });

  it('reviewers without edit rights see a read-only form', async () => {
    canEdit = false;
    await open(closed(), [entry('a')]);
    const inputs = [...host.querySelectorAll<HTMLInputElement>('[data-event-form] :is(input, select, textarea), [data-entry] select')];
    expect(inputs.length).toBeGreaterThan(10);
    expect(inputs.filter((i) => !i.disabled).map((i) => i.dataset.field)).toEqual([]);
    expect(host.querySelector('[data-read-only]')!.textContent).toBe(t('events.manage.readOnly'));
    // 只剩切換語言的鈕，沒有任何會改東西的按鈕
    expect([...host.querySelectorAll('[data-event-form] button, [data-entries] button')].filter((b) => !b.closest('[data-languages]'))).toEqual([]);
  });

  it('lets administrators return a Christmas card with a reason while keeping the schedule read-only', async () => {
    current = closed({ id: 'xmas-2026', rehearsal: false });
    entries = [entry('a')];
    handle = c => c.path === API + '/xmas-2026' ? ok({ canEdit, event: current, entries }) : ok({state:'removed'});
    await mount('/review/events/xmas-2026');
    await seen('[data-entry="a"]');
    expect(field('contentUntil').disabled).toBe(true);
    expect($('[data-action="save-event"]')).toBeNull();
    await press('remove', '[data-entry="a"]');
    const ban = dialog()!.querySelector<HTMLInputElement>('[data-check]')!;
    expect(ban.checked).toBe(false);
    ban.click();
    await confirm('不符合主题');
    await vi.waitFor(() => expect($('[data-entry="a"]').textContent).toContain(t('events.mine.removed')));
    expect(writes()[0]).toMatchObject({path: API + '/xmas-2026/entries/a/state',body:{state:'removed',ban:true,reason:'不符合主题'}});
  });

  it('window events stay read-only for everyone', async () => {
    await open(event({ id: 'cup', entryMode: 'window', state: 'open', rehearsal: false, signupFrom: null, signupUntil: null, contentUntil: null, windowFrom: T - DAY_MS, windowUntil: T + DAY_MS, releases: [] }));
    expect([...host.querySelectorAll<HTMLInputElement>('[data-event-form] :is(input, select, textarea)')].every((i) => i.disabled)).toBe(true);
    expect(host.querySelector('[data-action="save-event"], [data-action="cancel-event"], [data-entries]')).toBeNull();
    expect(host.querySelector('[data-read-only]')!.textContent).toBe(t('events.error.event_read_only'));
  });
});

describe('the list', () => {
  it('shows each event with its phase, trial mark and times, and leads to the editor', async () => {
    current = closed();
    await mount('/review/events');
    const row = await seen('[data-event="cup"]');
    expect(row.textContent).toContain('試辦賽');
    expect(row.textContent).toContain(t('events.phase.closed'));
    expect(row.textContent).toContain(t('events.manage.trial'));
    expect(row.textContent).toContain('台北');
    expect($('[data-action="new-event"]').getAttribute('href')).toBe('/review/events/new');
    await press('edit', '[data-event="cup"]');
    await seen('[data-event-form]');
    expect(field('title').value).toBe('試辦賽');
  });
  it('offers no new event to a reviewer who cannot edit', async () => {
    canEdit = false;
    await mount('/review/events');
    expect((await seen('[data-event="cup"] a')).textContent).toBe(t('campaign.settings.view'));
    expect(host.querySelector('[data-action="new-event"]')).toBeNull();
  });
});

describe('the schedule', () => {
  const FIRST = '2027-03-01T20:00', first = zonedToEpoch(FIRST, ZONE)!;
  async function draft() { await mount('/review/events/new'); await seen('[data-event-form]'); }

  it('three numbers fill the schedule', async () => {
    await draft();
    await fill('release.1', FIRST);
    await fill('groups', '4');
    await fill('interval', '7');
    expect(releases()).toEqual(releaseSchedule(first, 7, 4).map(zoned));
    expect(zonedToEpoch(releases()[3]!, ZONE)! - first).toBe(21 * DAY_MS);
    await fill('interval', '10');
    expect(releases()[3]).toBe(zoned(first + 30 * DAY_MS));
  });

  it('one group can move alone', async () => {
    await draft();
    await fill('release.1', FIRST);
    const before = releases();
    await fill('release.3', '2027-03-16T09:30');
    expect(releases()).toEqual([before[0], before[1], '2027-03-16T09:30', before[3]]);
    // 增減組數也不動已經排好的
    await fill('groups', '5');
    expect(releases().slice(0, 4)).toEqual([before[0], before[1], '2027-03-16T09:30', before[3]]);
    expect(releases()[4]).toBe(zoned(first + 28 * DAY_MS));
  });

  it('choosing no groups leaves one release time', async () => {
    await draft();
    await fill('release.1', FIRST);
    await fill('groups', '1');
    expect($<HTMLSelectElement>('[data-field="groups"]').selectedOptions[0]!.textContent).toBe(t('events.manage.ungrouped'));
    expect(releases()).toEqual([FIRST]);
    expect(host.querySelector('[data-field="interval"]')).toBeNull();
  });

  it('the total length is shown', async () => {
    await draft();
    const total = () => $('[data-total]').textContent;
    expect(total()).toBe('從第一組放出到結算共 49 天');
    await fill('release.1', FIRST);
    expect(total()).toBe('從第一組放出到結算共 49 天');
    await fill('scoreDays', '14');
    await fill('groups', '2');
    expect(total()).toBe('從第一組放出到結算共 21 天');
    await fill('groups', '1');
    expect(total()).toBe('從放出到結算共 14 天');
  });

  it('defaults to four hours for review while preserving custom release and resume times', async () => {
    await draft();
    await fill('signupUntil', '2027-02-28T22:00');
    expect(field('release.1').value).toBe('2027-03-01T02:00');
    await fill('signupUntil', '2027-03-01T01:00');
    expect(field('release.1').value).toBe('2027-03-01T05:00');
    await fill('contentResumeAt', '2027-03-06T08:00');
    await fill('release.1', FIRST);
    await fill('signupUntil', '2027-03-01T02:00');
    expect(field('release.1').value).toBe(FIRST);
    expect(field('contentResumeAt').value).toBe('2027-03-06T08:00');
  });

  it('the update pause follows the first release until someone changes it', async () => {
    await draft();
    await fill('release.1', FIRST);
    expect(field('contentUntil').value).toBe(FIRST);
    await fill('release.1', '2027-03-02T20:00');
    expect(field('contentUntil').value).toBe('2027-03-02T20:00');
    await fill('contentUntil', '2027-02-25T12:00');
    await fill('release.1', '2027-03-05T20:00');
    expect(field('contentUntil').value).toBe('2027-02-25T12:00');
  });

  it('the content deadline still follows after the first release was cleared', async () => {
    await draft();
    await fill('release.1', FIRST);
    await fill('release.1', '');
    await fill('release.1', '2027-03-02T20:00');
    expect(field('contentUntil').value).toBe('2027-03-02T20:00');
  });

  it('a new event is a trial, states one time zone, and goes out as one schedule', async () => {
    handle = (c) => (c.method === 'POST' ? ok(event({ id: c.body.id, revision: 1 })) : undefined);
    await draft();
    expect($('[data-trial]').textContent).toBe(t('events.manage.trialFact'));
    expect(host.querySelector('[data-trial] input')).toBeNull();
    expect(host.querySelector('[data-zone]')!.textContent).toContain('台北');
    await fill('id', 'trial-1');
    for (const [code, text] of Object.entries(TITLE)) { $<HTMLButtonElement>(`[data-languages] [data-lang="${code}"]`).click(); await nextTick(); await fill('title', text); }
    await fill('signupFrom', '2027-02-01T12:00');
    await fill('signupUntil', '2027-02-20T12:00');
    await fill('release.1', FIRST);
    await press('save-event');
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/review/events/trial-1'));
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({ method: 'POST', path: API, body: {
      id: 'trial-1', kind: 'contest', title: TITLE, intro: {}, bannerKey: null, perAuthor: 1, scoreDays: 28, signupFrom: Date.parse('2027-02-01T04:00Z'), signupUntil: Date.parse('2027-02-20T04:00Z'),
      contentUntil: first, contentResumeAt: first + 49 * DAY_MS, groups: releaseSchedule(first, 7, 4).map((releaseAt, i) => ({ no: i + 1, releaseAt })),
    } });
    expect(writes()[0]!.body).not.toHaveProperty('expectedRevision');
    expect(writes()[0]!.body.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(dialog()).toBeNull();
    expect(field('id').disabled).toBe(true);
  });

  it('asks for the missing language instead of sending an incomplete name', async () => {
    await draft();
    await fill('id', 'trial-1');
    await fill('title', '試辦賽');
    await press('save-event');
    expect(writes()).toEqual([]);
    expect(field('title').value).toBe('');
    expect($('[data-languages] [aria-pressed="true"]').getAttribute('data-lang')).toBe('zh-Hans');
    expect($('[data-field-error="title"]').textContent).toBe(t('events.manage.titleMissing', { language: '简体中文' }));
  });

  it('released groups and passed deadlines are locked', async () => {
    await open(event({ state: 'open', signupFrom: T - 30 * DAY_MS, signupUntil: T - 20 * DAY_MS, contentUntil: T - 11 * DAY_MS, releases: releaseSchedule(T - 10 * DAY_MS, 7, 4) }));
    const locked = (name: string) => [field(name).disabled, $(`[data-lock="${name}"]`)?.textContent ?? null];
    expect(locked('signupFrom')).toEqual([true, t('events.manage.lock.started')]);
    for (const name of ['signupUntil', 'contentUntil']) expect(locked(name)).toEqual([true, t('events.manage.lock.passed')]);
    for (const name of ['release.1', 'release.2']) expect(locked(name)).toEqual([true, t('events.manage.lock.released')]);
    for (const name of ['release.3', 'release.4']) expect(locked(name)).toEqual([false, null]);
    expect(field('release.1').getAttribute('aria-describedby')).toBe($('[data-lock="release.1"]').id);
    // 改間隔只重排還沒放出的，組數也不能少於已放出的
    const before = releases();
    await fill('interval', '3');
    expect(releases()).toEqual([before[0], before[1], zoned(T), zoned(T + 3 * DAY_MS)]);
    expect([...$<HTMLSelectElement>('[data-field="groups"]').options].map((o) => o.value)[0]).toBe('2');
  });

  it('sends a time nobody touched exactly as stored, seconds included', async () => {
    const odd = T - 4 * DAY_MS + 12_345;
    handle = (c) => (c.method === 'POST' ? ok({ ...current, revision: 5 }) : undefined);
    await open(closed({ signupFrom: odd }));
    await fill('scoreDays', '20');
    await press('save-event');
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toMatchObject({ signupFrom: odd, expectedRevision: 4, scoreDays: 20 });
  });
});

describe('saving', () => {
  it('a conflict keeps the form and offers the latest version', async () => {
    handle = (c) => (c.method === 'POST' ? refuse(409, 'event_revision_conflict', { revision: 5 }) : undefined);
    await open();
    await fill('title', '我改的名字');
    await press('save-event');
    const notice = await seen('[data-conflict]');
    expect(notice.textContent).toContain(t('events.error.event_revision_conflict'));
    expect(field('title').value).toBe('我改的名字');
    current = event({ revision: 5, title: { ...TITLE, 'zh-Hant': '別人改的名字' } });
    await press('load-latest');
    await vi.waitFor(() => expect(field('title').value).toBe('別人改的名字'));
    expect(host.querySelector('[data-conflict]')).toBeNull();
  });

  it('marks the field the server refused, in words', async () => {
    handle = (c) => (c.method === 'POST' ? refuse(400, 'event_invalid', { field: 'perAuthor' }) : undefined);
    await open();
    await fill('perAuthor', '3');
    await press('save-event');
    expect((await seen('[data-field-error="perAuthor"]')).textContent).toBe(t('events.manage.fieldError'));
    expect(field('perAuthor').getAttribute('aria-invalid')).toBe('true');
    expect($('[data-form-error]').textContent).toBe(t('events.error.event_invalid'));
  });

  it('a conflict notice goes away once the form has caught up and saved', async () => {
    // 別人只改了分組：版本往前，設定沒變。先存設定被擋，再存分組也被擋並重讀，之後設定就存得進去
    handle = (c) => {
      if (c.method === 'GET') return undefined;
      if (c.body.expectedRevision !== 5) return refuse(409, 'event_revision_conflict', { revision: 5 });
      return ok((current = closed({ revision: 6, perAuthor: 2 })));
    };
    await open(closed(), [entry('a')]);
    await fill('perAuthor', '2');
    await pick('a', '2');
    current = closed({ revision: 5 });
    await press('save-event');
    await seen('[data-conflict]');
    await press('save-groups');
    await vi.waitFor(() => expect(host.querySelector('[data-conflict]')).toBeNull());
    expect(field('perAuthor').value).toBe('2');
    await press('save-event');
    await vi.waitFor(() => expect($('[data-event-form] [role=status]').textContent).toBe(t('events.manage.saved')));
    expect(host.querySelector('[data-conflict]')).toBeNull();
  });

  it('release times out of order say so and mark the group; a blank one says it is missing', async () => {
    handle = (c) => (c.method === 'POST' ? refuse(400, 'event_invalid', { field: 'groups' }) : undefined);
    await open();
    const marked = () => [...host.querySelectorAll<HTMLElement>('[data-field^="release."][aria-invalid]')].map((i) => i.dataset.field);
    await fill('release.3', zoned(current.releases[1] - DAY_MS));
    await press('save-event');
    expect((await seen('[data-field-error="groups"]')).textContent).toBe(t('events.manage.releaseOrder'));
    expect(marked()).toEqual(['release.3']);
    expect(field('release.3').getAttribute('aria-describedby')).toBe($('[data-field-error="groups"]').id);
    await fill('release.3', '');
    await press('save-event');
    await vi.waitFor(() => expect($('[data-field-error="groups"]').textContent).toBe(t('events.manage.releaseError')));
    expect(marked()).toEqual(['release.3']);
  });

  it('a group moved into the past is marked, with words that are true for it', async () => {
    handle = (c) => (c.method === 'POST' ? refuse(409, 'event_group_released') : undefined);
    await open(closed());
    await fill('release.2', zoned(T - 2 * DAY_MS));
    await press('save-event');
    expect((await seen('[data-field-error="groups"]')).textContent).toBe(t('events.error.event_group_released'));
    expect([...host.querySelectorAll<HTMLElement>('[data-field^="release."][aria-invalid]')].map((i) => i.dataset.field)).toEqual(['release.2']);
  });

  it('after a lost answer the same save goes out under the same operation id', async () => {
    let lost = true;
    handle = (c) => { if (c.method !== 'POST') return undefined; if (lost) { lost = false; throw new TypeError('Failed to fetch'); } return ok({ ...current, revision: 5, perAuthor: 2 }); };
    await open();
    await fill('perAuthor', '2');
    await press('save-event');
    expect((await seen('[data-form-error]')).textContent).toBe(t('events.unsure'));
    await press('save-event');
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]!.body).toEqual(writes()[0]!.body);
  });

  it('leaving with unsaved times or groups asks first', async () => {
    await open(closed(), [entry('a')]);
    await pick('a', '2');
    void router.push('/review/events');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain(t('blog.admin.unsaved')));
    dialog()!.querySelector<HTMLButtonElement>('[data-cancel]')!.click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect([router.currentRoute.value.path, picked('a')]).toEqual(['/review/events/cup', '2']);
  });
});

describe('opening and ending', () => {
  it('opening says who can enter and when', async () => {
    handle = (c) => (c.path.endsWith('/state') ? ok(event({ state: 'open', revision: 5 })) : undefined);
    await open();
    await press('open-event');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain(t('events.manage.open.message')));
    await confirm();
    expect(writes()[0]).toMatchObject({ method: 'POST', path: `${API}/cup/state`, body: { state: 'open', expectedRevision: 4 } });
    await vi.waitFor(() => expect($('[data-phase]').textContent).toBe(t('events.phase.upcoming')));
  });

  it.each([[true, 'trial'], [false, 'real']] as const)('ending (trial: %s) says what happens to the cards before anything is sent', async (rehearsal, key) => {
    handle = (c) => (c.path.endsWith('/state') ? ok(closed({ rehearsal, state: 'cancelled', revision: 5 })) : undefined);
    await open(closed({ rehearsal }));
    const action = $('[data-action="cancel-event"]');
    expect(action.textContent).toBe(t(`events.manage.end.${key}`));
    action.click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    const said = dialog()!.textContent!;
    expect(dialog()!.querySelector('#dlg-title')!.textContent).toBe(t(`events.manage.end.${key}.title`, { title: '試辦賽' }));
    for (const line of ['events.manage.end.cards', 'events.manage.end.again', `events.manage.end.${key}.final`]) expect(said).toContain(t(line));
    expect(writes()).toEqual([]);
    await confirm();
    expect(writes()[0]!.body).toMatchObject({ state: 'cancelled' });
    await vi.waitFor(() => expect($('[data-phase]').textContent).toBe(t('events.phase.cancelled')));
    expect(host.querySelector('[data-action="save-event"], [data-action="cancel-event"]')).toBeNull();
  });

  it('an event that changed since the page was read is shown again instead of being ended', async () => {
    handle = (c) => { if (!c.path.endsWith('/state')) return undefined; current = closed({ revision: 5, perAuthor: 3 }); return refuse(409, 'event_revision_conflict', { revision: 5 }); };
    await open(closed());
    await press('cancel-event');
    await confirm();
    expect((await seen('[data-form-error]')).textContent).toBe(t('events.manage.changedFirst'));
    expect(writes().map((w) => w.body.expectedRevision)).toEqual([4]);
    expect([field('perAuthor').value, $('[data-phase]').textContent]).toEqual(['3', t('events.phase.closed')]);
    handle = (c) => (c.path.endsWith('/state') ? ok(closed({ revision: 6, perAuthor: 3, state: 'cancelled' })) : undefined);
    await press('cancel-event');
    await confirm();
    await vi.waitFor(() => expect($('[data-phase]').textContent).toBe(t('events.phase.cancelled')));
    expect(writes()[1]!.body.expectedRevision).toBe(5);
  });

  it('a trial that has run its course says the cards stay locked, with the way out next to it', async () => {
    const over = closed({ signupFrom: T - 90 * DAY_MS, signupUntil: T - 80 * DAY_MS, contentUntil: T - 71 * DAY_MS, releases: releaseSchedule(T - 70 * DAY_MS, 7, 4) });
    await open(over);
    expect($('[data-trial-over]').textContent).toContain(t('events.manage.trialOver'));
    expect(host.querySelectorAll('[data-action="cancel-event"]')).toHaveLength(1);
    expect($('[data-trial-over] [data-action="cancel-event"]')).toBeTruthy();
    app.unmount(); host.remove();
    await open(closed());
    expect(host.querySelector('[data-trial-over]')).toBeNull();
  });
});

describe('cards and groups', () => {
  const save = () => press('save-groups');

  it('filters the full roster by displayed title or exact card number alongside readiness', async () => {
    await open(closed(), [
      entry('a', { name: '森林 Night', cardId: '100123', group: 1 }),
      entry('b', { name: '森林清晨', cardId: '100124', review: 'pending', group: 1 }),
      entry('c', { name: null, cardId: '100125', review: 'none' }),
    ]);
    const search = (q: string) => fill('entry-search', q);
    const shown = () => [...host.querySelectorAll('[data-entry]')].map(el => el.getAttribute('data-entry'));
    expect($('[data-entry="a"] th').textContent).toContain('#100123');
    await search('  nIGht ');
    expect(shown()).toEqual(['a']);
    await search('#100125');
    expect(shown()).toEqual(['c']);
    await search('100124');
    expect(shown()).toEqual(['b']);
    await search('10012');
    expect(shown()).toEqual([]);
    expect($('[data-entry-empty]').textContent).toContain(t('review.history.search.emptyTitle'));
    await search('森林');
    expect(shown()).toEqual(['a', 'b']);
    $<HTMLInputElement>('[data-filter-unready]').click();
    await nextTick();
    expect(shown()).toEqual(['b']);
    expect($('[data-group="1"] [data-count]').textContent).toBe('2');
    await search('');
    expect(shown()).toEqual(['b', 'c']);
    expect(writes()).toHaveLength(0);
  });

  it('unready cards are visible before release', async () => {
    await open(closed(), [
      entry('a', { group: 1 }), entry('b', { group: 1, adult: true }), entry('c', { group: 1, review: 'pending' }), entry('d', { review: 'none', name: null }),
      entry('e', { group: 2, state: 'hidden' }), entry('f', { group: 2, state: 'purged', name: null }), entry('g', { state: 'removed' }), entry('h', { adult: true, adultHidden: true, name: null }),
    ]);
    expect($('[data-unready]').textContent).toContain('4');
    const group = (no: string) => [...host.querySelectorAll(`[data-group="${no}"] [data-count]`)].map((c) => c.textContent);
    // 總數、成人卡、還不能公開
    expect(group('1')).toEqual(['3', '1', '1']);
    expect(group('2')).toEqual(['2', '0', '2']);
    expect(group('none')).toEqual(['2', '1', '1']);
    const row = (id: string) => $(`[data-entry="${id}"]`).textContent!;
    expect(row('d')).toContain(t('events.manage.neverSent'));
    expect(row('e')).toContain(t('events.manage.state.hidden'));
    expect(row('f')).toContain(t('events.manage.state.purged'));
    expect(row('g')).toContain(t('events.mine.removed'));
    expect(row('h')).toContain(t('review.author.adultHidden'));
    expect($<HTMLSelectElement>('[data-entry="g"] select')).toBeNull();
    $<HTMLInputElement>('[data-filter-unready]').click();
    await nextTick();
    expect([...host.querySelectorAll('[data-entry]')].map((e) => e.getAttribute('data-entry'))).toEqual(['c', 'd', 'e', 'f']);
  });

  it('the rehearsal result is plain', async () => {
    await open(closed({ contentUntil: T - 9 * DAY_MS, signupUntil: T - 10 * DAY_MS, signupFrom: T - 12 * DAY_MS, releases: releaseSchedule(T - 8 * DAY_MS, 7, 4) }), [
      entry('a', { group: 1 }), entry('b', { group: 1 }), entry('c', { group: 1, review: 'rejected' }), entry('d', { group: 2, state: 'hidden' }), entry('e', { group: 3 }),
    ]);
    const result = (no: number) => $(`[data-group="${no}"] [data-rehearsal]`)?.textContent ?? null;
    expect([result(1), result(2), result(3)]).toEqual(['演練：到點會公開 2 張', '演練：到點會公開 0 張', null]);
    expect(host.querySelector('[data-entries]')!.textContent).not.toContain('已公開');
    expect($<HTMLSelectElement>('[data-entry="a"] select').disabled).toBe(true);
    expect($('[data-assign-closed]').textContent).toBe(t('events.manage.assign.after'));
  });

  it('groups open for assigning only after entries close', async () => {
    await open(event({ state: 'open', signupFrom: T - DAY_MS }), [entry('a')]);
    expect($<HTMLSelectElement>('[data-entry="a"] select').disabled).toBe(true);
    expect($('[data-assign-closed]').textContent).toBe(t('events.manage.assign.before'));
    expect(host.querySelector('[data-action="save-groups"]')).toBeNull();
  });

  it('sends only the changed rows, then the same person can save times without a false conflict', async () => {
    handle = (c) => {
      if (c.path.endsWith('/groups')) return ok((current = closed({ revision: 5 })));
      if (c.method === 'POST') return c.body.expectedRevision === 5 ? ok((current = closed({ revision: 6, perAuthor: 2 }))) : refuse(409, 'event_revision_conflict', { revision: 5 });
      return undefined;
    };
    await open(closed(), [entry('a', { group: 1 }), entry('b', { group: 1 }), entry('c')]);
    await fill('perAuthor', '2');
    await pick('b', '3');
    await pick('c', '2');
    await pick('a', '2');
    await pick('a', '1');
    await save();
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: 'PUT', path: `${API}/cup/groups`, body: { items: [{ roleId: 'b', group: 3 }, { roleId: 'c', group: 2 }], expectedRevision: 4 } });
    await vi.waitFor(() => expect($('[data-entries] [role=status]').textContent).toBe(t('events.manage.assign.saved')));
    expect([picked('b'), field('perAuthor').value]).toEqual(['3', '2']);
    await press('save-event');
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    await vi.waitFor(() => expect($('[data-event-form] [role=status]').textContent).toBe(t('events.manage.saved')));
    expect(host.querySelector('[data-conflict]')).toBeNull();
  });

  it('saving times first does not make the next assignment a conflict either', async () => {
    handle = (c) => c.path.endsWith('/groups') ? (c.body.expectedRevision === 5 ? ok((current = closed({ revision: 6, perAuthor: 2 }))) : refuse(409, 'event_revision_conflict', { revision: 5 }))
      : c.method === 'POST' ? ok((current = closed({ revision: 5, perAuthor: 2 }))) : undefined;
    await open(closed(), [entry('a')]);
    await pick('a', '2');
    await fill('perAuthor', '2');
    await press('save-event');
    await vi.waitFor(() => expect($('[data-event-form] [role=status]').textContent).toBe(t('events.manage.saved')));
    expect(picked('a')).toBe('2');
    await save();
    await vi.waitFor(() => expect($('[data-entries] [role=status]').textContent).toBe(t('events.manage.assign.saved')));
  });

  it('an unsaved choice for a group that a schedule save removed is dropped, not sent', async () => {
    handle = (c) => (c.method === 'POST' ? ok((current = closed({ revision: 5, releases: releaseSchedule(T + 2 * DAY_MS, 7, 2) }))) : undefined);
    await open(closed(), [entry('a'), entry('b')]);
    await pick('a', '4');
    await pick('b', '2');
    await fill('groups', '2');
    await press('save-event');
    await vi.waitFor(() => expect($('[data-event-form] [role=status]').textContent).toBe(t('events.manage.saved')));
    expect([picked('a'), picked('b')]).toEqual(['', '2']);
    await save();
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]!.body.items).toEqual([{ roleId: 'b', group: 2 }]);
  });

  it('a conflict keeps the choices and names the rows changed elsewhere', async () => {
    let first = true;
    handle = (c) => { if (!c.path.endsWith('/groups')) return undefined; if (first) { first = false; return refuse(409, 'event_revision_conflict', { revision: 5 }); } return ok(closed({ revision: 6 })); };
    await open(closed(), [entry('a'), entry('b'), entry('c', { group: 1 })]);
    await pick('a', '2');
    await pick('b', '3');
    current = closed({ revision: 5 });
    entries = [entry('a', { group: 4 }), entry('b'), entry('c', { group: 2 })];
    await save();
    const notice = await seen('[data-groups-conflict]');
    expect(notice.textContent).toContain('卡片a');
    expect(notice.textContent).toContain('卡片c');
    expect(notice.textContent).not.toContain('卡片b');
    expect([picked('a'), picked('b'), picked('c')]).toEqual(['2', '3', '2']);
    await save();
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]!.body).toMatchObject({ items: [{ roleId: 'a', group: 2 }, { roleId: 'b', group: 3 }], expectedRevision: 5 });
    expect(writes()[1]!.body.operationId).not.toBe(writes()[0]!.body.operationId);
  });

  it('unsaved choices are dropped once the first group is released, so the trial can be ended', async () => {
    const tick = vi.spyOn(globalThis, 'setInterval');
    await open(closed(), [entry('a')]);
    await pick('a', '2');
    expect($<HTMLButtonElement>('[data-action="cancel-event"]').disabled).toBe(true);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(T + 2 * DAY_MS + 1000);
    tick.mock.calls.find((c) => c[1] === 30_000)![0]();
    await nextTick();
    expect($('[data-entries] [role=status]').textContent).toBe(t('events.manage.assign.dropped'));
    expect(picked('a')).toBe('');
    expect($<HTMLButtonElement>('[data-action="cancel-event"]').disabled).toBe(false);
    clock.mockRestore(); tick.mockRestore();
  });

  it('unsaved choices are dropped when the server says assigning is over', async () => {
    handle = (c) => (c.path.endsWith('/groups') ? refuse(409, 'event_phase_conflict') : undefined);
    await open(closed(), [entry('a')]);
    await pick('a', '2');
    await save();
    await vi.waitFor(() => expect($('[data-entries] [role=status]').textContent).toBe(t('events.manage.assign.dropped')));
    expect(picked('a')).toBe('');
  });

  it('removing a card asks why and says what happens, and the card leaves the counts', async () => {
    handle = (c) => { if (!c.path.endsWith('/entries/a/state')) return undefined; entries = [entry('a', { group: 1, state: 'removed' }), entry('b')]; return ok({ roleId: 'a', state: 'removed' }); };
    await open(closed(), [entry('a', { group: 1, state: 'purged' }), entry('b')]);
    await pick('b', '2');
    await press('remove', '[data-entry="a"]');
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()!.textContent).toContain(t('events.manage.remove.message'));
    expect(dialog()!.querySelector<HTMLTextAreaElement>('textarea')!.maxLength).toBe(300);
    expect(dialog()!.querySelector<HTMLButtonElement>('[data-confirm]')!.disabled).toBe(true);
    await confirm('抄襲');
    await vi.waitFor(() => expect($('[data-entry="a"]')).toBeNull());
    expect(writes()[0]).toMatchObject({ method: 'POST', path: `${API}/cup/entries/a/state`, body: { state: 'removed', reason: '抄襲', ban: false } });
    expect($('[data-group="1"] [data-count]').textContent).toBe('0');
    expect(picked('b')).toBe('2');
  });

  it('can grant repeatedly, revoke a credit and lift a ban without re-entering the card', async () => {
    let count = 0;
    handle = c => c.path.endsWith('/state') ? ok({updateCredits: count += c.body.state === 'grant_update' ? 1 : -1}) : undefined;
    await open(closed(), [entry('a'), entry('b', {state:'removed'})]);
    for (const expected of [1, 2, 1]) {
      await press(count === 2 ? 'revoke' : 'grant', '[data-entry="a"]');
      await vi.waitFor(() => expect($('[data-entry="a"]').textContent).toContain(t('events.manage.credits', { n: expected })));
    }
    await press('unban', '[data-entry="b"]');
    await vi.waitFor(() => expect($('[data-entry="b"]')).toBeNull());
    expect(writes().map(c => c.body.state)).toEqual(['grant_update','grant_update','revoke_update','unban_entry']);
  });

  it('a card staff have hidden cannot be removed yet, and the page says what to do', async () => {
    handle = (c) => (c.path.includes('/entries/') ? refuse(409, 'event_entry_hidden') : undefined);
    await open(closed(), [entry('a', { state: 'hidden' })]);
    await press('remove', '[data-entry="a"]');
    await confirm('抄襲');
    expect((await seen('[data-entries-error]')).textContent).toBe(t('events.error.event_entry_hidden'));
  });
});

describe('copy', () => {
  /** 站方會遇到的碼（src/card-events.ts、src/review.ts）；作者會遇到的在 event-entry.test.ts */
  const STAFF_CODES = ['event_invalid', 'event_times_invalid', 'event_score_days_invalid', 'event_exists', 'event_revision_conflict', 'event_read_only', 'event_phase_conflict', 'event_signup_started', 'event_deadline_earlier',
    'event_group_released', 'event_group_in_use', 'event_group_invalid', 'event_operation_repeated', 'event_entry_hidden', 'event_entry_unmanaged'];
  const FILES: Record<string, Record<string, string>> = { 'zh-Hant': zhHant, 'zh-Hans': zhHans, en, ja, ko };
  it.each(STAFF_CODES)('%s tells staff what to do, in five languages', async (code) => {
    const { describeApiError } = await import('../src/lib/api');
    for (const [locale, text] of Object.entries(FILES)) {
      expect(text[`events.error.${code}`], locale).toBeTruthy();
      await applyLocale(locale);
      expect(describeApiError(409, code)).toBe(text[`events.error.${code}`]);
    }
  });
  it('promises no time for the cards to go back, and reads the same to people who cannot end the trial', () => {
    for (const [locale, text] of Object.entries(FILES)) {
      for (const key of ['events.manage.end.cards', 'events.manage.end.trial.done', 'events.manage.end.real.done']) expect(text[key], `${locale} ${key}`).not.toMatch(/\d|幾|几|數分|minute|분/);
    }
    expect((zhHant as Record<string, string>)['events.manage.trialOver']).not.toContain('你');
  });
  it('the total length reads as agreed in Simplified Chinese', () => {
    expect((zhHans as Record<string, string>)['events.manage.total']).toBe('从第一组放出到结算共 {n} 天');
  });
});
