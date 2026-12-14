import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {createApp,nextTick,type App} from 'vue';
import {createRouter,createMemoryHistory} from 'vue-router';
import {i18n,applyLocale} from '../src/lib/i18n';
const mock=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../src/lib/community',async original=>({...await original<object>(),communityRequest:mock.request}));
vi.mock('../src/lib/session',()=>({useSession:()=>({profile:{handle:'fixture'},accessToken:async()=>'fixture'})}));
import BadgesPage from '../src/pages/BadgesPage.vue';
let app:App,el:HTMLDivElement;
const settle=async()=>{await nextTick();await new Promise(r=>setTimeout(r,0));};
const wall=()=>({items:[{key:'event_a',icon:'award',category:'event',titles:{en:'First event'},descriptions:{en:'Participate'},state:'earned',earnedAt:1000,expiresAt:null}],featured:[],public:false,canManage:false});
beforeEach(async()=>{vi.clearAllMocks();await applyLocale('en');mock.request.mockResolvedValue(wall());el=document.createElement('div');document.body.append(el);const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:BadgesPage}]});await router.push('/me/badges');app=createApp(BadgesPage).use(router).use(i18n);app.mount(el);await settle();});
afterEach(()=>{app.unmount();el.remove();});
it('saves selected badges and public visibility together and shows durable success',async()=>{
 el.querySelector<HTMLButtonElement>('[data-feature]')!.click();const input=el.querySelector<HTMLInputElement>('input[type=checkbox]')!;input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}));await settle();
 mock.request.mockResolvedValueOnce({...wall(),featured:['event_a'],public:true});el.querySelector<HTMLButtonElement>('.btn--primary')!.click();await settle();
 expect(mock.request).toHaveBeenLastCalledWith('/me/community/badges/featured','fixture','PATCH',{featured:['event_a'],public:true});expect(el.textContent).toContain('Display settings saved.');
});
it('retains the selection after failure and supports discard without writing',async()=>{
 el.querySelector<HTMLButtonElement>('[data-feature]')!.click();await settle();mock.request.mockRejectedValueOnce(new Error('offline'));el.querySelector<HTMLButtonElement>('.btn--primary')!.click();await settle();
 expect(el.querySelector('[data-feature]')?.getAttribute('aria-pressed')).toBe('true');expect(el.querySelector('[role=alert]')?.textContent).toContain('Changes were not saved');
 const reset=[...el.querySelectorAll('button')].find(b=>b.textContent==='Discard changes')!;reset.click();await settle();expect(el.querySelector('[data-feature]')?.getAttribute('aria-pressed')).toBe('false');
});
it('does not expose management controls to normal members',()=>{expect(el.querySelector('.badge-manager')).toBeNull();});
it('groups the catalog into volumes and series in shelf order',async()=>{
 const badge=(key:string,category:string)=>({key,icon:'star',category,titles:{en:key},descriptions:{en:'How'},state:'locked',earnedAt:null,expiresAt:null});
 app.unmount();mock.request.mockResolvedValue({...wall(),items:[badge('discord_linked','connection'),badge('creator_works_3','creation'),badge('creator_works_10','creation'),badge('player_turns_50','play')]});
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:BadgesPage}]});await router.push('/me/badges');app=createApp(BadgesPage).use(router).use(i18n);app.mount(el);await settle();
 // 卷照 BADGE_VOLUMES、系列照 BADGE_SHELVES，不照伺服器給的順序
 expect([...el.querySelectorAll('.badge-volume__label')].map(h=>h.textContent)).toEqual(['Dream traveler','Creator','Community']);
 expect([...el.querySelectorAll('.badge-series__label')].map(h=>h.textContent)).toEqual(['Rounds chatted','Published cards','Membership']);
 // 自己的頁面在卷名與系列名後面接「已取得 / 總數」
 expect([...el.querySelectorAll('.badge-volume__count')].map(h=>h.textContent)).toEqual(['0 / 1','0 / 2','0 / 1']);
 expect(el.querySelectorAll('.badge-volume')[1].querySelectorAll('.badge-tile')).toHaveLength(2);
});

it('never shows management controls here: badge management lives in the community management workspace',async()=>{
 app.unmount();mock.request.mockResolvedValue(wall());
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:BadgesPage}]});await router.push('/me/badges');app=createApp(BadgesPage).use(router).use(i18n);app.mount(el);await settle();
 expect(el.querySelector('.badge-manager')).toBeNull();expect(el.querySelector('[data-badge-award]')).toBeNull();
});

