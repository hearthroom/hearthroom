import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createApp,nextTick,type App} from 'vue';
import {createMemoryHistory,createRouter,RouterView,type Router} from 'vue-router';
import {createPinia} from 'pinia';
import {i18n,applyLocale} from '../src/lib/i18n';
const mock=vi.hoisted(()=>({request:vi.fn(),confirm:vi.fn(async()=>true)}));
vi.mock('../src/lib/community',async original=>({...await original<object>(),communityRequest:mock.request}));
vi.mock('../src/lib/confirm',()=>({confirmDialog:mock.confirm}));
// 主頁其他區塊（作者數據、活動、作品）不在這支測試的範圍：給空資料，別真的連網
vi.mock('../src/lib/api',async original=>({...await original<object>(),fetchAuthor:async()=>({cardCount:0,talkTotal:0}),fetchBoard:async()=>({items:[],total:0,hasNext:false,limit:23,offset:0,sort:'new'})}));
vi.mock('../src/lib/campaign',async original=>({...await original<object>(),fetchPublicCampaigns:async()=>({items:[]})}));
vi.mock('../src/lib/session',()=>({useSession:()=>({me:{},displayName:'Fixture',avatarUrl:'',profile:{handle:'fixture',memberSince:0},ensureProfile:async()=>{},accessToken:async()=>'fixture'})}));
vi.mock('../src/lib/review',()=>({useReviewer:()=>({reviewer:false})}));
vi.mock('../src/components/ConnectedAccounts.vue',()=>({default:{template:'<div />'}}));
vi.mock('../src/lib/card-pins', async (o) => ({ ...(await o<object>()), fetchPins: async () => ({ pins: [], limit: 3 }) }));
import MePage from '../src/pages/MePage.vue';
import CommunityPage from '../src/pages/CommunityPage.vue';
let app:App,el:HTMLDivElement,router:Router;
const base={enabled:true,invite:'https://discord.gg/fixture',link:{name:'Linked',state:'synced'},xp:1,level:0,badges:['discord_linked','first_work'],xpEnabled:true,preferences:{public_badges:0,public_level:0,notifications:1,discord_dm:0,case_access:1}};
let view:typeof base;
const settle=async()=>{await nextTick();await new Promise(r=>setTimeout(r,0));};
beforeEach(async()=>{
 vi.clearAllMocks();await applyLocale('en');view=structuredClone(base);
 mock.request.mockImplementation(async(path:string,_token:string,method:string)=>{
  if(path.endsWith('/badges'))return {items:[{key:'first_work',icon:'award',category:'creation',titles:{en:'First approved work'},descriptions:{en:'First approval'},state:'earned',earnedAt:1,expiresAt:null}],featured:['first_work'],public:false};
  if(path.includes('/notifications?lang='))return {items:[{id:'notice',kind:'review_result',path:'/me',created_at:1,read_at:null}]};
  if(method==='DELETE')view={...view,link:null as any,badges:['first_work']};
  return view;
 });
 router=createRouter({history:createMemoryHistory(),routes:[{path:'/me',component:MePage},{path:'/me/community',component:CommunityPage},{path:'/cards/:id',component:{template:'<h2>Card report destination</h2>'}}]});await router.push('/me');
 el=document.createElement('div');document.body.append(el);app=createApp(RouterView).use(router).use(i18n).use(createPinia());app.mount(el);await settle();
});
afterEach(()=>{app?.unmount();el.remove();});
// 主頁改版（2026-10-19）：社區狀態讀一次放進資料頭（等級、「Discord 已連結」、展示中的徽章），不再是一列輪詢的小條
it('keeps details off the profile while showing level, link state and featured badges in the header',()=>{
 const header=el.querySelector('.hero')!;
 expect(header.textContent).toContain('Level 0');
 // 徽章第一期（2026-11-03）：大藥丸與漸層圓章換成和作者頁同一個展示列
 expect(header.querySelectorAll('.worn__row .badge-medal')).toHaveLength(1);
 expect(header.querySelector('.worn__row button')?.getAttribute('aria-label')).toBe('First approved work');
 expect(header.querySelector('a[href="/me/community"]')).not.toBeNull();
 expect(el.querySelector('.community')).toBeNull();expect(el.querySelector('progress')).toBeNull();
 expect(el.querySelector('a[href="https://discord.gg/fixture"]')).toBeNull();
 // Notifications live on their own page now; the community entry only shows link state.
 expect(header.textContent).not.toContain(i18n.global.t('community.unreadCount',{count:1}));
});
it('opens settings through the profile entry and refreshes badges after unlinking',async()=>{
 el.querySelector<HTMLAnchorElement>('.hero a[href="/me/community"]')!.click();await settle();
 expect(router.currentRoute.value.path).toBe('/me/community');expect(el.querySelector('progress')).not.toBeNull();
 expect(el.querySelector('a[href="https://discord.gg/fixture"]')).toBeNull();
 const unlink=[...el.querySelectorAll('button')].find(b=>b.textContent.trim()===i18n.global.t('community.unlink'))!;
 unlink.click();await settle();el.querySelector<HTMLAnchorElement>('.community-page__back')!.click();await settle();
 expect(el.querySelector('.hero')!.textContent).not.toContain('Level 0');
 expect(el.querySelector('.hero .worn__row button')?.getAttribute('aria-label')).toBe('First approved work');
});
it.each(['synced','pending','failed','denied','cleanup'])('does not offer a redundant invitation in the %s state',async(state)=>{
 view.link.state=state;await router.push('/me/community');await settle();
 expect(el.querySelector('a[href="https://discord.gg/fixture"]')).toBeNull();
 expect(el.textContent).toContain(i18n.global.t('community.states.'+state));
});
it('offers an invitation when the service confirms non-membership',async()=>{
 view.link.state='not_member';await router.push('/me/community');await settle();
 expect(el.querySelector('a[href="https://discord.gg/fixture"]')).not.toBeNull();
});
it('guides unlinked members to connect first',async()=>{
 view.link=null as any;await router.push('/me/community');await settle();
 expect(el.querySelector('a[href="https://discord.gg/fixture"]')).toBeNull();
 expect(el.textContent).toContain(i18n.global.t('community.link'));
});
it('preserves legacy card-report entry points and their context',async()=>{
 await router.push('/me?reportCard=example');await settle();await settle();
 expect(router.currentRoute.value.fullPath).toBe('/cards/example?reportCardIssue=1');
 expect(el.textContent).toContain('Card report destination');
});
