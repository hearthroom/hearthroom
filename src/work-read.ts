/// <reference lib="es2024.promise" />

import {excludedAuthorKeys,testCardIdsForRows} from './test-accounts';
import {sourceViewTalkCount,type CardRow,type AccessRow,type AccessPolicy} from './cards';
import { DEFAULT_PROVIDER, openApiBaseOf } from './providers';
import {hostingKey} from './hosting';
import {type Env,HttpError} from './types';
import type {ManagedWork,WorkAccess,WorkRestriction} from './work-policy';
import {upstream} from './upstream';
import {bumpOp} from './ops-metrics';
import {boardCache} from './board-cache';
import {scheduleAggregateProofShadow} from './aggregate-proof-shadow';
import {aggregateProofPeriod,decodeAggregateExclusions,MAX_AGGREGATE_EXCLUSIONS,readScheduledAggregateProof,type AggregateProof} from './scheduled-aggregate-proof';
import {AggregateProofD1ScanError,AggregateProofExpired,AggregateProofRevisionChanged,VisibilityProviderUnavailable,type ReadFailureReason} from './work-read-failures';

export type VisibilityReadSurface='list'|'detail'|'social'|'library'|'metadata'|'aggregate';
async function observeRead<T>(env:Env,surface:VisibilityReadSurface,read:()=>Promise<T>,allowed:(result:T)=>boolean):Promise<T>{
 try{
  const result=await read();await bumpOp(env.DB,'visibility_read',surface,allowed(result)?'allow':'denied');return result;
 }catch(error){await bumpOp(env.DB,'visibility_read',surface,'unavailable');throw error;}
}

export const WORK_READ_BUDGET=200;
export interface WorkReadIdentity {sourceRoleId:string;workId:string;targetRoleId:string}
export interface CurrentWorkRead extends WorkReadIdentity {
 managed:boolean;access:WorkAccess|'';restriction:WorkRestriction|'';epoch:number;
 shareRoleId:string;approvedRoleId:string;targetReadable:boolean;listed:boolean;
 requiresReview?:boolean;sourceLive?:boolean;providerRestriction?:'none'|'takedown';
}
const keyOf=(item:WorkReadIdentity)=>JSON.stringify([item.sourceRoleId,item.workId,item.targetRoleId]);

// This response is current authority, never an operation receipt or cache entry.
// A missing, duplicate or mismatched identity makes the entire check unavailable.
class ReadFailure extends Error {
 constructor(readonly reason:ReadFailureReason,readonly retryable=false,readonly restartLike=false){super(reason);}
}
function transportFailure(error:unknown):ReadFailure{
 const timeout=error instanceof Error&&['TimeoutError','AbortError'].includes(error.name);
 return new ReadFailure(timeout?'timeout':'transport',true,!timeout);
}
async function policyAttempt(env:Env,key:string,items:WorkReadIdentity[]):Promise<CurrentWorkRead[]>{
 let response:Response;
 try{
  response=await fetch(`${openApiBaseOf(env,DEFAULT_PROVIDER)}/open/v1/hosting/work-access/batch`,{
   method:'POST',headers:{'X-Hosting-Key':key,'Content-Type':'application/json'},body:JSON.stringify({items}),
   redirect:'manual',signal:AbortSignal.timeout(3000),
  });
 }catch(error){throw transportFailure(error);}
 if(!response.ok){
  await response.body?.cancel().catch(()=>{});
  throw new ReadFailure(response.status>=500?'http_5xx':response.status===429?'http_429':response.status>=400?'http_4xx':'http_other',response.status>=500,[502,503,504].includes(response.status));
 }
 let body:{items?:CurrentWorkRead[]}|null;
 try{body=await response.json();}catch(error){
  if(error instanceof SyntaxError)throw new ReadFailure('invalid_response');
  throw transportFailure(error);
 }
 if(!body||!Array.isArray(body.items)||body.items.length!==items.length)throw new ReadFailure('invalid_response');
 const expected=new Set(items.map(keyOf));
 for(const item of body.items){
  if(!item||!expected.delete(keyOf(item))||typeof item.managed!=='boolean'||!Number.isSafeInteger(item.epoch)||item.epoch<0
   ||typeof item.targetReadable!=='boolean'||typeof item.listed!=='boolean'||typeof item.shareRoleId!=='string'||typeof item.approvedRoleId!=='string'
   ||(item.requiresReview!==undefined&&typeof item.requiresReview!=='boolean')
   ||(item.sourceLive!==undefined&&typeof item.sourceLive!=='boolean')
   ||(item.providerRestriction!==undefined&&!['none','takedown'].includes(item.providerRestriction))
   ||(item.managed&&(!['private','unlisted','public'].includes(item.access)||!['none','delisted','suspended'].includes(item.restriction)||item.epoch<1)))throw new ReadFailure('invalid_response');
 }
 if(expected.size)throw new ReadFailure('invalid_response');
 const found=new Map(body.items.map(item=>[keyOf(item),item]));
 return items.map(item=>found.get(keyOf(item))!);
}
type RestartRetry = { used:boolean };
const RESTART_RETRY_MS=8000;
const MAX_QUICK_FAILURE_MS=1000;

