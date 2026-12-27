/**
 * 發獎名單頁：整頁一個狀態、最多一顆主按鈕；誰看得到哪些按鈕；名單被別人改過時說清楚哪裡變了。
 * 伺服器是假 fetch：sent 記下真的送出去的請求，answer 改寫單一回應。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import ConfirmDialog from '../src/components/ConfirmDialog.vue';
import { setEventsForTest } from '../src/lib/features';
import { applyLocale, i18n } from '../src/lib/i18n';
import type { AwardCard, AwardListView } from '../../shared/event-awards';

vi.mock('../src/lib/session', () => ({ useSession: () => ({ me: { accountNumId: 7 }, profile: {}, ready: true, accessToken: async () => 'synthetic' }) }));
vi.mock('../src/lib/api', async (original) => ({
  ...(await original<typeof import('../src/lib/api')>()),
  fetchReviewMe: async () => ({ reviewer: true, pending: 0, reviews: 0, cases: 0, comments: 0, role: 'reviewer' }),
}));
import { router as siteRouter } from '../src/router';

const API = '/v1/review/card-events/xmas-2026/awards', NOW = Date.parse('2027-01-08T06:00:00Z'), DAY = 86_400_000;
const card = (cardId: number, over: Partial<AwardCard> = {}): AwardCard => ({ cardId, name: `卡${cardId}`, author: '作者甲', accountNo: 11, rank: cardId, heat: 1234, talks: 5, prizes: ['rank', 'entry'], credits: 165_000, state: 'listed', ...over });
const list = (over: Partial<AwardListView> = {}): AwardListView => ({
  event: { id: 'xmas-2026', title: {} }, canManage: true, status: 'pending_review', revision: 1, createdAt: NOW, digest: 'd1', expectedAt: Date.parse('2027-01-12T00:00:00+08:00'), reviewed: null, released: null,
  cards: [card(1, { credits: 1_515_000 }), card(2)], changes: [], totals: { cards: 2, credits: 1_680_000, payouts: 5, paid: 0, manual: 0 }, blocked: { proposals: [], appeals: [], until: null }, ...over,
});
const reviewed = { status: 'reviewed' as const, reviewed: { by: '小雨', at: NOW } };
const released = { released: { by: '小雨', at: NOW }, ...reviewed };
const proposal = (action: 'exclude' | 'restore', mine: boolean) => ({ id: 9, cardId: 2, action, reason: '刷熱度。', by: '阿晴', at: NOW, mine });
const excluded = (appeal: 'none' | 'open' | 'resolved') => card(2, { state: 'excluded', rank: null, credits: 0, prizes: [], exclusion: { id: 4, reason: '刷熱度', until: NOW + 2 * DAY, appeal } });

let view: AwardListView, sent: { path: string; body: any }[], answer: (path: string, body: any) => { status: number; body: unknown } | undefined;
let app: App, host: HTMLElement;
const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  await applyLocale('zh-Hant'); setEventsForTest(true);
  view = list(); sent = []; answer = () => undefined;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.split('?')[0]!;
    if (!path.startsWith(API)) return new Response('{}');
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify(view));
    const body = JSON.parse(String(init.body)); sent.push({ path: path.slice(API.length + 1), body });
    const res = answer(sent.at(-1)!.path, body) ?? { status: 200, body: view };
    return new Response(JSON.stringify(res.body), { status: res.status });
  }));
});
afterEach(() => { app?.unmount(); document.body.innerHTML = ''; setEventsForTest(null); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function mount(next?: Partial<AwardListView>) {
  if (next) view = list(next);
  host = document.body.appendChild(document.createElement('div'));
  const router = createRouter({ history: createMemoryHistory(), routes: siteRouter.options.routes });
  await router.push('/review/events/xmas-2026/awards');
  app = createApp({ render: () => [h(RouterView), h(ConfirmDialog)] }).use(createPinia()).use(router).use(i18n);
  app.mount(host);
  // 第一次要載入整個管理頁，機器忙的時候會超過預設的一秒
  await vi.waitFor(() => expect(host.querySelector('[data-status], [data-error]')).not.toBeNull(), { timeout: 20_000 });
}
const $ = (sel: string) => host.querySelector<HTMLElement>(sel);
const text = (sel: string) => $(sel)?.textContent?.replace(/\s+/g, ' ').trim();
const press = async (sel: string) => { $(sel)!.click(); await settle(); };
const actions = (root: string) => [...host.querySelectorAll<HTMLElement>(`${root} [data-action]`)].map((b) => b.dataset.action);
const dialog = () => document.querySelector<HTMLElement>('[role=alertdialog]');
const fill = async (sel: string, value: string) => { const box = dialog()!.querySelector<HTMLInputElement>(sel)!; box.value = value; box.dispatchEvent(new Event('input')); await nextTick(); };
const accept = async () => { dialog()!.querySelector<HTMLButtonElement>('[data-confirm]')!.click(); await settle(); };

vi.setConfig({ testTimeout: 30_000 });
describe('one state, one main button', () => {
  it.each([
    ['pending_review', {}, '待核對', ['review']],
    ['reviewed', reviewed, '已核對', ['release']],
    ['reviewed, reviewer', { ...reviewed, canManage: false }, '已核對', []],
    ['releasing', { ...released, status: 'releasing' }, '發放中', []],
    ['partial', { ...released, status: 'partial' }, '部分未發出', []],
    ['done', { ...released, status: 'done' }, '已發完', []],
  ] as [string, Partial<AwardListView>, string, string[]][])('%s', async (_name, over, chip, main) => {
    await mount(over);
    expect(text('[data-status]')).toBe(chip);
    expect([...host.querySelectorAll<HTMLElement>('[data-awards] .btn--primary')].map((b) => b.dataset.action)).toEqual(main);
  });

  it('gives a reviewer the note, the review and proposals, and nothing that manages', async () => {
    await mount({ canManage: false, cards: [card(1), excluded('open')] });
    expect(text('[data-reviewer-note]')).toBe('剔除與恢復提出後，由管理員確認。放行由管理員操作。');
    expect(actions('[data-awards]')).toEqual(['back', 'review', 'exclude', 'restore']);
  });

  it('sends the digest on screen, and lists the cards that still wait for a decision', async () => {
    await mount({ cards: [card(1), card(2, { proposal: proposal('exclude', false) })] });
    expect($('[data-pending-note]')).toBeNull();
    answer = () => ({ status: 409, body: { error: 'event_awards_pending', cards: [{ cardId: 2, name: '卡2' }] } });
    await press('[data-action=review]');
    expect(sent[0]).toMatchObject({ path: 'review', body: { digest: 'd1', operationId: expect.any(String) } });
    expect(text('[data-pending-note]')).toBe('這些卡的提案還沒確認，目前不能完成核對：卡2');
    expect($('[data-error]')).toBeNull();
  });
});

describe('proposals', () => {
  it('asks for a reason and says an administrator has to confirm', async () => {
    await mount({ canManage: false });
    await press('[data-card="2"] [data-action=exclude]');
    expect(dialog()!.textContent).toContain('剔除「卡2」');
    expect(dialog()!.textContent).toContain('請用作者看得懂的語言填寫。');
    expect(dialog()!.querySelector<HTMLButtonElement>('[data-confirm]')!.disabled).toBe(true);
    await fill('[data-field]', ' 刷熱度 '); await accept();
    expect(sent[0]).toMatchObject({ path: 'marks', body: { cardId: 2, action: 'exclude', reason: '刷熱度' } });
    expect(dialog()).toBeNull();
    expect(text('[data-done]')).toBe('已提出，管理員確認後才生效。');
  });

  it("keeps an administrator's decisions in one place, and never lets the proposer confirm", async () => {
    await mount({ cards: [card(1), card(2, { proposal: proposal('exclude', false) })] });
    expect(actions('[data-proposal="2"]')).toEqual(['confirm', 'decline']);
    expect(actions('[data-card="2"]')).toEqual([]);
    await press('[data-action=confirm]');
    expect(dialog()!.textContent).toContain('理由：刷熱度。後面的名次會遞補，作者會立刻收到通知。');
    expect(document.activeElement).toBe(dialog()!.querySelector('[data-cancel]'));
    await accept();
    expect(sent[0]!.path).toBe('marks/9/confirm');
    app.unmount(); document.body.innerHTML = '';
    await mount({ cards: [card(1), card(2, { proposal: proposal('exclude', true) })] });
    expect(actions('[data-proposal="2"]')).toEqual(['cancel']);
    app.unmount(); document.body.innerHTML = '';
    await mount({ canManage: false, cards: [card(1), card(2, { proposal: proposal('exclude', true) })] });
    expect($('[data-proposals]')).toBeNull();
    expect(actions('[data-card="2"]')).toEqual(['cancel']);
  });

  it.each([['none', ['appeal', 'restore']], ['open', ['resolve', 'restore']], ['resolved', ['appeal', 'restore']]] as const)('an excluded card with appeal %s offers %j', async (appeal, expected) => {
    await mount({ cards: [card(1), excluded(appeal)] });
    expect(actions('[data-card="2"]')).toEqual(expected);
  });
});

describe('release', () => {
  it('waits for the appeals and the appeal window', async () => {
    await mount({ ...reviewed, blocked: { proposals: [], appeals: [2], until: NOW + DAY } });
    expect($('[data-action=release]')).toHaveProperty('disabled', true);
    const held = [...host.querySelectorAll('[data-held]')].map((n) => n.textContent);
    expect(held[0]).toBe('還有申訴沒處理完，處理後才能放行。');
    expect(held[1]).toMatch(/後才能放行，目前仍在申訴期間。$/);
  });

  it('states the total and that it cannot be undone, starts on Cancel, and is sent once', async () => {
    await mount(reviewed);
    await press('[data-action=release]');
    expect(dialog()!.textContent).toContain('共 5 筆發放、1,680,000 積分。發出的積分不能追回。');
    expect(document.activeElement).toBe(dialog()!.querySelector('[data-cancel]'));
    const go = dialog()!.querySelector<HTMLButtonElement>('[data-confirm]')!;
    go.click(); go.click(); await settle();
    expect(sent.map((s) => [s.path, s.body.digest])).toEqual([['release', 'd1']]);
  });

  it('closes, reloads and names every change when the list is no longer the one reviewed', async () => {
    await mount(reviewed);
    await press('[data-action=release]');
    answer = () => { view = list({ changes: [{ cardId: 1, name: '卡1', kind: 'unlisted' }, { cardId: 2, name: '卡2', kind: 'rank', from: 2, to: 1 }] }); return { status: 409, body: { error: 'event_awards_changed' } }; };
    await accept();
    expect(dialog()).toBeNull();
    expect(text('[data-status]')).toBe('待核對');
    expect(text('[data-changes]')).toBe('名單有變動，請看過再放行。「卡1」已下架「卡2」名次 2 → 1');
    expect(host.querySelectorAll('.is-changed')).toHaveLength(2);
    expect($('[data-error]')).toBeNull();
  });

  it('keeps the dialog open after a lost answer and repeats the same operation', async () => {
    await mount(reviewed);
    await press('[data-action=release]');
    answer = () => ({ status: 503, body: { error: 'temporarily_unavailable' } });
    await accept();
    expect(dialog()!.textContent).toContain('還沒收到結果。請再按一次，不會重複處理。');
    answer = () => undefined;
    await accept();
    expect(dialog()).toBeNull();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body.operationId).toBe(sent[0]!.body.operationId);
  });

  it('changes the expected date to that day in Taipei, with a reason', async () => {
    await mount();
    await press('[data-action=date]');
    expect(dialog()!.querySelector<HTMLInputElement>('[data-date]')!.value).toBe('2027-01-12');
    await fill('[data-date]', '2027-01-15'); await fill('[data-field]', '申訴未結'); await accept();
    expect(sent[0]).toMatchObject({ path: 'expected-date', body: { expectedAt: Date.parse('2027-01-15T00:00:00+08:00'), reason: '申訴未結' } });
  });
});

describe('after the release', () => {
  const payouts = [
    { key: 'pick-xmas-2026-1-1', prize: 'rank' as const, part: 1, parts: 2, amount: 750_000, status: 'paid' as const, reason: null },
    { key: 'pick-xmas-2026-1-2', prize: 'rank' as const, part: 2, parts: 2, amount: 750_000, status: 'manual' as const, reason: 'account_not_found' as const },
    { key: 'entry-xmas-2026-1', prize: 'entry' as const, part: 1, parts: 1, amount: 15_000, status: 'paid' as const, reason: null },
  ];
  const after = { ...released, status: 'partial' as const, cards: [card(1, { credits: 1_515_000, payouts }), card(2, { payouts: [{ key: 'k', prize: 'rank', part: 1, parts: 1, amount: 165_000, status: 'paid', reason: null }] })], totals: { cards: 2, credits: 1_680_000, payouts: 4, paid: 3, manual: 1 } };

  it('shows what is paid, opens the parts only where something is wrong, and retries one part', async () => {
    await mount(after);
    expect(text('[data-progress]')).toBe('已付 3/4 筆；需人工處理 1 筆');
    expect(text('[data-card="1"] [data-label="已付／應付"]')).toBe('765,000／1,515,000');
    expect(actions('[data-card="2"]')).toEqual([]);
    await press('[data-card="1"] [data-action=parts]');
    expect([...host.querySelectorAll('[data-parts="1"] li')].map((li) => li.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['排名獎（第 1 筆，共 2 筆）750,000已付', '排名獎（第 2 筆，共 2 筆）750,000需人工處理 · 收款帳號失效重新發放', '參賽獎15,000已付']);
    await press('[data-action=retry]');
    expect(dialog()!.textContent).toContain('排名獎（第 2 筆，共 2 筆），750,000 積分。請先確認問題已排除，而且作者還沒收到。發出的積分不能追回。');
    await accept();
    expect(sent[0]!.path).toBe('payouts/pick-xmas-2026-1-2/retry');
  });
  it('lets a reviewer look but not retry', async () => {
    await mount({ ...after, canManage: false });
    await press('[data-card="1"] [data-action=parts]');
    expect($('[data-action=retry]')).toBeNull();
  });
});

it('says the list does not exist yet before the settlement', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).startsWith(API) ? new Response(JSON.stringify({ error: 'event_awards_not_ready' }), { status: 404 }) : new Response('{}')));
  await mount();
  expect(text('[data-error]')).toContain('名單還沒產生。');
});
