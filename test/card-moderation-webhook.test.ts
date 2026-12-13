import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker, { syncBatch } from '../src/index';
import { upsertCard } from '../src/cards';
import { makeMember, resetDb, role } from './helpers';
import { opsMetrics } from '../src/ops-metrics';
import { RoleGone, upstream } from '../src/upstream';

afterEach(() => vi.restoreAllMocks());

const secret = 'local-synthetic-webhook-secret';
const source = '8ea4a734-7dd3-4ff1-bd6f-83a16555bb63';
const encoder = new TextEncoder();
let cardId: string;
const event = (type: string, createdAt = Date.now()) => ({
  id: 'evt_' + crypto.randomUUID(), type, version: 1, createdAt: new Date(createdAt).toISOString(),
  data: { roleId: source, publicNo: 1234, ...(type === 'role.taken_down' ? {reason:'copyright'} : {}) },
});

async function deliver(payload: ReturnType<typeof event>, opts: { timestamp?: number; tamper?: boolean; eventHeader?: string } = {}) {
  const timestamp = opts.timestamp ?? Math.floor(Date.now()/1000);
  const body = JSON.stringify(payload);
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode(`${timestamp}.${body}`)));
  const hexadecimal = Array.from(sig, x=>x.toString(16).padStart(2,'0')).join('');
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request('https://c.test/internal/provider/moderation-webhook',{
    method:'POST', body:opts.tamper ? body+' ' : body, headers:{
      'Content-Type':'application/json', 'Harbor-Event-Id':opts.eventHeader ?? payload.id,
      'Harbor-Signature':`t=${timestamp},v1=${hexadecimal}`,
    },
  }),{...env,PROVIDER_MODERATION_WEBHOOK_SECRET:secret},ctx);
  await waitOnExecutionContext(ctx);
  return response;
}
beforeEach(async()=>{
  await resetDb();
  await makeMember(10001);
  cardId=(await upsertCard(env.DB,role({roleId:source,name:'Provider fixture'}),Date.now()-5000)).id;
});
it('authenticates the raw envelope, uses its stable ID, and only notifies the matching work author',async()=>{
  const takedown=event('role.taken_down',Date.now()-2000);
  expect((await deliver(takedown,{tamper:true})).status).toBe(401);
  expect((await deliver(takedown,{timestamp:Math.floor(Date.now()/1000)-301})).status).toBe(401);
  expect((await deliver(takedown,{eventHeader:'other-event'})).status).toBe(400);
  expect((await deliver(takedown)).status).toBe(204);
  expect((await deliver(takedown)).status).toBe(204);
  expect((await deliver(event('role.restored',Date.now()-1000))).status).toBe(204);
  expect((await deliver(event('role.restored',Date.now()-100))).status).toBe(204);
  expect((await deliver(event('role.taken_down',Date.now()-500))).status).toBe(204);
  expect((await deliver(event('role.taken_down',Date.now()-3000))).status).toBe(204);
  const notices=await env.DB.prepare("SELECT member_id,path,json_extract(extra,'$.action') action,json_extract(extra,'$.reason') reason FROM community_notifications WHERE kind='card_moderation' ORDER BY created_at").all();
  expect(notices.results).toEqual([
    {member_id:'member-10001',path:`/cards/${cardId}/edit`,action:'provider_takedown',reason:'copyright'},
    {member_id:'member-10001',path:`/cards/${cardId}/edit`,action:'provider_restore',reason:''},
  ]);
});

const visibility = () => env.DB.prepare('SELECT status,provider_public_blocked FROM cards WHERE id=?').bind(cardId).first();
const revision = () => env.DB.prepare('SELECT revision FROM moderation_clock WHERE id=1').first<number>('revision');

it.each([false,true])('reconciles both legacy and sealed public works without withdrawing approval (sealed=%s)',async sealed=>{
  const target=sealed ? crypto.randomUUID() : source;
  if (sealed) await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE id=?').bind(target,cardId).run();
  const initial=await revision();
  const at=Date.now()-2000;
  const takedown=event('role.taken_down',at);
  takedown.data.roleId=target;
  expect((await deliver(takedown)).status).toBe(204);
  expect(await visibility()).toEqual({status:'approved',provider_public_blocked:1});
  const blocked=await revision();
  expect(blocked).toBeGreaterThan(initial!);
  expect((await deliver(takedown)).status).toBe(204);
  expect(await revision()).toBe(blocked);

  const restored=event('role.restored',at+1000);
  restored.data.roleId=target;
  expect((await deliver(restored)).status).toBe(204);
  expect(await visibility()).toEqual({status:'approved',provider_public_blocked:0});
  expect(await revision()).toBeGreaterThan(blocked!);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM card_moderation_receipts WHERE card_id=? AND action='provider_restore'").bind(cardId).first<number>('n')).toBe(1);
  const metrics=await opsMetrics(env.DB);
  expect(metrics).toContain('hearthroom_provider_takedown_projection_total{operation="apply",outcome="blocked"} 1');
  expect(metrics).toContain('hearthroom_provider_takedown_projection_total{operation="apply",outcome="cleared"} 1');
  const outbox=await env.DB.prepare('SELECT COUNT(*) AS n FROM catalog_count_outbox WHERE card_id=?').bind(cardId).first<number>('n');
  expect(outbox).toBeGreaterThanOrEqual(3);
});

it('retains a simultaneous source hold and drops obsolete version holds after a repin',async()=>{
  const target=crypto.randomUUID(),next=crypto.randomUUID();
  await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE id=?').bind(target,cardId).run();
  const at=Date.now()-4000;
  const change=(type:string,roleId:string,offset:number)=>{
    const value=event(type,at+offset);value.data.roleId=roleId;
    return deliver(value);
  };
  await change('role.taken_down',source,0);
  await change('role.taken_down',target,100);
  await change('role.restored',target,200);
  expect(await visibility()).toMatchObject({provider_public_blocked:1});
  await change('role.restored',source,300);
  expect(await visibility()).toMatchObject({provider_public_blocked:0});
  await change('role.taken_down',target,400);
  expect(await visibility()).toMatchObject({provider_public_blocked:1});
  await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE id=?').bind(next,cardId).run();
  expect(await visibility()).toMatchObject({provider_public_blocked:0});
  await change('role.restored',target,500);
  await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE id=?').bind(target,cardId).run();
  expect(await visibility()).toMatchObject({provider_public_blocked:0});
  await change('role.taken_down',target,450);
  expect(await visibility()).toMatchObject({provider_public_blocked:0});
});

it('does not let an earlier background 404 undo a Provider restore',async()=>{
  const target=crypto.randomUUID();
  await env.DB.prepare('UPDATE cards SET approved_hosted_role_id=? WHERE id=?').bind(target,cardId).run();
  const started=Promise.withResolvers<void>();
  const delayed=Promise.withResolvers<never>();
  vi.spyOn(upstream,'fetchRole').mockImplementation(async()=>{
    started.resolve();
    return delayed.promise;
  });
  const sync=syncBatch({...env,SYNC_BATCH_SIZE:'1'});
  try {
    await started.promise;
    const at=Date.now()-1500;
    const takedown=event('role.taken_down',at);
    takedown.data.roleId=target;
    expect((await deliver(takedown)).status).toBe(204);
    const restored=event('role.restored',at+1000);
    restored.data.roleId=target;
    expect((await deliver(restored)).status).toBe(204);
  } finally {
    delayed.reject(new RoleGone());
    await sync;
  }
  expect(await visibility()).toEqual({status:'approved',provider_public_blocked:0});
});
