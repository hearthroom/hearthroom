import {afterEach,expect,it,vi} from 'vitest';
import {registerCard} from '../src/lib/api';
import {i18n} from '../src/lib/i18n';
import {configureProviderCompatibility} from '../src/lib/provider-compatibility';

const expected={policyRevision:'policy-revision-1',approvalRevision:'approval-revision-1'};
const submit=(role:string,fandom:string)=>registerCard(role,'fixture',false as any,[],'arkolink',fandom,undefined,expected);
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();configureProviderCompatibility(undefined,false);localStorage.clear();});

it.each([false,true])('reads the original receipt and consent when storage copy fails=%s',async copyFails=>{
 configureProviderCompatibility('previous-service',false);
 const role=copyFails?'quota-previous':'moved-previous';
 const operationId='original-publication-command';
 const oldKey=`hearthroom:publication:previous-service:${role}`;
 const currentKey=`hearthroom:publication:arkolink:${role}`;
 const original=JSON.stringify({operationId,intentHash:'0'.repeat(64),expected});
 localStorage.setItem(oldKey,operationId);
 localStorage.setItem(oldKey+':consent',original);
 const setItem=vi.fn(()=>{throw new DOMException('Full','QuotaExceededError');});
 if(copyFails){
  const storage=localStorage;
  vi.stubGlobal('localStorage',{getItem:storage.getItem.bind(storage),removeItem:storage.removeItem.bind(storage),setItem});
 }
 const fetcher=vi.fn(async(_url:string,init:RequestInit)=>{
  expect(init.method).toBe('GET');
  return Response.json({operation:{operationId,state:'pending'}});
 });
 vi.stubGlobal('fetch',fetcher);
 await expect(submit(role,'changed')).rejects.toMatchObject({code:'visibility_operation_conflict'});
 expect(fetcher).toHaveBeenCalledTimes(1);
 expect(fetcher.mock.calls[0][0]).toContain('/publication/operations/'+operationId);
 expect(localStorage.getItem((copyFails?oldKey:currentKey)+':consent')).toBe(original);
 if(copyFails)expect(setItem).toHaveBeenCalled();
 else expect(localStorage.getItem(oldKey+':consent')).toBeNull();
});

it('explains that a completed prior submission did not apply the changed intent, without losing the dialog or issuing another POST',async()=>{
 const fetcher=vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST')throw new TypeError('reply lost');
  return Response.json({operation:{operationId:localStorage.getItem('hearthroom:publication:arkolink:completed-recovery'),state:'complete'},card:{id:'100001'}});
 });vi.stubGlobal('fetch',fetcher);
 await expect(submit('completed-recovery','old')).rejects.toThrow();
 const key='hearthroom:publication:arkolink:completed-recovery',saved=localStorage.getItem(key);
 await expect(submit('completed-recovery','new')).rejects.toMatchObject({status:409,code:'publication_completed_different_intent',message:i18n.global.t('workspace.submitPreviousAccepted')});
 expect(fetcher).toHaveBeenCalledTimes(2);
 expect(localStorage.getItem(key)).toBe(saved);
 await expect(submit('completed-recovery','new')).rejects.toMatchObject({code:'publication_completed_different_intent'});
 expect(fetcher).toHaveBeenCalledTimes(3); // GET only; the old accepted operation stays authoritative.
});

it('directs another browser with no old key to edit and save when the server preparation still owns the work',async()=>{
 const posts:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='GET')return Response.json({error:'publication_operation_not_found',workVisibility:{...expected,syncState:'complete',actions:['submit_update']}},{status:404});
  posts.push(JSON.parse(String(init.body)).operationId);
  return Response.json({error:'hosting_preparation_unfinished'},{status:409});
 }));
 await expect(submit('different-browser-orphan','new')).rejects.toMatchObject({code:'hosting_preparation_unfinished',message:i18n.global.t('workspace.submitUnfinished')});
 await expect(submit('different-browser-orphan','new')).rejects.toMatchObject({code:'hosting_preparation_unfinished',message:i18n.global.t('workspace.submitUnfinished')});
 expect(posts).toHaveLength(2);expect(posts[1]).toBe(posts[0]);
});

