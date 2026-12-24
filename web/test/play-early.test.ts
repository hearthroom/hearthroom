/**
 * 開對話頁時讀卡跟登入確認同時出門（lib/play-early）。守的是「不能先露出」：
 *   - 登入還沒確認完：卡名、封面、頁框都不出現，即使卡已經讀到。
 *   - 登入過期、卡片下架、私人卡沒權限、成人內容、地區不提供：提早讀的那份不算數，畫面由原本的讀法決定。
 *   - 續玩、審核、作者試玩、別家供應商不提早讀。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '../src/lib/i18n';
import { useSession } from '../src/lib/session';
import { setProvider } from '../src/lib/provider';
import { rememberSignedIn } from '../src/lib/signin-hint';
import { earlyPlayNumber, startEarlyPlayCard, takeEarlyPlayCard } from '../src/lib/play-early';
import PlayPage from '../src/pages/PlayPage.vue';

const mocks = vi.hoisted(() => ({ stage: vi.fn(), sandboxCard: vi.fn(), card: vi.fn(), platforms: vi.fn(), opening: vi.fn(), authorize: vi.fn() }));
vi.mock('../src/lib/stage-host', () => ({ ensureStage: mocks.stage, preloadStage: async () => {}, remergeStageMessages: vi.fn(), stageToasts: { list: [] }, stageNotices: { list: [] }, dismissStageNotice: vi.fn() }));
vi.mock('../src/lib/sandbox-card', async original => ({ ...await original<typeof import('../src/lib/sandbox-card')>(), setSandboxCard: mocks.sandboxCard }));
vi.mock('../src/lib/play-authorization', () => ({ ensurePlayAuthorization: mocks.authorize }));
vi.mock('../src/lib/play-opening', () => ({ prefetchOpening: mocks.opening }));
vi.mock('../src/lib/api', async original => ({ ...await original<typeof import('../src/lib/api')>(), fetchCard: mocks.card, fetchCardPlatforms: mocks.platforms }));

const CARD = { id: '100021', num: 100021, status: 'approved', roleId: 'live-role', provider: 'arkolink', name: '提早讀到的卡名', avatarUrl: 'https://img.test/early.png' };
const PLATFORMS = [{ provider: 'arkolink', roleId: 'live-role', playable: true }];
const at = (pathname: string, search = '', hostname = 'sukisuki.ai') => ({ pathname, search, hostname });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const early = (card: () => Response, platforms: () => Response = () => reply({ platforms: PLATFORMS })) => {
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => url.includes('/platforms') ? platforms() : card());
  vi.stubGlobal('fetch', fetcher);
  startEarlyPlayCard('zh-Hant', at('/play/100021'));
  return fetcher;
};

let app: ReturnType<typeof createApp> | undefined; let root: HTMLElement | undefined;
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); await nextTick(); };
/** 掛上對話頁，登入確認停在半路；回傳的函式讓它回來。 */
async function mount(search = '') {
  const pinia = createPinia(); setActivePinia(pinia);
  const session = useSession();
  let done!: () => void;
  const restoring = new Promise<void>(resolve => { done = resolve; });
  vi.spyOn(session, 'restore').mockReturnValue(restoring);
  vi.spyOn(session, 'ensureProfile').mockResolvedValue();
  vi.spyOn(session, 'accessToken').mockImplementation(async () => session.me ? 'tok' : null);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/play/:roleId', component: PlayPage }, { path: '/:rest(.*)*', component: { template: '<div />' } }] });
  await router.push('/play/100021' + search);
  root = document.createElement('div'); document.body.append(root);
  app = createApp(PlayPage).use(pinia).use(i18n).use(router); app.mount(root);
  await settle();
  return async (signedIn: boolean) => {
    session.ready = true;
    session.me = signedIn ? { accountNumId: 7, nickName: '測試', avatar: '' } as never : null;
    done(); await settle();
  };
}
const nothingShown = () => {
  expect(root!.innerHTML).not.toContain(CARD.name);
  expect(root!.innerHTML).not.toContain('early.png');
  expect(mocks.sandboxCard.mock.calls.filter(([value]) => value)).toEqual([]);
  expect(mocks.stage).not.toHaveBeenCalled();
};

