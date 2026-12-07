/**
 * 裝扮怎麼畫（任務 B3）：目錄素材的頭像框／頭像／橫幅、名字樣式與稱號牌、動態版只在沒要求減少動態時動，
 * 名片卡的通行證檔位與 3 枚徽章，補接的列表都走外觀元件，審核與管理頁不畫裝扮。
 */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createApp,h,nextTick,type App} from 'vue';
import {createMemoryHistory,createRouter} from 'vue-router';
import {readFileSync,readdirSync} from 'node:fs';
import {i18n,applyLocale} from '../src/lib/i18n';
import {clearAppearanceCache,type EffectiveAppearance} from '../src/lib/community-appearance';
const api=vi.hoisted(()=>({request:vi.fn(),annual:vi.fn(),achievements:vi.fn(),list:vi.fn()}));
vi.mock('../src/lib/community',()=>({communityRequest:api.request}));
vi.mock('../src/lib/session',()=>({useSession:()=>({profile:{handle:'viewer'},accessToken:async()=>'t'})}));
vi.mock('../src/lib/api',async original=>({...(await original<object>()),fetchAnnualBoard:api.annual,fetchAchievementBoard:api.achievements,fetchFollowList:api.list}));
import CommunityAvatar from '../src/components/CommunityAvatar.vue';
import CommunityName from '../src/components/CommunityName.vue';
import CosmeticBanner from '../src/components/CosmeticBanner.vue';
import NameCard,{clearNameCards} from '../src/components/NameCard.vue';
import AuthorList from '../src/components/AuthorList.vue';
import AnnualBoard from '../src/components/AnnualBoard.vue';
import AchievementsBoard from '../src/components/AchievementsBoard.vue';
import FollowListDialog from '../src/components/profile/FollowListDialog.vue';

const plain:EffectiveAppearance={avatarUrl:null,decorationUrl:null,nameStyle:'none',frame:'none'};
const look=(extra:Partial<EffectiveAppearance>):EffectiveAppearance=>({...plain,...extra});
let reduce=false;
let app:App|undefined,host:HTMLDivElement;
const settle=async()=>{for(let n=0;n<5;n++){await nextTick();await new Promise(r=>setTimeout(r,0));}};
async function mount(component:object,props:Record<string,unknown>={},at='/'){
 const router=createRouter({history:createMemoryHistory(),routes:[{path:'/:p(.*)*',component:{render:()=>null}}]});
 await router.push(at);await router.isReady();
 app=createApp({render:()=>h(component,props)}).use(i18n).use(router);app.mount(host);await settle();
}
const members:Record<string,{badges:string[];appearance?:EffectiveAppearance}>={
 writer01:{badges:[],appearance:look({frame:'frame_xmas_ruby_a',nameStyle:'name_xmas_frost',tag:'tag_xmas_star'})},
};
const badge=(key:string,icon:string,share?:number)=>({key,icon,category:'event',titles:{'zh-Hant':key,en:key},descriptions:{en:''},state:'earned',earnedAt:1,expiresAt:null,...(share===undefined?{}:{share})});
let collection:unknown={items:[],featured:[]};
beforeEach(async()=>{
 reduce=false;
 vi.stubGlobal('matchMedia',(q:string)=>({matches:q.includes('reduce')?reduce:false,media:q,addEventListener(){},removeEventListener(){}}));
 api.request.mockReset().mockImplementation(async(path:string)=>{
  if(path.startsWith('/community/members?')){const handles=new URL(path,'https://x.test').searchParams.getAll('handle');return {members:Object.fromEntries(handles.map(k=>[k,members[k]??{badges:[]}]))};}
  if(/^\/community\/members\/[^/]+\/badges$/.test(path))return collection;
  throw new Error('unexpected '+path);
 });
 clearAppearanceCache();clearNameCards();await applyLocale('zh-Hant');
 host=document.createElement('div');document.body.append(host);
});
afterEach(()=>{app?.unmount();app=undefined;host.remove();document.body.innerHTML='';vi.unstubAllGlobals();});

