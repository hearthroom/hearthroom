import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import worker from '../src/index';
import { upsertCard } from '../src/cards';
import { makeMember, resetDb, role } from './helpers';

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
