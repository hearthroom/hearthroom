vi.mock('../src/lib/work-visibility-capability',async()=>{const {ref}=await import('vue');return {useWorkVisibilityCapability:()=>ref(true)};});
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createVisibilityController } from '../src/lib/visibility-controller';
import { configureProviderCompatibility } from '../src/lib/provider-compatibility';
import type { WorkVisibility } from '../src/lib/work-visibility';
import { VisibilityError } from '../src/lib/work-visibility';
const mocks=vi.hoisted(()=>({read:vi.fn(),change:vi.fn(),operation:vi.fn()}));
vi.mock('../src/lib/work-visibility',async original=>({...await original<typeof import('../src/lib/work-visibility')>(),fetchWorkVisibility:mocks.read,changeWorkVisibility:mocks.change,fetchVisibilityOperation:mocks.operation}));
export const policy=(extra:Partial<WorkVisibility>={}):WorkVisibility=>({access:'private',effectiveAccess:'owner',review:'none',update:'none',everPublic:false,revisionState:'unknown',restorable:false,restoreReason:'no_approval',draftChanged:false,restriction:'none',policyRevision:'1',approvalRevision:'0',actions:['set_private','set_unlisted','submit_review'],syncState:'complete',...extra});
const setup=()=>createVisibilityController({id:'source',provider:'arkolink',actor:'22',token:async()=> 'token'});
beforeEach(()=>{vi.clearAllMocks();localStorage.clear();configureProviderCompatibility("previous-service",false);mocks.read.mockResolvedValue({workVisibility:policy()});});
afterEach(()=>vi.unstubAllGlobals());
it('does not issue a new visibility command when the old receipt cannot be copied',async()=>{
 const old={operationId:'previous',targetAccess:'unlisted',expectedPolicyRevision:'1',expectedApprovalRevision:'0'};
 const oldKey='hr.visibility.v1:previous-service:22:source';
 localStorage.setItem(oldKey,JSON.stringify(old));
 const storage=localStorage;
 const setItem=vi.fn(()=>{throw new DOMException('Full','QuotaExceededError');});
 vi.stubGlobal('localStorage',{getItem:storage.getItem.bind(storage),removeItem:storage.removeItem.bind(storage),setItem});
 mocks.operation.mockResolvedValue({operation:{operationId:old.operationId,state:'pending'}});
 const c=setup();await c.load();await c.apply('unlisted');
 expect(c.phase.value).toBe('pending');
 expect(mocks.operation.mock.calls[0][1]).toBe(old.operationId);
 expect(mocks.change).not.toHaveBeenCalled();
 expect(setItem).toHaveBeenCalled();
 expect(localStorage.getItem(oldKey)).toBe(JSON.stringify(old));
});
it('keeps a different previous operation when the current receipt settles',async()=>{
 const previous={operationId:'unresolved-previous',targetAccess:'unlisted',expectedPolicyRevision:'1',expectedApprovalRevision:'0'};
 const current={...previous,operationId:'settled-current'};
 const oldKey='hr.visibility.v1:previous-service:22:source';
 const currentKey='hr.visibility.v1:arkolink:22:source';
 localStorage.setItem(oldKey,JSON.stringify(previous));
 localStorage.setItem(currentKey,JSON.stringify(current));
 mocks.operation.mockImplementation(async(_id,operationId)=>({operation:{operationId,state:operationId===current.operationId?'complete':'pending'}}));
 const first=setup();await first.load();
 expect(first.phase.value).toBe('ready');
 expect(localStorage.getItem(currentKey)).toBeNull();
 expect(localStorage.getItem(oldKey)).toBe(JSON.stringify(previous));
 const reopened=setup();await reopened.load();
 expect(reopened.phase.value).toBe('pending');
 expect(mocks.operation.mock.calls.map(call=>call[1])).toEqual([current.operationId,previous.operationId]);
 expect(mocks.change).not.toHaveBeenCalled();
});
it('keeps a pending operation across remount and only reads the original key until durable completion',async()=>{
 mocks.change.mockImplementation(async(_id,_token,_provider,command)=>({operation:{operationId:command.operationId,state:'pending'}}));
 mocks.operation.mockImplementation(async(_id,key)=>({operation:{operationId:key,state:'pending'}}));
 const first=setup();await first.load();await first.apply('unlisted');
 expect(first.phase.value).toBe('pending');expect(first.value.value?.access).toBe('private');
 const key=mocks.change.mock.calls[0][3].operationId;
 const second=setup();await second.load();await second.apply('public');
 expect(mocks.change).toHaveBeenCalledTimes(1);expect(mocks.operation.mock.calls.every(c=>c[1]===key)).toBe(true);
 mocks.operation.mockResolvedValue({operation:{operationId:key,state:'complete'}});
 mocks.read.mockResolvedValue({workVisibility:policy({access:'unlisted',effectiveAccess:'link',policyRevision:'2'})});
 await second.check();expect(second.phase.value).toBe('ready');expect(second.value.value?.access).toBe('unlisted');
 expect(mocks.change).toHaveBeenCalledTimes(1);
});
it('does not invent a restore permission or claim unknown means changed',async()=>{
 mocks.read.mockResolvedValue({workVisibility:policy({everPublic:true,restorable:true,actions:['set_private']})});
 const c=setup();await c.load();await c.apply('public');expect(mocks.change).not.toHaveBeenCalled();
});
it('cancel review preserves access and never sends targetAccess',async()=>{
 mocks.read.mockResolvedValue({workVisibility:policy({access:'public',actions:['cancel_review'],update:'pending'})});
 mocks.change.mockImplementation(async(_id,_token,_provider,command)=>({operation:{operationId:command.operationId,state:'complete'},workVisibility:policy({access:'public'})}));
 const c=setup();await c.load();await c.cancelReview();
 expect(mocks.change.mock.calls[0][3]).toMatchObject({action:'cancel_review',expectedPolicyRevision:'1',expectedApprovalRevision:'0'});
 expect(mocks.change.mock.calls[0][3]).not.toHaveProperty('targetAccess');
});
it('lets the author resend only the saved cancellation after Provider reports no receipt',async()=>{
 const ready=policy({review:'pending',actions:['cancel_review']});
 mocks.read.mockResolvedValueOnce({workVisibility:ready}).mockResolvedValue({workVisibility:policy({syncState:'changing'})});
 mocks.change.mockImplementationOnce(async(_id,_token,_provider,command)=>({operation:{operationId:command.operationId,state:'pending'}}));
 mocks.operation.mockImplementation(async(_id,key)=>({operation:{operationId:key,state:'pending',retryable:true}}));
 const first=setup();await first.load();await first.cancelReview();
 const original=mocks.change.mock.calls[0][3];
 localStorage.clear();
 mocks.read.mockResolvedValue({workVisibility:policy({syncState:'changing'}),pendingCancellation:original});
 const reopened=setup();await reopened.load();await reopened.check();
 expect(reopened.phase.value).toBe('retryable');
 expect(reopened.resumeAction.value).toBe('cancelReview');
 expect(mocks.change).toHaveBeenCalledTimes(1);
 mocks.change.mockResolvedValueOnce({operation:{operationId:original.operationId,state:'complete'},workVisibility:policy()});
 await reopened.resume();
 expect(mocks.change.mock.calls[1][3]).toEqual(original);
 expect(reopened.phase.value).toBe('ready');
});
it('replaces a settled browser key with the current pending cancellation',async()=>{
 const old={operationId:'previous',action:'cancel_review',expectedPolicyRevision:'1',expectedApprovalRevision:'0'};
 const current={...old,operationId:'current',expectedPolicyRevision:'2'};
 localStorage.setItem('hr.visibility.v1:previous-service:22:source',JSON.stringify(old));
 mocks.operation
  .mockResolvedValueOnce({operation:{operationId:old.operationId,state:'complete'}})
  .mockResolvedValue({operation:{operationId:current.operationId,state:'pending',retryable:true}});
 mocks.read.mockResolvedValue({workVisibility:policy({syncState:'changing'}),pendingCancellation:current});
 const reopened=setup();await reopened.load();
 expect(reopened.phase.value).toBe('retryable');
 expect(localStorage.getItem('hr.visibility.v1:previous-service:22:source')).toBeNull();
 expect(JSON.parse(localStorage.getItem('hr.visibility.v1:arkolink:22:source')!)).toEqual(current);
 expect(mocks.operation.mock.calls.map(call=>call[1])).toEqual([old.operationId,current.operationId]);
 expect(mocks.change).not.toHaveBeenCalled();
});
it('requires another click if the current cancellation changes while checking a retry',async()=>{
 const old={operationId:'previous',action:'cancel_review',expectedPolicyRevision:'1',expectedApprovalRevision:'0'};
 const current={...old,operationId:'current',expectedPolicyRevision:'2'};
 localStorage.setItem('hr.visibility.v1:previous-service:22:source',JSON.stringify(old));
 mocks.operation.mockResolvedValueOnce({operation:{operationId:old.operationId,state:'pending',retryable:true}});
 mocks.read.mockResolvedValue({workVisibility:policy({syncState:'changing'})});
 const reopened=setup();await reopened.load();
 expect(reopened.phase.value).toBe('retryable');
 mocks.operation
  .mockRejectedValueOnce(new VisibilityError(404,{error:'visibility_operation_not_found'}))
  .mockResolvedValue({operation:{operationId:current.operationId,state:'pending',retryable:true}});
 mocks.read.mockResolvedValue({workVisibility:policy({syncState:'changing'}),pendingCancellation:current});
 await reopened.resume();
 expect(reopened.phase.value).toBe('retryable');
 expect(mocks.change).not.toHaveBeenCalled();
 await reopened.resume();
 expect(mocks.change.mock.calls[0][3]).toEqual(current);
});
it('lost response and failed readback remain unknown and cannot issue another mutation',async()=>{
 mocks.change.mockRejectedValue(new Error('network'));mocks.operation.mockRejectedValue(new Error('network'));
 const c=setup();await c.load();await c.apply('unlisted');await c.apply('private');
 expect(c.phase.value).toBe('unknown');expect(mocks.change).toHaveBeenCalledTimes(1);
});
it('reads the latest projection after a conflict without applying it under fresh revisions',async()=>{
 const c=setup();await c.load();
 mocks.change.mockImplementation(async(_id,_token,_provider,command)=>{throw new VisibilityError(409,{error:'visibility_operation_conflict',operation:{operationId:command.operationId,state:'conflict'}});});
 mocks.operation.mockImplementation(async(_id,key)=>{throw new VisibilityError(409,{operation:{operationId:key,state:'conflict'}});});
 mocks.read.mockResolvedValue({workVisibility:policy({access:'public',policyRevision:'newer'})});
 await c.apply('unlisted');expect(c.value.value?.access).toBe('public');expect(c.message.value).toBe('conflict');
 expect(mocks.change).toHaveBeenCalledTimes(1);expect(c.phase.value).toBe('ready');
});
it('a changing projection has an actionable unknown state even without a locally saved command',async()=>{
 mocks.read.mockResolvedValue({workVisibility:policy({syncState:'changing'})});
 const c=setup();await c.load();expect(c.phase.value).toBe('unknown');
 await c.apply('unlisted');expect(mocks.change).not.toHaveBeenCalled();
 mocks.read.mockResolvedValue({workVisibility:policy()});await c.check();expect(c.phase.value).toBe('ready');
});

