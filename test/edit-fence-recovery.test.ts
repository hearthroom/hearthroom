import {env} from 'cloudflare:test';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {resetDb,makeMember,role,GENERAL_RATING} from './helpers';
import {upsertCard} from '../src/cards';
import {policyOperationId,workPolicyCommandHash,workPolicyGateway} from '../src/work-policy';
import {reconcileWorkAccess} from '../src/work-reconcile';
import {beginHostedEdit} from '../src/hosting';
import {readOwnerVisibility} from '../src/work-sharing';
import {getCard} from '../src/cards';

beforeEach(resetDb);afterEach(()=>vi.restoreAllMocks());

// Production shape: an edit cancelled a pending update at Harbor (receipt epoch N+1),
// the review and permit were retired locally, but the request ended before the
// projection released the fence. The work stays 'changing' at epoch N.
async function interruptedEditCancel(account=10001,roleId='edit-cancel-fixture'){
 const memberId=await makeMember(account),draft=role({roleId,authorNumId:account});
 const work=crypto.randomUUID(),version=crypto.randomUUID(),approvedVersion=crypto.randomUUID(),permit=crypto.randomUUID(),submission=crypto.randomUUID();
 const now=Date.now();
 await env.DB.prepare('INSERT INTO works VALUES(?,?,?,?,?)').bind(work,memberId,'arkolink',draft.roleId,now).run();
 await upsertCard(env.DB,draft,now,{status:'approved'});
 const card=await env.DB.prepare('SELECT id FROM cards WHERE source_role_id=?').bind(draft.roleId).first<{id:number}>();
 await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE source_role_id=?').bind('approved-role',draft.roleId).run();
 const cancel=await policyOperationId('fence:'+work+':edit:'+submission);
 const command={workId:work,operationId:cancel,expectedEpoch:176,action:'cancel' as const,permitId:permit};
 await env.DB.prepare("INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id,sync_state,sync_operation_id) VALUES(?,'arkolink',?,'public',176,'none','approved-role','changing',?)").bind(work,draft.roleId,cancel).run();
 await env.DB.prepare("INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,rating,rating_answers,created_at) VALUES(?,?,?,?,?,'arkolink','G',?,?)").bind(version,work,memberId,crypto.randomUUID(),draft.roleId,JSON.stringify(GENERAL_RATING.answers),now-1000).run();
 await env.DB.prepare("INSERT INTO review_submissions(id,card_id,provider,source_role_id,kind,status,content_hash,submitted_at) VALUES(?,?,'arkolink',?,'update','pending',?,?)").bind(submission,card!.id,draft.roleId,'version:'+version,now-900).run();
 await env.DB.prepare('UPDATE hosting_versions SET submission_id=?,card_id=? WHERE version_id=?').bind(submission,card!.id,version).run();
 await env.DB.prepare("INSERT INTO work_publication_permits(version_id,operation_id,epoch,state) VALUES(?,?,176,'prepared')").bind(version,permit).run();
 // Local retirement that already committed before the interruption.
 await env.DB.prepare("UPDATE review_submissions SET status='superseded',decided_at=? WHERE id=?").bind(now-500,submission).run();
 await env.DB.prepare("UPDATE work_publication_permits SET state='cancelled' WHERE operation_id=?").bind(permit).run();
 const receipt={sourceRoleId:draft.roleId,workId:work,operationId:cancel,access:'public',restriction:'none',epoch:177,state:'complete',replayed:false};
 await env.DB.prepare("INSERT INTO visibility_operations(work_id,operation_id,root_operation_id,command,intent_hash,state,receipt,updated_at) VALUES(?,?,?,?,?,'complete',?,?)")
  .bind(work,cancel,cancel,JSON.stringify(command),await workPolicyCommandHash('arkolink',draft.roleId,command),JSON.stringify(receipt),now-400).run();
 void approvedVersion;
 return {work,draft,cancel,memberId};
}

