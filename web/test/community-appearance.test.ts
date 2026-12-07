import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {createApp,nextTick,type App} from 'vue';
import {createMemoryHistory,createRouter} from 'vue-router';
import {i18n,applyLocale} from '../src/lib/i18n';
import CommunityAppearance from '../src/components/CommunityAppearance.vue';
import CommunityAvatar from '../src/components/CommunityAvatar.vue';
import CommunityBadgeList from '../src/components/CommunityBadgeList.vue';
const api=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../src/lib/community',()=>({communityRequest:api.request}));
vi.mock('../src/lib/session',()=>({useSession:()=>({displayName:'Member',avatarUrl:'/original.png',profile:{handle:'member'},accessToken:async()=> 'test'})}));
let app:App,el:HTMLDivElement;
const settle=async()=>{await nextTick();await new Promise(r=>setTimeout(r,0));};
const appearance=()=>({preferences:{avatarSource:'site',nameStyle:'none',frame:'none',publicAppearance:false},supporter:{active:true,verifiedAt:Date.now(),boostingSince:1,stale:false},available:{discordAvatar:'/discord.png',discordDecoration:'/frame.png'},effective:{avatarUrl:null,decorationUrl:null,nameStyle:'none',frame:'none'}});
beforeEach(async()=>{vi.resetAllMocks();el=document.createElement('div');document.body.append(el);await applyLocale('en');});
afterEach(()=>{app?.unmount();el.remove();});
it('links to the wardrobe page instead of editing in place',async()=>{
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:p(.*)*',component:{template:'<div />'}}]});await router.push('/');await router.isReady();
 const a=appearance();a.supporter.stale=true;
 app=createApp(CommunityAppearance,{appearance:a}).use(router).use(i18n);app.mount(el);await settle();
 expect(el.querySelector('[data-action="edit-appearance"]')?.getAttribute('href')).toBe('/style');
 expect(el.querySelector('select')).toBeNull();expect(el.textContent).toContain(i18n.global.t('communityAppearance.stale'));
});
it('renders supporter badge with an icon and labels it accurately',async()=>{
 app=createApp(CommunityBadgeList,{badges:['server_booster']}).use(i18n);app.mount(el);await settle();expect(el.textContent).toContain('Server supporter');expect(el.querySelector('svg')).not.toBeNull();
});
it('falls back to the site avatar when synced media fails to load',async()=>{
 app=createApp(CommunityAvatar,{src:'/original.png',name:'Member',appearance:{avatarUrl:'/discord.png',decorationUrl:null,nameStyle:'none',frame:'hearth'}}).use(i18n);app.mount(el);await settle();
 const image=el.querySelector('img')!;image.dispatchEvent(new Event('error'));await settle();expect(el.querySelector('img')?.getAttribute('src')).toBe('/original.png');
});
it('stops retrying after both Discord and site images fail',async()=>{
 app=createApp(CommunityAvatar,{src:'/original.png',name:'Member',appearance:{avatarUrl:'/discord.png',decorationUrl:null,nameStyle:'none',frame:'none'}}).use(i18n);app.mount(el);await settle();
 el.querySelector('img')!.dispatchEvent(new Event('error'));await settle();
 el.querySelector('img')!.dispatchEvent(new Event('error'));await settle();
 expect(el.querySelector('img')).toBeNull();expect(el.textContent).toContain('M');
});

it('does not keep a signed-out own-look read, so the next call with a token fetches ownership',async()=>{
 const {ownLook,clearAppearanceCache}=await import('../src/lib/community-appearance');
 clearAppearanceCache();
 api.request.mockResolvedValue({avatarUrl:null,decorationUrl:null,nameStyle:'none',frame:'none',owned:['theme_xmas_red']});
 expect(await ownLook('member',async()=>null)).toBeNull();
 expect(api.request).not.toHaveBeenCalled();
 expect((await ownLook('member',async()=>'test'))?.owned).toEqual(['theme_xmas_red']);
 expect(api.request).toHaveBeenCalledTimes(1);
});