it('draws catalog frames and marks only animated ones as moving',async()=>{
 await mount(CommunityAvatar,{name:'Member',src:'/me.png',appearance:look({frame:'frame_xmas_ruby_a'})});
 expect(host.querySelector('.community-avatar__frame')?.getAttribute('src')).toBe('/cosmetics/xmas2026/frame_xmas_ruby_a.webp');
 expect(host.querySelector('.community-avatar--anim')).not.toBeNull();expect(host.querySelector('.community-avatar__sweep')).not.toBeNull();
 app!.unmount();host.innerHTML='';
 await mount(CommunityAvatar,{name:'Member',src:'/me.png',appearance:look({frame:'frame_xmas_candy'})});
 expect(host.querySelector('.community-avatar__frame')?.getAttribute('src')).toBe('/cosmetics/xmas2026/frame_xmas_candy.webp');
 expect(host.querySelector('.community-avatar--anim')).toBeNull();
});
it('keeps the still art but drops the motion layer when reduced motion is on',async()=>{
 reduce=true;
 await mount(CommunityAvatar,{name:'Member',src:'/me.png',appearance:look({frame:'frame_xmas_snow_a',avatar:'avatar_xmas_cat_a'})});
 expect(host.querySelector('.community-avatar__frame')?.getAttribute('src')).toBe('/cosmetics/xmas2026/frame_xmas_snow.webp');
 expect(host.querySelector('img')?.getAttribute('src')).toBe('/cosmetics/xmas2026/avatar_xmas_cat.webp');
 expect(host.querySelector('.community-avatar--anim,.community-avatar__sweep,.community-avatar__snow')).toBeNull();
});
it('replaces the uploaded picture with a worn catalog avatar and lets snow drift over the animated one',async()=>{
 await mount(CommunityAvatar,{name:'Member',src:'/me.png',appearance:look({avatar:'avatar_xmas_suki_a'})});
 expect(host.querySelector('img')?.getAttribute('src')).toBe('/cosmetics/xmas2026/avatar_xmas_suki.webp');
 expect(host.querySelector('.community-avatar--anim .community-avatar__snow')).not.toBeNull();
 host.querySelector('img')!.dispatchEvent(new Event('error'));await settle();
 expect(host.querySelector('img')?.getAttribute('src')).toBe('/me.png');expect(host.querySelector('.community-avatar__snow')).toBeNull();
});
it('shows the sponsor hearth ring as art',async()=>{
 await mount(CommunityAvatar,{name:'Member',appearance:look({frame:'hearth'})});
 expect(host.querySelector('.community-avatar--hearth .community-avatar__frame')?.getAttribute('src')).toBe('/cosmetics/xmas2026/hearth.webp');
});
it('styles names, adds the title plate, and only animates flowing names without reduced motion',async()=>{
 await mount(CommunityName,{name:'星屑',appearance:look({nameStyle:'name_xmas_radiant_a',tag:'tag_xmas_pick'})});
 expect(host.querySelector('.community-name--name_xmas_radiant_a.community-name--anim')).not.toBeNull();
 expect(host.querySelector('.community-tag--unique')?.textContent).toBe('精選作者');
 app!.unmount();host.innerHTML='';reduce=true;
 await mount(CommunityName,{name:'星屑',appearance:look({nameStyle:'name_xmas_radiant_a'})});
 expect(host.querySelector('.community-name--name_xmas_radiant_a')).not.toBeNull();expect(host.querySelector('.community-name--anim')).toBeNull();
});
it('lets snow or stars fall over animated banners only',async()=>{
 await mount(CosmeticBanner,{item:'banner_xmas_goldsatin_a'});
 expect(host.querySelector('.cosmetic-banner__art')?.getAttribute('src')).toBe('/cosmetics/xmas2026/banner_xmas_goldsatin_a.webp');
 expect(host.querySelector('.cosmetic-banner--stars .cosmetic-banner__fall')).not.toBeNull();
 app!.unmount();host.innerHTML='';
 await mount(CosmeticBanner,{item:'banner_xmas_snowtown'});expect(host.querySelector('.cosmetic-banner__fall')).toBeNull();
 app!.unmount();host.innerHTML='';reduce=true;
 await mount(CosmeticBanner,{item:'banner_xmas_snowtown_a'});
 expect(host.querySelector('.cosmetic-banner__art')?.getAttribute('src')).toBe('/cosmetics/xmas2026/banner_xmas_snowtown.webp');expect(host.querySelector('.cosmetic-banner__fall')).toBeNull();
});

