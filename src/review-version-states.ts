import {Hono} from 'hono';
import {assertHostingServiceKey} from './members';
import {DEFAULT_PROVIDER} from './providers';
import {type Env,HttpError} from './types';

/** 一次最多問幾張卡，跟 Harbor 那邊的分批一致。 */
const MAX_SOURCES=50;
/** 同步送審的封存幾秒就完成；超過這個時間還停在 preparing 的是沒收尾的舊單，不算送審中。 */
const PREPARING_MS=10*60_000;

interface Row {
 source_role_id:string;hosted_revision_id:string|null;state:string|null;created_at:number|null;
 public_role_id:string|null;queued:number;flipping:number;
}

/**
 * Harbor 在作者刪素材前來問：這幾張卡有哪些版本還在等審核、哪一版正公開、哪些曾經核可。
 * Harbor 只知道封存過哪些版本，退件的和排隊中的在它那邊長得一樣。只收發行方金鑰，只回版本編號。
 */
export function reviewVersionStatesRoutes(){
 const app=new Hono<{Bindings:Env}>();
 app.post('/internal/review/version-states',async c=>{
  c.header('Cache-Control','private, no-store');
  assertHostingServiceKey(c);
  const body=await c.req.json<{sourceRoleIds?:unknown}>().catch(()=>null);
  const ids=body?.sourceRoleIds;
  if(!Array.isArray(ids)||!ids.length||ids.length>MAX_SOURCES||!ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=128))throw new HttpError(400,'invalid_param');
  const sources=[...new Set(ids as string[])];
  const {results}=await c.env.DB.prepare(`SELECT w.source_role_id,v.hosted_revision_id,v.state,v.created_at,k.approved_hosted_role_id AS public_role_id,
    EXISTS(SELECT 1 FROM hosting_seal_jobs j WHERE j.version_id=v.version_id AND j.state='queued') AS queued,
    -- 改判單待審時，版本列還在原本那張駁回單上（0152）
    EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=v.card_id AND s.flip_of=v.submission_id AND s.status='pending') AS flipping
   FROM works w LEFT JOIN hosting_versions v ON v.work_id=w.id
   LEFT JOIN cards k ON k.provider=w.source_provider AND k.source_role_id=w.source_role_id AND k.status='approved'
   WHERE w.source_provider=? AND w.source_role_id IN (SELECT value FROM json_each(?))`)
   .bind(DEFAULT_PROVIDER,JSON.stringify(sources)).all<Row>();
  const items=new Map(sources.map(id=>[id,{sourceRoleId:id,pendingRoleIds:[] as string[],approvedRoleIds:[] as string[],publicRoleId:null as string|null,sealing:false}]));
  const now=Date.now();
  for(const row of results){
   const item=items.get(row.source_role_id);
   if(!item)continue;
   item.publicRoleId=row.public_role_id;
   if(row.queued||(row.state==='preparing'&&now-(row.created_at??0)<PREPARING_MS))item.sealing=true;
   if(!row.hosted_revision_id)continue;
   if(row.state==='pending'||row.flipping)item.pendingRoleIds.push(row.hosted_revision_id);
   if(row.state==='approved')item.approvedRoleIds.push(row.hosted_revision_id);
  }
  return c.json({items:[...items.values()]});
 });
 return app;
}