async function recordPolicyRetry(env:Env,attempt:number,outcome:'recovered'|'exhausted'){
 if(!attempt)return;
 await bumpOp(env.DB,'visibility_provider_retry','public_batch',outcome);
 if(attempt===2)await bumpOp(env.DB,'visibility_provider_retry','public_batch_delayed',outcome);
}

export async function readCurrentWorkPolicies(env:Env,items:WorkReadIdentity[],restartRetry?:RestartRetry):Promise<CurrentWorkRead[]>{
 if(!items.length)return [];
 if(items.length>WORK_READ_BUDGET)throw new HttpError(503,'visibility_read_budget_exceeded');
 const key=hostingKey(env,DEFAULT_PROVIDER);
 const started=performance.now();
 let initialWasQuick=false;
 for(let attempt=0;attempt<3;attempt++){
  const attemptStarted=performance.now();
  try{
   if(!key)throw new ReadFailure('missing_key');
   const result=await policyAttempt(env,key,items);
   await recordPolicyRetry(env,attempt,'recovered');
   return result;
  }catch(error){
   const failure=error instanceof ReadFailure?error:new ReadFailure('invalid_response');
   const quick=failure.restartLike&&performance.now()-attemptStarted<=MAX_QUICK_FAILURE_MS;
   await bumpOp(env.DB,'visibility_provider_failure',attempt===2?'delayed':attempt===1?'retry':'initial',failure.reason);
   if(attempt===0&&failure.retryable){
    initialWasQuick=quick;
    await new Promise(resolve=>setTimeout(resolve,100));
    continue;
   }
   const elapsed=performance.now()-started;
   if(attempt===1&&restartRetry&&!restartRetry.used&&initialWasQuick&&quick&&elapsed<RESTART_RETRY_MS){
    // Spread the final attempt across isolates as the API comes back.
    restartRetry.used=true;
    await new Promise(resolve=>setTimeout(resolve,RESTART_RETRY_MS+Math.floor(Math.random()*400)-elapsed));
    continue;
   }
   await recordPolicyRetry(env,attempt,'exhausted');
   throw new VisibilityProviderUnavailable(failure.reason);
  }
 }
 throw new HttpError(503,'visibility_provider_unavailable');
}

export async function localWorkPolicies(env:Env,rows:Pick<CardRow,'source_role_id'|'provider'>[]):Promise<Map<string,ManagedWork>>{
 const sources=[...new Set(rows.filter(row=>row.provider===DEFAULT_PROVIDER).map(row=>row.source_role_id))];
 if(sources.length>WORK_READ_BUDGET)throw new HttpError(503,'visibility_read_budget_exceeded');
 if(!sources.length)return new Map();
 return readLocalUpstreamPolicies(env.DB,sources);
}

// Callers supply unique source IDs. Drive the existing unique index from those
// IDs directly so D1 does not materialize a second list for the IN subquery.
export async function readLocalUpstreamPolicies(db:D1Database,uniqueSources:readonly string[]):Promise<Map<string,ManagedWork>>{
 const result=await db.prepare(`SELECT p.* FROM json_each(?) j
  CROSS JOIN managed_work_access p ON p.provider='${DEFAULT_PROVIDER}' AND p.source_role_id=j.value`)
  .bind(JSON.stringify(uniqueSources)).all<ManagedWork>();
 return new Map(result.results.map(policy=>[policy.source_role_id,policy]));
}

