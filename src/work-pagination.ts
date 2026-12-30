import {listCardRowsByIds,decorateCardRows,listCardIds,toDiscoveryCard,type CardRow,type ListOptions} from './cards';
import {listCardSocial} from './card-quality';
import {hostingKey} from './hosting';
import {type Env,HttpError} from './types';
import {filterPublicRows,WORK_READ_BUDGET,type VisibilityReadSurface} from './work-read';
import { DEFAULT_PROVIDER } from './providers';
import { boardGameTags } from './game-votes';


type Position={raw:number;trail:number[];randomSeed?:number};
interface Cursor extends Position {rank:number;binding:string;expires:number}
export interface PublicCandidates {version:1;ids:string[];rawOffset:number;more:boolean;total:number|null;filtered:boolean;partial?:boolean}
const encoder=new TextEncoder();
const base64=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
async function key(env:Env):Promise<CryptoKey|null>{
 const secret=hostingKey(env,DEFAULT_PROVIDER);if(!secret)return null;
 const hash=await crypto.subtle.digest('SHA-256',encoder.encode('hearthroom-visibility-cursor-v1:'+secret));
 return crypto.subtle.importKey('raw',hash,'AES-GCM',false,['encrypt','decrypt']);
}
async function bindingOf(url:string,adult:boolean,context:string,legacy=false):Promise<string>{
 const parsed=new URL(url);for(const field of ['offset','cursor','lang',...(legacy?[]:['nsfw'])])parsed.searchParams.delete(field);parsed.searchParams.sort();
 // Effective adult permission below already binds access. Cookie and bearer callers
 // may express that same permission with different nsfw request flags.
 const hash=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify([parsed.pathname,parsed.search,adult,context])));
 return base64(new Uint8Array(hash));
}
async function encode(env:Env,value:Cursor):Promise<string|undefined>{
 const secret=await key(env);if(!secret)return undefined;
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},secret,encoder.encode(JSON.stringify(value)));
 return base64(new Uint8Array([...iv,...new Uint8Array(ciphertext)]));
}
async function decode(env:Env,token:string):Promise<Cursor>{
 if(token.length>8192||!/^[A-Za-z0-9_-]+$/.test(token))throw new Error('invalid');
 const secret=await key(env);if(!secret)throw new Error('unavailable');
 const bytes=Uint8Array.from(atob(token.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
 const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},secret,bytes.slice(12));
 return JSON.parse(new TextDecoder().decode(plain)) as Cursor;
}

/** Only call with a server-generated page from the verified response cache. */
export async function bindCachedFirstPage(env:Env,body:string,binding:string):Promise<string|null>{
 try{
  const page=JSON.parse(body) as {nextCursor?:string};
  if(!page.nextCursor)return body;
  const cursor=await decode(env,page.nextCursor);
  if(cursor.expires<=Date.now())return null;
  if(cursor.binding===binding)return body;
  const nextCursor=await encode(env,{...cursor,binding});
  return nextCursor?JSON.stringify({...page,nextCursor}):null;
 }catch{return null;}
}

