import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '../src/lib/i18n';
import { useSession } from '../src/lib/session';
import { setProvider } from '../src/lib/provider';
import PlayPage from '../src/pages/PlayPage.vue';

const mocks=vi.hoisted(()=>({card:vi.fn(),platforms:vi.fn(),copies:vi.fn(),stage:vi.fn(),library:vi.fn(),owned:vi.fn(),playApp:false,managed:true}));
vi.mock('../src/lib/managed-auth',async original=>({...await original<typeof import('../src/lib/managed-auth')>(),isManagedAuth:()=>mocks.managed}));
vi.mock('../src/lib/stage-host',()=>({ensureStage:mocks.stage,preloadStage:async()=>{},remergeStageMessages:vi.fn(),stageToasts:{list:[]},stageNotices:{list:[]}}));
vi.mock('../src/lib/play-authorization',()=>({ensurePlayAuthorization:async()=>true}));
vi.mock('../src/lib/connections',()=>({accountToken:async()=>'fixture-token',connectAccount:vi.fn()}));
vi.mock('../src/lib/library',async original=>({...await original<typeof import('../src/lib/library')>(),libraryRequest:mocks.library}));
vi.mock('../src/lib/owned-history',async original=>({...await original<typeof import('../src/lib/owned-history')>(),fetchOwnedHistory:mocks.owned}));
vi.mock('../src/lib/distribution',async original=>({...await original<typeof import('../src/lib/distribution')>(),copies:mocks.copies}));
vi.mock('../src/lib/site',async original=>({...await original<typeof import('../src/lib/site')>(),isPlayHost:()=>mocks.playApp,isPlayOnlyHost:()=>mocks.playApp}));
vi.mock('../src/lib/api',async original=>({...await original<typeof import('../src/lib/api')>(),fetchCard:mocks.card,fetchCardPlatforms:mocks.platforms}));
vi.mock('../src/lib/share-ref',()=>({currentReferralCode:async()=>null}));
vi.mock('../src/lib/card-manifest',()=>({applyCardHead:vi.fn()}));
vi.mock('../src/lib/play-share',()=>({resolveShareToken:async()=>null,setPlayShare:vi.fn(),setPlayShareRef:vi.fn(),shareContextOf:()=>null,shareTokenOf:()=>null}));

let app:ReturnType<typeof createApp>|undefined,root:HTMLElement;
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setTimeout(r,0));await nextTick();};
async function mount(path='/play/490001',signedIn=true,accountNumId=11){
 const pinia=createPinia();setActivePinia(pinia);const session=useSession();session.ready=true;
 if(signedIn){session.me={accountNumId,nickName:'Fixture author',avatar:''};session.profile={identities:[]} as never;session.token={accessToken:'fixture-token',expiresAt:Date.now()+3600000} as never;}
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/play/:roleId',component:PlayPage},{path:'/:roleId/',component:PlayPage},{path:'/login',component:{template:'<div />'}}]});
 await router.push(path);root=document.createElement('div');document.body.append(root);app=createApp(PlayPage).use(pinia).use(i18n).use(router);app.mount(root);await settle();return router;
}
const trial=()=>root.querySelector<HTMLAnchorElement>('a[href*="mode=source"]');
beforeEach(()=>{
 window.history.replaceState(null, '');
 setProvider('arkolink');mocks.playApp=false;mocks.managed=false;
 mocks.card.mockReset().mockResolvedValue({id:'490001',num:490001,roleId:'fixture-source',provider:'arkolink',author:{accountNumId:11},status:'unshared'});
 mocks.platforms.mockReset().mockRejectedValue({status:404,code:'card not found'});
 mocks.copies.mockReset().mockResolvedValue([{provider:'arkolink',roleId:'fixture-source',status:'source'}]);
 mocks.stage.mockReset().mockResolvedValue({template:'<div class="fixture-player">Player</div>'});
});
afterEach(()=>{app?.unmount();app=undefined;root?.remove();vi.restoreAllMocks();});
it.each([
 { variant: 'the same account and an eligible save', accountNumId: 11, deleted: false, expected: 'draft-save' },
 { variant: 'the same account after the save was removed', accountNumId: 11, deleted: true, expected: '' },
 { variant: 'another account', accountNumId: 12, deleted: false, expected: '' },
])('restores an explicit plain-page selection for $variant', async ({ accountNumId, deleted, expected }) => {
 mocks.owned.mockReset();
 if (deleted) mocks.owned.mockRejectedValue(Object.assign(new Error('missing save'), { status: 404 }));
 else mocks.owned.mockResolvedValue({ conversationId: 'draft-save', roleId: 'fixture-draft', canGenerate: true });
 mocks.platforms.mockResolvedValue([{provider:'arkolink',roleId:'fixture-public',playable:true}]);
 mocks.stage.mockResolvedValue({
  emits: ['archive-changed', 'archive-deleted'],
  props: ['resumeConversationId', 'roleId'],
  template: `<button class="fixture-change" :data-resume="resumeConversationId || ''" :data-role="roleId"
    @click="$emit('archive-changed', { previousId: 'public-save', conversationId: 'draft-save' })">Change</button>`,
 });
 const path = '/play/490001?provider=arkolink';
 const router = await mount(path);
 root.querySelector<HTMLButtonElement>('.fixture-change')!.click();
 await settle();
 expect(router.currentRoute.value.fullPath).toBe(path);
 expect(mocks.stage).toHaveBeenCalledTimes(1);
 app?.unmount();
 root.remove();
 await mount(path, true, accountNumId);
 expect(root.querySelector('.fixture-change')?.getAttribute('data-resume')).toBe(expected);
 expect(root.querySelector('.fixture-change')?.getAttribute('data-role')).toBe('fixture-public');
 expect(mocks.owned).toHaveBeenCalledTimes(accountNumId === 11 ? 1 : 0);
 if (accountNumId === 11) expect(mocks.owned).toHaveBeenCalledWith('arkolink', 'draft-save', 'fixture-token', true);
});