function anchor(){const b=document.createElement('button');document.body.append(b);return b;}
it('name card shows banner, frame, pass tier, three badges and the rarest share, read once per 5 minutes',async()=>{
 members.collector={badges:['event_xmas_2026_t5'],appearance:look({frame:'frame_xmas_ruby_a',banner:'banner_xmas_goldsatin_a',nameStyle:'name_xmas_radiant_a',tag:'tag_xmas_star'})};
 collection={featured:['event_xmas_2026_t5','event_xmas_2026_t4','event_xmas_2026_t3','first_work'],items:[badge('event_xmas_2026_t5','xmas-5',1.6),badge('event_xmas_2026_t4','xmas-4',3.2),badge('event_xmas_2026_t3','xmas-3'),badge('first_work','pen',40)]};
 await mount(NameCard,{handle:'collector',name:'星屑收藏家',src:'/c.png',anchor:anchor()});
 const card=document.querySelector('.name-card')!;
 expect(card.getAttribute('aria-label')).toBe('星屑收藏家 的名片');
 expect(card.querySelector('[data-pass-tier]')?.textContent).toBe('聖誕通行證・高級');
 expect(card.querySelectorAll('.community-badge')).toHaveLength(3);
 expect(card.querySelector('.cosmetic-banner--anim')).not.toBeNull();
 expect(card.querySelector('.community-avatar__frame')?.getAttribute('src')).toBe('/cosmetics/xmas2026/frame_xmas_ruby_a.webp');
 expect(card.querySelector('.community-tag')?.textContent).toBe('聖誕之星');
 expect(card.querySelector('.name-card__share')?.textContent).toBe('全站 1.6% 的成員擁有event_xmas_2026_t5');
 const calls=api.request.mock.calls.length;
 app!.unmount();host.innerHTML='';
 await mount(NameCard,{handle:'collector',name:'星屑收藏家',anchor:anchor()});
 expect(api.request.mock.calls.length).toBe(calls);
});
it('name card marks the standard pass from worn static items and shows no tier for free items',async()=>{
 members.basic={badges:[],appearance:look({frame:'frame_xmas_snow'})};members.free={badges:[],appearance:look({frame:'frame_xmas_candy'})};
 collection={items:[],featured:[]};
 await mount(NameCard,{handle:'basic',name:'B',anchor:anchor()});
 expect(document.querySelector('[data-pass-tier]')?.textContent).toBe('聖誕通行證・標準');
 app!.unmount();document.body.innerHTML='';host=document.createElement('div');document.body.append(host);
 await mount(NameCard,{handle:'free',name:'F',anchor:anchor()});
 expect(document.querySelector('.name-card')).not.toBeNull();expect(document.querySelector('[data-pass-tier]')).toBeNull();
});
it('name card flips above an opener near the bottom of the screen and stays inside it',async()=>{
 vi.stubGlobal('innerHeight',768);
 Object.defineProperty(document.documentElement,'clientWidth',{configurable:true,value:1024});
 vi.spyOn(HTMLElement.prototype,'offsetHeight','get').mockReturnValue(300);
 vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockReturnValue(300);
 const low=anchor();low.getBoundingClientRect=()=>({top:700,bottom:720,left:2000,right:2040,width:40,height:20,x:2000,y:700,toJSON(){}});
 await mount(NameCard,{handle:'writer01',name:'W',anchor:low});
 const style=(document.querySelector('.name-card') as HTMLElement).style;
 expect(style.top).toBe('392px');
 expect(style.left).toBe('712px');
 app!.unmount();document.body.innerHTML='';host=document.createElement('div');document.body.append(host);
 const high=anchor();high.getBoundingClientRect=()=>({top:100,bottom:120,left:40,right:80,width:40,height:20,x:40,y:100,toJSON(){}});
 await mount(NameCard,{handle:'writer01',name:'W',anchor:high});
 expect((document.querySelector('.name-card') as HTMLElement).style.top).toBe('128px');
 vi.restoreAllMocks();delete (document.documentElement as {clientWidth?:number}).clientWidth;
});
it('name card retries a failed read on the next open instead of keeping it',async()=>{
 const ok=api.request.getMockImplementation()!;
 api.request.mockImplementation(async(path:string)=>{if(path.endsWith('/badges'))throw new Error('down');return ok(path);});
 await mount(NameCard,{handle:'writer01',name:'W',anchor:anchor()});
 const badgeReads=()=>api.request.mock.calls.filter(([p])=>String(p).endsWith('/badges')).length;
 expect(badgeReads()).toBe(1);
 app!.unmount();host.innerHTML='';
 api.request.mockImplementation(ok);
 await mount(NameCard,{handle:'writer01',name:'W',anchor:anchor()});
 expect(badgeReads()).toBe(2);
});
it('name card keeps Tab inside the phone sheet',async()=>{
 vi.stubGlobal('matchMedia',(q:string)=>({matches:q.includes('max-width'),media:q,addEventListener(){},removeEventListener(){}}));
 await mount(NameCard,{handle:'writer01',name:'W',anchor:anchor()});
 const link=document.querySelector<HTMLElement>('.name-card--sheet a')!;
 expect(document.activeElement).toBe(link);
 const tab=new KeyboardEvent('keydown',{key:'Tab',cancelable:true});document.dispatchEvent(tab);
 expect(tab.defaultPrevented).toBe(true);expect(document.activeElement).toBe(link);
});
it('name card closes on Escape',async()=>{
 const onClose=vi.fn();
 await mount(NameCard,{handle:'writer01',name:'W',anchor:anchor(),onClose});
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));expect(onClose).toHaveBeenCalledOnce();
});

