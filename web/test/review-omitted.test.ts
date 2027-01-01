import { createPinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick, shallowRef, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchSiteMe: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), ...api }));
import ReviewOmittedNotice from '../src/components/ReviewOmittedNotice.vue';
import { adultAsk, settleAdultAsk } from '../src/lib/adult-ask';
import { i18n } from '../src/lib/i18n';
import en from '../src/locales/en.json';
import { omittedRows, reviewOmitted, setReviewOmitted } from '../src/lib/review-omitted';
import { useSession } from '../src/lib/session';

const item = (reason: string, n = 1) => ({ workshopId: `w${n}`, reason });
const OPEN = { countryRegion: 'TW', ageVerified: true, adultConsent: true };
const kinds = (reasons: string[], viewer: any) => omittedRows(reasons.map(item), viewer).map(({ row, count }) => `${row}:${count}`);

let app: App | undefined, el: HTMLDivElement;
beforeEach(() => { setActivePinia(createPinia()); sessionStorage.clear(); api.fetchSiteMe.mockReset(); i18n.global.locale.value = 'zh-Hant'; });
afterEach(() => { app?.unmount(); app = undefined; el?.remove(); settleAdultAsk(false); });

async function mount(items: { workshopId: string; reason: string }[], viewer: object, conversationId = 'c1') {
  const session = useSession();
  session.me = { accountNumId: 7, nickName: 'QA', avatar: '' } as any;
  session.profile = { handle: 'qa', ...viewer } as any;
  const shown = shallowRef({ conversationId, items });
  el = document.createElement('div'); document.body.append(el);
  app = createApp({ render: () => h(ReviewOmittedNotice, { ...shown.value, settingsHref: 'https://site.test/settings/content' }) });
  app.use(i18n).mount(el); await nextTick();
  return { session, shown };
}
const chip = () => document.querySelector<HTMLButtonElement>('.omitted-chip');
const rowText = () => [...el.querySelectorAll('li > span')].map((e) => e.textContent);

it('sorts every reason into what this reviewer can do about it now', () => {
  const both = ['adult_confirmation', 'region'];
  expect(kinds(both, { ...OPEN, adultConsent: false })).toEqual(['adult:2']);
  expect(kinds(both, { ...OPEN, ageVerified: false })).toEqual(['adult:2']);
  expect(kinds(both, { ...OPEN, countryRegion: undefined })).toEqual(['regionUnset:2']);
  expect(kinds(both, null)).toEqual(['regionUnset:2']);
  expect(kinds(both, { ...OPEN, countryRegion: 'CN' })).toEqual(['regionUnavailable:2']);
  expect(kinds([...both, 'lookup_failed', 'something_new'], OPEN)).toEqual(['ready:2', 'lookup:2']);
});

it('has nothing to show before the list is read, when nothing was left out, or outside a conversation', () => {
  setReviewOmitted('c1', [item('region')]);
  expect(reviewOmitted.value?.conversationId).toBe('c1');
  for (const [id, items] of [['c2', null], ['c2', []], ['', [item('region')]]] as const) {
    setReviewOmitted('c1', [item('region')]);
    setReviewOmitted(id, items as any);
    expect(reviewOmitted.value).toBeNull();
  }
});

it('turns the adult line into "added in a new conversation" once it is confirmed on this page', async () => {
  const { session } = await mount([item('adult_confirmation'), item('lookup_failed', 2)], { ...OPEN, adultConsent: false });
  expect(el.querySelector('strong')!.textContent).toBe('這段試玩少了 2 個預設擴充');
  expect(rowText()).toEqual(['1 個需要先開啟成人內容', '1 個這次沒有載入成功']);
  el.querySelector<HTMLButtonElement>('.omitted__action')!.click();
  expect(adultAsk.open).toBe(true);
  await nextTick();
  expect(el.querySelector('.omitted')!.classList).toContain('omitted--behind');
  expect([...el.querySelectorAll('button')].map((b) => b.tabIndex)).toEqual([-1, -1]);
  session.profile!.adultConsent = true;
  settleAdultAsk(true);
  await vi.waitFor(() => expect(document.activeElement).toBe(el.querySelector('.omitted__fold')));
  expect(el.querySelector('.omitted')!.classList).not.toContain('omitted--behind');
  expect(rowText()).toEqual(['1 個開新對話後會加入', '1 個這次沒有載入成功']);
  expect(el.querySelector('.omitted__action')).toBeNull();
  expect(el.textContent).toContain('請到「對話存檔」按「開新對話」');
});

