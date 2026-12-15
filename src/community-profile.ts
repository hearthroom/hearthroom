import { memberProfile } from './members';
import { imageReferenced } from './blog';
import { HttpError, type Env } from './types';
import { preservesOriginalAnimation } from './avatar-animation';
import { AVATAR_MAX_BYTES } from '../shared/avatar';
import { TIP_LINKS_MAX, parseTipLink } from '../shared/tip-links';
import { isProfileCover } from '../shared/profile-covers';
import { deleteAlternateCoverObjects } from './alternate-cover';

const RASTER_TYPES = new Set(['image/jpeg','image/png','image/webp','image/gif','image/apng']);

async function avatarCache(url: string, key: string) {
 const cache = await caches.open('hearthroom-public-avatars-v1').catch(() => undefined);
 return {cache, cacheKey: new URL('/v1/avatars/' + key, url).href};
}

export async function publicAvatar(env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, url: string, handle: string, file: string) {
 const key = `${handle}/${file}`;
 const {cache, cacheKey} = await avatarCache(url, key);
 const cached = await cache?.match(cacheKey).catch(() => undefined);
 if (cached) return cached;
 const visible = await env.DB.prepare(`SELECT 1 FROM members m
   WHERE m.handle=? AND m.avatar_key=? AND m.account_class='normal'
   AND NOT EXISTS (SELECT 1 FROM legacy_account_fence f WHERE f.handle=m.handle)`)
   .bind(handle,key).first();
 if(!visible)throw new HttpError(404,'avatar not found');
 const image=await env.AVATARS?.get(key);
 if(!image)throw new HttpError(404,'avatar not found');
 const contentType=file.endsWith('.gif')?'image/gif':file.endsWith('.png')?'image/png':'image/webp';
 const response = new Response(image.body,{headers:{'Content-Type':contentType,'Cache-Control':'public, max-age=300','X-Content-Type-Options':'nosniff'}});
 if (cache) ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
 return response;
}

/** Durable cleanup includes failed uploads; a live profile object or a blog image a post still references is never collected. */
export async function cleanAvatars(env:Env, now=Date.now()) {
 if(!env.AVATARS)return;
 const rows=await env.DB.prepare(`SELECT key FROM avatar_cleanup WHERE delete_after<=? AND NOT EXISTS (SELECT 1 FROM members WHERE avatar_key=avatar_cleanup.key)
  AND NOT (key LIKE 'blog/%' AND ${imageReferenced('avatar_cleanup.key')})
  AND NOT (key LIKE 'alternate-covers/%' AND (
    EXISTS (SELECT 1 FROM card_numbers WHERE cover_alternate_key=substr(avatar_cleanup.key,18))
    OR EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=substr(avatar_cleanup.key,18))))
  LIMIT 50`).bind(now).all<{key:string}>();
 for(const {key} of rows.results) {
  try {
   if(key.startsWith('alternate-covers/'))await deleteAlternateCoverObjects(env.AVATARS,key);
   else await env.AVATARS.delete(key);
   await env.DB.prepare('DELETE FROM avatar_cleanup WHERE key=?').bind(key).run();
  }
  catch { /* Keep the durable task for the next scheduled run. */ }
 }
}

/**
 * 打賞連結：沒送這個欄位＝不改（舊版客戶端只送名字與簡介，不能因此把連結清空）；
 * 送了就整包取代。每一條都要是認得的平台個人頁，存標準網址而不是原文。
 */
export function normalizeTipLinks(input:unknown):string[]|undefined {
 if(input===undefined||input===null)return undefined;
 let list=input;
 if(typeof list==='string'){try{list=JSON.parse(list);}catch{throw new HttpError(400,'tipLinks_invalid');}}
 if(!Array.isArray(list)||list.some(v=>typeof v!=='string'))throw new HttpError(400,'tipLinks_invalid');
 const urls:string[]=[];
 for(const raw of list as string[]){
  if(!raw.trim())continue;
  const parsed=parseTipLink(raw);
  if(!parsed.ok)throw new HttpError(400,'tipLinks_invalid');
  if(!urls.includes(parsed.link.url))urls.push(parsed.link.url);
 }
 if(urls.length>TIP_LINKS_MAX)throw new HttpError(400,'tipLinks_invalid');
 return urls;
}

