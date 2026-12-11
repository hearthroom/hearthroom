import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, getActivePinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick, type App } from 'vue';
import { resetManagedAuthForTest } from '../src/lib/managed-auth';
import { useSession } from '../src/lib/session';
vi.mock('../src/pages/MePage.vue', () => ({ default: { template: '<div>profile</div>' } }));
vi.mock('../src/pages/MyCardsPage.vue', () => ({ default: { template: '<div>cards</div>' } }));
vi.mock('../src/pages/LoginPage.vue', () => ({ default: { template: '<div>login</div>' } }));
import { router } from '../src/router';
import SessionConnectionGate from '../src/components/SessionConnectionGate.vue';
import { i18n } from '../src/lib/i18n';

let app: App | null = null;
let element: HTMLElement | null = null;
function mountGate() {
  element = document.createElement('div'); document.body.append(element);
  app = createApp({ render: () => h(SessionConnectionGate, null, { default: () => h('div', { 'data-private-page': '' }, 'private content') }) });
  app.use(getActivePinia()!).use(router).use(i18n).mount(element);
  return element;
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  setActivePinia(createPinia()); resetManagedAuthForTest(false);
  localStorage.setItem('hearthroom.provider', 'arkolink');
  localStorage.setItem('hearthroom.oauth.access.arkolink', JSON.stringify({ accessToken: 'synthetic-token', expiresAt: Date.now() + 3_600_000 }));
});
afterEach(() => { app?.unmount(); app = null; element?.remove(); element = null; vi.unstubAllGlobals(); });

it.each(['/me', '/mine'])('keeps the requested %s URL when proxy availability cannot confirm identity', async path => {
  localStorage.setItem('hearthroom.signedIn', '22');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'temporarily_unavailable' }, { status: 503 })));
  await router.push('/');
  await router.push(path);
  await useSession().restore();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(router.currentRoute.value.path).toBe(path);
});

it('still sends an explicitly rejected credential to login', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'unauthorized' }, { status: 401 })));
  await router.push('/');
  await router.push('/me');
  expect(router.currentRoute.value.path).toBe('/login');
});

it.each(['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko'])('shows a retryable connection error in %s and recovers on the original page', async locale => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'temporarily_unavailable' }, { status: 503 })));
  await router.push('/');
  const path = locale === 'zh-Hant' ? '/me' : `/${locale}/me`;
  await router.push(path);
  const root = mountGate();
  expect(root.querySelector('[role="alert"]')?.textContent).toContain(i18n.global.t('state.serverBusy'));
  expect(root.querySelector('button')?.textContent).toBe(i18n.global.t('linked.retry'));
  expect(root.querySelector('[data-private-page]')).toBeNull();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/open/v1/me') ? { accountNumId: 22, nickName: 'fixture' } : {})));
  root.querySelector('button')!.click();
  await vi.waitFor(() => expect(root.querySelector('[data-private-page]')).not.toBeNull());
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(router.currentRoute.value.path).toBe(path);
  expect(useSession().me?.accountNumId).toBe(22);
});

it('goes to login only when a retry explicitly rejects the saved credential', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'temporarily_unavailable' }, { status: 503 })));
  await router.push('/'); await router.push('/me');
  const root = mountGate();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'unauthorized' }, { status: 401 })));
  root.querySelector('button')!.click();
  await nextTick();
  expect(root.querySelector('button')?.disabled).toBe(true);
  await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/login'));
  expect(router.currentRoute.value.query.returnTo).toBe('/me');
});

it('asks a signed-in player to sign in again when the site lost their authorization, without hiding the page', async () => {
  resetManagedAuthForTest(true);
  // 正式站實況：本站 session 還在（200、me 有、token 為 null），換授權卻是 401 auth_reauthorization_required
  vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).endsWith('/v1/auth/session')
    ? Response.json({ provider: 'arkolink', me: { accountNumId: 22, nickName: 'fixture' }, profile: { handle: 'fixture' }, token: null })
    : String(url).endsWith('/v1/auth/token')
      ? Response.json({ error: 'auth_reauthorization_required' }, { status: 401 })
      : Response.json({})));
  const session = useSession();
  await session.restore();
  expect(session.me).not.toBeNull();
  await router.push('/');
  await router.push('/zh-Hans/style');
  expect(await session.accessToken()).toBeNull();
  expect(session.authExpired).toBe(true);
  i18n.global.locale.value = 'zh-Hans';
  const root = mountGate();
  await nextTick();
  expect(root.querySelector('[role="alert"]')?.textContent).toContain(i18n.global.t('auth.expired'));
  expect(root.querySelector('button')?.textContent).toBe(i18n.global.t('auth.retry'));
  expect(root.querySelector('[data-private-page]')).not.toBeNull();
  const login = vi.spyOn(session, 'login').mockResolvedValue(undefined as never);
  root.querySelector('button')!.click();
  expect(login).toHaveBeenCalledWith('/zh-Hans/style', { provider: 'arkolink' });
});

it('leaves the notice to pages that show their own sign-in-again panel', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/open/v1/me') ? { accountNumId: 22, nickName: 'fixture' } : {})));
  await router.push('/');
  await router.push('/checkin');
  const session = useSession();
  session.me = { accountNumId: 22, nickName: 'fixture' } as never;
  session.authExpired = true;
  const root = mountGate();
  await nextTick();
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(root.querySelector('[data-private-page]')).not.toBeNull();
});
