import {assertNormalMember} from '../test-accounts';
import { HttpError, type Env } from '../types';
import { digest } from './crypto';
import { COSMETICS, type Slot } from '../../shared/cosmetics';
import { bumpCosmeticEquip } from '../ops-metrics';
import { ownedCosmetics } from './pass';

/** Preference field → catalog slot and column. Values are catalog keys or 'none'; frame also takes 'discord' (the live Discord decoration). */
const SLOTS = {frame:['frame','frame'],nameStyle:['name','name_style'],avatar:['avatar','avatar'],banner:['banner','banner'],tag:['tag','tag'],theme:['theme','theme']} as const satisfies Record<string,readonly [Slot,string]>;
type SlotField = keyof typeof SLOTS;
const FIELDS = Object.keys(SLOTS) as SlotField[];
const CATALOG = new Map(COSMETICS.map(c=>[c.key,c]));
/** Discord-boost perks (the live decoration and the sponsor series) follow the boost; Christmas items follow ownership. */
const sponsored = (v:string) => v==='discord' || CATALOG.get(v)?.series==='sponsor';
const ownable = (v:string) => CATALOG.get(v)?.series==='xmas2026';
const validFor = (f:SlotField,v:unknown) => typeof v==='string' && (v==='none' || (f==='frame'&&v==='discord') || CATALOG.get(v)?.slot===SLOTS[f][0]);

export interface AppearancePreferences { avatarSource:'site'|'discord'|'guild'; nameStyle:string; frame:string; avatar:string; banner:string; tag:string; theme:string; publicAppearance:boolean }
const defaults: AppearancePreferences = {avatarSource:'site',nameStyle:'none',frame:'none',avatar:'none',banner:'none',tag:'none',theme:'none',publicAppearance:false};
/** The four newer slots appear only when worn, so plain projections keep their historical shape. */
type Effective = {avatarUrl:string|null;decorationUrl:string|null;nameStyle:string;frame:string;avatar?:string;banner?:string;tag?:string;theme?:string};
const plain = ():Effective => ({avatarUrl:null,decorationUrl:null,nameStyle:'none',frame:'none'});
type Assets = {discordAvatar?:string;guildAvatar?:string;discordDecoration?:string;guildDecoration?:string};
type PreferenceRow={avatar_source:AppearancePreferences['avatarSource'];name_style:string;frame:string;avatar:string;banner:string;tag:string;theme:string;public_enabled:number;public_discord?:number|null};
type AppearanceRow={verified_at:number;boosting_since:number|null;assets:string};
const stored = (pref:PreferenceRow):AppearancePreferences => ({avatarSource:pref.avatar_source,nameStyle:pref.name_style,frame:pref.frame,avatar:pref.avatar,banner:pref.banner,tag:pref.tag,theme:pref.theme,publicAppearance:!!pref.public_enabled});