it('keeps pending intent intact and explains the conflict after durable readback',async()=>{
 const fetcher=vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST')throw new TypeError('reply lost');
  return Response.json({operation:{operationId:localStorage.getItem('hearthroom:publication:arkolink:pending-recovery'),state:'pending'}});
 });vi.stubGlobal('fetch',fetcher);
 await expect(submit('pending-recovery','old')).rejects.toThrow();
 const key='hearthroom:publication:arkolink:pending-recovery',saved=localStorage.getItem(key);
 await expect(submit('pending-recovery','new')).rejects.toMatchObject({code:'visibility_operation_conflict',message:i18n.global.t('workspace.submitUnfinished')});
 expect(fetcher).toHaveBeenCalledTimes(2);expect(localStorage.getItem(key)).toBe(saved);
});

it('submits the current confirmed update after a missing stale operation, retaining the author’s form',async()=>{
 const role='obsolete-missing-operation';
 const current={policyRevision:'policy-revision-2',approvalRevision:'approval-revision-2'};
 const confirmed={updateKind:'major',updateNote:'本次確認新增章節與兩條支線的更新說明'} as const;
 const posts:Record<string,unknown>[]=[];
 const fetcher=vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='GET')return Response.json({error:'publication_operation_not_found',
   workVisibility:{...current,syncState:'complete',actions:['submit_update']}},{status:404});
  posts.push(JSON.parse(String(init.body)));
  if(posts.length===1)return Response.json({error:'visibility_operation_conflict'},{status:409});
  return Response.json({id:'100001',status:'approved'});
 });
 vi.stubGlobal('fetch',fetcher);
 await expect(submit(role,'old')).rejects.toMatchObject({code:'visibility_operation_conflict'});
 await expect(registerCard(role,'fixture',false as any,[],'arkolink','current',undefined,current,confirmed))
  .resolves.toMatchObject({id:'100001'});
 expect(posts).toHaveLength(2);
 expect(posts[1]).toMatchObject({roleId:role,fandom:'current',...confirmed,
  expectedPolicyRevision:current.policyRevision,expectedApprovalRevision:current.approvalRevision});
 expect(posts[1].operationId).not.toBe(posts[0].operationId);
 expect(localStorage.getItem(`hearthroom:publication:arkolink:${role}`)).toBeNull();
});

it.each(['newer-edit','pending-review'])('does not supersede an older operation when readback finds a %s',async situation=>{
 const role=`readback-${situation}-beats-confirmation`;
 const confirmed={...expected,policyRevision:'policy-revision-2'};
 const latest=situation==='newer-edit'?{...confirmed,policyRevision:'policy-revision-3'}:confirmed;
 const actions=situation==='pending-review'?['submit_update','cancel_review']:['submit_update'];
 const fetcher=vi.fn(async(_url:string,init:RequestInit)=>{
  if(init.method==='POST')return Response.json({error:'visibility_operation_conflict'},{status:409});
  return Response.json({error:'publication_operation_not_found',
   workVisibility:{...latest,syncState:'complete',actions}},{status:404});
 });
 vi.stubGlobal('fetch',fetcher);
 await expect(submit(role,'old')).rejects.toMatchObject({code:'visibility_operation_conflict'});
 const key=`hearthroom:publication:arkolink:${role}`,saved=localStorage.getItem(key);
 await expect(registerCard(role,'fixture',false as any,[],'arkolink','current',undefined,confirmed))
  .rejects.toMatchObject({code:'visibility_operation_conflict'});
 expect(fetcher.mock.calls.map(([,init])=>init.method)).toEqual(['POST','GET']);
 expect(localStorage.getItem(key)).toBe(saved);
});

it('uses a newer operation saved by another tab before attempting to recover',async()=>{
 const role='other-tab-recovery';
 const key=`hearthroom:publication:arkolink:${role}`;
 const confirmed={...expected,policyRevision:'policy-revision-2'};
 const newerOperation='newer-other-tab-operation';
 const fetcher=vi.fn(async(url:string,init:RequestInit)=>{
  if(init.method==='POST')return Response.json({error:'visibility_operation_conflict'},{status:409});
  if(url.endsWith('/'+newerOperation))return Response.json({operation:{operationId:newerOperation,state:'pending'}});
  return Response.json({error:'publication_operation_not_found',
   workVisibility:{...confirmed,syncState:'complete',actions:['submit_update']}},{status:404});
 });
 vi.stubGlobal('fetch',fetcher);
 await expect(submit(role,'old')).rejects.toMatchObject({code:'visibility_operation_conflict'});
 localStorage.setItem(key,newerOperation);
 localStorage.setItem(key+':consent',JSON.stringify({operationId:newerOperation,intentHash:'0'.repeat(64),expected:confirmed}));
 await expect(registerCard(role,'fixture',false as any,[],'arkolink','current',undefined,confirmed))
  .rejects.toMatchObject({code:'visibility_operation_conflict',message:i18n.global.t('workspace.submitUnfinished')});
 expect(fetcher.mock.calls.map(([,init])=>init.method)).toEqual(['POST','GET']);
 expect(fetcher.mock.calls[1][0]).toContain('/publication/operations/'+newerOperation);
 expect(localStorage.getItem(key)).toBe(newerOperation);
});