it('offers an explicit draft entrance only after backend ownership verification; strips share/install',async()=>{
 const router=await mount('/play/490001?share=context&install=1#scene');
 expect(mocks.copies).toHaveBeenCalledWith('fixture-source','arkolink');
 expect(trial()?.getAttribute('href')).toBe('/play/490001?mode=source&provider=arkolink');
 expect(trial()?.textContent).toContain(i18n.global.t('card.owner.playDraft'));
 expect(router.currentRoute.value.query.mode).toBeUndefined();expect(mocks.stage).not.toHaveBeenCalled();
 // Opening the offered URL still goes through the normal source resolver.
 await router.push(trial()!.getAttribute('href')!);await settle();
 expect(mocks.stage).toHaveBeenCalledTimes(1);expect(root.textContent).toContain('Player');
});

it('does not trust public author metadata when the ownership API denies access',async()=>{
 mocks.copies.mockRejectedValue({status:403});await mount();
 expect(mocks.copies).toHaveBeenCalled();expect(trial()).toBeNull();
 expect(root.textContent).toContain(i18n.global.t('play.loadFailed'));
 expect(root.querySelector('a[href*="/login"]')).toBeNull();
});

it('lets a guest sign in and return to the exact failed entrance without checking authorship',async()=>{
 mocks.managed=true;const path='/play/490001?provider=harbor#scene';await mount(path,false);
 expect(root.querySelector('a[href*="/login"]')?.getAttribute('href')).toBe(`/login?returnTo=${encodeURIComponent(path)}`);
 expect(trial()).toBeNull();expect(mocks.copies).not.toHaveBeenCalled();
});

it('does not offer the managed sign-in entrance on a self-hosted deployment',async()=>{
 mocks.managed=false;await mount('/play/490001',false);
 expect(root.querySelector('a[href*="/login"]')).toBeNull();
 expect(root.textContent).toContain(i18n.global.t('play.loadFailed'));
});

it('keeps the original failure when the draft itself cannot load',async()=>{
 mocks.card.mockRejectedValue({status:404});await mount('/play/490001?mode=source');
 expect(trial()).toBeNull();expect(mocks.copies).not.toHaveBeenCalled();
});

it('does not probe on successful public play',async()=>{
 mocks.platforms.mockResolvedValue([{provider:'arkolink',roleId:'fixture-public',playable:true}]);await mount();
 expect(mocks.stage).toHaveBeenCalledTimes(1);expect(mocks.copies).not.toHaveBeenCalled();
});