const rank=(key:string,state='earned',extra:Record<string,unknown>={})=>({key,icon:'award',category:'rank',titles:{en:key},descriptions:{en:'Ranked'},state,earnedAt:state==='earned'?1000:null,expiresAt:null,...extra});
async function open(path:string,collection:unknown){
 app.unmount();mock.request.mockReset();mock.request.mockResolvedValue(collection);
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/me/badges',component:BadgesPage},{path:'/authors/:handle/badges',component:BadgesPage},{path:'/:p(.*)*',component:{template:'<div/>'}}]});
 await router.push(path);app=createApp(BadgesPage).use(router).use(i18n);app.mount(el);await settle();
}
it('shows a read-only public page from the author endpoint with only earned badges',async()=>{
 await open('/authors/moon/badges',{items:[rank('rank_clean_day_1','earned',{count:3,lastPeriod:'2026-11-03'})],featured:[]});
 expect(mock.request).toHaveBeenCalledWith('/community/members/moon/badges');
 expect(el.querySelector('.badge-curation')).toBeNull();expect(el.querySelector('[data-feature]')).toBeNull();expect(el.querySelector('.badge-filters')).toBeNull();
 expect(el.querySelector('.badge-tile h3')?.textContent).toBe('SFW Daily #1');
 expect(el.querySelector('.badge-tile__times')?.textContent).toBe('×3');
 expect(el.textContent).toContain('Earned 3 times, latest Nov 3');
 expect(el.querySelector('.badges-back')?.getAttribute('href')).toContain('/authors/moon');
});
it('says so plainly when an author has no public badges',async()=>{
 await open('/authors/moon/badges',{items:[],featured:[]});
 expect(el.querySelector('.badge-empty')?.textContent).toContain('No public badges');
});
it('folds board honors the member has not earned instead of listing all eighteen',async()=>{
 await open('/me/badges',{items:[rank('rank_all_day_1'),rank('rank_clean_day_1'),rank('rank_clean_week_3','locked'),rank('rank_clean_month_10','locked')],featured:[],public:true});
 const section=el.querySelector('.badge-volume')!;
 expect([...section.querySelectorAll('.badge-shelf .badge-tile h3')].map(h=>h.textContent)).toEqual(['SFW Daily #1','Overall Daily #1']);
 expect(section.querySelector('details summary')?.textContent).toBe('Board honors not yet earned (2)');
 expect(section.querySelectorAll('details .badge-tile')).toHaveLength(2);
 // 說明句的四個數字都由程式帶入，沒有漏掉的佔位符
 const hint=section.querySelector('.badge-section__hint')?.textContent??'';
 for(const n of ['24','7','30','10'])expect(hint).toContain(n);
 expect(hint).not.toMatch(/[{}]/);
});
it('treats an author without a member profile as having no public badges',async()=>{
 await open('/authors/ghost/badges',{items:[],featured:[]});
 mock.request.mockReset();mock.request.mockRejectedValue(Object.assign(new Error('not found'),{status:404}));
 app.unmount();const router=createRouter({history:createMemoryHistory(),routes:[{path:'/authors/:handle/badges',component:BadgesPage},{path:'/:p(.*)*',component:{template:'<div/>'}}]});
 await router.push('/authors/ghost/badges');app=createApp(BadgesPage).use(router).use(i18n);app.mount(el);await settle();
 expect(el.querySelector('[role=alert]')).toBeNull();
 expect(el.querySelector('.badge-empty')?.textContent).toContain('No public badges');
});
// 2026-12-14 全服唯一下架：持有的燈塔守護者改收在社群卷的「已停止發放」
it('keeps board honors in one volume and a held retired one-of-a-kind badge on the retired shelf',async()=>{
 const other=(key:string,category:string)=>({key,icon:'star',category,titles:{en:key},descriptions:{en:'How'},state:'earned',earnedAt:1,expiresAt:null});
 await open('/me/badges',{items:[rank('rank_clean_day_1'),other('sole_lighthouse','invite'),rank('rank_all_week_3','locked')],featured:[],public:true});
 expect([...el.querySelectorAll('.badge-volume__label')].map(h=>h.textContent)).toEqual(['Boards and invites','Community']);
 expect([...el.querySelectorAll('.badge-series__label')].map(h=>h.textContent)).toEqual(['Daily boards','No longer awarded']);
});