const worn=(root:ParentNode)=>{
 expect(root.querySelector('.community-avatar .community-avatar__frame')?.getAttribute('src')).toBe('/cosmetics/xmas2026/frame_xmas_ruby_a.webp');
 expect(root.querySelector('.community-name--name_xmas_frost')).not.toBeNull();
 expect(root.querySelector('.community-tag')).not.toBeNull();
};
const author={handle:'writer01',name:'Writer',avatar:''};
it('author search results wear the appearance',async()=>{
 await mount(AuthorList,{authors:[{...author,accountNumId:1,cardCount:1,following:0,followers:0,talkTotal:0}]});worn(host);
});
it('annual board wears the appearance',async()=>{
 api.annual.mockResolvedValue({year:2026,zone:'all',settled:false,settlesAt:0,items:[{rank:1,author,firsts:1,top3:1,points:10}]});
 await mount(AnnualBoard);worn(host);
});
it('achievements board wears the appearance',async()=>{
 api.achievements.mockResolvedValue({board:'author',period:'all',items:[{rank:1,author,level:2,ap:30}]});
 await mount(AchievementsBoard,{},'/?board=author');worn(host);
});
it('follower list wears the appearance',async()=>{
 api.list.mockResolvedValue({total:1,items:[author],hasNext:false,offset:0,limit:20,unlisted:0});
 await mount(FollowListDialog,{kind:'followers',handle:'someone',total:1});worn(document.body);
});
it('moderation and management pages render no cosmetics',()=>{
 const files=['src/pages/','src/components/'].flatMap(d=>readdirSync(d).filter(f=>/^(Moderation|Review|Members|BadgeManager)/.test(f)).map(f=>d+f));
 expect(files.length).toBeGreaterThan(10);
 for(const f of files)expect(readFileSync(f,'utf8'),f).not.toMatch(/CommunityAvatar|CommunityName|NameCard|CosmeticBanner|CommentPanel|CardTile|CardGrid|WornBadges/);
});
