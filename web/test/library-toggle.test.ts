import { createApp, nextTick, reactive, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { i18n } from '../src/lib/i18n';
const f = vi.hoisted(() => ({ request: vi.fn(), route: { fullPath: '/cards/a' }, push: vi.fn(), session: { me: { accountNumId: 1 }, accessToken: async () => 'qa' } }));
vi.mock('../src/lib/library', () => ({ libraryRequest: f.request }));
vi.mock('../src/lib/session', () => ({ useSession: () => f.session }));
vi.mock('../src/lib/use-locale', () => ({ useLocalePath: () => ({ lp: (s: string) => s }) }));
vi.mock('vue-router', () => ({ useRoute: () => f.route, useRouter: () => ({ push: f.push }) }));
import LibraryToggle from '../src/components/LibraryToggle.vue';
let app: App, el: HTMLDivElement;
const settle = async () => { await nextTick(); await new Promise(r => setTimeout(r, 0)); };
beforeEach(() => { vi.clearAllMocks(); el = document.createElement('div'); document.body.append(el); });
afterEach(() => { app?.unmount(); el.remove(); });
it('keeps the saved state on failed removal and lets the user retry', async () => {
 f.request.mockResolvedValueOnce({ active: true }).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ active: false });
 app = createApp(LibraryToggle, { kind: 'favorites', target: 'a' }).use(i18n); app.mount(el); await settle();
 const button = el.querySelector('button')!; expect(button.getAttribute('aria-pressed')).toBe('true');
 button.click(); await settle(); expect(button.getAttribute('aria-pressed')).toBe('true'); expect(el.querySelector('[role=alert]')).not.toBeNull();
 button.click(); await settle(); expect(button.getAttribute('aria-pressed')).toBe('false'); expect(f.request.mock.calls[2][2]).toBe('DELETE');
});
it('blocks repeated writes while saving', async () => {
 let finish!: (value: unknown) => void;
 f.request.mockResolvedValueOnce({ active: false }).mockImplementationOnce(() => new Promise(r => { finish = r; }));
 app = createApp(LibraryToggle, { kind: 'following', target: 'qaauthor' }).use(i18n); app.mount(el); await settle();
 const button = el.querySelector('button')!; button.click(); await settle(); expect(button.disabled).toBe(true); button.click(); expect(f.request).toHaveBeenCalledTimes(2);
 finish({ active: true }); await settle(); expect(button.disabled).toBe(false); expect(button.getAttribute('aria-pressed')).toBe('true');
});
it('uses the known followed state without a redundant status read',async()=>{
 f.request.mockResolvedValue({active:false});
 app=createApp(LibraryToggle,{kind:'following',target:'qaauthor',initialActive:true}).use(i18n);app.mount(el);await settle();
 expect(f.request).not.toHaveBeenCalled();const button=el.querySelector('button')!;expect(button.getAttribute('aria-pressed')).toBe('true');
 button.click();await settle();expect(f.request.mock.calls[0][2]).toBe('DELETE');expect(button.getAttribute('aria-pressed')).toBe('false');
});
it('keeps the signed-in following count in step so the follow feed picks the right empty state',async()=>{
 const session=f.session as typeof f.session&{profile?:{following:number}};session.profile={following:0};
 f.request.mockResolvedValueOnce({active:false}).mockResolvedValueOnce({active:true}).mockResolvedValueOnce({active:false});
 try{
  app=createApp(LibraryToggle,{kind:'following',target:'qaauthor'}).use(i18n);app.mount(el);await settle();
  const button=el.querySelector('button')!;
  button.click();await settle();expect(session.profile.following).toBe(1);
  button.click();await settle();expect(session.profile.following).toBe(0);
 }finally{delete session.profile;}
});
it('stays quiet when the saved state cannot be read, then saves on tap', async () => {
 f.request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ active: false }).mockResolvedValueOnce({ active: true });
 app = createApp(LibraryToggle, { kind: 'favorites', target: 'a' }).use(i18n); app.mount(el); await settle();
 const button = el.querySelector('button')!;
 expect(el.querySelector('[role=alert]')).toBeNull(); expect(button.disabled).toBe(false); expect(button.getAttribute('aria-busy')).toBeNull();
 expect(button.textContent?.trim()).toBe(i18n.global.t('library.save'));
 button.click(); await settle(); await settle();
 expect(f.request.mock.calls.map(c => c[2])).toEqual([undefined, undefined, 'PUT']); expect(button.getAttribute('aria-pressed')).toBe('true');
});
it('does not write again when the late read shows the card is already saved', async () => {
 f.request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ active: true });
 app = createApp(LibraryToggle, { kind: 'favorites', target: 'a' }).use(i18n); app.mount(el); await settle();
 const button = el.querySelector('button')!; button.click(); await settle(); await settle();
 expect(f.request).toHaveBeenCalledTimes(2); expect(button.getAttribute('aria-pressed')).toBe('true');
});
it('says the save did not go through when the read fails again on tap', async () => {
 f.request.mockRejectedValue(new Error('offline'));
 app = createApp(LibraryToggle, { kind: 'favorites', target: 'a' }).use(i18n); app.mount(el); await settle();
 const button = el.querySelector('button')!; button.click(); await settle(); await settle();
 expect(el.querySelector('[role=alert]')?.textContent).toBe(i18n.global.t('library.saveFailed')); expect(button.disabled).toBe(false);
});
it('does not leave the button locked when no credential comes back', async () => {
 const token = vi.spyOn(f.session, 'accessToken').mockResolvedValue(null as never);
 app = createApp(LibraryToggle, { kind: 'favorites', target: 'a' }).use(i18n); app.mount(el); await settle();
 const button = el.querySelector('button')!; expect(button.disabled).toBe(false);
 button.click(); await settle(); await settle();
 expect(el.querySelector('[role=alert]')).not.toBeNull(); expect(button.disabled).toBe(false); expect(f.request).not.toHaveBeenCalled();
 token.mockRestore();
});
it('still saves when the sign-in renews in the middle of the late read', async () => {
 const original = f.session, live = reactive({ ...original }); f.session = live as typeof f.session;
 try {
  let finish!: (value: unknown) => void;
  f.request.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => new Promise(r => { finish = r; }))
   .mockResolvedValueOnce({ active: false }).mockResolvedValueOnce({ active: true });
  app = createApp(LibraryToggle, { kind: 'favorites', target: 'a' }).use(i18n); app.mount(el); await settle();
  const button = el.querySelector('button')!; button.click(); await settle();
  live.me = { accountNumId: 1 }; await settle();
  finish({ active: false }); await settle(); await settle();
  expect(f.request.mock.calls.at(-1)![2]).toBe('PUT'); expect(button.getAttribute('aria-pressed')).toBe('true'); expect(button.disabled).toBe(false);
 } finally { f.session = original; }
});
it('does not save for another account that signs in during the late read', async () => {
 const original = f.session, live = reactive({ ...original }); f.session = live as typeof f.session;
 try {
  let finish!: (value: unknown) => void;
  f.request.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => new Promise(r => { finish = r; })).mockResolvedValue({ active: false });
  app = createApp(LibraryToggle, { kind: 'favorites', target: 'a' }).use(i18n); app.mount(el); await settle();
  const button = el.querySelector('button')!; button.click(); await settle();
  live.me = { accountNumId: 2 }; await settle(); finish({ active: false }); await settle(); await settle();
  expect(f.request.mock.calls.some(c => c[2] === 'PUT')).toBe(false); expect(button.disabled).toBe(false);
 } finally { f.session = original; }
});