export type PublicVisibilityRow = Pick<CardRow, 'id'|'provider'|'author_num_id'|'source_role_id'|'status'|'board_hidden'|'public_blocked'|'provider_public_blocked'|'approved_hosted_role_id'|'rating'>;
type PublicVisibilityPolicy = Pick<ManagedWork, 'work_id'|'epoch'|'access'|'restriction'|'sync_state'|'moderation_revision'|'confirmed_moderation_revision'>;

// Legacy rows retain their original contract until explicit enrollment. Once
// enrolled, both the durable D1 fence and current PG policy constrain discovery.
export async function filterPublicRows<T extends PublicVisibilityRow>(env:Env,rows:T[],surface:VisibilityReadSurface='list',preloadedExcluded?:ReadonlySet<string>,restartRetry?:RestartRetry):Promise<{rows:T[];checked:boolean}>{
 return observeRead(env,surface,()=>publicRows(env,rows,preloadedExcluded,restartRetry),result=>result.rows.length===rows.length);
}
async function publicRows<T extends PublicVisibilityRow>(env:Env,rows:T[],preloadedExcluded?:ReadonlySet<string>,restartRetry?:RestartRetry,joinedPolicies?:ReadonlyMap<string,PublicVisibilityPolicy>):Promise<{rows:T[];checked:boolean;denied:T[]}>{
 if(rows.length>WORK_READ_BUDGET)throw new HttpError(503,'visibility_read_budget_exceeded');
 const hidden=await testCardIdsForRows(env.DB,rows,preloadedExcluded,env.proofShadowDb);
 rows=rows.filter(r=>!hidden.has(String(r.id))&&!r.provider_public_blocked);
 const local=joinedPolicies??await localWorkPolicies(env,rows);
 const candidates=rows.filter(row=>{
  const p=local.get(row.source_role_id);
  return p&&row.status==='approved'&&!row.board_hidden&&!row.public_blocked&&p.access==='public'&&p.restriction==='none'
   &&p.sync_state==='complete'&&p.moderation_revision===p.confirmed_moderation_revision;
 });
 const identities=candidates.map(row=>({sourceRoleId:row.source_role_id,workId:local.get(row.source_role_id)!.work_id,targetRoleId:row.approved_hosted_role_id??row.source_role_id}));
 const alreadyDelayed=restartRetry?.used;
 const current=await readCurrentWorkPolicies(env,identities,restartRetry);
 if(!alreadyDelayed&&restartRetry?.used)await verifyLocalVisibilityAfterRestart(env,rows,local);
 const allowed=new Set<string>();
 const denied:T[]=[];
 candidates.forEach((row,index)=>{
  const p=local.get(row.source_role_id)!,r=current[index];
  // An older epoch or a missing policy cannot establish a current denial.
  if(!r.managed||r.epoch<p.epoch)return;
  if(r.access==='public'&&r.restriction==='none'&&r.targetReadable&&r.listed&&r.shareRoleId===identities[index].targetRoleId)
   allowed.add(String(row.id));
  else denied.push(row);
 });
 return {rows:rows.filter(row=>!local.has(row.source_role_id)||allowed.has(String(row.id))),checked:local.size>0,denied};
}

function primaryVisibilityDb(env:Env):D1Database {
 const raw=env.proofShadowDb??env.DB;
 return typeof raw.withSession==='function'?raw.withSession('first-primary') as unknown as D1Database:raw;
}

// The delayed authority call can span a local policy change. Confirm the
// candidate snapshot on primary before letting the response use it.
async function verifyLocalVisibilityAfterRestart(env:Env,rows:PublicVisibilityRow[],local:ReadonlyMap<string,PublicVisibilityPolicy>){
 const db=primaryVisibilityDb(env);
 const {results}=await db.prepare(`SELECT id,provider,author_num_id,source_role_id,status,board_hidden,
   public_blocked,provider_public_blocked,approved_hosted_role_id,rating FROM cards WHERE id IN (SELECT value FROM json_each(?))`)
  .bind(JSON.stringify(rows.map(row=>String(row.id)))).all<PublicVisibilityRow>();
 const latest=new Map(results.map(row=>[String(row.id),row]));
 const latestPolicies=await localWorkPolicies({...env,DB:db},rows);
 const hidden=await testCardIdsForRows(db,rows);
 const gate=(row:PublicVisibilityRow)=>[row.provider,row.author_num_id,row.source_role_id,row.status,
   row.board_hidden,row.public_blocked,row.provider_public_blocked??0,row.approved_hosted_role_id,row.rating];
 const policyGate=(policy?:PublicVisibilityPolicy)=>policy&&[policy.work_id,policy.epoch,policy.access,
   policy.restriction,policy.sync_state,policy.moderation_revision,policy.confirmed_moderation_revision];
 if(hidden.size||rows.some(row=>{
  const fresh=latest.get(String(row.id));
  return !fresh||JSON.stringify(gate(row))!==JSON.stringify(gate(fresh))
    ||JSON.stringify(policyGate(local.get(row.source_role_id)))!==JSON.stringify(policyGate(latestPolicies.get(row.source_role_id)));
 }))throw new HttpError(503,'visibility_sync_pending');
}

