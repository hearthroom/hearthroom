import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { i18n } from '../src/lib/i18n';
import PlayPage from '../src/pages/PlayPage.vue';
import { playShareHost } from '../src/lib/play-share';
const mocks = vi.hoisted(() => ({card:vi.fn(),platforms:vi.fn(),stage:vi.fn(),copies:vi.fn(),policy:vi.fn().mockResolvedValue({allowNew:false}),review:vi.fn(),resume:vi.fn(),owned:vi.fn(),track:vi.fn(),playApp:false}));
vi.mock('../src/lib/owned-history',()=>({fetchOwnedHistory:mocks.owned}));
vi.mock('../src/lib/library', () => ({libraryRequest:mocks.resume}));
vi.mock('../src/lib/api', () => ({fetchReviewDetail:mocks.review,fetchCard:mocks.card,fetchCardPlatforms:mocks.platforms,fetchMeAt:async()=>({accountNumId:22})}));
vi.mock('../src/lib/distribution', () => ({copies:mocks.copies}));
vi.mock('../src/lib/session', () => ({useSession:()=>({ensureProfile:async()=>{},accessToken:async()=>'community',me:{accountNumId:11},profile:{identities:[{provider:'arkolink',externalId:22}]}})}));
vi.mock('../src/lib/connections', () => ({accountToken:async()=>'host',connectAccount:vi.fn()}));
vi.mock('../src/lib/play-authorization', () => ({ensurePlayAuthorization:async()=>true}));
vi.mock('../src/lib/stage-host', () => ({ensureStage:mocks.stage,preloadStage:async()=>{},remergeStageMessages:async()=>{},stageToasts:{list:[]},stageNotices:{list:[]}}));
vi.mock('../src/lib/card-manifest', () => ({applyCardHead:vi.fn()}));
vi.mock('../src/lib/workshop', () => ({ fetchCardWorkshop: async () => ({ allowNew: false }), fetchPolicy: mocks.policy, CONSTANT_CHAR_LIMIT: 1500 }));
vi.mock('../src/lib/site', () => ({SITE:{name:'Hearthroom'},isPlayHost:()=>mocks.playApp,isPlayOnlyHost:()=>mocks.playApp,isDeviceHost:()=>false,communityHost:()=> 'hearthroom.club',mainSiteLinks:({lp}: {lp:(path:string)=>string})=>({origin:'https://hearthroom.club',lp})}));
vi.mock('../src/lib/track', () => ({track:mocks.track}));
vi.mock('../src/lib/share-ref', async (original) => ({...(await original<typeof import('../src/lib/share-ref')>()),currentReferralCode:async()=>'ABCD'}));
let app:ReturnType<typeof createApp>, root:HTMLElement;
const settle=async()=>{for(let i=0;i<50;i++)await Promise.resolve();await nextTick();};
beforeEach(()=>{vi.clearAllMocks();mocks.playApp=false;mocks.owned.mockImplementation(async(_provider,id)=>({conversationId:id,roleId:'previous-revision',title:'Recorded chat',canGenerate:true}));mocks.card.mockResolvedValue({id:'100021',num:100021,provider:'retired',sourceRoleId:'source'});mocks.platforms.mockResolvedValue([{provider:'retired',roleId:'luna-copy',playable:true},{provider:'arkolink',roleId:'harbor-copy',playable:true}]);mocks.copies.mockResolvedValue([{provider:'arkolink',roleId:'draft-copy',status:'synced'}]);mocks.stage.mockResolvedValue(defineComponent({props:['roleId'],setup:p=>()=>h('div',{'data-role':p.roleId})}));});
afterEach(()=>{app?.unmount();root?.remove();});
async function mount(path:string){const router=createRouter({history:createMemoryHistory(),routes:[{path:'/play/:roleId',component:PlayPage},{path:'/en/play/:roleId',component:PlayPage},{path:'/:roleId/',component:PlayPage}]});await router.push(path);root=document.createElement('div');document.body.append(root);app=createApp({template:'<RouterView />'}).use(i18n).use(router);app.mount(root);await settle();return router;}
it('resolves a numeric URL to the selected provider copy, never passing the number to Stage',async()=>{await mount('/play/100021?provider=arkolink');expect(root.querySelector('[data-role]')?.getAttribute('data-role')).toBe('harbor-copy');expect(mocks.stage.mock.calls[0][0].currentRoleId()).toBe('harbor-copy');});
it('canonicalizes an old link and keeps its language, provider, query and fragment',async()=>{const router=await mount('/en/play/harbor-copy?provider=arkolink&conversationId=archive#last');await vi.waitFor(()=>expect(router.currentRoute.value.fullPath).toBe('/en/play/100021?provider=arkolink&conversationId=archive#last'));expect(root.querySelector('[data-role]')?.getAttribute('data-role')).toBe('harbor-copy');});
it('canonicalizes card app links within the numeric app scope',async()=>{mocks.playApp=true;const router=await mount('/harbor-copy/?provider=arkolink&lang=en');await vi.waitFor(()=>expect(router.currentRoute.value.path).toBe('/100021/'));expect(router.currentRoute.value.query).toEqual({provider:'arkolink',lang:'en'});});
it('does not launch a different provider when the selected copy is unavailable',async()=>{mocks.platforms.mockResolvedValue([{provider:'retired',roleId:'luna-copy',playable:true}]);await mount('/play/100021?provider=arkolink');expect(mocks.stage).not.toHaveBeenCalled();expect(root.querySelector('[role=alert]')).not.toBeNull();});
it('author playtests resolve owned source copies instead of the approved snapshot',async()=>{await mount('/play/100021?provider=arkolink&mode=source');expect(mocks.copies).toHaveBeenCalledWith('source','retired');expect(root.querySelector('[data-role]')?.getAttribute('data-role')).toBe('draft-copy');});
it('rejects source playtests when the ownership API denies access',async()=>{mocks.copies.mockRejectedValue(new Error('not_owner'));await mount('/play/100021?provider=arkolink&mode=source');expect(mocks.stage).not.toHaveBeenCalled();});

