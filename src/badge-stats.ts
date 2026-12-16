import { badgeStatsCredentials } from './transport-settings';
import { DEFAULT_PROVIDER, apiBaseOf, openApiBaseOf } from './providers';
import { RETIRED_BADGES } from '../shared/community-badges';
import type {Env} from './types';
import {HttpError} from './types';
import {bumpOp} from './ops-metrics';
import {awardFirstBadges,STAT_FIRST_BADGES} from './community/first-badges';
/** paidInvites／paidInvites100At／starlightAt／exploredRoles／sendTurns／maxRoleTurns／authorPlayers／authorTurns／authorRebatePurchased／planDays：Harbor 新加的欄位，舊 Harbor 沒有就不動已存的值 */
export interface BadgeStats {accountNo:number;effectiveInvites:number;netTopupUsdMicros:number;consumedCredits:number;complete:boolean;invitesComplete?:boolean;spendingComplete?:boolean;paidInvites?:number;paidInvites100At?:string|null;starlightAt?:string|null;exploredRoles?:number;exploredRoles500At?:string|null;sendTurns?:number;maxRoleTurns?:number;authorPlayers?:number;authorTurns?:number;authorRebatePurchased?:number;planDays?:number}
export const badgeStatsTransport={async read(env:Env,accounts:number[]):Promise<BadgeStats[]>{
 const credentials=badgeStatsCredentials(env);
 if(!credentials)throw new Error('badge_stats_unconfigured');
 const tokenResponse=await fetch(`${apiBaseOf(env)}/oauth/token`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',...credentials,scope:'community.badges.read'}),signal:AbortSignal.timeout(5000)});
 if(!tokenResponse.ok)throw new Error('badge_stats_token_unavailable');const token=await tokenResponse.json<{access_token?:string}>();if(!token.access_token)throw new Error('badge_stats_token_unavailable');
 const response=await fetch(`${openApiBaseOf(env)}/open/v1/community/badges/metrics`,{method:'POST',headers:{Authorization:`Bearer ${token.access_token}`,'Content-Type':'application/json'},body:JSON.stringify({accountNos:accounts}),signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw new Error('badge_stats_unavailable');const result=await response.json<{items:BadgeStats[]}>();if(!Array.isArray(result.items))throw new Error('badge_stats_invalid');return result.items;
}};
export async function applyBadgeStats(env:Env,member:string,value:BadgeStats,now=Date.now(),refreshReceipt?:string):Promise<boolean>{
 const invitesComplete=value.invitesComplete===true||(value.invitesComplete===undefined&&value.complete===true);
 const spendingComplete=value.spendingComplete===true||(value.spendingComplete===undefined&&value.complete===true);
 if(!invitesComplete&&!spendingComplete)return false;
 if([value.accountNo,value.effectiveInvites,value.netTopupUsdMicros,value.consumedCredits].some(n=>!Number.isSafeInteger(n)||n<0)||value.accountNo===0)throw new HttpError(400,'badge_stats_invalid');
 const owns=await env.DB.prepare(`SELECT 1 FROM member_identities i LEFT JOIN member_connections c ON c.provider=i.provider AND c.external_id=i.external_id WHERE i.provider='${DEFAULT_PROVIDER}' AND i.external_id=? AND COALESCE(c.owner_member_id,i.member_id)=?`).bind(String(value.accountNo),member).first();if(!owns)throw new HttpError(409,'badge_stats_identity_changed');
 // A receipt protects concurrent refreshes without using wall-clock ordering.
 const receipt=refreshReceipt??crypto.randomUUID();
 if(!refreshReceipt)await env.DB.prepare('INSERT INTO badge_qualification_refresh(member_id,receipt,attempted_at) VALUES(?,?,?) ON CONFLICT(member_id) DO UPDATE SET receipt=excluded.receipt,attempted_at=excluded.attempted_at').bind(member,receipt,now).run();
 const guard=`EXISTS(SELECT 1 FROM badge_qualification_refresh WHERE member_id=? AND receipt=?)
  AND EXISTS(SELECT 1 FROM member_identities i LEFT JOIN member_connections c ON c.provider=i.provider AND c.external_id=i.external_id
   WHERE i.provider='${DEFAULT_PROVIDER}' AND i.external_id=? AND COALESCE(c.owner_member_id,i.member_id)=?)`;
 const guardArgs=[member,receipt,String(value.accountNo),member];
 const previous=(column:string)=>`COALESCE((SELECT ${column} FROM badge_qualifications WHERE member_id=?),0)`;
 const writes=[env.DB.prepare(`INSERT INTO badge_qualifications(member_id,account_no,effective_invites,net_topup_usd_micros,consumed_credits,verified_at)
 SELECT ?,?,CASE WHEN ? THEN ? ELSE ${previous('effective_invites')} END,
 CASE WHEN ? THEN ? ELSE ${previous('net_topup_usd_micros')} END,
 CASE WHEN ? THEN ? ELSE ${previous('consumed_credits')} END,? WHERE ${guard}
 ON CONFLICT(member_id) DO UPDATE SET account_no=excluded.account_no,effective_invites=excluded.effective_invites,net_topup_usd_micros=excluded.net_topup_usd_micros,consumed_credits=excluded.consumed_credits,verified_at=excluded.verified_at`)
 .bind(member,value.accountNo,Number(invitesComplete),value.effectiveInvites,member,Number(spendingComplete),value.netTopupUsdMicros,member,Number(spendingComplete),value.consumedCredits,member,now,...guardArgs)];
 // 邀請階梯已停止發放（2026-12-02）：不再發、也不再因人數下降而收回已拿到的
 const checks=[...(invitesComplete?[3,10,30,100].map(n=>({key:`invite_${n}`,earned:value.effectiveInvites>=n})):[]),...(spendingComplete?[5,50,200,1000].map((usd,i)=>({key:`spend_${i+1}`,earned:value.netTopupUsdMicros>=usd*1000000&&value.consumedCredits>=usd*6000})):[])].filter(check=>!RETIRED_BADGES.has(check.key));
 for(const check of checks)writes.push(check.earned?
  env.DB.prepare(`INSERT INTO community_awards(member_id,badge,source,created_at) SELECT ?,?,'badge-stats-v1',? WHERE ${guard} ON CONFLICT(member_id,badge) DO UPDATE SET revoked_at=NULL,created_at=CASE WHEN community_awards.revoked_at IS NOT NULL THEN excluded.created_at ELSE community_awards.created_at END`).bind(member,check.key,now,...guardArgs):
  env.DB.prepare(`UPDATE community_awards SET revoked_at=? WHERE member_id=? AND badge=? AND revoked_at IS NULL AND ${guard}`).bind(now,member,check.key,...guardArgs));
 const at=(value?:string|null)=>{if(!value)return null;const t=Date.parse(value);return Number.isFinite(t)?t:null;};
 const paid=Number.isSafeInteger(value.paidInvites)&&value.paidInvites!>=0?value.paidInvites!:null;
 if(invitesComplete&&paid!==null)writes.push(env.DB.prepare(`UPDATE badge_qualifications SET paid_invites=?,paid_invites_100_at=? WHERE member_id=? AND ${guard}`).bind(paid,at(value.paidInvites100At),member,...guardArgs));
 const explored=Number.isSafeInteger(value.exploredRoles)&&value.exploredRoles!>=0?value.exploredRoles!:null;
 if(explored!==null)writes.push(env.DB.prepare(`UPDATE badge_qualifications SET explored_roles=?,explored_roles_500_at=? WHERE member_id=? AND ${guard}`).bind(explored,at(value.exploredRoles500At),member,...guardArgs));
 const count=(n?:number)=>Number.isSafeInteger(n)&&n!>=0?n!:null;
 const turns=count(value.sendTurns),most=count(value.maxRoleTurns);
 if(turns!==null&&most!==null)writes.push(env.DB.prepare(`UPDATE badge_qualifications SET send_turns=?,max_role_turns=? WHERE member_id=? AND ${guard}`).bind(turns,most,member,...guardArgs));
 const author=[value.authorPlayers,value.authorTurns,value.authorRebatePurchased,value.planDays].map(count);
 if(author.every(n=>n!==null))writes.push(env.DB.prepare(`UPDATE badge_qualifications SET author_players=?,author_turns=?,author_rebate_purchased=?,plan_days=? WHERE member_id=? AND ${guard}`).bind(...author,member,...guardArgs));
 if(spendingComplete&&value.starlightAt!==undefined)writes.push(env.DB.prepare(`UPDATE badge_qualifications SET starlight_at=? WHERE member_id=? AND ${guard}`).bind(at(value.starlightAt),member,...guardArgs));
 // Only award persisted counters supplied by this refresh. Spending has separate
 // refund semantics, and a retired or first-only badge has no matching metric.
 const supplied=[
  ...(explored!==null?['explored_roles']:[]),
  ...(turns!==null&&most!==null?['send_turns','max_role_turns']:[]),
  ...(author.every(n=>n!==null)?['author_players','author_turns','author_rebate_purchased','plan_months']:[]),
 ];
 if(supplied.length){
  const cases=supplied.map(name=>`WHEN '${name}' THEN q.${name==='plan_months'?'plan_days/30':name}`).join(' ');
  writes.push(env.DB.prepare(`INSERT OR IGNORE INTO community_awards(member_id,badge,source,created_at)
   SELECT q.member_id,d.key,'metric-v1',? FROM badge_qualifications q
   JOIN members m ON m.id=q.member_id AND m.account_class='normal'
   JOIN community_badge_definitions d ON d.threshold<=CASE d.metric ${cases} END
   WHERE q.member_id=? AND ${guard}
    AND NOT EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=q.member_id)`)
   .bind(now,member,...guardArgs));
 }
 const [saved]=await env.DB.batch(writes);return !!saved.meta.changes;
}
/**
 * 本人打開成就頁時刷新自己一次（2026-11-24）：例行刷新每人約 60 小時才輪到一次，玩家聊完要等兩天多才看到數字變。
 * 節流沿用例行刷新寫的同一個嘗試時間：10 分鐘內被刷過（不論是本人觸發還是例行輪到）就不再打 Harbor。
 * 取得節流就把自己排到例行佇列最後面，這是對的（剛刷過）；失敗時要等下次打開頁面或下一輪例行刷新。
 */
export const SELF_REFRESH_INTERVAL=10*60000;
export interface SelfRefresh {accountNo:number;receipt:string}
export async function claimSelfRefresh(env:Env,member:string,now=Date.now()):Promise<SelfRefresh|null>{
 const account=await env.DB.prepare(`SELECT CAST(i.external_id AS INTEGER) account_no FROM member_identities i
 LEFT JOIN member_connections c ON c.provider=i.provider AND c.external_id=i.external_id JOIN members m ON m.id=COALESCE(c.owner_member_id,i.member_id)
 WHERE i.provider='${DEFAULT_PROVIDER}' AND m.id=? AND m.account_class='normal' AND NOT EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id)
 ORDER BY i.linked_at DESC,i.external_id LIMIT 1`).bind(member).first<number>('account_no');
 if(!account)return null;
 const receipt=crypto.randomUUID();
 const claimed=await env.DB.prepare(`INSERT INTO badge_qualification_refresh(member_id,receipt,attempted_at) VALUES(?,?,?)
 ON CONFLICT(member_id) DO UPDATE SET receipt=excluded.receipt,attempted_at=excluded.attempted_at WHERE badge_qualification_refresh.receipt='' OR badge_qualification_refresh.attempted_at<=?`)
 .bind(member,receipt,now,now-SELF_REFRESH_INTERVAL).run();
 if(!claimed.meta.changes){await bumpOp(env.DB,'badge_stats','self','throttled');return null}
 return {accountNo:account,receipt};
}
export async function runSelfRefresh(env:Env,member:string,claim:SelfRefresh,now=Date.now()):Promise<void>{
 try{
  const [value]=(await badgeStatsTransport.read(env,[claim.accountNo])).filter(v=>v.accountNo===claim.accountNo);
  const applied=!!value&&await applyBadgeStats(env,member,value,now,claim.receipt);
  await bumpOp(env.DB,'badge_stats','self',applied?'success':'pending');
 }catch{await bumpOp(env.DB,'badge_stats','self','error')}
}
// Each seed page and cursor advance commit together. Replaying a page cannot
// replace a live receipt. NULL marks completion; later sign-ups seed on insert.
async function seedRefreshQueue(env:Env){
 const state=await env.DB.prepare('SELECT through_id FROM badge_refresh_seed WHERE id=1').first<{through_id:string|null}>();
 if(state?.through_id===null)return;
 const start=state?.through_id??'';
 const page='SELECT id,account_class FROM members WHERE id>? ORDER BY id LIMIT 512';
 await env.DB.batch([
  env.DB.prepare(`INSERT OR IGNORE INTO badge_qualification_refresh(member_id,receipt,attempted_at)
   SELECT id,'',-1 FROM (${page}) WHERE account_class='normal'`).bind(start),
  env.DB.prepare(`UPDATE badge_qualification_refresh SET queued=-1
   WHERE member_id IN (SELECT id FROM (${page}) WHERE account_class='test')`).bind(start),
  env.DB.prepare(`INSERT INTO badge_refresh_seed(id,through_id) SELECT 1,MAX(id) FROM (${page}) WHERE true
   ON CONFLICT(id) DO UPDATE SET through_id=excluded.through_id WHERE badge_refresh_seed.through_id=?`).bind(start,start)
 ]);
}

// Both lookups are unique per provider. A connection wins over the original identity.
const refreshAccount=`CAST((
      SELECT i.external_id
      FROM member_identities i
      WHERE i.provider='${DEFAULT_PROVIDER}' AND i.external_id IN (
        (SELECT c.external_id FROM member_connections c WHERE c.owner_member_id=q.member_id AND c.provider='${DEFAULT_PROVIDER}'),
        (SELECT own.external_id FROM member_identities own
         WHERE own.member_id=q.member_id AND own.provider='${DEFAULT_PROVIDER}'
           AND NOT EXISTS (
             SELECT 1 FROM member_connections c
             WHERE c.provider='${DEFAULT_PROVIDER}' AND c.external_id=own.external_id AND c.owner_member_id<>q.member_id
           ))
      )
      ORDER BY i.linked_at DESC, i.external_id LIMIT 1
    ) AS INTEGER)`;
export async function badgeStatsMaintenance(env:Env,now=Date.now()):Promise<void>{
 // 全服唯一：每一拍都看一次確認期過了沒（只讀已存的越線時間，不打 Harbor）。2026-12-14 全部停發（RETIRED_BADGES），濾完是空的就不查
 await awardFirstBadges(env,STAT_FIRST_BADGES.filter(b=>!RETIRED_BADGES.has(b.key)),now).catch(async()=>{await bumpOp(env.DB,'badge_stats','first','error');});
 await seedRefreshQueue(env);
 // Materialize only a small prefix so the correlated account lookup runs once.
 // Even a long run of disconnected identities cannot cause an unbounded scan.
 const candidates=(await env.DB.prepare(`SELECT q.member_id,${refreshAccount} AS account_no
  FROM badge_qualification_refresh q CROSS JOIN members m ON m.id=q.member_id
  WHERE q.queued=1 AND m.account_class='normal'
   AND NOT EXISTS (SELECT 1 FROM legacy_account_fence f WHERE f.member_id=q.member_id)
  ORDER BY q.attempted_at,q.member_id LIMIT 12`).all<{member_id:string;account_no:number|null}>()).results;
 const missing=candidates.filter(r=>r.account_no===null);
 if(missing.length){
  // Recheck under the write lock in case a link arrived after the read.
  await env.DB.prepare(`UPDATE badge_qualification_refresh AS q SET queued=0
   WHERE q.member_id IN (SELECT value FROM json_each(?)) AND ${refreshAccount} IS NULL`)
   .bind(JSON.stringify(missing.map(r=>r.member_id))).run();
 }
 const rows=candidates.filter((r):r is {member_id:string;account_no:number}=>r.account_no!==null).slice(0,8);
 if(!rows.length)return;const receipt=crypto.randomUUID();
 await env.DB.batch(rows.map(r=>env.DB.prepare('INSERT INTO badge_qualification_refresh(member_id,receipt,attempted_at) VALUES(?,?,?) ON CONFLICT(member_id) DO UPDATE SET receipt=excluded.receipt,attempted_at=excluded.attempted_at').bind(r.member_id,receipt,now)));
 try{const values=await badgeStatsTransport.read(env,rows.map(r=>r.account_no));let applied=0;
  for(const row of rows){const value=values.find(v=>v.accountNo===row.account_no);if(value){const changed=await applyBadgeStats(env,row.member_id,value,now,receipt);if(changed&&(value.invitesComplete??value.complete)&&(value.spendingComplete??value.complete))applied++;}}
  await bumpOp(env.DB,'badge_stats','refresh',applied===rows.length?'success':'pending');
 }catch{await bumpOp(env.DB,'badge_stats','refresh','error');}
}