export async function revalidateBoardBody(env:Env,body:string):Promise<string>{
 const value=JSON.parse(body) as {items?:{id:string;roleId:string}[];total?:number|null};
 if(!Array.isArray(value.items)||value.items.length>WORK_READ_BUDGET)throw new HttpError(503,'visibility_read_budget_exceeded');
 if(!value.items.length)return body;
 const ids=value.items.map(item=>String(item.id));
 const result=await env.DB.prepare("SELECT * FROM cards WHERE id IN(SELECT value FROM json_each(?)) AND status='approved' AND board_hidden=0 AND public_blocked=0 AND provider_public_blocked=0")
  .bind(JSON.stringify(ids)).all<CardRow>();
 const visible=await filterPublicRows(env,result.results);
 const current=new Map(visible.rows.map(row=>[String(row.id),row.approved_hosted_role_id??row.source_role_id]));
 const items=value.items.filter(item=>current.get(String(item.id))===item.roleId);
 return JSON.stringify({...value,items,...(visible.checked||items.length!==value.items.length?{total:null}:{})});
}

// Only a complete, identity-matched authority response may remove an individual
// contribution. Unknown candidates still prevent publishing the entire proof.
function recordAggregateExclusions(
 rows: readonly PublicVisibilityRow[],
 result: {rows: readonly PublicVisibilityRow[];denied: readonly PublicVisibilityRow[]},
 excludedCardIds: number[],
) {
 if(result.rows.length+result.denied.length!==rows.length)throw new HttpError(503,'visibility_sync_pending');
 for(const row of result.denied){
  const id=Number(row.id);
  if(!Number.isSafeInteger(id)||id<=0)throw new HttpError(503,'visibility_sync_pending');
  excludedCardIds.push(id);
 }
 if(excludedCardIds.length>MAX_AGGREGATE_EXCLUSIONS)throw new HttpError(503,'visibility_read_budget_exceeded');
}

async function aggregateExclusions(db:D1Database,source:'request'|'scheduled',ids:number[]):Promise<number[]>{
 if(ids.length)await bumpOp(db,'aggregate_proof_exclusions',source,'confirmed',ids.length);
 return ids.sort((a,b)=>a-b);
}

// Fetch five Provider batches per D1 round trip and verify up to five batches
// concurrently (staying under Workers' 6-connection limit while keeping the
// independent 200-identity limit on each authority check).
const AGGREGATE_BATCH_CONCURRENCY=5;
const AGGREGATE_PAGE_SIZE=AGGREGATE_BATCH_CONCURRENCY*WORK_READ_BUDGET;

async function checkAggregateRevision(env:Env,revision:number,wrapD1Error:boolean):Promise<void>{
 let current:{revision:number}|null;
 try{current=await primaryVisibilityDb(env).prepare('SELECT revision FROM moderation_clock WHERE id=1').first<{revision:number}>();}
 catch(cause){
  if(wrapD1Error)throw new AggregateProofD1ScanError('Public aggregate revision read failed',{cause});
  throw cause;
 }
 if(!current)throw new HttpError(503,'visibility_sync_pending');
 if(current.revision!==revision)throw new AggregateProofRevisionChanged(current.revision);
}

