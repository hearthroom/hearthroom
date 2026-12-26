import {Hono,type Context} from 'hono';
import {type Env,HttpError} from './types';
import {assertNormalMember} from './test-accounts';
import {bumpOp} from './ops-metrics';
import {queuePush} from './community/push';
import {NOTIFICATION_RETENTION_MS} from './community/service';
import {isEnforcementKind} from '../shared/enforcement-notice';
import { DEFAULT_PROVIDER } from './providers';


/** Accept new appeals and links already delivered from the original console. */
const consoleOrigins=(env:Env)=>new Set(['https://console.arkolink.com',...(env.ENFORCEMENT_CONSOLE_ORIGINS??'').split(',').map(s=>s.trim()).filter(Boolean)]);

const parseUrl=(value:unknown)=>{if(typeof value!=='string')return null;try{return new URL(value);}catch{return null;}};

type Outcome='delivered'|'updated'|'no_notice'|'mismatch'|'duplicate'|'no_member'|'dry_run'|'denied'|'invalid'|'error';

const authorize=(c:Context<{Bindings:Env}>)=>{
 c.header('Cache-Control','private, no-store');
 const expected=new TextEncoder().encode(c.env.HOSTING_SERVICE_KEY??'');
 const actual=new TextEncoder().encode(c.req.header('X-Hosting-Key')??'');
 if(!expected.length||actual.length!==expected.length||!crypto.subtle.timingSafeEqual(expected,actual))throw new HttpError(401,'unauthorized');
};

const findMember=(db:D1Database,account:string)=>db.prepare(`SELECT id,locale FROM members WHERE id=COALESCE(
  (SELECT owner_member_id FROM member_connections WHERE provider='${DEFAULT_PROVIDER}' AND external_id=?),
  (SELECT member_id FROM member_identities WHERE provider='${DEFAULT_PROVIDER}' AND external_id=?))`)
 .bind(account,account).first<{id:string;locale:string|null}>();

/**
 * Harbor drops a platform account notice (account action, appeal result) into a member's
 * notification list. Server-to-server only, authenticated like the review play-access callback.
 *
 * This is the platform speaking about the member's account, so it is delivered even when the member
 * turned site notifications off; test and retired accounts stay excluded. The row only carries the
 * appeal page link and the deadline or decision; the notice itself lives on the console, so the
 * 30-day notification purge loses nothing durable.
 */
export function enforcementNoticeRoutes(){
 const app=new Hono<{Bindings:Env}>();
 app.post('/internal/enforcement/notices',async c=>{
  authorize(c);
  let operation='notice',outcome:Outcome='error';
  try{
   const b=await c.req.json().catch(()=>null) as Record<string,unknown>|null;
   if(!b||typeof b!=='object'||!isEnforcementKind(b.kind)||typeof b.accountNumId!=='number'||!Number.isSafeInteger(b.accountNumId)||b.accountNumId<=0){outcome='invalid';throw new HttpError(400,'enforcement_input');}
   const dryRun=b.dryRun===true;
   operation=dryRun?'dry_run':b.kind==='enforcement_result'?'result':'notice';
   // Harbor's dry run (picking the email language) sends only the account and kind.
   let insert:{eventKey:string;url:string;extra:string}|null=null;
   if(!dryRun){
    const url=parseUrl(b.url);
    const deadline=typeof b.deadline==='string'?Date.parse(b.deadline):NaN;
    const valid=typeof b.eventKey==='string'&&b.eventKey.length>0&&b.eventKey.length<=128
     &&url!==null&&url.protocol==='https:'&&!url.username&&!url.password&&consoleOrigins(c.env).has(url.origin)&&String(b.url).length<=512
     &&(b.kind==='enforcement_notice'?b.deadline===undefined||Number.isFinite(deadline):b.decision==='maintained'||b.decision==='revoked');
    if(!valid){outcome='invalid';throw new HttpError(400,'enforcement_input');}
    insert={eventKey:b.eventKey as string,url:url!.href,
     extra:JSON.stringify(b.kind==='enforcement_notice'?(Number.isFinite(deadline)?{deadline:new Date(deadline).toISOString()}:{}):{decision:b.decision})};
   }
   const account=String(b.accountNumId);
   const member=await findMember(c.env.DB,account);
   if(!member){outcome='no_member';return c.json({delivered:false,member:false,locale:''});}
   try{await assertNormalMember(c.env.DB,member.id);}catch(error){outcome='denied';throw error;}
   const locale=member.locale??'';
   if(!insert){outcome='dry_run';return c.json({delivered:false,member:true,locale});}
   // No "notifications off" filter here, unlike community notices: this is an account notice.
   const result=await c.env.DB.prepare(`INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,extra) VALUES(?,?,?,?,?,?)`)
    .bind(insert.eventKey,member.id,b.kind,insert.url,Date.now(),insert.extra).run();
   outcome=result.meta.changes?'delivered':'duplicate';
   if(result.meta.changes)queuePush(c);
   return c.json({delivered:true,member:true,locale});
  }finally{await bumpOp(c.env.DB,'enforcement_notice',operation,outcome);}
 });
 // Change the link and deadline of a notice that is already in the list. Never creates a row, and leaves
 // the read state and push state alone. The recipient, kind and notice page must match the stored row.
 app.patch('/internal/enforcement/notices',async c=>{
  authorize(c);
  let outcome:Outcome='error';
  try{
   const b=await c.req.json().catch(()=>null) as Record<string,unknown>|null;
   const url=parseUrl(b?.url),deadline=typeof b?.deadline==='string'?Date.parse(b.deadline):NaN;
   if(!b||b.kind!=='enforcement_notice'||typeof b.accountNumId!=='number'||!Number.isSafeInteger(b.accountNumId)||b.accountNumId<=0
    ||typeof b.eventKey!=='string'||!b.eventKey||b.eventKey.length>128||!url||url.protocol!=='https:'||url.username||url.password
    ||!consoleOrigins(c.env).has(url.origin)||url.href.length>512||!Number.isFinite(deadline)){outcome='invalid';throw new HttpError(400,'enforcement_input');}
   const member=await findMember(c.env.DB,String(b.accountNumId));
   if(!member){outcome='no_member';return c.json({updated:false,member:false});}
   try{await assertNormalMember(c.env.DB,member.id);}catch(error){outcome='denied';throw error;}
   const row=await c.env.DB.prepare('SELECT id,member_id,kind,path,created_at FROM community_notifications WHERE event_key=?')
    .bind(b.eventKey).first<{id:string;member_id:string;kind:string;path:string;created_at:number}>();
   if(!row||row.created_at<Date.now()-NOTIFICATION_RETENTION_MS){outcome='no_notice';return c.json({updated:false,member:true,missing:true});}
   const stored=parseUrl(row.path);
   if(row.member_id!==member.id||row.kind!==b.kind||!stored||stored.pathname+stored.search!==url.pathname+url.search){outcome='mismatch';throw new HttpError(409,'enforcement_mismatch');}
   const result=await c.env.DB.prepare(`UPDATE community_notifications SET path=?,extra=json_set(COALESCE(extra,'{}'),'$.deadline',?) WHERE id=? AND member_id=? AND kind=? AND path=?`)
    .bind(url.href,new Date(deadline).toISOString(),row.id,member.id,row.kind,row.path).run();
   if(!result.meta.changes){outcome='mismatch';throw new HttpError(409,'enforcement_mismatch');}
   outcome='updated';
   return c.json({updated:true,member:true});
  }finally{await bumpOp(c.env.DB,'enforcement_notice','update',outcome);}
 });
 return app;
}