it('only offers explicit original-command continuation after distinct not-admitted proof and unchanged allowed CAS',async()=>{
 mocks.change.mockRejectedValueOnce(new Error('network'));
 mocks.operation.mockRejectedValue(new VisibilityError(404,{error:'visibility_operation_not_found'}));
 const c=setup();await c.load();await c.apply('unlisted');
 const original=mocks.change.mock.calls[0][3];expect(c.phase.value).toBe('retryable');
 await c.check();expect(mocks.change).toHaveBeenCalledTimes(1);
 mocks.change.mockResolvedValue({operation:{operationId:original.operationId,state:'complete'},workVisibility:policy({access:'unlisted'})});
 await c.resume();expect(mocks.change.mock.calls[1][3]).toEqual(original);expect(c.phase.value).toBe('ready');
});
it.each([
 ['generic404',404,'card_not_found',{}],['unavailable',503,'visibility_provider_unavailable',{}],
 ['policyDrift',404,'visibility_operation_not_found',{policyRevision:'new'}],
 ['approvalDrift',404,'visibility_operation_not_found',{approvalRevision:'new'}],
 ['changing',404,'visibility_operation_not_found',{syncState:'changing'}],
 ['disallowed',404,'visibility_operation_not_found',{actions:['set_private']}],
] as const)('never resends when %s does not prove safe original continuation',async(_name,status,error,extra)=>{
 mocks.change.mockRejectedValue(new Error('network'));mocks.operation.mockRejectedValue(new VisibilityError(status,{error}));
 const c=setup();await c.load();mocks.read.mockResolvedValue({workVisibility:policy(extra as any)});await c.apply('unlisted');
 expect(c.phase.value).toBe('unknown');await c.resume();expect(mocks.change).toHaveBeenCalledTimes(1);
});