async function runAggregateWave(
 batches:(PublicVisibilityRow&PublicVisibilityPolicy)[][],
 runBatch:(batch:(PublicVisibilityRow&PublicVisibilityPolicy)[],restartRetry?:RestartRetry)=>Promise<{rows:(PublicVisibilityRow&PublicVisibilityPolicy)[];checked:boolean;denied:(PublicVisibilityRow&PublicVisibilityPolicy)[]}>,
 excludedCardIds:number[],
 restartRetry?:RestartRetry,
):Promise<void>{
 const results=await Promise.allSettled(batches.map((batch,i)=>runBatch(batch,i===0?restartRetry:undefined)));
 // If batch 0 recovered after a Provider restart window, sibling batches in the
 // same wave did not get a delayed retry; re-verify only transient Provider failures.
 if(restartRetry?.used&&results[0]?.status==='fulfilled'){
  const retryIndices:number[]=[];
  for(let i=1;i<results.length;i++){
   const outcome=results[i]!;
   if(outcome.status==='rejected'&&outcome.reason instanceof VisibilityProviderUnavailable)retryIndices.push(i);
  }
  if(retryIndices.length){
   const retried=await Promise.all(retryIndices.map(i=>runBatch(batches[i]!)));
   retryIndices.forEach((index,pos)=>{results[index]={status:'fulfilled',value:retried[pos]!};});
  }
 }
 for(let i=0;i<results.length;i++){
  const outcome=results[i]!;
  if(outcome.status==='rejected')throw outcome.reason;
  recordAggregateExclusions(batches[i]!,outcome.value,excludedCardIds);
 }
}

export async function provePublicAggregates(env:Env,zone?:string,revision?:number):Promise<number[]>{
 const excludedCardIds:number[]=[];
 let after=0;
 let excluded:Set<string>|undefined;
 // A delayed check in a later batch would age the earlier batches' proof.
 const restartRetry=revision===undefined?undefined:{used:false};
 for(;;){
  let result:D1Result<PublicVisibilityRow&PublicVisibilityPolicy>;
  try{
   result=await env.DB.prepare(`SELECT c.id,c.provider,c.author_num_id,c.source_role_id,c.status,c.board_hidden,c.public_blocked,c.provider_public_blocked,c.approved_hosted_role_id,c.rating,
    p.work_id,p.epoch,p.access,p.restriction,p.sync_state,p.moderation_revision,p.confirmed_moderation_revision FROM managed_work_access p JOIN cards c
   ON c.provider=p.provider AND c.source_role_id=p.source_role_id
   WHERE p.access='public' AND p.restriction='none' AND p.sync_state='complete'
   AND p.moderation_revision=p.confirmed_moderation_revision AND c.status='approved' AND c.board_hidden=0 AND c.public_blocked=0 AND c.provider_public_blocked=0
   ${zone?"AND c.zone IN (?, 'all')":''} AND c.id>? ORDER BY c.id LIMIT ?`)
    .bind(...(zone?[zone]:[]),after,AGGREGATE_PAGE_SIZE).all<PublicVisibilityRow&PublicVisibilityPolicy>();
   if(result.results.length&&!excluded)excluded=await excludedAuthorKeys(env.DB);
  }catch(cause){throw new AggregateProofD1ScanError('Public aggregate candidate read failed',{cause});}
  const batches:(PublicVisibilityRow&PublicVisibilityPolicy)[][]=[];
  for(let index=0;index<result.results.length;index+=WORK_READ_BUDGET){
   batches.push(result.results.slice(index,index+WORK_READ_BUDGET));
  }
  for(let waveStart=0;waveStart<batches.length;waveStart+=AGGREGATE_BATCH_CONCURRENCY){
   const wave=batches.slice(waveStart,waveStart+AGGREGATE_BATCH_CONCURRENCY);
   await runAggregateWave(wave,(batch,retry)=>{
    const joinedPolicies=new Map(batch.filter(row=>row.provider===DEFAULT_PROVIDER).map(row=>[row.source_role_id,row]));
    return observeRead(env,'aggregate',
     ()=>publicRows(env,batch,excluded,retry,joinedPolicies),
     checked=>checked.rows.length===batch.length);
   },excludedCardIds,after===0&&waveStart===0?restartRetry:undefined);
   if(revision!==undefined&&waveStart+AGGREGATE_BATCH_CONCURRENCY<batches.length)await checkAggregateRevision(env,revision,true);
  }
  if(result.results.length<AGGREGATE_PAGE_SIZE)break;
  // Abort early before reading the next D1 page if moderation_clock moved mid-scan.
  if(revision!==undefined)await checkAggregateRevision(env,revision,true);
  after=Number(result.results.at(-1)!.id);
 }
 // Confirm that the joined policies still cover the whole proof when publishing it.
 // A change while any batch was in flight must invalidate every waiter.
 if(revision!==undefined)await checkAggregateRevision(env,revision,true);
 return aggregateExclusions(env.DB,'request',excludedCardIds);
}

