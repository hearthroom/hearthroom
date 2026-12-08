import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {createApp,nextTick,type App} from 'vue';
import {i18n,applyLocale} from '../src/lib/i18n';
import BadgeWall from '../src/components/BadgeWall.vue';
import {BADGE_ICONS,type CollectedBadge} from '../../shared/community-badges';
import {existsSync} from 'node:fs';
let app:App,el:HTMLDivElement;
const item=(key:string,state:CollectedBadge['state']='earned'):CollectedBadge=>({key,state,icon:'star',category:'event',titles:{en:'Summer traveler'},descriptions:{en:'Participate in the summer event.'},earnedAt:1000,expiresAt:null});
beforeEach(async()=>{el=document.createElement('div');document.body.append(el);await applyLocale('en');});
afterEach(()=>{app?.unmount();el.remove();});
it('renders icons, conditions and earned/locked states without showing internal keys',()=>{
 app=createApp(BadgeWall,{items:[item('event_summer'),{...item('community_level_5','locked'),progress:{value:1,target:250}}],selected:[],editable:true}).use(i18n);app.mount(el);
 expect(el.textContent).toContain('Participate in the summer event.');expect(el.textContent).toContain('Not yet earned');expect(el.textContent).not.toContain('event_summer');const art=[...el.querySelectorAll<HTMLElement>('.badge-tile__art')];expect(art).toHaveLength(2);for(const a of art)expect(a.style.backgroundImage).toContain('/badges/icons/star.webp');expect(el.querySelector('progress')?.value).toBe(1);
});
it('prevents a sixth featured badge while allowing deselection',async()=>{
 const change=vi.fn();app=createApp(BadgeWall,{items:['a','b','c','d','e','f'].map(k=>item(k)),selected:['a','b','c','d','e'],editable:true,onChange:change}).use(i18n);app.mount(el);
 const buttons=el.querySelectorAll('button[data-feature]');expect((buttons[5] as HTMLButtonElement).disabled).toBe(true);expect((buttons[4] as HTMLButtonElement).disabled).toBe(false);(buttons[0] as HTMLButtonElement).click();await nextTick();expect(change).toHaveBeenCalledWith(['b','c','d','e']);
});
it('labels progress with the metric unit and stays unit-less for plain counters',()=>{
 app=createApp(BadgeWall,{items:[{...item('community_level_5','locked'),progress:{value:1,target:250,unit:'xp'}},{...item('player_explorer_10','locked'),progress:{value:3,target:10}},{...item('member_anniversary','locked'),progress:{value:40,target:365,unit:'days'}}]}).use(i18n);app.mount(el);
 expect(el.textContent).toContain('1 / 250 XP');expect(el.textContent).toContain('3 / 10');expect(el.textContent).not.toContain('3 / 10 XP');expect(el.textContent).toContain('40 / 365 days');
});
it('keeps public walls read-only and safely renders event text',()=>{
 app=createApp(BadgeWall,{items:[{...item('event_custom'),titles:{en:'<img src=x onerror=alert(1)>'}}]}).use(i18n);app.mount(el);
 expect(el.querySelector('img')).toBeNull();expect(el.querySelector('[data-feature]')).toBeNull();expect(el.textContent).toContain('<img');
});
it('shows whole numbers when the server sends a fractional counter',()=>{
 app=createApp(BadgeWall,{items:[{...item('member_anniversary','locked'),progress:{value:0.0598,target:365,unit:'days'}}]}).use(i18n);app.mount(el);
 expect(el.textContent).toContain('0 / 365 days');expect(el.textContent).not.toContain('0.0598');
});
it('ships painted art for every icon except the Discord brand mark, which stays the official line mark',()=>{
 expect(BADGE_ICONS.filter(i=>i!=='discord'&&!existsSync(`public/badges/icons/${i}.webp`))).toEqual([]);
 app=createApp(BadgeWall,{items:[{...item('discord_linked'),icon:'discord'}]}).use(i18n);app.mount(el);
 expect(el.querySelector('.badge-tile__art')).toBeNull();expect(el.querySelector('svg[data-icon=discord]')).not.toBeNull();
});
it('omits claim buttons and credit copy when a badge has no credit reward, while preserving prior claimed status',()=>{
 app=createApp(BadgeWall,{items:[
  {...item('player_explorer_50','earned'),category:'play',claim:'paid',claimAmount:500},
  {...item('player_explorer_100','earned'),category:'play'},
  {...item('sole_wanderer','locked'),category:'play'},
 ],editable:true}).use(i18n);app.mount(el);
 expect(el.querySelector('[data-claim]')).toBeNull();
 const tiles=[...el.querySelectorAll('.badge-tile')];
 expect(tiles[0].textContent).toContain('500');
 expect(tiles[1].textContent).not.toContain('credits');
 expect(tiles[2].textContent).not.toContain('credits');
});
it('draws the escalating tier for each Christmas pass badge grade',()=>{
 const xmas=(n:number)=>({...item(`event_xmas_2026_t${n}`),icon:`xmas-${n}`});
 app=createApp(BadgeWall,{items:[1,2,3,4,5].map(xmas)}).use(i18n);app.mount(el);
 const tiles=[...el.querySelectorAll<HTMLElement>('.badge-tile')];
 expect(tiles.map(t=>[...t.classList].find(c=>/^badge-tile--(common|rare|epic|legendary|unique)$/.test(c)))).toEqual(['badge-tile--epic','badge-tile--epic','badge-tile--epic','badge-tile--epic','badge-tile--legendary']);
 expect(tiles[4].querySelector('.badge-tile__rarity')?.textContent).toBe(i18n.global.t('badgeWall.rarity.legendary'));
 expect(['medal-epic','aura-epic','medal-legendary','aura-legendary'].filter(f=>!existsSync(`public/badges/${f}.webp`))).toEqual([]);
});
