import { NOT_REVIEWER_DELETED, reviewerHiddenSources } from "./reviewer-card-visibility";
import {loadMine,mineCache,type MineAccess,type MineFilter,type MineResult} from './mine';
import {type Env,HttpError} from './types';
import {upstream,type MyRole,type ProviderIdentity} from './upstream';
import {quotaFor} from './quota';
import {readOwnerVisibilities} from './work-sharing';
import type {WorkAccess} from './work-policy';
import {statusAmong} from './review';
import { DEFAULT_PROVIDER } from './providers';


// A filter sees the whole catalog in bounded batches before slicing a page. Raw
// inventory may be cached; current author permissions and review facts never are.
export async function loadSharingMine(env:Env,token:string,me:ProviderIdentity,opts:{page:number;pageSize:number;fresh:boolean;filter:MineFilter;q?:string;access?:MineAccess;deviceHash?:string|null}):Promise<MineResult>{
 const account=me.accountNumId;
 if(!opts.access){
  const result=await loadMine({...env,WORK_SHARING_ENABLED:'false'},token,me,{...opts,provider:DEFAULT_PROVIDER});
  const projections=await readOwnerVisibilities(env,result.body.items.map(r=>r.roleId),token,{allowUnconfirmedFirstBind:true});
  return {...result,body:{...result.body,items:result.body.items.map(r=>({...r,...(projections.get(r.roleId)!.access==='unlisted'?{rating:null}:{}),workVisibility:projections.get(r.roleId)!,draftChanged:projections.get(r.roleId)!.draftChanged}))}};
 }
 const cache=await caches.open(mineCache.namespace);
 const key=new Request(`https://personae.internal/me/${DEFAULT_PROVIDER}/${account}/sharing-inventory?q=${encodeURIComponent(opts.q??'')}`);
 const cached=opts.fresh?undefined:await cache.match(key);
 const source:MineResult['source']=cached?'hit':opts.fresh?'bypass':'miss';
 const all:MyRole[]=cached?await cached.json():[];
 if(!cached){
  const seen=new Set<string>();
  for(let page=1;;page++){
   const catalog=await upstream.fetchMyRoles(env,token,page,100,DEFAULT_PROVIDER,opts.q??'');
   for(const r of catalog.items){if(seen.has(r.roleId))throw new HttpError(503,'visibility_provider_unavailable');seen.add(r.roleId);}
   all.push(...catalog.items);
   if(!catalog.hasNext)break;
   if(!catalog.items.length)throw new HttpError(503,'visibility_provider_unavailable');
  }
  // Keep one complete inventory so an expired page cannot be mixed with a warm one.
  // A catalog that cannot be stored can still be filtered for this request.
  await cache.put(key,Response.json(all,{headers:{'Cache-Control':'max-age=60'}})).catch(()=>{});
 }
 const hidden=await reviewerHiddenSources(env.DB,DEFAULT_PROVIDER,all.map(r=>r.roleId));
 const visible=all.filter(r=>!hidden.has(r.roleId));
 const [projections,submitted,quota]=await Promise.all([
  readOwnerVisibilities(env,visible.map(r=>r.roleId),token),
  env.DB.prepare(`SELECT c.source_role_id FROM cards c WHERE c.provider='${DEFAULT_PROVIDER}' AND c.author_num_id=? AND ${NOT_REVIEWER_DELETED("c.id")} AND
   (c.approved_version_id IS NOT NULL OR (c.status='approved' AND c.registered_at>0)
    OR EXISTS(SELECT 1 FROM card_registrations r WHERE r.provider=c.provider AND r.source_role_id=c.source_role_id)
    OR EXISTS(SELECT 1 FROM review_submissions s WHERE s.provider=c.provider AND s.card_id=c.id)
    OR EXISTS(SELECT 1 FROM hosting_versions v CROSS JOIN review_submissions s ON s.id=v.submission_id AND s.provider=v.provider
      WHERE v.provider=c.provider AND v.source_role_id=c.source_role_id AND v.submission_id IS NOT NULL))`).bind(account).all<{source_role_id:string}>(),
  quotaFor(env.DB,me,Date.now(),DEFAULT_PROVIDER,opts.deviceHash),
 ]);
 const registered=new Set(submitted.results.map(r=>r.source_role_id));
 const wanted=(access:WorkAccess)=>!opts.access||(opts.access==='nonpublic'?access!=='public':access===opts.access);
 const rows=visible.filter(r=>wanted(projections.get(r.roleId)!.access)
  &&(opts.filter==='listed'?registered.has(r.roleId):opts.filter==='unlisted'?!registered.has(r.roleId):true));
 const offset=(opts.page-1)*opts.pageSize;
 const page=rows.slice(offset,offset+opts.pageSize);
 // 重新審核中（審核員發起）不在 Harbor 的可見性裡，只在本站：這一頁照樣補上，不帶理由與發起人
 const review=await statusAmong(env.DB,page.map(r=>r.roleId));
 const items=page.map(({contentHash:_,...r})=>{
  const workVisibility=projections.get(r.roleId)!;
  return {...r,...(workVisibility.access==='unlisted'?{rating:null}:{}),registered:registered.has(r.roleId),workVisibility,draftChanged:workVisibility.draftChanged,...(review.get(r.roleId)?.reReview?{reReview:true}:{})};
 });
 return {source,body:{items,total:rows.length,registeredTotal:registered.size,quota,page:opts.page,pageSize:opts.pageSize,hasNext:offset+opts.pageSize<rows.length}};
}