export const AGGREGATE_RESPONSE_TTL_SECONDS = 30;
export const AGGREGATE_PROOF_MIN_REMAINING_MS = 5_000;
const AGGREGATE_PROOF_MS = AGGREGATE_RESPONSE_TTL_SECONDS * 1000;
const aggregateProofsInFlight = new Map<string, Promise<AggregateProof>>();
const SCHEDULED_PROOF_ROW_LIMIT = 10_000;

/** One compact D1 read, followed by bounded Provider checks for the entire catalog. */
export async function proveScheduledPublicCatalog(env:Env,revision:number,deadline:number):Promise<number[]>{
 const db=primaryVisibilityDb(env) as D1Database;
 const result=await db.prepare(`
   SELECT c.id,c.provider,c.author_num_id,c.source_role_id,c.status,c.board_hidden,c.public_blocked,c.provider_public_blocked,c.approved_hosted_role_id,c.rating,
     p.work_id,p.epoch,p.access,p.restriction,p.sync_state,p.moderation_revision,p.confirmed_moderation_revision
   FROM managed_work_access p JOIN cards c ON c.provider=p.provider AND c.source_role_id=p.source_role_id
   WHERE p.access='public' AND p.restriction='none' AND p.sync_state='complete'
     AND p.moderation_revision=p.confirmed_moderation_revision
     AND c.status='approved' AND c.board_hidden=0 AND c.public_blocked=0 AND c.provider_public_blocked=0
   LIMIT ?
 `).bind(SCHEDULED_PROOF_ROW_LIMIT+1).all<PublicVisibilityRow&PublicVisibilityPolicy>();
 if(result.results.length>SCHEDULED_PROOF_ROW_LIMIT)throw new HttpError(503,'visibility_read_budget_exceeded');
 if(!result.results.length)return [];
 const excludedCardIds:number[]=[];
 const excluded=await excludedAuthorKeys(db);
 const batches:(PublicVisibilityRow&PublicVisibilityPolicy)[][]=[];
 for(let index=0;index<result.results.length;index+=WORK_READ_BUDGET){
  batches.push(result.results.slice(index,index+WORK_READ_BUDGET));
 }
 for(let waveStart=0;waveStart<batches.length;waveStart+=AGGREGATE_BATCH_CONCURRENCY){
  if(Date.now()>=deadline)throw new HttpError(503,'visibility_provider_unavailable');
  const wave=batches.slice(waveStart,waveStart+AGGREGATE_BATCH_CONCURRENCY);
  await runAggregateWave(wave,(batch,retry)=>{
   const joined=new Map(batch.filter(row=>row.provider===DEFAULT_PROVIDER).map(row=>[row.source_role_id,row]));
   return publicRows({...env,DB:db},batch,excluded,retry,joined);
  },excludedCardIds,waveStart===0?{used:false}:undefined);
  if(waveStart+AGGREGATE_BATCH_CONCURRENCY<batches.length)await checkAggregateRevision(env,revision,false);
 }
 await checkAggregateRevision(env,revision,false);
 return aggregateExclusions(env.DB,'scheduled',excludedCardIds);
}

async function cachedProof(cache:Cache,key:Request|string,ttl:number,minRemainingMs=0):Promise<AggregateProof|null>{
 const stored=await cache.match(key);
 if(!stored)return null;
 const expiresAt=Number(stored.headers.get('X-Proof-Expires-At'));
 const now=Date.now();
 if(!Number.isSafeInteger(expiresAt)||expiresAt<=now+minRemainingMs||expiresAt>now+ttl)return null;
 const excludedCardIds=decodeAggregateExclusions(await stored.text());
 return excludedCardIds===null?null:{expiresAt,excludedCardIds};
}

