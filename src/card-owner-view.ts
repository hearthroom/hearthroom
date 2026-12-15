import {readCurrentWorkPolicies} from './work-read';
import {refreshSuspendedEpoch} from './work-refresh';
import {getCard,CARD_NUMBER,toCard,previewCard,ensureCardNumber,sourceViewTalkCount,type CardRow} from './cards';
import type {ProviderId} from './providers';
import {type WorkOwnerView,type ManagedWork,managedWork,workPolicyGateway} from './work-policy';
import {hostGateway} from './hosting';
import {upstream} from './upstream';
import type {Env} from './types';
import { DEFAULT_PROVIDER } from './providers';

// A public block alone can also mean deletion or a permanent removal.
// Bind the local moderation decision to the same source, work and approval.
export async function suspendedWork(db:D1Database,row:CardRow) {
  if (!row.public_blocked || row.provider!==DEFAULT_PROVIDER || row.provider_public_blocked) return null;
  return db.prepare(`SELECT p.* FROM managed_work_access p
    JOIN works w ON w.id=p.work_id AND w.source_provider=p.provider AND w.source_role_id=p.source_role_id
    JOIN moderation_state m ON m.provider=p.provider AND m.source_role_id=p.source_role_id
    WHERE p.provider=? AND p.source_role_id=? AND p.restriction='suspended' AND m.public_blocked=1
      AND p.sync_state='complete' AND p.moderation_revision=p.confirmed_moderation_revision
      AND NOT EXISTS (SELECT 1 FROM reviewer_card_deletions d WHERE d.provider=p.provider
        AND d.source_role_id=p.source_role_id AND d.state<>'restored')
      AND NOT EXISTS (SELECT 1 FROM permanent_card_removals r WHERE r.provider=p.provider
        AND r.source_role_id=p.source_role_id AND r.removed=1)`)
    .bind(row.provider,row.source_role_id).first<ManagedWork>();
}

function ownerGamePreview(role: Awaited<ReturnType<typeof hostGateway.read>>) {
  const images = role.gameProjection?.promoImages;
  return images?.length ? { promoImages: images } : {};
}

function matchesSuspension(policy:WorkOwnerView,local:ManagedWork,row:CardRow){
  return policy.managed&&policy.state==='complete'&&policy.providerRestriction==='none'
    &&policy.workId===local.work_id&&policy.access===local.access&&policy.restriction==='suspended'
    &&policy.approvedRoleId===(local.approved_role_id??'')&&policy.approvedRoleId===(row.approved_hosted_role_id??'');
}

export async function readOwnCardView(env:Env,id:string,row:CardRow|null,language:string,bearer:string|undefined,provider:ProviderId,entry?:'author-reference') {
  if (!bearer) return null;
  const me = await upstream.fetchMe(env, bearer, provider).catch(() => null);
  if (!me) return null;
  if (row) {
    if(row.provider!==provider||row.author_num_id!==me.accountNumId)return null;
    let suspended=row.public_blocked ? await suspendedWork(env.DB,row) : null;
    if(row.public_blocked && !suspended)return null;
    if(provider===DEFAULT_PROVIDER&&(suspended||row.status==='unlisted'||await managedWork(env.DB,provider,row.source_role_id))){
      try{
        let policy=await workPolicyGateway.owner(env,provider,row.source_role_id,bearer);
        if(suspended){
          if(!matchesSuspension(policy,suspended,row))return null;
          if(entry==='author-reference'&&policy.epoch>suspended.epoch&&suspended.approved_role_id){
            const [current]=await readCurrentWorkPolicies(env,[{sourceRoleId:row.source_role_id,workId:suspended.work_id,targetRoleId:suspended.approved_role_id}]);
            if(current.epoch!==policy.epoch)return null;
            await refreshSuspendedEpoch(env.DB,suspended,current);
            // The editor and the visibility widget can race. Recheck the actual
            // winner and all denial predicates before fetching the private draft.
            const fresh=await getCard(env.DB,String(row.id),provider);
            if(!fresh||fresh.rating!==row.rating||fresh.source_role_id!==row.source_role_id||fresh.provider!==provider||fresh.author_num_id!==me.accountNumId)return null;
            row=fresh;
            suspended=await suspendedWork(env.DB,row);
            if(!suspended)return null;
            policy=await workPolicyGateway.owner(env,provider,row.source_role_id,bearer);
            if(!matchesSuspension(policy,suspended,row))return null;
          }
          if(policy.epoch!==suspended.epoch)return null;
        }
        const role=await hostGateway.read(env,bearer,row.source_role_id,provider);
        if(role.roleId!==row.source_role_id||role.authorNumId!==me.accountNumId)return null;
        return {...previewCard(role,language,provider,row.num??Number(row.id)),...ownerGamePreview(role),talkNum:sourceViewTalkCount(row,role.talkNum),status:row.status,canInteract:false,listed:false};
      }catch{return null;}
    }
    return {...toCard(row,language),status:row.status};
  }
  // 卡號查不到就是沒這張卡；只有上游的卡片 ID 才值得去上游問
  if (CARD_NUMBER.test(id)) return null;
  const role = await (provider===DEFAULT_PROVIDER?hostGateway.read(env,bearer,id):upstream.fetchRole(env,id,provider)).catch(() => null);
  if (!role || role.authorNumId !== me.accountNumId) return null;
  return { ...previewCard(role, language, provider, await ensureCardNumber(env.DB,provider,role.roleId)), ...ownerGamePreview(role) };
}