export async function saveCommunityProfile(env:Env, memberId:string, request:Request) {
 let name:unknown, bio:unknown, tips:unknown, cover:unknown, file:File|null=null, remove=false;
 if(request.headers.get('Content-Type')?.startsWith('multipart/form-data')) {
  const form=await request.formData().catch(()=>{throw new HttpError(400,'profile_invalid')});
  name=form.get('displayName');bio=form.get('bio')??'';tips=form.get('tipLinks');cover=form.get('cover')??undefined;remove=form.get('removeAvatar')==='true';
  const image=form.get('avatar');
  if(image!==null) {if(!(image instanceof File))throw new HttpError(400,'avatar_invalid');file=image;}
 } else {
  const input=await request.json().catch(()=>{throw new HttpError(400,'profile_invalid')}) as Record<string,unknown>;
  if(!input || 'avatarUrl' in input)throw new HttpError(400,'profile_invalid');
  name=input.displayName;bio=input.bio??'';tips=input.tipLinks;cover=input.cover;
 }
 if(typeof name!=='string'||!name.trim()||name.trim().length>60||typeof bio!=='string'||bio.trim().length>500)throw new HttpError(400,'profile_invalid');
 if(file&&remove)throw new HttpError(400,'avatar_invalid');
 const tipLinks=normalizeTipLinks(tips);
 // 封面只收目錄裡的場景；空字串是「不用封面」，不帶這欄的舊客戶端不動它
 if(cover!==undefined&&cover!==''&&!isProfileCover(cover))throw new HttpError(400,'cover_invalid');
 const prior=await env.DB.prepare('SELECT handle,avatar_key,avatar_url FROM members WHERE id=?').bind(memberId).first<{handle:string;avatar_key:string;avatar_url:string}>();
 if(!prior)throw new HttpError(404,'member not found');
 let key=remove?'':prior.avatar_key;
 let url=remove?'':prior.avatar_url;
 if(file) {
  if(!file.size||file.size>AVATAR_MAX_BYTES||!RASTER_TYPES.has(file.type))throw new HttpError(400,'avatar_invalid');
  if(!env.AVATARS||!env.IMAGES)throw new HttpError(503,'avatar_unavailable');
  let output:ArrayBuffer;
  let contentType='image/webp', extension='webp';
  try {
   const info=await env.IMAGES.info(file.stream());
   if(!RASTER_TYPES.has(info.format)||!('width' in info)||info.width*info.height>40_000_000)throw new Error('invalid image');
   const bytes=await file.arrayBuffer();
   if(preservesOriginalAnimation(bytes,info.format)) {
    // APNG is not guaranteed to survive the image transformation service.
    // Preserve animated rasters byte-for-byte; <img> supplies the visual crop.
    output=bytes;contentType=info.format==='image/apng'?'image/png':info.format;
    extension=contentType.slice('image/'.length);
   } else {
    const transformed=await env.IMAGES.input(file.stream()).transform({width:512,height:512,fit:'cover'}).output({format:'image/webp',quality:80,anim:true});
    output=await transformed.response().arrayBuffer();
   }
  }catch {throw new HttpError(400,'avatar_invalid');}
  key=`${prior.handle}/${crypto.randomUUID()}.${extension}`;url=`/v1/avatars/${key}`;
  // Register before R2 writes so interrupted requests leave a collectable object.
  await env.DB.prepare('INSERT INTO avatar_cleanup(key,delete_after) VALUES (?,?)').bind(key,Date.now()+3600000).run();
  try {await env.AVATARS.put(key,output,{httpMetadata:{contentType}});}
  catch {throw new HttpError(503,'avatar_unavailable');}
 }
 const updated=await env.DB.prepare(`UPDATE members SET display_name=?,bio=?,avatar_url=?,avatar_key=?,tip_links=COALESCE(?,tip_links),cover=COALESCE(?,cover),profile_edited_at=? WHERE id=? AND avatar_key=?`).bind(name.trim(),bio.trim(),url,key,tipLinks?JSON.stringify(tipLinks):null,typeof cover==='string'?cover:null,Date.now(),memberId,prior.avatar_key).run();
 if(!updated.meta.changes)throw new HttpError(409,'profile_changed');
 if(prior.avatar_key && prior.avatar_key!==key) {
  // Evict locally after the compare-and-swap. Other locations expire within 300s.
  const {cache, cacheKey} = await avatarCache(request.url, prior.avatar_key);
  await cache?.delete(cacheKey).catch(() => undefined);
  await env.DB.prepare('INSERT OR REPLACE INTO avatar_cleanup(key,delete_after) VALUES (?,?)').bind(prior.avatar_key,0).run();
 }
 if(file||remove)await env.DB.prepare("UPDATE community_appearance_preferences SET avatar_source='site' WHERE member_id=?").bind(memberId).run();
 await cleanAvatars(env);
 return memberProfile(env.DB,memberId);
}