it('reconcile releases the fence of a completed edit cancel',async()=>{
 const x=await interruptedEditCancel();
 vi.spyOn(workPolicyGateway,'change').mockRejectedValue(new Error('no new command expected'));
 vi.spyOn(workPolicyGateway,'operation').mockRejectedValue(new Error('no remote read expected'));
 const result=await reconcileWorkAccess({...env,HOSTING_SERVICE_KEY:'fixture-issuer'});
 expect(await env.DB.prepare('SELECT epoch,sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(x.work).first())
  .toEqual({epoch:177,sync_state:'complete',sync_operation_id:null});
 expect(result.pending).toBe(0);
});

function harborAt(x:{work:string;draft:{roleId:string}},epoch:number){
 vi.spyOn(workPolicyGateway,'change').mockRejectedValue(new Error('no new command expected'));
 vi.spyOn(workPolicyGateway,'operation').mockRejectedValue(new Error('no remote read expected'));
 vi.spyOn(workPolicyGateway,'owner').mockImplementation(async()=>({
  sourceRoleId:x.draft.roleId,workId:x.work,operationId:'',access:'public',restriction:'none',epoch,state:'complete',replayed:false,
  managed:true,approvedRoleId:'approved-role',policyRevision:'p'+epoch,approvalRevision:'a',revisionState:'changed',
  restorable:false,restoreReason:'content_changed',providerRestriction:'none',
  rewardRetention:{publicUntil:'2026-12-18T15:03:05Z',days:30,recoveryCredits:10000},
 }));
}
const fence=(work:string)=>env.DB.prepare('SELECT epoch,sync_state,sync_operation_id FROM managed_work_access WHERE work_id=?').bind(work).first();

it('a later save releases the fence the interrupted save left behind, and only that card',async()=>{
 const other=await interruptedEditCancel(10002,'other-author-card');
 const x=await interruptedEditCancel();harborAt(x,177);
 await beginHostedEdit(env.DB,x.memberId,x.draft.roleId,Date.now(),'arkolink',{...env,HOSTING_SERVICE_KEY:'fixture-issuer'});
 expect(await fence(x.work)).toEqual({epoch:177,sync_state:'complete',sync_operation_id:null});
 expect(await fence(other.work)).toMatchObject({epoch:176,sync_state:'changing'});
 await readOwnerVisibility({...env,HOSTING_SERVICE_KEY:'fixture-issuer'},x.draft.roleId,'author',await getCard(env.DB,x.draft.roleId,'arkolink'));
 expect(await fence(other.work)).toMatchObject({epoch:176,sync_state:'changing'});
});

it('the author sees submit_update again on a reward-locked public card',async()=>{
 const x=await interruptedEditCancel();harborAt(x,177);
 const view=await readOwnerVisibility({...env,HOSTING_SERVICE_KEY:'fixture-issuer'},x.draft.roleId,'author',await getCard(env.DB,x.draft.roleId,'arkolink'));
 expect(view.workVisibility).toMatchObject({syncState:'complete',access:'public',rewardRetention:{days:30}});
 expect(view.workVisibility.actions).toContain('submit_update');
 expect(view.workVisibility.actions).not.toContain('set_private');
 expect(view.workVisibility.actions).not.toContain('set_unlisted');
});

it('leaves an unconfirmed command fenced for its own recovery',async()=>{
 const x=await interruptedEditCancel();harborAt(x,177);
 await env.DB.prepare("UPDATE visibility_operations SET state='pending',receipt=NULL WHERE operation_id=?").bind(x.cancel).run();
 const view=await readOwnerVisibility({...env,HOSTING_SERVICE_KEY:'fixture-issuer'},x.draft.roleId,'author',await getCard(env.DB,x.draft.roleId,'arkolink'));
 expect(view.workVisibility.syncState).toBe('changing');
 expect(await fence(x.work)).toMatchObject({epoch:176,sync_state:'changing'});
});