async function readAppearance(env:Env, member:string) {
 const [pref,row,owned]=await Promise.all([
  env.DB.prepare('SELECT * FROM community_appearance_preferences WHERE member_id=?').bind(member).first<PreferenceRow>(),
  env.DB.prepare(`SELECT a.* FROM community_discord_appearance a JOIN discord_links l ON l.member_id=a.member_id AND l.version=a.link_version AND l.state='active' WHERE a.member_id=?`).bind(member).first<AppearanceRow>(),
  ownedCosmetics(env.DB,member),
 ]);
 return {pref,row,owned};
}
export async function appearanceView(env:Env, member:string, publicOnly=false) {
 const {pref,row,owned}=await readAppearance(env,member);
 return projectAppearance(env,pref,row,publicOnly,owned);
}
/** The player's own read also writes back slots a refund emptied, so buying the item again later starts unequipped. */
export async function ownAppearance(env:Env, member:string) {
 const {pref,row,owned}=await readAppearance(env,member);
 const view=projectAppearance(env,pref,row,false,owned);
 const before=pref&&stored(pref);
 const emptied=before?FIELDS.filter(f=>before[f]!==view.preferences[f]):[];
 if(emptied.length)await env.DB.batch(emptied.map(f=>env.DB.prepare(`UPDATE community_appearance_preferences SET ${SLOTS[f][1]}='none' WHERE member_id=? AND ${SLOTS[f][1]}=?`).bind(member,before![f])));
 return {...view,owned};
}
// A short outage preserves the last confirmed status, bounded to one day.
// Christmas items count only while owned (the mirror loses them on refund); the switch does not hide them, owned items are permanent.
export function projectAppearance(env:Pick<Env,'COMMUNITY_ENABLED'>,pref:PreferenceRow|null,row:AppearanceRow|null,publicOnly=false,owned:readonly string[]=[]) {
 const preferences:AppearancePreferences=pref?stored(pref):{...defaults};
 for(const f of FIELDS)if(ownable(preferences[f])&&!owned.includes(preferences[f]))preferences[f]='none';
 const fresh=!!row && row.verified_at>=Date.now()-86400000 && env.COMMUNITY_ENABLED==='true';
 const available:Assets=fresh?JSON.parse(row!.assets):{};
 const active=fresh && row!.boosting_since!==null;
 const effective=plain();
 if(!publicOnly || preferences.publicAppearance) {
  effective.avatarUrl=preferences.avatarSource==='site'?null:preferences.avatarSource==='guild'?(available.guildAvatar??available.discordAvatar??null):(available.discordAvatar??null);
  const worn=(v:string)=>sponsored(v)?active:ownable(v);
  if(worn(preferences.nameStyle))effective.nameStyle=preferences.nameStyle;
  if(worn(preferences.frame)) {
   effective.frame=preferences.frame;
   if(preferences.frame==='discord') {
    effective.decorationUrl=(preferences.avatarSource==='guild'?available.guildDecoration:undefined)??available.discordDecoration??null;
    if(!effective.decorationUrl)effective.frame='hearth';
   }
  }
  for(const f of ['avatar','banner','tag','theme'] as const)if(worn(preferences[f]))effective[f]=preferences[f];
  // Discord assets go public only on the player's own public save, never on the pass auto-public.
  if(publicOnly && !pref?.public_discord) {
   effective.avatarUrl=null;
   if(effective.decorationUrl){effective.decorationUrl=null;effective.frame='none';}
  }
 }
 return {preferences,supporter:{active,boostingSince:active?row!.boosting_since:null,verifiedAt:row?.verified_at??null,stale:!!row&&!fresh},available,effective};
}