it('records preset_tag_required as a distinct message on restore_public rejection without locking the controller',async()=>{
 mocks.read.mockResolvedValue({workVisibility:policy({everPublic:true,restorable:true,actions:['set_private','set_unlisted','restore_public']})});
 mocks.change.mockRejectedValueOnce(new VisibilityError(400,{error:'preset_tag_required'}));
 const c=setup();await c.load();await c.apply('public');
 expect(c.phase.value).toBe('ready');
 expect(c.message.value).toBe('preset_tag_required');
 expect(localStorage.getItem('hr.visibility.v1:arkolink:22:source')).toBeNull();
});

it('keeps cover_required distinct after a definitive public restore rejection',async()=>{
 mocks.read.mockResolvedValue({workVisibility:policy({everPublic:true,restorable:true,actions:['set_private','set_unlisted','restore_public']})});
 mocks.change.mockRejectedValueOnce(new VisibilityError(422,{error:'cover_required'}));
 const c=setup();await c.load();await c.apply('public');
 expect(c.phase.value).toBe('ready');expect(c.message.value).toBe('cover_required');
 expect(localStorage.getItem('hr.visibility.v1:arkolink:22:source')).toBeNull();
});

it('keeps the cover reason when a pending operation resolves to a durable conflict',async()=>{
 mocks.change.mockRejectedValueOnce(new Error('response lost'));
 mocks.operation.mockImplementation(async(_id,key)=>{throw new VisibilityError(409,{error:'cover_required',operation:{operationId:key,state:'conflict'}});});
 const controller=setup();await controller.load();await controller.apply('unlisted');
 expect(controller.phase.value).toBe('ready');
 expect(controller.message.value).toBe('cover_required');
});
