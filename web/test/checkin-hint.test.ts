import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createApp,nextTick,reactive,type App} from 'vue';
import {createPinia,setActivePinia} from 'pinia';
import {createMemoryHistory,createRouter} from 'vue-router';
import {useSession} from '../src/lib/session';
import {useCheckin} from '../src/lib/checkin-store';
import {headerOverlaysKey} from '../src/lib/site-links';
import {i18n} from '../src/lib/i18n';
import CheckinHint from '../src/components/CheckinHint.vue';
import {rememberSignedIn} from '../src/lib/signin-hint';
import {resetInlineBoardForTest} from '../src/lib/board-inline';
vi.mock('../src/lib/track',()=>({track:()=>{}}));
let app:App,root:HTMLElement;
const overlays=reactive(new Set<symbol>());
async function mount(){
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:pathMatch(.*)*',component:{template:'<div/>'}}]});await router.push('/');
 root=document.createElement('div');document.body.append(root);app=createApp(CheckinHint).use(router).use(i18n).provide(headerOverlaysKey,overlays);app.mount(root);await nextTick();
}
beforeEach(()=>{vi.useFakeTimers();setActivePinia(createPinia());overlays.clear();useSession().me={accountNumId:1} as any;});
afterEach(()=>{app?.unmount();root?.remove();vi.useRealTimers();vi.unstubAllGlobals();});
it('only shows a confirmed pending check-in and navigates without claiming',async()=>{
 const store=useCheckin();await mount();expect(root.querySelector('[data-checkin-hint]')).toBeNull();
 store.panel={checkin:{todayClaimed:false}} as any;await nextTick();expect(root.querySelector('a')?.getAttribute('href')).toBe('/checkin');
 await vi.advanceTimersByTimeAsync(8000);expect(root.querySelector('[data-checkin-hint]')).toBeNull();
 store.panel={checkin:{todayClaimed:false}} as any;await nextTick();expect(root.querySelector('[data-checkin-hint]')).toBeNull();
});
it.each(['loading','error','disabled','claimed'])('hides %s and preserves the persistent menu responsibility',async state=>{
 const store=useCheckin();store.panel={checkin:{todayClaimed:state==='claimed'}} as any;
 if(state==='loading')store.loading=true;if(state==='error')store.error=new Error('offline');if(state==='disabled')store.disabled=true;
 await mount();expect(root.querySelector('[data-checkin-hint]')).toBeNull();
});
it('dismisses on menu open or account change and never reopens on that page',async()=>{
 const store=useCheckin();store.panel={checkin:{todayClaimed:false}} as any;await mount();expect(root.querySelector('[data-checkin-hint]')).not.toBeNull();
 overlays.add(Symbol());await nextTick();expect(root.querySelector('[data-checkin-hint]')).toBeNull();overlays.clear();await nextTick();expect(root.querySelector('[data-checkin-hint]')).toBeNull();
 useSession().me={accountNumId:2} as any;store.panel={checkin:{todayClaimed:false}} as any;await nextTick();expect(root.querySelector('[data-checkin-hint]')).toBeNull();
});
it('reserves the hint slot at 680px while the mobile navigation remains visible',async()=>{
 vi.stubGlobal('matchMedia',(query:string)=>({matches:query.includes('700px'),media:query,addEventListener:()=>{},removeEventListener:()=>{}}));
 useCheckin().panel={checkin:{todayClaimed:false}} as any;await mount();
 expect(root.querySelector('.checkin-hint-slot--reserved')).not.toBeNull();
 vi.unstubAllGlobals();
});
// 首頁跳動（2026-12-02）：手機上的提示位置要在第一次畫就留好，不等面板讀回才把首頁往下推
const narrowMedia=()=>vi.stubGlobal('matchMedia',(query:string)=>({matches:query.includes('700px'),media:query,addEventListener:()=>{},removeEventListener:()=>{}}));
it('holds the mobile slot from the first paint when this browser has not seen today\'s check-in',async()=>{
 localStorage.clear();narrowMedia();const store=useCheckin();
 await mount();expect(root.querySelector('.checkin-hint-slot--reserved')).not.toBeNull();expect(root.querySelector('[data-checkin-hint]')).toBeNull();
 store.panel={checkin:{todayClaimed:false}} as any;await nextTick();
 expect(root.querySelector('[data-checkin-hint]')).not.toBeNull();expect(root.querySelector('.checkin-hint-slot--reserved')).not.toBeNull();
});
it('releases the held slot once the panel says today is already claimed',async()=>{
 localStorage.clear();narrowMedia();const store=useCheckin();
 await mount();expect(root.querySelector('.checkin-hint-slot--reserved')).not.toBeNull();
 store.panel={checkin:{todayClaimed:true},nextResetAt:new Date(Date.now()+3_600_000).toISOString()} as any;await nextTick();
 expect(root.querySelector('.checkin-hint-slot--reserved')).toBeNull();
});
it('does not hold the slot when this browser already saw the account checked in until a later reset',async()=>{
 localStorage.clear();const store=useCheckin();
 store.panel={checkin:{todayClaimed:true},nextResetAt:new Date(Date.now()+3_600_000).toISOString()} as any;await nextTick();
 setActivePinia(createPinia());useSession().me={accountNumId:1} as any;narrowMedia();
 await mount();expect(root.querySelector('.checkin-hint-slot--reserved')).toBeNull();
 useSession().me={accountNumId:2} as any;app.unmount();root.remove();
 await mount();expect(root.querySelector('.checkin-hint-slot--reserved')).not.toBeNull();
});
it('holds the slot before the session is confirmed when this browser was signed in, and drops it when the visitor turns out signed out',async()=>{
 localStorage.clear();narrowMedia();rememberSignedIn(1);const session=useSession();session.me=null;session.ready=false;
 await mount();expect(root.querySelector('.checkin-hint-slot--reserved')).not.toBeNull();
 session.ready=true;await nextTick();expect(root.querySelector('.checkin-hint-slot--reserved')).toBeNull();
});
it('holds the slot on a new device when the home page says this visit carries a sign-in cookie',async()=>{
 localStorage.clear();narrowMedia();resetInlineBoardForTest();const session=useSession();session.me=null;session.ready=false;
 document.head.append(Object.assign(document.createElement('script'),{id:'board-inline',type:'application/json',textContent:JSON.stringify({query:{zone:'zh',lang:'zh',sort:'day',offset:0},page:{items:[]},session:true})}));
 await mount();expect(root.querySelector('.checkin-hint-slot--reserved')).not.toBeNull();
 resetInlineBoardForTest();
});
// 節日期間寶箱換成禮盒圖，提示的字也跟著說禮物；關著照平常
it('says gift instead of chest while the festive art is on',async()=>{
 const {setXmasMode}=await import('../src/lib/appearance');
 vi.setSystemTime(new Date('2026-12-24T12:00:00+08:00'));
 const store=useCheckin();store.panel={checkin:{todayClaimed:false}} as any;
 try{
  setXmasMode('off');await mount();expect(root.querySelector('[data-checkin-hint] a')?.textContent).toBe(i18n.global.t('home.checkinHint'));
  setXmasMode('on');await nextTick();expect(root.querySelector('[data-checkin-hint] a')?.textContent).toBe(i18n.global.t('home.checkinHint.xmas'));
 }finally{setXmasMode('off');}
});