it.each(["approved", "private", "pending"])("opens the workshop window for an owner playtest with %s visibility", async (status) => {
  mocks.card.mockResolvedValue({ id: "100021", num: 100021, provider: "arkolink", sourceRoleId: "source", status });
  mocks.policy.mockResolvedValue({ allowNew: true });
  await mount("/play/100021?provider=arkolink&mode=source");
  expect(mocks.copies).toHaveBeenCalledWith("source", "arkolink");
  expect(mocks.policy).toHaveBeenCalledWith("draft-copy", expect.any(String));
  const workshopAllowed = mocks.stage.mock.calls.at(-1)?.[0].workshopAllowed;
  expect(workshopAllowed?.("draft-copy")).toBe(true);
  expect(workshopAllowed?.("other-role")).toBe(false);
  expect(mocks.platforms).not.toHaveBeenCalled();
});
it('discards a delayed card resolution after navigating to another card',async()=>{let finish!:(v:unknown)=>void;mocks.card.mockImplementationOnce(()=>new Promise(r=>{finish=r}));const router=await mount('/play/100020?provider=arkolink');await router.push('/play/100021?provider=arkolink');await settle();finish({id:'100020',num:100020,provider:'retired',sourceRoleId:'old'});await settle();expect(router.currentRoute.value.path).toBe('/play/100021');expect(root.querySelector('[data-role]')?.getAttribute('data-role')).toBe('harbor-copy');});

it('plays the claimed review snapshot by numeric card URL without substituting a published version',async()=>{mocks.review.mockResolvedValue({card:{id:'100021',roleId:'review-snapshot'}});await mount('/play/100021?review=submission');expect(mocks.review).toHaveBeenCalledWith('submission','community');expect(mocks.card).not.toHaveBeenCalled();expect(root.querySelector('[data-role]')?.getAttribute('data-role')).toBe('review-snapshot');});

