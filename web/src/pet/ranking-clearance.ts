import type {PhoneClearance} from './home-clearance';
import {phoneControls} from './standby-clearance';

/**
 * Ranking data and privacy limits stay readable while the enabled pet makes room.
 * 卡片頁工坊分頁的區標題列（作者的「建立 DLC」、玩家的「建立擴充」）不在 .panel 裡，要列進來。
 * 這條避讓接手時桌機的站著讓路不跑，所以畫面上其他可點的東西另外量在 controls（見 PhoneClearance）
 * （走查 2026-12-21：1280 卡片頁只讓面板，她停在評分面板上方，壓住面板外的「公開範圍」按鈕）。
 */
export function rankingClearance():PhoneClearance|null {
 const anchors=[...document.querySelectorAll<HTMLElement>('#leaderboard-privacy,.spend-summary,.page.role .spend-mobile,.page.role #comments,.page.role .version-history,.page.role .role__cta,.page.role .ws-sect__head')].filter(el=>{const r=el.getBoundingClientRect();return r.width>1&&r.height>1&&r.bottom>0&&r.top<innerHeight;});
 if(!anchors.length)return null;
 // Relocation must not solve the new overlap by landing on an adjacent panel.
 const elements=new Set(anchors.flatMap(el=>[el,...(el.closest('.page')?.querySelectorAll<HTMLElement>('.panel')??[])]));
 const obstacles=[...elements].flatMap(el=>{
  const r=el.getBoundingClientRect();
  return r.width>1&&r.height>1&&r.bottom>0&&r.top<innerHeight?[{left:r.left,right:r.right,top:r.top,bottom:r.bottom}]:[];
 });
 if(!obstacles.length)return null;
 return {top:document.querySelector('.header')?.getBoundingClientRect().bottom??60,bottom:innerHeight,obstacles,controls:phoneControls()?.obstacles??[]};
}
