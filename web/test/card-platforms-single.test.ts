// 只有一個遊玩平台就不必讓人選：直接給「開始遊玩」，少一步就少一次流失。多個平台才顯示選擇。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '../src/lib/i18n';
import CardPlatforms from '../src/components/CardPlatforms.vue';
import { useSession } from '../src/lib/session';
const mocks = vi.hoisted(() => ({ platforms: vi.fn(), wallet: vi.fn() }));
vi.mock('../src/lib/api', async original => ({ ...await original<typeof import('../src/lib/api')>(), fetchCardPlatforms: mocks.platforms, fetchWallet: mocks.wallet }));
const connections = vi.hoisted(() => ({ accountToken: vi.fn(), connectedBalance: vi.fn(async (): Promise<number | null> => null), connectAccount: vi.fn() }));
vi.mock('../src/lib/connections', () => connections);
let app: App; let root: HTMLElement;
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await nextTick(); };
beforeEach(() => vi.clearAllMocks());
afterEach(() => { app?.unmount(); root?.remove(); });
async function mount(before?: () => void) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<div />' } }] });
  await router.push('/cards/1');
  const pinia = createPinia(); setActivePinia(pinia);
  before?.();
  root = document.createElement('div'); document.body.append(root);
  app = createApp(CardPlatforms, { cardId: 'card-1' }).use(pinia).use(i18n).use(router); app.mount(root); await settle();
}
const playButton = () => [...root.querySelectorAll('button')].find(b => b.textContent?.trim() === i18n.global.t('card.play'));

it('skips the platform choice when the card has a single playable source', async () => {
  mocks.platforms.mockResolvedValue([{ provider: 'arkolink', roleId: 'r1', playable: true }]);
  await mount();
  expect(root.querySelector('fieldset')).toBeNull();
  expect(root.textContent).not.toContain(i18n.global.t('linked.playWith'));
  expect(playButton()).toBeDefined();
  expect(root.textContent).not.toContain(i18n.global.t('linked.playHint'));
});

it('still asks which platform when several sources exist', async () => {
  mocks.platforms.mockResolvedValue([{ provider: 'arkolink', roleId: 'r1', playable: true }, { provider: 'other', roleId: 'r2', playable: true }]);
  await mount();
  expect(root.querySelector('fieldset')).not.toBeNull();
  expect(playButton()).toBeUndefined();
});

// 餘額只在選平台的清單裡出現：開卡時不該為了一個看不到的數字依序問「我是誰」和錢包
it('does not look up balances when there is no platform list to show them in', async () => {
  mocks.platforms.mockResolvedValue([{ provider: 'arkolink', roleId: 'r1', playable: true }]);
  await mount(signedIn);
  expect(connections.connectedBalance).not.toHaveBeenCalled();
});

it('shows the signed-in Harbor balance from the session instead of asking again', async () => {
  mocks.platforms.mockResolvedValue([{ provider: 'arkolink', roleId: 'r1', playable: true }, { provider: 'other', roleId: 'r2', playable: true }]);
  await mount(signedIn);
  expect(root.textContent).toContain(i18n.global.t('linked.balance', { amount: 420 }));
  expect(connections.connectedBalance).not.toHaveBeenCalledWith('arkolink', expect.anything());
});

it('distinguishes a pending session wallet from failure and ignores an older response', async () => {
  mocks.platforms.mockResolvedValue([{ provider: 'arkolink', roleId: 'r1', playable: true }, { provider: 'other', roleId: 'r2', playable: true }]);
  let fail!: () => void;
  mocks.wallet.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('offline')); }));
  await mount(() => {
    signedIn();
    const session = useSession();
    session.ready = true;
    session.wallet = null;
    session.token = { accessToken: 'test', refreshToken: 'test', expiresAt: Date.now() + 60_000 };
    void session.refreshWallet();
  });
  const label = () => root.querySelector('.platform .subtle')!.textContent!.trim();
  expect(label()).toBe(i18n.global.t('linked.loading'));
  const session = useSession();
  mocks.wallet.mockResolvedValueOnce({ score: 0, tempScore: 0, plans: [] });
  await session.refreshWallet();
  fail();
  await settle();
  expect(label()).toBe(i18n.global.t('linked.balance', { amount: 0 }));
  mocks.wallet.mockRejectedValueOnce(new Error('offline'));
  await session.refreshWallet();
  await settle();
  expect(label()).toBe(i18n.global.t('linked.balanceUnknown'));
  expect(connections.connectedBalance).not.toHaveBeenCalled();
});