/** Counts Christmas cosmetics only; sponsor perks are not part of the cosmetic metric. */
const equipMetric=(env:Env,key:string,outcome:'success'|'denied')=>{const c=CATALOG.get(key);return c&&ownable(key)?bumpCosmeticEquip(env.DB,c.slot,c.motion,outcome):undefined;};
export async function saveAppearance(env:Env,member:string,input:Record<string,unknown>) {
 // The four newer slots are optional so older clients keep working; omitted slots keep their current value.
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!Object.keys(defaults).includes(k)) ||
 !['site','discord','guild'].includes(String(input.avatarSource)) || !('nameStyle' in input) || !('frame' in input) || FIELDS.some(f=>f in input&&!validFor(f,input[f])) || typeof input.publicAppearance!=='boolean')throw new HttpError(400,'community_input');
 const {pref,row,owned}=await readAppearance(env,member);
 const current=projectAppearance(env,pref,row,false,owned);
 const next={...current.preferences,...input} as AppearancePreferences;
 const changed=FIELDS.filter(f=>next[f]!=='none'&&next[f]!==current.preferences[f]);
 // Revoked users can retain a dormant selection or turn it off, but cannot acquire a new perk.
 // Christmas items need ownership only; the XMAS2026 switch never gates them (owned items are permanent).
 const refused=changed.find(f=>sponsored(next[f])?!current.supporter.active:!owned.includes(next[f]));
 if(refused){await equipMetric(env,next[refused],'denied');throw new HttpError(403,sponsored(next[refused])?'community_supporter_required':'cosmetic_not_owned');}
 if(input.avatarSource!=='site'&&input.avatarSource!==current.preferences.avatarSource&&!await env.DB.prepare("SELECT 1 FROM discord_links WHERE member_id=? AND state='active'").bind(member).first())throw new HttpError(403,'community_link_required');
 // Discord media goes public only with consent: flipping the public switch sets it to the new value, and newly choosing a
 // Discord avatar or decoration while public grants it. Any other save (a Christmas pick, say) keeps the stored consent.
 const flipped=next.publicAppearance!==current.preferences.publicAppearance;
 const chosen=(next.avatarSource!=='site'&&next.avatarSource!==current.preferences.avatarSource)||(next.frame==='discord'&&current.preferences.frame!=='discord');
 const consent=flipped||(chosen&&next.publicAppearance)?(next.publicAppearance?1:0):(pref?.public_discord?1:0);
 await env.DB.prepare(`INSERT INTO community_appearance_preferences(member_id,avatar_source,name_style,frame,avatar,banner,tag,theme,public_enabled,public_discord) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(member_id) DO UPDATE SET avatar_source=excluded.avatar_source,name_style=excluded.name_style,frame=excluded.frame,avatar=excluded.avatar,banner=excluded.banner,tag=excluded.tag,theme=excluded.theme,public_enabled=excluded.public_enabled,public_discord=excluded.public_discord`).bind(member,next.avatarSource,next.nameStyle,next.frame,next.avatar,next.banner,next.tag,next.theme,next.publicAppearance?1:0,consent).run();
 for(const f of changed)await equipMetric(env,next[f],'success');
 return appearanceView(env,member);
}