it.each([
 ['archive-changed', { previousId: 'from-link', conversationId: 'next-save' }, 'fixture-source', false],
 ['archive-deleted', { conversationId: 'from-link', successorId: 'next-save' }, 'fixture-public', true],
] as const)('reopens the committed save after %s without borrowing a different current save', async (event, payload, nextRole, exactPrivate) => {
 const pointer = {cardNumber:490001,provider:'arkolink',roleId:'fixture-public',pointerRoleId:'fixture-public',canResumeExact:exactPrivate};
 mocks.library.mockReset().mockResolvedValueOnce(pointer);
 mocks.library.mockImplementation(async (path: string) => {
   if (path !== 'conversations/next-save?provider=arkolink&resumeFromRole=fixture-public') throw Object.assign(new Error('missing pointer'), {status:404});
   return {...pointer, roleId:nextRole};
 });
 mocks.owned.mockImplementation(async (_provider, id) => ({conversationId:id,roleId:id === 'from-link' ? 'fixture-public' : nextRole,canGenerate:true}));
 if (exactPrivate) mocks.card.mockRejectedValue({status:404});
 mocks.platforms.mockResolvedValue([{provider:'arkolink',roleId:'fixture-public',playable:true}]);
 mocks.stage.mockResolvedValue({
  emits:[event],
  data:()=>({event, payload}),
  template:`<button class="fixture-change" @click="$emit(event, payload)">Change</button>`,
 });
 const router=await mount('/play/490001?provider=arkolink&resume=from-link#scene');
 root.querySelector<HTMLButtonElement>('.fixture-change')!.click();
 await settle();
 expect(router.currentRoute.value.query.resume).toBe('next-save');
 expect(router.currentRoute.value.query.resumeFromRole).toBe('fixture-public');
 expect(router.currentRoute.value.query.provider).toBe('arkolink');
 expect(router.currentRoute.value.hash).toBe('#scene');
 expect(mocks.stage).toHaveBeenCalledTimes(1);
 // Reload the replacement URL. The new save has no recent pointer of its own.
 const reload = router.currentRoute.value.fullPath;
 app?.unmount();
 root.remove();
 await mount(reload);
 expect(root.querySelector('.fixture-change')).not.toBeNull();
 expect(mocks.library).toHaveBeenCalledTimes(2);
 expect(mocks.owned).toHaveBeenLastCalledWith('arkolink','next-save','fixture-token',true);
});

it('retires a deleted URL while its replacement is pending, then adopts the committed replacement without remounting', async () => {
 mocks.library.mockReset().mockResolvedValue({cardNumber:490001,provider:'arkolink',roleId:'fixture-public'});
 mocks.owned.mockImplementation(async (_provider, id) => ({conversationId:id,roleId:'fixture-public',canGenerate:true}));
 mocks.platforms.mockResolvedValue([{provider:'arkolink',roleId:'fixture-public',playable:true}]);
 mocks.stage.mockResolvedValue({
  emits:['archive-deleted'],
  template:`<div><button class="fixture-delete" @click="$emit('archive-deleted', { conversationId: 'from-link', successorId: null })">Delete</button>
      <button class="fixture-successor" @click="$emit('archive-deleted', { conversationId: 'from-link', successorId: 'later-save' })">Commit successor</button></div>`,
 });
 const router=await mount('/play/490001?provider=arkolink&resume=from-link#scene');
 root.querySelector<HTMLButtonElement>('.fixture-delete')!.click();
 await settle();
 expect(router.currentRoute.value.query.resume).toBeUndefined();
 root.querySelector<HTMLButtonElement>('.fixture-successor')!.click();
 await settle();
 expect(router.currentRoute.value.query.resume).toBe('later-save');
 expect(router.currentRoute.value.query.resumeFromRole).toBe('fixture-public');
 expect(mocks.stage).toHaveBeenCalledTimes(1);
});

it('keeps the original loading cover until authorship settles and ignores a late result after changing cards',async()=>{
 let finish!:(value:unknown)=>void;mocks.copies.mockImplementationOnce(()=>new Promise(r=>{finish=r}));
 const router=await mount();expect(root.textContent).not.toContain(i18n.global.t('play.loadFailed'));
 expect(root.querySelector('.play-cover')).not.toBeNull();
 mocks.platforms.mockResolvedValue([{provider:'arkolink',roleId:'other-public',playable:true}]);await router.push('/play/490002');await settle();
 finish([{provider:'arkolink',roleId:'fixture-source',status:'source'}]);await settle();
 expect(trial()).toBeNull();expect(root.textContent).toContain('Player');
});

it('uses the card-app route when offering a draft from the play host',async()=>{
 mocks.playApp=true;await mount('/490001/?lang=zh-Hant');
 expect(trial()?.getAttribute('href')).toBe('/490001/?mode=source&lang=zh-Hant&provider=arkolink');
});
