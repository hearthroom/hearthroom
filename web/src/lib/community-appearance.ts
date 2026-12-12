import {ref,watch,onBeforeUnmount,type Ref} from 'vue';
import {communityRequest} from './community';
import {cosmetic} from '../../../shared/cosmetics';
/** Slot values are cosmetic catalog keys (shared/cosmetics.ts) or 'none'; frame also takes 'discord'. The four newer slots are optional when saving. */
export interface AppearancePreferences {avatarSource:'site'|'discord'|'guild';nameStyle:string;frame:string;avatar?:string;banner?:string;tag?:string;theme?:string;publicAppearance:boolean}
/** avatar, banner, tag and theme are present only while worn and owned. */
export interface EffectiveAppearance {avatarUrl:string|null;decorationUrl:string|null;nameStyle:string;frame:string;avatar?:string;banner?:string;tag?:string;theme?:string}
/** owned: catalog keys the member owns (own view only). */
export interface AppearanceView {preferences:AppearancePreferences;supporter:{active:boolean;boostingSince:number|null;verifiedAt:number|null;stale:boolean};available:{discordAvatar?:string;guildAvatar?:string;discordDecoration?:string;guildDecoration?:string};effective:EffectiveAppearance;owned?:string[]}
interface PublicIdentity {badges:string[];level?:number;appearance?:EffectiveAppearance}
const cache=new Map<string,{expires:number;promise:Promise<PublicIdentity>}>();
/**
 * The member's own worn look plus the keys they own; owned lets the site offer owned themes whatever the XMAS2026 switch says.
 * xmasPreview: preview mode and this member may see it (admin, internal test account or Harbor preview list); it arrives with owned so neither races the other.
 * yearPreview: on Harbor's preview list and the year report has not opened (home shows its entry early).
 */
export type OwnLook=EffectiveAppearance&{owned?:string[];xmasPreview?:boolean;yearPreview?:boolean};
/** The member's own worn look (shown even with public appearance off); dropped whenever the appearance cache is cleared after a save. */
let own:{handle:string;promise:Promise<OwnLook|null>}|null=null;
const ownVersion=ref(0);
type Pending = {handle:string;resolve:(v:PublicIdentity)=>void;reject:(e:unknown)=>void};
let pending:Pending[]=[];
let scheduled=false;
export function clearAppearanceCache(handle?:string){if(handle)cache.delete(handle);else cache.clear();own=null;ownVersion.value++;}
async function flushIdentities() {
 scheduled=false;const requests=pending;pending=[];
 for(let offset=0;offset<requests.length;offset+=50) {
  const batch=requests.slice(offset,offset+50);
  const query=new URLSearchParams();for(const item of batch)query.append('handle',item.handle);
  try {
   const response=await communityRequest<{members:Record<string,PublicIdentity>}>('/community/members?'+query);
   if(!response.members)throw new Error('Invalid public identity response');
   for(const item of batch)item.resolve(response.members[item.handle]??{badges:[]});
  }catch(error){for(const item of batch)item.reject(error);}
 }
}
export function publicIdentity(handle:string):Promise<PublicIdentity> {
 const current=cache.get(handle);if(current&&current.expires>Date.now())return current.promise;
 const promise=new Promise<PublicIdentity>((resolve,reject)=>{pending.push({handle,resolve,reject});});
 cache.set(handle,{expires:Date.now()+30000,promise});
 if(cache.size>200)cache.delete(cache.keys().next().value!);
 void promise.catch(()=>{if(cache.get(handle)?.promise===promise)cache.delete(handle);});
 if(!scheduled){scheduled=true;queueMicrotask(()=>{void flushIdentities();});}
 return promise;
}
export function usePublicAppearance(handle:()=>string|undefined) {
 const value:Ref<PublicIdentity|null>=ref(null);let sequence=0;
 watch(handle,async h=>{
  const current=++sequence;value.value=null;if(!h)return;
  try{const result=await publicIdentity(h);if(sequence===current)value.value=result;}catch{/* Plain profile remains usable. */}
 },{immediate:true});
 onBeforeUnmount(()=>{sequence++;});return value;
}
/** Animated cosmetics fall back to their still art when the reader asked for less motion (checked on each render of the item). */
const reducedMotion=()=>typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Worn catalog item that moves; false when reduced motion is on. */
export const animatedItem=(key:string|undefined|null)=>cosmetic(key)?.motion==='animated'&&!reducedMotion();
/** Site skin a worn theme stands for (theme_xmas_red_a → red); B5 owns the token sets. */
export const skinOf=(theme?:string)=>cosmetic(theme)?.slot==='theme'?theme!.replace(/^theme_xmas_|_a$/g,''):undefined;
const PASS_BADGES:Record<string,'basic'|'plus'>={event_xmas_2026_t1:'basic',event_xmas_2026_t2:'basic',event_xmas_2026_t3:'basic',event_xmas_2026_t4:'plus',event_xmas_2026_t5:'plus'};
/** Highest paid pass row visible in public data: worn pass items plus earned pass badges; free and unknown give null. */
export function passTier(appearance:EffectiveAppearance|null|undefined,badges:string[]):'basic'|'plus'|null{
 const rows=[...[appearance?.frame,appearance?.avatar,appearance?.banner,appearance?.nameStyle,appearance?.tag,appearance?.theme].map(k=>cosmetic(k)?.source.row),...badges.map(b=>PASS_BADGES[b])];
 return rows.includes('plus')?'plus':rows.includes('basic')?'basic':null;
}
/** Own worn look for the signed-in member's top-bar avatar; one read per session, refreshed after an appearance save. */
/** One read per session and handle, shared by the top bar and the site theme picker; a failed read is retried next time. */
export function ownLook(handle:string,token:()=>Promise<string|null|undefined>):Promise<OwnLook|null>{
 if(own?.handle!==handle)own={handle,promise:token().then(t=>t?communityRequest<OwnLook>('/me/community/appearance',t):null)};
 const pending=own.promise;
 const drop=()=>{if(own?.promise===pending)own=null;};
 // A signed-out read (no token yet) is not kept: the next call once the token exists reads ownership.
 pending.then(look=>{if(look===null)drop();},drop);
 return pending;
}
export function useOwnAppearance(handle:()=>string|undefined,token:()=>Promise<string|null|undefined>) {
 const value:Ref<EffectiveAppearance|null>=ref(null);let sequence=0;
 watch([handle,ownVersion],async([h])=>{
  const current=++sequence;value.value=null;if(!h)return;
  try{const result=await ownLook(h,token);if(sequence===current)value.value=result;}catch{/* Plain avatar remains usable. */}
 },{immediate:true});
 onBeforeUnmount(()=>{sequence++;});return value;
}