/** Only a signed Bot observation for the current link may change entitlement. */
export async function syncAppearance(env:Env,b:Record<string,unknown>) {
 const now=Date.now();
 if(typeof b.user!=='string'||!/^\d{17,20}$/.test(b.user)||typeof b.version!=='string'||typeof b.member!=='boolean'||!Number.isSafeInteger(b.observedAt)||Number(b.observedAt)>now+5000||Number(b.observedAt)<now-600000||!(b.boostingSince===null||(Number.isSafeInteger(b.boostingSince)&&Number(b.boostingSince)>0&&Number(b.boostingSince)<=now+5000)))throw new HttpError(400,'community_input');
 for(const k of ['avatar','guildAvatar','decoration','guildDecoration'])if(b[k]!==null&&!(typeof b[k]==='string'&&/^(a_)?[a-f0-9]{32}$/.test(b[k] as string)))throw new HttpError(400,'community_input');
 const link=await env.DB.prepare("SELECT member_id FROM discord_links WHERE discord_id=? AND version=? AND state='active'").bind(b.user,b.version).first<{member_id:string}>();
 if(!link)return false;
 const urls:Record<string,string>={};
 if(b.member) {
  urls.discordAvatar=b.avatar?`https://cdn.discordapp.com/avatars/${b.user}/${b.avatar}.png?size=256`:`https://cdn.discordapp.com/embed/avatars/${(BigInt(b.user)>>22n)%6n}.png`;
  if(b.guildAvatar)urls.guildAvatar=`https://cdn.discordapp.com/guilds/${env.COMMUNITY_GUILD_ID}/users/${b.user}/avatars/${b.guildAvatar}.png?size=256`;
  if(b.decoration)urls.discordDecoration=`https://cdn.discordapp.com/avatar-decoration-presets/${b.decoration}.png?size=256`;
  if(b.guildDecoration)urls.guildDecoration=`https://cdn.discordapp.com/avatar-decoration-presets/${b.guildDecoration}.png?size=256`;
 }
 const assets:Assets={},media:{key:string;kind:string;url:string}[]=[];
 for(const [kind,url] of Object.entries(urls)) {
  const key=await digest(env.COMMUNITY_BRIDGE_KEY+':appearance:'+b.version+':'+kind+':'+url);
  assets[kind as keyof Assets]='/v1/community/media/'+key;media.push({key,kind,url});
 }
 // One transaction: stale/out-of-order observations cannot replace either status or media.
 const guard=`EXISTS(SELECT 1 FROM discord_links WHERE member_id=? AND version=? AND state='active')`;
 const token=crypto.randomUUID();
 const statements=[env.DB.prepare(`INSERT INTO community_discord_appearance(member_id,link_version,observed_at,verified_at,boosting_since,assets,sync_token) SELECT ?,?,?,?,?,?,? WHERE ${guard} ON CONFLICT(member_id) DO UPDATE SET sync_token=excluded.sync_token,link_version=excluded.link_version,observed_at=excluded.observed_at,verified_at=excluded.verified_at,boosting_since=excluded.boosting_since,assets=excluded.assets WHERE excluded.observed_at>community_discord_appearance.observed_at`).bind(link.member_id,b.version,b.observedAt,now,b.member?b.boostingSince:null,JSON.stringify(assets),token,link.member_id,b.version)];
 const accepted=`EXISTS(SELECT 1 FROM community_discord_appearance WHERE member_id=? AND link_version=? AND observed_at=? AND sync_token=?) AND ${guard}`;
 const args=[link.member_id,b.version,b.observedAt,token,link.member_id,b.version];
 statements.push(env.DB.prepare(`DELETE FROM community_appearance_media WHERE member_id=? AND ${accepted}`).bind(link.member_id,...args));
 for(const m of media)statements.push(env.DB.prepare(`INSERT INTO community_appearance_media(key,member_id,link_version,kind,source_url) SELECT ?,?,?,?,? WHERE ${accepted}`).bind(m.key,link.member_id,b.version,m.kind,m.url,...args));
 const results=await env.DB.batch(statements);
 return !!results[0].meta.changes;
}

/** Same-origin opaque URLs keep Discord identifiers out of public profile payloads. */
export async function appearanceMedia(env:Env,key:string) {
 if(!/^[a-f0-9]{64}$/.test(key)||env.COMMUNITY_ENABLED!=='true')throw new HttpError(404,'not_found');
 const row=await env.DB.prepare(`SELECT m.source_url,m.member_id FROM community_appearance_media m JOIN discord_links l ON l.member_id=m.member_id AND l.version=m.link_version AND l.state='active' JOIN community_discord_appearance a ON a.member_id=l.member_id AND a.link_version=l.version AND a.verified_at>? WHERE m.key=?`).bind(Date.now()-86400000,key).first<{source_url:string;member_id:string}>();
 if(!row)throw new HttpError(404,'not_found');
 await assertNormalMember(env.DB,row.member_id);
 const url=new URL(row.source_url);
 if(url.origin!=='https://cdn.discordapp.com'||!/^\/(avatars|guilds|embed\/avatars|avatar-decoration-presets)\//.test(url.pathname))throw new HttpError(404,'not_found');
 // Workers supports manual/follow only. Reject all non-2xx responses below.
 const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(8000)});
 if(!response.ok||!response.headers.get('content-type')?.startsWith('image/png'))throw new HttpError(502,'community_media_unavailable');
 const reader=response.body!.getReader();let size=0;const chunks:Uint8Array[]=[];
 try {for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>2*1024*1024)throw new HttpError(502,'community_media_unavailable');chunks.push(value);}}finally{await reader.cancel();}
 const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 if(![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))throw new HttpError(502,'community_media_unavailable');
 return new Response(bytes,{headers:{'Content-Type':'image/png','Cache-Control':'private, max-age=300','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
}