it('preserves a newer receipt written by another tab while this submission returns',async()=>{
 const role='settled-other-tab-receipt';
 const key=`hearthroom:publication:arkolink:${role}`;
 const newerOperation='newer-from-other-tab';
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  expect(init.method).toBe('POST');
  localStorage.setItem(key,newerOperation);
  localStorage.setItem(key+':consent',JSON.stringify({operationId:newerOperation,intentHash:'0'.repeat(64),expected}));
  return Response.json({id:'100001'});
 }));
 await expect(submit(role,'old')).resolves.toMatchObject({id:'100001'});
 expect(localStorage.getItem(key)).toBe(newerOperation);
 expect(JSON.parse(localStorage.getItem(key+':consent')!).operationId).toBe(newerOperation);
});

it('keeps the server length details and clears a definitely rejected new intent so a revised submission can start fresh',async()=>{
 const length={persona:2000,constantWorldbook:1000,total:3000,required:3001,remaining:1,eligible:false,welcome:99};
 const posts:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  expect(init.method).toBe('POST');posts.push(JSON.parse(String(init.body)).operationId);
  return Response.json({error:'review_length_insufficient',detail:{reviewLength:length}},{status:400});
 }));
 await expect(submit('length-refusal','old')).rejects.toMatchObject({status:400,code:'review_length_insufficient',reviewLength:length});
 expect(localStorage.getItem('hearthroom:publication:arkolink:length-refusal')).toBeNull();
 await expect(submit('length-refusal','revised')).rejects.toMatchObject({code:'review_length_insufficient'});
 expect(posts).toHaveLength(2);expect(posts[0]).not.toBe(posts[1]);
});

it('translates preset_tag_required and clears the operation fence so retry after adding a preset tag gets a new operationId',async()=>{
 const posts:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  expect(init.method).toBe('POST');posts.push(JSON.parse(String(init.body)).operationId);
  return Response.json({error:'preset_tag_required',detail:{field:'roleTag'}},{status:400});
 }));
 await expect(submit('preset-tag-refusal','old')).rejects.toMatchObject({status:400,code:'preset_tag_required',message:i18n.global.t('error.presetTagRequired')});
 expect(localStorage.getItem('hearthroom:publication:arkolink:preset-tag-refusal')).toBeNull();
 await expect(submit('preset-tag-refusal','revised')).rejects.toMatchObject({code:'preset_tag_required'});
 expect(posts).toHaveLength(2);expect(posts[0]).not.toBe(posts[1]);
});


it('starts a fresh publication operation after a concurrent R18 downgrade rejection', async () => {
 const posts:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
  expect(init.method).toBe('POST');
  posts.push(JSON.parse(String(init.body)).operationId);
  return posts.length===1
   ? Response.json({error:'rating_r18_locked',reason:'reviewer'},{status:409})
   : Response.json({id:'123456',status:'pending'});
 }));
 const role='r18-blocked';
 const general={version:1,topics:{},other:'other.none'};
 const adult={...general,other:'other.under18'};
 const register=(answers:typeof general)=>registerCard(role,'fixture',answers,[],'arkolink',undefined,undefined,expected);
 await expect(register(general)).rejects.toMatchObject({status:409,code:'rating_r18_locked',reason:'reviewer'});
 expect(localStorage.getItem('hearthroom:publication:arkolink:'+role)).toBeNull();
 await expect(register(adult)).resolves.toMatchObject({status:'pending'});
 expect(posts).toHaveLength(2);
 expect(posts[0]).not.toBe(posts[1]);
});