export async function publicPosition(env:Env,url:string,rank:number,adult:boolean,context=''):Promise<Position&{binding:string}>{
 const parsed=new URL(url),binding=await bindingOf(url,adult,context),token=parsed.searchParams.get('cursor');
 const randomSeed=parsed.searchParams.get('sort')==='random'?crypto.getRandomValues(new Uint32Array(1))[0]%2147483646+1:undefined;
 if(!token)return {raw:rank,trail:[],binding,...(randomSeed?{randomSeed}:{})};
 try{
  const value=await decode(env,token);
  const valid=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=2_000_000;
  const matchingBinding=value.binding===binding||value.binding===await bindingOf(url,adult,context,true);
  if(!matchingBinding||value.rank!==rank||value.expires<Date.now()||!valid(value.raw)||!Array.isArray(value.trail)||value.trail.length>500||!value.trail.every(valid)||(value.randomSeed!==undefined&&(!Number.isSafeInteger(value.randomSeed)||value.randomSeed<1||value.randomSeed>2147483646)))throw new Error('invalid');
  return {...value,binding,...(randomSeed?{randomSeed:value.randomSeed??randomSeed}:{})};
 }catch{throw new HttpError(400,'invalid_cursor');}
}
export async function publicCandidates(env:Env,opts:ListOptions,rawOffset:number):Promise<PublicCandidates>{
 const filtered=!!(opts.gameOnly||opts.favoritedBy!==undefined||opts.followedBy!==undefined||opts.q||opts.fandom||opts.tags?.length||opts.tagGroups?.length||opts.authorMemberId!==undefined||opts.since!==undefined||opts.maxRating);
 // publicCandidatePage always returns total=null when any managed work exists;
 // skip the full-zone COUNT(*) up front instead of computing and discarding it.
 const managedRow=!filtered?await env.DB.prepare('SELECT EXISTS(SELECT 1 FROM managed_work_access) AS has_managed').first<{has_managed:number}>():null;
 const skipCount=managedRow?.has_managed===1;
 const result=await listCardIds(env.DB,{...opts,limit:WORK_READ_BUDGET,offset:rawOffset,skipCount});
 return {version:1,ids:result.rows.map(r=>String(r.id)),rawOffset,more:result.hasNext,total:result.total,filtered,...(result.partial?{partial:true}:{})};
}
export function parsePublicCandidates(body:string):PublicCandidates|null{
 try{
  const value=JSON.parse(body) as PublicCandidates;
  return value?.version===1&&Array.isArray(value.ids)&&value.ids.length<=WORK_READ_BUDGET&&value.ids.every(id=>typeof id==='string')&&Number.isSafeInteger(value.rawOffset)&&typeof value.more==='boolean'?value:null;
 }catch{return null;}
}
export async function publicCandidatePage(env:Env,candidates:PublicCandidates,position:Position&{binding:string},opts:{limit:number;offset:number;lang:string;allowNsfw:boolean;surface?:VisibilityReadSurface;ctx?:Pick<ExecutionContext,'waitUntil'>;onSocial?:(layer:string)=>void},source:ListOptions){
 if(candidates.rawOffset!==position.raw)throw new HttpError(503,'visibility_provider_unavailable');
 const proven:{row:CardRow;raw:number}[]=[],seen=new Set<string>();
 // Limit the delay to the first public batch, before collecting visible rows.
 let restartRetry=opts.surface&&opts.surface!=='list'?undefined:{used:false};
 let batch=candidates;
 for(;;){
  // Candidate IDs may outlive a card's outage extension inside the public cache.
  const result=await listCardRowsByIds(env.DB,batch.ids,source);
  const found=new Map(result.filter(r=>r.status==='approved'&&!r.board_hidden&&!r.public_blocked).map(r=>[String(r.id),r]));
  const ordered=batch.ids.map(id=>found.get(id)).filter((r):r is CardRow=>!!r&&(opts.allowNsfw||r.rating!=='R'));
  const visible=await filterPublicRows(env,ordered,opts.surface??'list',undefined,restartRetry);
  restartRetry=undefined;
  const positions=new Map(batch.ids.map((id,i)=>[id,batch.rawOffset+i+1]));
  for(const row of visible.rows){
   const id=String(row.id);if(seen.has(id))continue;seen.add(id);
   proven.push({row,raw:positions.get(id)!});
  }
  if(proven.length>opts.limit||!batch.more||batch.partial)break;
  if(!batch.ids.length)throw new HttpError(503,'visibility_provider_unavailable');
  batch=await publicCandidates(env,source,batch.rawOffset+batch.ids.length);
 }
 const rows=proven.slice(0,opts.limit).map(p=>p.row),hasNext=!batch.partial&&proven.length>opts.limit;
 const managed=await env.DB.prepare('SELECT 1 FROM managed_work_access LIMIT 1').first();
 const nextRaw=rows.length?proven[rows.length-1].raw:position.raw;
 const common={binding:position.binding,expires:Date.now()+60*60*1000,...(position.randomSeed?{randomSeed:position.randomSeed}:{})};
 const nextCursor=hasNext?await encode(env,{...common,raw:nextRaw,rank:opts.offset+opts.limit,trail:[...position.trail,position.raw]}):undefined;
 if(hasNext&&nextRaw!==opts.offset+opts.limit&&!nextCursor)throw new HttpError(503,'visibility_provider_unavailable');
 const previousCursor=position.trail.length?await encode(env,{...common,raw:position.trail.at(-1)!,rank:Math.max(0,opts.offset-opts.limit),trail:position.trail.slice(0,-1)}):undefined;
 const presented=await decorateCardRows(env.DB,rows);
 const [social,gameTags]=await Promise.all([listCardSocial(env,presented,opts),source.gameOnly?boardGameTags(env.DB,presented,opts.allowNsfw):undefined]);
 return {items:presented.map(r=>({...toDiscoveryCard(r,opts.lang,true,social?.[String(r.id)]),...(source.profilePinIds?.includes(String(r.id))?{pinned:true}:{}),...(gameTags?{gameTags:gameTags.get(String(r.id))??[]}:{})})),total:managed||candidates.filtered&&hasNext?null:candidates.total,hasNext,limit:opts.limit,offset:opts.offset,...(batch.partial?{partial:true}:{}),...(nextCursor?{nextCursor}:{}),...(previousCursor?{previousCursor}:{})};
}

