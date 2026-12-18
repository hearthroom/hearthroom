import { createExecutionContext, env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { png } from './fixtures/animated-avatars';
import worker from '../src/index';
import { composeApprovedAlternateCover } from '../src/alternate-cover';
import { upsertCard } from '../src/cards';
import { opsMetrics } from '../src/ops-metrics';
import type { Env } from '../src/types';
import { workPolicyGateway } from '../src/work-policy';
import { bearer, makeDiscoveryReader, resetDb, restoreUpstream, role, rolesOnProviders, whoAmI } from './helpers';

const objects = new Map<string, ArrayBuffer>();
const bucket = {
  put: vi.fn(async (key: string, bytes: ArrayBuffer) => {
    if (!(bytes instanceof ArrayBuffer)) throw new TypeError('R2 requires a known body length');
    objects.set(key,bytes);
  }),
  head: vi.fn(async (key: string) => objects.has(key) ? {} : null),
  get: vi.fn(async (key: string) => objects.has(key)
    ? { body: new Response(objects.get(key)!).body, arrayBuffer: async () => objects.get(key)!,
        customMetadata:{width:'96',height:'128'}, httpMetadata: { contentType: 'image/png' } } : null),
};
const images = {
  info: vi.fn(async () => ({ format: 'image/png', width: 96, height: 128, fileSize: 40 })),
  input: vi.fn(),
};
const path = '/v1/me/cards/alternate-draft/cover-alternate';
const localEnv = () => ({ ...env, AVATARS: bucket, IMAGES: images }) as unknown as Env;
const call = (url: string, init: RequestInit = {}) =>
  worker.fetch(new Request('https://c.test' + url, init),localEnv(),createExecutionContext());
const upload = () => call(path, {
  method: 'PUT', headers: { ...bearer(), 'Content-Type': 'image/png' },
  body: Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0)),
});

it('exposes only the exact approved derivative, composes it once and revokes the old image after a draft replacement', async () => {
  await makeDiscoveryReader(10001, ['r18g']);
  const saved = await upsertCard(env.DB,role({roleId:'alternate-draft',tags:['R18G']}),Date.now());
  expect((await upload()).status).toBe(200);
  const key = await env.DB.prepare('SELECT cover_alternate_key FROM card_numbers WHERE num=?').bind(saved.id).first<string>('cover_alternate_key');
  await env.DB.prepare('UPDATE card_numbers SET cover_alternate_enabled=1 WHERE num=?').bind(saved.id).run();
  await env.DB.prepare(`INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,card_id,cover_alternate_key,state,created_at)
    VALUES ('sealed-b','work-b','author','seal-b','alternate-draft','arkolink',?,?,'approved',0)`).bind(saved.id,key).run();
  await env.DB.prepare("UPDATE cards SET approved_version_id='sealed-b' WHERE id=?").bind(saved.id).run();
  const transforms: ImageTransform[] = [];
  const transform = {
    transform: (options: ImageTransform) => { transforms.push(options); return transform; },
    draw: vi.fn(() => transform),
    output: vi.fn(async () => ({response: () => new Response('rendered jpeg')})),
  };
  images.input.mockReturnValue(transform);
  const url = `/v1/cards/${saved.id}/alternate-cover?revision=${key}`;
  expect((await call(url)).status).toBe(404);
  await composeApprovedAlternateCover(localEnv(),key!);
  await composeApprovedAlternateCover(localEnv(),key!);
  expect(transforms).toMatchObject([
    {width:1200,height:630,fit:'cover',blur:24},
    {width:473,height:630,fit:'contain'},
    {width:384,height:512,fit:'cover'},
  ]);
  expect(transform.draw).toHaveBeenCalledWith(transform,{left:363,top:0});
  expect(transform.output).toHaveBeenCalledTimes(2);
  expect(await opsMetrics(env.DB)).toContain('hearthroom_cover_alternate_total{operation="compose",outcome="success"} 1');
  expect(new TextDecoder().decode(await (await call(url)).arrayBuffer())).toBe('rendered jpeg');
  expect((await call(url + '&variant=share')).headers.get('content-type')).toBe('image/jpeg');
  expect(await (await call('/v1/cards?sort=new')).json()).toMatchObject({items:[]});
  const list = await (await call('/v1/cards?sort=new&nsfw=1', { headers: bearer() })).json() as {items:object[]};
  expect(list.items[0]).toMatchObject({coverAlternateUrl:url});
  expect(await (await call(`/v1/cards/${saved.id}`)).json()).not.toHaveProperty('coverAlternateUrl');
  expect((await upload()).status).toBe(200);
  expect((await call(url)).status).toBe(404);
});

beforeEach(async () => {
  await resetDb();
  objects.clear();
  vi.clearAllMocks();
  whoAmI(10001);
  rolesOnProviders({ arkolink: [{ roleId: 'alternate-draft', tags: ['R18G'] }] });
  vi.spyOn(workPolicyGateway,'owner').mockResolvedValue({} as Awaited<ReturnType<typeof workPolicyGateway.owner>>);
});
afterEach(() => {
  restoreUpstream();
  vi.restoreAllMocks();
});

it('keeps an uploaded alternate private and retains it when the author removes the qualifying tag', async () => {
  const stored = await upload();
  expect(stored.status).toBe(200);
  const state = await stored.json() as { num: number; coverAlternateHasImage: boolean };
  expect(state.coverAlternateHasImage).toBe(true);
  expect(await env.DB.prepare("SELECT count(*) AS n FROM avatar_cleanup WHERE key LIKE 'alternate-covers/%'").first()).toEqual({n:0});
  expect((await call(path, { headers: bearer() })).status).toBe(200);
  expect((await call(`/v1/cards/${state.num}/alternate-cover`)).status).toBe(404);
  whoAmI(20002);
  expect((await call(path, { headers: bearer() })).status).toBe(403);
  expect((await upload()).status).toBe(403);
  whoAmI(10001);
  rolesOnProviders({ arkolink: [{ roleId: 'alternate-draft', tags: ['Roleplay'] }] });
  expect((await upload()).status).toBe(409);
  expect((await call(path, { headers: bearer() })).status).toBe(200);
  expect(bucket.put).toHaveBeenCalledTimes(1);
  expect(images.input).not.toHaveBeenCalled();
});