it('never asks for a new conversation when nothing left can be added', async () => {
  await mount([item('region')], { ...OPEN, countryRegion: 'CN' });
  expect(rowText()).toEqual(['1 個在你選擇的國家／地區不提供']);
  expect(el.textContent).not.toContain('開新對話');
  el.querySelector<HTMLButtonElement>('.omitted__fold')!.click(); await nextTick();
  expect(chip()!.getAttribute('aria-label')).toBe('少了 1 個預設擴充，查看原因');
});

it('opens settings in a new tab and rereads the account on the way back', async () => {
  await mount([item('region')], { ...OPEN, countryRegion: undefined });
  const link = el.querySelector<HTMLAnchorElement>('a.omitted__action')!;
  expect([link.href, link.target]).toEqual(['https://site.test/settings/content', '_blank']);
  vi.spyOn(useSession(), 'accessToken').mockResolvedValue('tok');
  api.fetchSiteMe.mockResolvedValue({ ...OPEN, showNsfw: true });
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(rowText()).toEqual(['1 個開新對話後會加入']));
  document.dispatchEvent(new Event('visibilitychange'));
  await nextTick();
  expect(api.fetchSiteMe).toHaveBeenCalledTimes(1);
});

it('drops a slow account read when adult content was confirmed here meanwhile', async () => {
  const { session } = await mount([item('adult_confirmation')], { ...OPEN, adultConsent: false });
  vi.spyOn(useSession(), 'accessToken').mockResolvedValue('tok');
  let answer!: (me: object) => void;
  api.fetchSiteMe.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.waitFor(() => expect(api.fetchSiteMe).toHaveBeenCalled());
  Object.assign(session.profile!, { adultConsent: true, showNsfw: true });
  answer({ ...OPEN, adultConsent: false, showNsfw: false });
  await new Promise((resolve) => setTimeout(resolve));
  expect(session.profile).toMatchObject({ adultConsent: true, showNsfw: true });
  expect(rowText()).toEqual(['1 個開新對話後會加入']);
});

it('folds to a chip that survives a reload, and opens again for the next conversation', async () => {
  await mount([item('lookup_failed')], OPEN);
  el.querySelector<HTMLButtonElement>('.omitted__fold')!.click(); await nextTick();
  expect(el.querySelector('.omitted')).toBeNull();
  expect(document.activeElement).toBe(chip());
  app!.unmount(); el.remove();
  const { shown } = await mount([item('lookup_failed')], OPEN);
  expect(chip()).not.toBeNull();
  shown.value = { conversationId: 'c2', items: [item('lookup_failed')] }; await nextTick();
  expect(chip()).toBeNull();
  shown.value = { conversationId: 'c1', items: [item('lookup_failed')] }; await nextTick();
  chip()!.click(); await nextTick();
  expect(el.querySelector('.omitted')).not.toBeNull();
  expect(document.activeElement).toBe(el.querySelector('.omitted__fold'));
});

it('uses singular and plural English', async () => {
  i18n.global.setLocaleMessage('en', en);
  i18n.global.locale.value = 'en';
  const { shown } = await mount([item('region')], { ...OPEN, countryRegion: 'CN' });
  expect(el.querySelector('strong')!.textContent).toBe('1 default extension is missing from this review play');
  shown.value = { conversationId: 'c1', items: [item('region'), item('region', 2)] }; await nextTick();
  expect(rowText()).toEqual(['2 aren’t available in your selected country or region']);
});