it('clears the previous linked balance and ignores late results after switching accounts', async () => {
  mocks.platforms.mockResolvedValue([{ provider: 'arkolink', roleId: 'r1', playable: true }, { provider: 'other', roleId: 'r2', playable: true }]);
  let resolveOld!: (n: number) => void;
  const setIdentity = (externalId: number) => {
    useSession().profile = { identities: [{ provider: 'other', externalId }] } as never;
  };
  connections.connectedBalance.mockResolvedValueOnce(123)
    .mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
    .mockResolvedValueOnce(null);
  await mount(() => setIdentity(1));
  const label = () => root.querySelectorAll('.platform .subtle')[1]!.textContent!.trim();
  expect(label()).toBe(i18n.global.t('linked.balance', { amount: 123 }));
  setIdentity(2);
  await settle();
  expect(label()).toBe(i18n.global.t('linked.loading'));
  setIdentity(3);
  await settle();
  resolveOld(456);
  await settle();
  expect(label()).toBe(i18n.global.t('linked.balanceUnknown'));
});

// 主按鈕的位置從頭到尾都有一顆同尺寸的按鈕：查詢中不可按、查不到就是「重試」
it('holds the main button while looking up, and turns it into retry when the lookup fails', async () => {
  let fail!: () => void;
  mocks.platforms.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('offline')); }))
    .mockResolvedValueOnce([{ provider: 'arkolink', roleId: 'r1', playable: true }]);
  await mount();
  const main = () => root.querySelector<HTMLButtonElement>('.btn--primary.btn--lg');
  expect(main()?.textContent?.trim()).toBe(i18n.global.t('linked.loading'));
  expect(main()?.disabled).toBe(true);
  fail(); await settle();
  expect(root.querySelectorAll('button')).toHaveLength(1);
  expect(main()?.textContent?.trim()).toBe(i18n.global.t('linked.retry'));
  expect(root.querySelector('[role=alert]')?.textContent?.trim()).toBe(i18n.global.t('linked.platformLoadFailed'));
  main()!.click(); await settle();
  expect(root.querySelector('[role=alert]')).toBeNull();
  expect(playButton()).toBeDefined();
});

it('keeps the play button as the way to try again when connecting the account fails', async () => {
  mocks.platforms.mockResolvedValue([{ provider: 'arkolink', roleId: 'r1', playable: true }]);
  connections.connectAccount.mockRejectedValueOnce(new Error('offline'));
  await mount(() => { signedIn(); useSession().profile = { identities: [] } as never; });
  root.querySelector<HTMLButtonElement>('.btn--primary')!.click(); await settle();
  expect(root.querySelector('[role=alert]')).not.toBeNull();
  expect([...root.querySelectorAll('button')].map(b => b.textContent?.trim())).toEqual([i18n.global.t('linked.connectPlay')]);
  // 再按一次就是重試：舊的錯誤先收掉，第二次失敗才會再被唸出來
  let fail!: () => void;
  connections.connectAccount.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('offline')); }));
  root.querySelector<HTMLButtonElement>('.btn--primary')!.click(); await settle();
  expect(root.querySelector('[role=alert]')).toBeNull();
  fail(); await settle();
  expect(root.querySelector('[role=alert]')).not.toBeNull();
});

function signedIn() {
  const session = useSession();
  session.me = { accountNumId: 7, nickName: '', avatar: '' };
  session.profile = { identities: [{ provider: 'arkolink', externalId: 7 }] } as never;
  session.wallet = { score: 420, tempScore: 0, plans: [] };
}
