import { HttpError } from './types';
export type TransferCall=(path:string,body?:unknown,method?:string)=>Promise<Record<string,any>>;
export interface TransferBook { sourceId:string; isActive?:boolean; metadata:Record<string,any>; entries:Record<string,any>[] }
const string=(v:unknown)=>typeof v==='string'?v:'';
export function canonicalEntry(e:Record<string,any>,preservePriority=false):Record<string,any> {
 if(!e || typeof e.content!=='string' || typeof e.name!=='string')throw new HttpError(409,'sync_unsupported_content');
 return {...(preservePriority&&typeof e.priority==='number'?{priority:e.priority}:{}),name:e.name,content:e.content,keywords:e.keywords||[],secondaryKeywords:e.secondaryKeywords||[],category:e.category||'custom',triggerRegion:e.triggerRegion||'both',isEnabled:e.isEnabled!==false,isConstant:e.isConstant===true,matchOptions:e.matchOptions??null};
}
export function canonicalAsset(a:Record<string,any>) {
 return {rules:(a.rules||[]).map((r:any)=>({id:r.id,name:r.name,find:r.find,replace:r.replace,enabled:r.enabled!==false,
  // 規則裡 <style> 的寫法只在有的時候才放：沒有它的卡算出的快照雜湊跟以前一樣
  ...(['fengyue','tavern','mmd'].includes(r.cssDialect)?{cssDialect:r.cssDialect}:{})})),mountTrigger:string(a.mountTrigger),mountLayer:string(a.mountLayer),pageMode:a.pageMode==='sandbox'?'sandbox':'classic',
  // 首屏網頁與風月格式只在有的時候才放：沒有它們的卡算出的快照雜湊跟以前一樣
  ...(string(a.openingPage)?{openingPage:string(a.openingPage)}:{}),...(a.cardFormat==='fengyue'?{cardFormat:'fengyue'}:{}),
  ...(typeof a.cardCss==='string'&&(a.cardCss||(a.rules||[]).some((r:any)=>r.id==='hearthroom-fengyue-inner-css'))?{cardCss:a.cardCss,...(['fengyue','fengyue-v2','rili','tavern','mmd'].includes(a.cardCssDialect)?{cardCssDialect:a.cardCssDialect}:{})}:{}),
  // 開局呈現只在跟格式的預設不同時才放（風月預設開場網頁、其他預設開場白）：既有卡的快照雜湊不變
  ...(openingModeOverride(a)?{openingMode:openingModeOverride(a)}:{}),
  // 裝置權限只在有宣告時才放：沒宣告的卡雜湊不變
  ...(declaresMicrophone(a)?{permissions:['microphone']}:{})};
}
/** 這份作者資產有沒有宣告要用麥克風。 */
export const declaresMicrophone=(asset:unknown):boolean=>{const list=(asset as {permissions?:unknown}|null|undefined)?.permissions;return Array.isArray(list)&&list.includes('microphone');};
function openingModeOverride(a:Record<string,any>):string {
 const fallback=a.cardFormat==='fengyue'?'page':'greeting';
 return (a.openingMode==='page'||a.openingMode==='greeting')&&a.openingMode!==fallback?a.openingMode:'';
}
export function hasAsset(a:ReturnType<typeof canonicalAsset>) { return !!(a.rules.length||a.mountTrigger||a.pageMode==='sandbox'||a.openingPage||a.openingMode||a.cardCss||a.permissions); }
export async function readBooks(call:TransferCall,roleId:string,preserveExecution=false):Promise<TransferBook[]> {
 const bindings=await call(`/worldbook/bindings?roleId=${encodeURIComponent(roleId)}`);
 if(!Array.isArray(bindings.bindings))throw new HttpError(409,'sync_unsupported_content');
 const books:TransferBook[]=[];
 for(const b of bindings.bindings) {
  if(preserveExecution&&b.isActive===false)throw new HttpError(409,'sync_unsupported_content');
  if(typeof b.worldbookId!=='string')throw new HttpError(409,'sync_unsupported_content');
  const q=encodeURIComponent(b.worldbookId);
  const detail=await call(`/worldbook/detail?worldbookId=${q}`);
  const list=await call(`/worldbook/entry/list?worldbookId=${q}`);
  list.entries ??= list.list;
  if(typeof detail.name!=='string'||!Array.isArray(list.entries))throw new HttpError(409,'sync_unsupported_content');
  // Refuse a partial upstream page, never silently truncate a Lorebook.
  if(list.hasNextPage || (typeof list.total==='number'&&list.total>list.entries.length))throw new HttpError(409,'sync_unsupported_content');
  const tags=Array.isArray(detail.tags)?detail.tags:String(detail.tags||'').split(',').filter(Boolean);
  books.push({sourceId:b.worldbookId,...(b.isActive===false?{isActive:false}:{}),metadata:{name:detail.name,description:string(detail.description),iconUrl:string(detail.iconUrl),tags,language:string(detail.language),format:string(detail.format)},entries:list.entries.map((e:Record<string,any>)=>canonicalEntry(e,preserveExecution))});
 }
 return books;
}