it('opens your own author badge page in owner mode and moves the old /me/badges address there',async()=>{
 await open('/authors/fixture/badges',{...wall(),ap:1240,items:[{...wall().items[0],ap:40,share:0.04,ordinal:7}]});
 expect(mock.request).toHaveBeenCalledWith('/me/community/badges?refresh=1','fixture','GET',undefined);
 expect(el.querySelector('.badge-curation')).not.toBeNull();
 expect(el.querySelector('.badges-heading p')?.textContent).toContain('1,240 achievement points · Lv.1');
 expect(el.querySelector('.badge-tile__ap')?.textContent).toBe('+40 pts');
 expect(el.querySelector('.badge-tile__census')?.textContent).toBe('Held by under 0.1% of members · Earner #7');
 expect(el.querySelector('.badges-back')?.getAttribute('href')).toContain('/authors/fixture');
 await open('/me/badges',wall());
 const router=(app.config.globalProperties as {$router:import('vue-router').Router}).$router;
 expect(router.currentRoute.value.path).toBe('/authors/fixture/badges');
});

it('claims every earned badge in one request, and the server decides each amount',async()=>{
 const item=(key:string,extra:Record<string,unknown>)=>({key,icon:'star',category:'member',titles:{en:key},descriptions:{en:'How'},state:'earned',earnedAt:1,expiresAt:null,...extra});
 await open('/authors/fixture/badges',{...wall(),items:[item('a',{reward:100}),item('b',{reward:500}),item('c',{reward:100,claim:'paid'}),{...item('d',{reward:2000}),state:'locked'}]});
 expect(el.querySelector('.badge-claims')?.textContent).toContain('Claim all (600 credits)');
 expect([...el.querySelectorAll('[data-claim]')].map(b=>b.textContent)).toEqual(['Claim 100 credits','Claim 500 credits']);
 expect(el.textContent).toContain('100 credits claimed');expect(el.textContent).toContain('Earn it to claim 2,000 credits');
 mock.request.mockReset();
 mock.request.mockResolvedValueOnce({...wall(),items:[item('a',{reward:100,claim:'pending'}),item('b',{reward:500,claim:'pending'})]});
 el.querySelector<HTMLButtonElement>('.badge-claims .btn--primary')!.click();await settle();await settle();
 // 全部領取只發一個請求，不帶 keys：伺服器自己挑可領的（2026-11-20 起不再一枚一個請求）
 expect(mock.request.mock.calls.map(c=>[c[0],c[2],c[3]])).toEqual([['/me/community/badges/claim','POST',{}]]);
 expect(el.querySelector('.badge-claims')).toBeNull();
});

it('says a one-of-a-kind badge is taken and by whom, without breaking the wall',async()=>{
 const sole=(key:string,extra:Record<string,unknown>)=>({key,icon:'crown',category:'creation',titles:{en:key},descriptions:{en:'How'},state:'locked',earnedAt:null,expiresAt:null,...extra});
 await open('/authors/fixture/badges',{...wall(),items:[sole('sole_a',{taken:true,holder:'moon'}),sole('sole_b',{taken:true}),{...wall().items[0]}]});
 expect([...el.querySelectorAll('.badge-tile__taken')].map(p=>p.textContent)).toEqual(["@moon already holds this one, so it won't be awarded again.","Another member already holds this one, so it won't be awarded again."]);
 expect(el.querySelectorAll('.badge-tile')).toHaveLength(3);
});
// 邀請系列的徽章已全數停止發放（2026-12-02 階梯、2026-12-14 燈塔守護者），延遲說明只剩消費系列會出現
it('tells the owner that spending numbers arrive with a delay',async()=>{
 const badge=(key:string,category:string)=>({key,icon:'star',category,titles:{en:key},descriptions:{en:'How'},state:'locked',earnedAt:null,expiresAt:null});
 app.unmount();mock.request.mockResolvedValue({...wall(),items:[badge('spend_1','spend')]});
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:BadgesPage}]});await router.push('/me/badges');app=createApp(BadgesPage).use(router).use(i18n);app.mount(el);await settle();
 const hints=[...el.querySelectorAll('.badge-series__note')].map(h=>h.textContent??'');
 expect(hints).toHaveLength(1);
 for(const hint of hints){expect(hint).toContain('3 days');expect(hint).not.toMatch(/[{}]/);}
});

it('lists a series from the lowest tier up and puts its one-of-a-kind badges last',async()=>{
 const badge=(key:string)=>({key,icon:'compass',category:'play',titles:{en:key},descriptions:{en:'How'},state:'locked',earnedAt:null,expiresAt:null});
 await open('/me/badges',{items:[badge('player_explorer_10'),badge('sole_wanderer'),badge('sole_wanderer_pioneer'),badge('player_explorer_100')],featured:[],public:false});
 expect([...el.querySelectorAll('.badge-shelf .badge-tile h3')].map(h=>h.textContent)).toEqual(['player_explorer_10','player_explorer_100','sole_wanderer','sole_wanderer_pioneer']);
});