/** A successful catalog proof can be shared by the aggregate routes in one zone. */
export async function proveCachedPublicAggregates(
 env:Env,ctx:Pick<ExecutionContext,'waitUntil'>,requestUrl:string,zone:string|undefined,revision:number,
):Promise<AggregateProof & {hit:boolean;scheduled?:boolean;shared?:boolean}>{
 const period=aggregateProofPeriod(env);
 const url=new URL('/__aggregate-proof',requestUrl);
 url.searchParams.set('zone',zone??'all');
 url.searchParams.set('revision',String(revision));
 const key=new Request(url);
 const scheduledKey=new URL('/__aggregate-proof/scheduled',requestUrl);
 scheduledKey.searchParams.set('revision',String(revision));
 scheduledKey.searchParams.set('period',String(period));
 let cache:Cache|undefined;
 try{
  cache=await caches.open(`${boardCache.namespace}-aggregate-proof-v2`);
  if(period){
   const scheduled=await cachedProof(cache,scheduledKey.toString(),period,AGGREGATE_PROOF_MIN_REMAINING_MS);
   if(scheduled!==null)return {...scheduled,hit:true,scheduled:true};
  }
  const zoned=await cachedProof(cache,key,AGGREGATE_PROOF_MS,AGGREGATE_PROOF_MIN_REMAINING_MS);
  if(zoned!==null)return {...zoned,hit:true};
 }catch{console.warn('Public aggregate proof cache read unavailable');}
 const saveProof=async(proofKey:Request|string,proof:AggregateProof)=>{
  const usable=proof.expiresAt-Date.now()-AGGREGATE_PROOF_MIN_REMAINING_MS;
  if(!cache||usable<1000)return;
  const entry=new Response(JSON.stringify(proof.excludedCardIds),{headers:{
   'Cache-Control':`public, max-age=${Math.floor(usable/1000)}`,
   'X-Proof-Expires-At':String(proof.expiresAt),
  }});
  await cache.put(proofKey,entry).catch(()=>{console.warn('Public aggregate proof cache write unavailable');});
 };
 const scheduled=await readScheduledAggregateProof(env.DB,revision,period,AGGREGATE_PROOF_MIN_REMAINING_MS);
 if(scheduled!==null){
  ctx.waitUntil(saveProof(scheduledKey.toString(),scheduled));
  return {...scheduled,hit:true,scheduled:true};
 }

 // Only the initiating request performs I/O. Other requests in the same
 // isolate receive the expiry of that proof, never a cached failure.
 const proofKey = key.url;
 const pending = aggregateProofsInFlight.get(proofKey);
 if(pending){
  const proof=await pending;
  if(proof.expiresAt<=Date.now())throw new AggregateProofExpired(false);
  return {...proof,hit:true,shared:true};
 }

 // Expiration starts before the first authority batch. A slow or out-of-order
 // cache write cannot extend the life of permissions that were checked earlier.
 const startedAt=Date.now();
 const expiresAt=startedAt+AGGREGATE_PROOF_MS;
 // Use a native settlement gate for cross-request waiters. The producer's
 // D1 and Cache API operations stay in its own Worker request context.
 const gate=Promise.withResolvers<AggregateProof>();
 aggregateProofsInFlight.set(proofKey,gate.promise);
 ctx.waitUntil((async()=>{
  try{
   const authority=provePublicAggregates(env,zone,revision);
   scheduleAggregateProofShadow(env,ctx,{requestUrl,zone,revision,startedAt,expiresAt,authority});
   const excludedCardIds=await authority;
   if(expiresAt<=Date.now())throw new AggregateProofExpired(false);
   const proof={expiresAt,excludedCardIds};
   gate.resolve(proof);
   await saveProof(key,proof);
  }catch(err){
   gate.reject(err);
  }finally{
   aggregateProofsInFlight.delete(proofKey);
  }
 })());
 return {...await gate.promise,hit:false};
}

export interface CurrentCardAccess {
 managed:boolean;access:WorkAccess;reachable:boolean;indexable:boolean;shareRoleId:string;
}

// An unlisted link shares the latest saved source, rather than the last review
// snapshot. This is a presentation projection: publication dates, social data
// and the durable card identity are never rewritten by a read.
export async function unlistedCardRow(env:Env,row:CardRow):Promise<CardRow>{
 const role=await upstream.fetchRole(env,row.source_role_id,DEFAULT_PROVIDER);
 if(role.roleId!==row.source_role_id||role.authorNumId!==row.author_num_id)throw new HttpError(503,'visibility_provider_unavailable');
 return {...row,approved_hosted_role_id:row.source_role_id,status:'unlisted',rating:null,rating_descriptors:null,
  talk_num:sourceViewTalkCount(row,role.talkNum),
  names:JSON.stringify(role.names),summaries:JSON.stringify(role.summaries),tags:JSON.stringify(role.tags),
  zone:role.zone,background_url:role.backgroundUrl,share_image_url:role.shareImageUrl??null,
  landscape_url:role.backgroundLandscapeUrl??null,slug:role.slug??null,
  fandom:role.fandom??'',fandom_qid:null,fandom_labels:null,fandom_key:'',featured_at:null};
}

