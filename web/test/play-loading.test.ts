/**
 * 對話頁的載入畫面：從進頁第一幀蓋到舞台真的畫出東西為止，不再是一片黑。
 *   - 卡片頁交過來的卡名與封面（lib/play-intro）第一幀就畫；沒有就等卡片解析好再補上。
 *   - 舞台掛上去了還不收：舞台喊「畫好了」（stage-ready）才收。
 *   - 舞台一直沒喊（卡住、舊版舞台）：時限到了照樣收，不把人永遠擋在外面。
 *   - 載入失敗：收掉，露出錯誤與返回鈕。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '../src/lib/i18n';
import { useSession } from '../src/lib/session';
import { setProvider } from '../src/lib/provider';
import { savePlayIntro } from '../src/lib/play-intro';
import { markStageContentReady } from '../src/lib/stage-ready';
import PlayPage from '../src/pages/PlayPage.vue';
const mocks = vi.hoisted(() => ({ stage: vi.fn(), card: vi.fn() }));
vi.mock('../src/lib/stage-host', () => ({ ensureStage: mocks.stage, preloadStage: async () => {}, remergeStageMessages: vi.fn(), stageToasts: { list: [] }, stageNotices: { list: [] } }));
vi.mock('../src/lib/connections', () => ({ accountToken: vi.fn(), connectAccount: vi.fn() }));
vi.mock('../src/lib/play-authorization', () => ({ ensurePlayAuthorization: vi.fn() }));
vi.mock('../src/lib/api', async original => ({ ...await original<typeof import('../src/lib/api')>(),
  fetchCard: mocks.card, fetchCardPlatforms: async () => [{ provider: 'arkolink', roleId: 'harbor-role', playable: true }] }));

let app: ReturnType<typeof createApp> | undefined; let root: HTMLElement | undefined;
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await nextTick(); };
const cover = () => root!.querySelector<HTMLElement>('.play-cover');
const covered = () => !!cover();
async function mount(path: string) {
  const pinia = createPinia(); setActivePinia(pinia);
  const session = useSession();
  session.ready = true; session.me = null;
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/play/:roleId', component: PlayPage }] });
  await router.push(path);
  root = document.createElement('div'); document.body.append(root);
  app = createApp(PlayPage).use(pinia).use(i18n).use(router); app.mount(root);
}
beforeEach(() => {
  setProvider('arkolink'); sessionStorage.clear(); vi.useRealTimers();
  mocks.stage.mockReset().mockResolvedValue({ template: '<div>Fixture player</div>' });
  mocks.card.mockReset().mockResolvedValue({ id: '100194', num: 100194, status: 'approved', name: '露娜', avatarUrl: 'https://img.test/art.webp', landscapeUrl: 'https://img.test/wide.webp' });
});
afterEach(() => { app?.unmount(); root?.remove(); document.body.innerHTML = ''; app = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it('第一幀就畫卡片頁交過來的卡名與封面', async () => {
  savePlayIntro(['100194'], { name: '約會大作戰', art: 'https://img.test/a.webp', backdrop: 'https://img.test/b.webp' });
  await mount('/play/100194');
  await nextTick();
  expect(covered()).toBe(true);
  expect(cover()!.textContent).toContain('約會大作戰');
  expect(cover()!.querySelector('img')?.getAttribute('src')).toBe('https://img.test/a.webp');
  expect(cover()!.getAttribute('role')).toBe('status');
});

it('沒有交接（直接開網址）：卡片解析好之後補上卡名與封面', async () => {
  await mount('/play/100194');
  await settle();
  expect(cover()!.textContent).toContain('露娜');
  expect(cover()!.querySelector('img')?.getAttribute('src')).toBe('https://img.test/art.webp');
});

it('舞台掛上了還蓋著，舞台喊畫好了才收', async () => {
  await mount('/play/100194');
  await settle();
  expect(root!.textContent).toContain('Fixture player');
  expect(covered()).toBe(true);
  markStageContentReady();
  await settle();
  expect(covered()).toBe(false);
});

it('開場網頁下載中的百分比在遮罩上顯示，下載結束後回到一般載入提示', async () => {
  type Progress = { label: string; percent: number | null };
  let reportProgress!: (progress: Progress | null) => void;
  mocks.stage.mockResolvedValue(defineComponent({
    emits: ['opening-progress'],
    setup(_props, { emit }) {
      reportProgress = progress => emit('opening-progress', progress);
      return () => h('div', 'Fixture player');
    },
  }));
  await mount('/play/100194');
  await settle();
  const progressBar = () => cover()!.querySelector<HTMLElement>('[role="progressbar"]');

  reportProgress({ label: '開場網頁載入中', percent: null });
  await settle();
  expect(cover()!.textContent).toContain('開場網頁載入中');
  expect(progressBar()).not.toBeNull();
  expect(progressBar()!.getAttribute('aria-valuenow')).toBeNull();

  for (const percent of [0, 42]) {
    reportProgress({ label: `開場網頁載入中 ${percent}%`, percent });
    await settle();
    expect(cover()!.textContent).toContain(`${percent}%`);
    expect(progressBar()!.getAttribute('aria-valuenow')).toBe(String(percent));
    expect(progressBar()!.firstElementChild!.getAttribute('style')).toContain(`${percent}%`);
  }

  reportProgress(null);
  await settle();
  expect(progressBar()).toBeNull();
  expect(cover()!.textContent).toContain(i18n.global.t('play.entering'));

  markStageContentReady();
  await settle();
  expect(covered()).toBe(false);
});

it('舞台一直沒喊：時限到了照樣收', async () => {
  vi.useFakeTimers();
  await mount('/play/100194');
  await settle();
  expect(covered()).toBe(true);
  await vi.advanceTimersByTimeAsync(25_000);
  await settle();
  expect(covered()).toBe(false);
});

// 時限只從舞台掛上才開始算：舞台還沒掛上就是還在載，收掉只會留下一片空白
it('舞台還沒掛上：過了時限也繼續蓋著', async () => {
  vi.useFakeTimers();
  mocks.stage.mockReturnValue(new Promise(() => {}));
  await mount('/play/100194');
  await settle();
  await vi.advanceTimersByTimeAsync(60_000);
  await settle();
  expect(covered()).toBe(true);
});

it('載入失敗：收掉，露出錯誤', async () => {
  mocks.card.mockRejectedValue(new Error('down'));
  await mount('/play/100194');
  await settle();
  expect(covered()).toBe(false);
  expect(root!.textContent).toContain(i18n.global.t('play.loadFailed'));
});

it('hidden documents without animation frames remove the failed-load cover before offering recovery', async () => {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  let reject!: (error: Error) => void;
  mocks.card.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
  await mount('/play/100194');await settle();expect(cover()).not.toBeNull();
  reject(new Error('card unavailable'));await settle();
  expect(root!.textContent).toContain(i18n.global.t('play.loadFailed'));
  expect(cover()).toBeNull();
});

it('content-ready also removes the cover without waiting for an animation frame', async () => {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  await mount('/play/100194');await settle();expect(cover()).not.toBeNull();
  markStageContentReady();await settle();
  expect(root!.textContent).toContain('Fixture player');expect(cover()).toBeNull();
});