beforeEach(() => {
  setProvider('arkolink'); localStorage.clear(); sessionStorage.clear();
  mocks.stage.mockReset().mockResolvedValue({ template: '<div>Fixture player</div>' });
  mocks.opening.mockReset(); mocks.authorize.mockReset().mockResolvedValue(true);
  mocks.sandboxCard.mockReset(); mocks.card.mockReset().mockResolvedValue(CARD); mocks.platforms.mockReset().mockResolvedValue(PLATFORMS);
});
afterEach(() => { app?.unmount(); root?.remove(); app = undefined; document.body.innerHTML = ''; takeEarlyPlayCard({ id: '', provider: 'arkolink', lang: '', signedIn: false }); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('哪些網址提早讀', () => {
  it.each([
    ['/play/100021', '', 'sukisuki.ai', '100021'], ['/en/play/100021/', '?share=x', 'sukisuki.ai', '100021'], ['/100021/', '', 'play.sukisuki.ai', '100021'],
    ['/play/100021', '?resume=c1', 'sukisuki.ai', null], ['/play/100021', '?review=r1', 'sukisuki.ai', null], ['/play/100021', '?mode=source', 'sukisuki.ai', null],
    ['/play/100021', '?provider=arkolink', 'sukisuki.ai', null], ['/play/0f0e-role', '', 'sukisuki.ai', null], ['/cards/100021', '', 'sukisuki.ai', null], ['/100021/', '', 'sukisuki.ai', null],
  ])('%s%s @%s → %s', (path, search, host, want) => { expect(earlyPlayNumber(at(path, search, host))).toBe(want); });

  it('只靠登入 cookie 讀、不算瀏覽；領一次就沒了，語言不同不給', async () => {
    const fetcher = early(() => reply(CARD));
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/v1/cards/100021?lang=zh&view=0', '/v1/cards/100021/platforms']);
    for (const [, init] of fetcher.mock.calls) expect(Object.keys(init!.headers!)).not.toContain('Authorization');
    const want = { id: '100021', provider: 'arkolink' as const, lang: 'zh', signedIn: false };
    expect(await takeEarlyPlayCard(want)?.card).toEqual(CARD);
    expect(takeEarlyPlayCard(want)).toBeUndefined();
    early(() => reply(CARD));
    expect(takeEarlyPlayCard({ ...want, lang: 'en' })).toBeUndefined();
  });
});

it('卡先讀到、登入還沒確認：什麼都不露出；確認完直接用那一份，不再讀一次', async () => {
  rememberSignedIn(7);
  early(() => reply(CARD));
  const signIn = await mount();
  nothingShown();
  await signIn(true);
  expect(mocks.stage).toHaveBeenCalledTimes(1);
  expect(mocks.stage.mock.calls[0]![0].currentRoleId()).toBe('live-role');
  expect(mocks.card).not.toHaveBeenCalled();
  expect(mocks.platforms).not.toHaveBeenCalled();
});

it('從沒登入過的遊客：確認完是遊客就用提早讀的那份，以遊客模式開', async () => {
  early(() => reply(CARD));
  await (await mount())(false);
  expect(mocks.stage.mock.calls[0]![0].guest).toBe(true);
  expect(mocks.card).not.toHaveBeenCalled();
});

it('登入過期：記得登入過、結果沒有登入，提早讀的那份丟掉重讀，被擋就不露出', async () => {
  rememberSignedIn(7);
  const { ApiError } = await vi.importActual<typeof import('../src/lib/api')>('../src/lib/api');
  mocks.card.mockRejectedValue(new ApiError(403, 'forbidden', 'adult_content'));
  early(() => reply(CARD));
  await (await mount())(false);
  expect(mocks.card).toHaveBeenCalledTimes(1);
  nothingShown();
  expect(root!.textContent).toContain(i18n.global.t('card.gate.title'));
});

it.each([
  ['卡片下架', 404, 'card not found'],
  ['私人卡沒有權限', 404, 'card not found'],
  ['成人內容沒開', 403, 'adult_content'],
])('%s：可玩平台先回來也不露出，畫面照原本的讀法', async (_who, status, code) => {
  rememberSignedIn(7);
  const { ApiError } = await vi.importActual<typeof import('../src/lib/api')>('../src/lib/api');
  mocks.card.mockRejectedValue(new ApiError(status, 'x', code));
  early(() => reply({ error: code }, status));
  await (await mount())(true);
  expect(mocks.card).toHaveBeenCalled();
  nothingShown();
});

it('地區不提供：畫「暫不提供」，不掛舞台', async () => {
  rememberSignedIn(7);
  const { ApiError } = await vi.importActual<typeof import('../src/lib/api')>('../src/lib/api');
  mocks.card.mockRejectedValue(new ApiError(403, 'x', 'region_unavailable'));
  early(() => reply({ error: 'region_unavailable' }, 403));
  await (await mount())(true);
  nothingShown();
  expect(root!.querySelector('.play-cover')).toBeNull();
});

it('私人卡的作者：cookie 讀不到，照舊帶身分讀到就開', async () => {
  rememberSignedIn(7);
  early(() => reply({ error: 'card not found' }, 404), () => reply({ error: 'card not found' }, 404));
  await (await mount())(true);
  expect(mocks.card).toHaveBeenCalledTimes(1);
  expect(mocks.platforms).toHaveBeenCalledTimes(1);
  expect(mocks.stage).toHaveBeenCalledTimes(1);
});

it('提早讀遇到 503 或斷線：照原本的讀法開', async () => {
  early(() => reply({ error: 'temporarily_unavailable' }, 503), () => { throw new TypeError('network'); });
  await (await mount())(false);
  expect(mocks.card).toHaveBeenCalledTimes(1);
  expect(mocks.stage).toHaveBeenCalledTimes(1);
});

describe('授權檢查還沒回來就先讀畫布要的兩份', () => {
  it('知道 roleId 就先讀，帶的是這個人的憑證；授權沒過之前什麼都不露出', async () => {
    rememberSignedIn(7);
    let grant!: (ok: boolean) => void;
    mocks.authorize.mockReturnValue(new Promise<boolean>(resolve => { grant = resolve; }));
    early(() => reply(CARD));
    const signIn = await mount();
    expect(mocks.opening).not.toHaveBeenCalled();
    await signIn(true);
    expect(mocks.opening).toHaveBeenCalledExactlyOnceWith('live-role', 'tok');
    nothingShown();
    grant(false); await settle();
    nothingShown();
  });

  it('卡讀不到就不先讀', async () => {
    rememberSignedIn(7);
    const { ApiError } = await vi.importActual<typeof import('../src/lib/api')>('../src/lib/api');
    mocks.card.mockRejectedValue(new ApiError(404, 'x', 'card not found'));
    early(() => reply({ error: 'card not found' }, 404));
    await (await mount())(true);
    expect(mocks.opening).not.toHaveBeenCalled();
  });

  it('擴充試玩的資產不一樣，不先讀', async () => {
    rememberSignedIn(7);
    await (await mount('?wsTrial=ws-1'))(true);
    expect(mocks.stage).toHaveBeenCalledTimes(1);
    expect(mocks.opening).not.toHaveBeenCalled();
  });
});