export async function currentCardAccess(env:Env,row:AccessRow,surface:VisibilityReadSurface='detail',policy?:AccessPolicy|null):Promise<CurrentCardAccess>{
 const joined=policy===undefined ? undefined : new Map(policy ? [[row.source_role_id,policy]] : []);
 return observeRead(env,surface,async()=> (await cardsAccess(env,[row],joined)).get(String(row.id))!,result=>result.reachable);
}
export async function currentCardsAccess(env:Env,rows:CardRow[],surface:VisibilityReadSurface='library'):Promise<Map<string,CurrentCardAccess>>{
 return observeRead(env,surface,()=>cardsAccess(env,rows),result=>[...result.values()].every(r=>r.reachable));
}
async function cardsAccess(env:Env,rows:AccessRow[],joined?:ReadonlyMap<string,AccessPolicy>):Promise<Map<string,CurrentCardAccess>>{
 const policies=joined??await localWorkPolicies(env,rows),out=new Map<string,CurrentCardAccess>();
 const candidates:AccessRow[]=[];
 const hidden=await testCardIdsForRows(env.DB,rows,undefined,env.proofShadowDb);
 for(const row of rows){
  if(hidden.has(String(row.id))||row.provider_public_blocked){out.set(String(row.id),{managed:true,access:'private',reachable:false,indexable:false,shareRoleId:''});continue;}
  const p=policies.get(row.source_role_id);
  if(!p){
   if(row.status==='unlisted'&&!row.public_blocked){candidates.push(row);continue;}
   out.set(String(row.id),{managed:false,access:row.status==='approved'?'public':'unlisted',reachable:row.status==='approved'&&!row.public_blocked,indexable:row.status==='approved'&&!row.public_blocked&&!row.board_hidden,shareRoleId:row.approved_hosted_role_id??row.source_role_id});continue;
  }
  if(p.access==='private'||p.restriction==='suspended'||row.public_blocked){out.set(String(row.id),{managed:true,access:p.access,reachable:false,indexable:false,shareRoleId:''});continue;}
  if(p.sync_state!=='complete'||p.moderation_revision!==p.confirmed_moderation_revision)throw new HttpError(503,'visibility_sync_pending');
  candidates.push(row);
 }
 const targets=candidates.map(row=>({sourceRoleId:row.source_role_id,workId:policies.get(row.source_role_id)?.work_id??'00000000-0000-0000-0000-000000000000',targetRoleId:!policies.has(row.source_role_id)||policies.get(row.source_role_id)!.access==='unlisted'?row.source_role_id:row.approved_hosted_role_id??row.source_role_id}));
 const current=await readCurrentWorkPolicies(env,targets);
 for(const [i,row] of candidates.entries()){
  const p=policies.get(row.source_role_id),r=current[i];
  if(!p){
   if(r.managed||r.targetReadable&&r.shareRoleId!==row.source_role_id)throw new HttpError(503,'visibility_sync_pending');
   out.set(String(row.id),{managed:false,access:'unlisted',reachable:r.targetReadable,indexable:false,shareRoleId:r.shareRoleId});continue;
  }
  const denied={managed:true,access:p.access,reachable:false,indexable:false,shareRoleId:''};
  if(!r.managed||r.epoch<p.epoch)throw new HttpError(503,'visibility_provider_unavailable');
  if(r.access==='private'){out.set(String(row.id),{...denied,access:'private'});continue;}
  if(r.restriction==='suspended'){out.set(String(row.id),denied);continue;}
  if(r.access!==p.access||r.shareRoleId!==targets[i].targetRoleId)throw new HttpError(503,'visibility_sync_pending');
  out.set(String(row.id),{managed:true,access:p.access,reachable:r.targetReadable,indexable:r.targetReadable&&r.listed&&p.access==='public'&&p.restriction==='none'&&!row.board_hidden&&row.status==='approved',shareRoleId:r.shareRoleId});
 }
 return out;
}