it('resumes an existing conversation on the card\'s current version, like a game update',async()=>{mocks.resume.mockResolvedValue({cardNumber:100021,provider:'arkolink',roleId:'previous-revision'});await mount('/play/100021?provider=arkolink&resume=existing-chat');expect(root.querySelector('[data-role]')?.getAttribute('data-role')).toBe('harbor-copy');});
it('resumes on the recorded revision when the current version is not playable on that provider',async()=>{mocks.resume.mockResolvedValue({cardNumber:100021,provider:'arkolink',roleId:'previous-revision'});mocks.platforms.mockResolvedValue([{provider:'retired',roleId:'luna-copy',playable:true}]);await mount('/play/100021?provider=arkolink&resume=existing-chat');expect(root.querySelector('[data-role]')?.getAttribute('data-role')).toBe('previous-revision');});
it('does not resume a conversation belonging to another card or provider',async()=>{mocks.resume.mockResolvedValue({cardNumber:100020,provider:'arkolink',roleId:'wrong-card'});await mount('/play/100021?provider=arkolink&resume=existing-chat');expect(mocks.stage).not.toHaveBeenCalled();});
it('reloads before changing the host of an installed player',async()=>{const assign=vi.spyOn(window.location,'assign').mockImplementation(()=>{});const router=await mount('/play/100021?provider=arkolink');await router.push('/play/100021?provider=retired');await settle();expect(assign).not.toHaveBeenCalled();expect(root.querySelector('[role=alert]')).not.toBeNull();expect(mocks.stage).toHaveBeenCalledTimes(1);assign.mockRestore();});

const shareHost=()=>playShareHost({links:()=>({origin:'https://hearthroom.club',lp:(p)=>p})});
it('hands the friend\'s share context, the card link with the player\'s referral code and the audience to the stage',async()=>{mocks.card.mockResolvedValue({id:'100021',num:100021,provider:'retired',sourceRoleId:'source',audience:'link',shareContext:true});const router=await mount('/play/harbor-copy?provider=arkolink&share=p1-4.b');await vi.waitFor(()=>expect(router.currentRoute.value.fullPath).toBe('/play/100021?provider=arkolink&share=p1-4.b'));await settle();expect(shareHost().read('harbor-copy')).toEqual({enabled:true,context:'p1-4.b',url:'https://hearthroom.club/cards/100021?ref=ABCD',audience:'link'});expect(mocks.track).toHaveBeenCalledWith('share_context',{subject:'harbor-copy',detail:'delivered'});});
it('never carries a share context into a review or a resumed history, and drops it while the platform switch is off',async()=>{mocks.card.mockResolvedValue({id:'100021',num:100021,provider:'retired',sourceRoleId:'source',audience:'public'});await mount('/play/100021?provider=arkolink&share=p1-4.b');expect(shareHost().read('harbor-copy')).toMatchObject({enabled:false,context:null,audience:'public'});expect(mocks.track).toHaveBeenCalledWith('share_context',{subject:'harbor-copy',detail:'disabled'});app.unmount();root.remove();
 mocks.card.mockResolvedValue({id:'100021',num:100021,provider:'retired',sourceRoleId:'source',audience:'link',shareContext:true});mocks.resume.mockResolvedValue({cardNumber:100021,provider:'arkolink',roleId:'previous-revision'});await mount('/play/100021?provider=arkolink&resume=existing-chat&share=p1-4.b');expect(shareHost().read('harbor-copy')).toMatchObject({enabled:true,context:null});});

it('resolves a platform share token to its context before the stage mounts',async()=>{mocks.card.mockResolvedValue({id:'100021',num:100021,provider:'retired',sourceRoleId:'source',audience:'public',shareContext:true});const realFetch=globalThis.fetch;globalThis.fetch=(async(input:RequestInfo|URL)=>String(input).includes('/share-tokens/~K7Q2M9XA')?Response.json({context:'p1-4.b',poll:{key:'p1-4',options:['a','b']}}):realFetch(input as RequestInfo)) as typeof fetch;try{await mount('/play/100021?provider=arkolink&share=~K7Q2M9XA');expect(shareHost().read('harbor-copy')).toMatchObject({enabled:true,context:'p1-4.b'});expect(mocks.track).toHaveBeenCalledWith('share_context',{subject:'harbor-copy',detail:'delivered'});}finally{globalThis.fetch=realFetch;}});
