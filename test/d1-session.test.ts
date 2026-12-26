import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { BOOKMARK_COOKIE, startsAtPrimary, withD1Session } from '../src/d1-session';

it('starts writes, sign-in callbacks and server-to-server calls at the primary; reads and the two auth reads may use a replica',()=>{
  expect(startsAtPrimary('GET','/v1/cards/100076')).toBe(false);
  expect(startsAtPrimary('HEAD','/')).toBe(false);
  expect(startsAtPrimary('POST','/v1/auth/token')).toBe(false);
  expect(startsAtPrimary('POST','/v1/auth/session')).toBe(false);
  expect(startsAtPrimary('POST','/v1/auth/logout')).toBe(true);
  expect(startsAtPrimary('PUT','/v1/me/conversations')).toBe(true);
  expect(startsAtPrimary('DELETE','/v1/me/cards/x/saves/y')).toBe(true);
  expect(startsAtPrimary('GET','/auth/callback')).toBe(true);
  expect(startsAtPrimary('GET','/internal/community/x')).toBe(true);
});

it('reads follow visibility at the primary so a newly hidden count or list reaches every viewer at once',()=>{
  for (const path of ['/v1/authors','/v1/authors/abcdefgh','/v1/authors/abcdefgh/following','/v1/authors/abcdefgh/followers','/v1/me/followers','/v1/me/following-list'])
    expect(startsAtPrimary('GET',path)).toBe(true);
  expect(startsAtPrimary('GET','/v1/authors/abcdefgh/badges')).toBe(false);
});

it('reads the current visibility revision at the primary for proof-cached aggregate routes',()=>{
  for (const path of ['/v1/tags','/v1/fandoms','/v1/authors','/v1/suggest'])
    expect(startsAtPrimary('GET',path)).toBe(true);
  expect(startsAtPrimary('GET','/v1/tags/counts')).toBe(true);
});

it('opens a primary session for author HTML across supported locales and trailing slashes',()=>{
  for (const path of ['/authors/abcdefgh','/zh-Hans/authors/abcdefgh','/en/authors/abcdefgh/','/ja/authors/abcdefgh','/ko/authors/abcdefgh'])
    expect(startsAtPrimary('GET',path)).toBe(true);
  expect(startsAtPrimary('HEAD','/authors/abcdefgh')).toBe(true);
  expect(startsAtPrimary('GET','/authors')).toBe(false);
});

function recorder(){
  const seen:string[]=[];
  const db={withSession(c:string){seen.push(c);return env.DB.withSession(c as any);}} as unknown as D1Database;
  return {seen,env:{...env,DB:db} as any};
}

it('checks updated review rows and counts at the primary after a queue refresh',()=>{
  const r=recorder();
  withD1Session(new Request('https://hearthroom.club/v1/review/queue?tab=manual&refreshCounts=1'),r.env);
  expect(r.seen).toEqual(['first-primary']);
});

it('reads primary visibility for percent-encoded aggregate paths routed by Hono',()=>{
  const r=recorder();
  withD1Session(new Request('https://hearthroom.club/v1/%74ags'),r.env);
  expect(r.seen).toEqual(['first-primary']);
});

it('lets verified first screens use replicas and honors the author bookmark',()=>{
  const r=recorder();
  r.env.PUBLIC_LIST_RESPONSE_CACHE_TTL_SECONDS='300';
  for (const path of ['/v1/cards?zone=zh','/v1/cards?zone=zh&offset=5','/v1/cards?sort=random','/v1/cards/100076']) {
    withD1Session(new Request(`https://hearthroom.club${path}`),r.env);
  }
  const bookmark='00000000-0000002d-00000000-00000000000000000000000000000000';
  withD1Session(new Request('https://hearthroom.club/v1/cards?zone=zh',{headers:{Cookie:`${BOOKMARK_COOKIE}=${bookmark}`}}),r.env);
  expect(r.seen).toEqual(['first-unconstrained','first-unconstrained','first-unconstrained','first-unconstrained',bookmark]);
});

it('reads author visibility and operation absence from primary even without a prior bookmark',async()=>{
  const r=recorder();
  for(const path of ['/v1/me/cards/100076/author-reference','/v1/me/cards/100076/visibility','/v1/me/cards/100076/visibility/operations/missing','/v1/me/cards/100076/publication/operations/missing']){
    const session=withD1Session(new Request(`https://hearthroom.club${path}`),r.env);
    await session.env.DB.prepare('SELECT 1').first();
    expect(session.finish(new Response('ok')).headers.get('Set-Cookie')).toContain(`${BOOKMARK_COOKIE}=`);
  }
  expect(r.seen).toEqual(['first-primary','first-primary','first-primary','first-primary']);
  expect(startsAtPrimary('GET','/v1/me/cards/100076')).toBe(false);
});

it('reads room-report moderation queue and detail from primary so pending tabs never miss new reports due to replica lag', () => {
  for (const path of ['/v1/moderation/room-reports', '/v1/moderation/room-reports/RR-ABCD-EFGH']) {
    expect(startsAtPrimary('GET', path)).toBe(true);
  }
});

it('opens the session from the bookmark the browser brings back, and ignores malformed ones',()=>{
  const r=recorder();
  const bookmark='00000000-0000002d-00000000-00000000000000000000000000000000';
  withD1Session(new Request('https://hearthroom.club/v1/cards/1',{headers:{Cookie:`a=1; ${BOOKMARK_COOKIE}=${bookmark}`}}),r.env);
  withD1Session(new Request('https://hearthroom.club/v1/cards/1',{headers:{Cookie:`${BOOKMARK_COOKIE}=first-primary`}}),r.env);
  withD1Session(new Request('https://hearthroom.club/v1/cards/1'),r.env);
  withD1Session(new Request('https://hearthroom.club/v1/me/conversations',{method:'PUT',headers:{Cookie:`${BOOKMARK_COOKIE}=${bookmark}`}}),r.env);
  expect(r.seen).toEqual([bookmark,'first-unconstrained','first-unconstrained','first-primary']);
});

it('hands the bookmark back after a write so the next read sees it, but not on plain reads',async()=>{
  const write=withD1Session(new Request('https://hearthroom.club/v1/me/conversations',{method:'PUT'}),env as any);
  await write.env.DB.prepare('SELECT 1').first();
  const cookie=write.finish(new Response('ok')).headers.get('Set-Cookie')??'';
  expect(cookie).toMatch(new RegExp(`^${BOOKMARK_COOKIE}=[0-9a-f-]+; Path=/; Max-Age=300; HttpOnly; Secure; SameSite=Lax$`));
  const read=withD1Session(new Request('https://hearthroom.club/v1/cards/1'),env as any);
  await read.env.DB.prepare('SELECT 1').first();
  expect(read.finish(new Response('ok')).headers.get('Set-Cookie')).toBeNull();
});

it('uses primary for CLI review reads without a shared browser cookie', () => {
  const r = recorder();
  for (const path of ['/v1/review/queue?tab=new&lane=new', '/v1/review/id/detail?lane=new', '/v1/review/id/detail']) {
    withD1Session(new Request(`https://hearthroom.club${path}`), r.env);
  }
  expect(r.seen).toEqual(['first-primary', 'first-primary', 'first-unconstrained']);
});

it('starts public entry reads at primary while moderator changes can invalidate cached responses',()=>{
 const r=recorder();
 for(const path of ['/v1/cards','/v1/landing/cards','/v1/cards/100001/platforms','/v1/cards/100001']){
  withD1Session(new Request('https://c.test'+path),{...r.env,MODERATION_V2_ENABLED:'true'});
 }
 expect(r.seen).toEqual(Array(4).fill('first-primary'));
});

it('compares a poll locale against current state even after a quick language reversal',()=>{
  const r=recorder();
  for (const query of ['?lang=ja','?lang=en','']) {
    withD1Session(new Request('https://sukisuki.ai/v1/me/community/notifications/summary'+query),r.env);
  }
  expect(r.seen).toEqual(['first-primary','first-primary','first-unconstrained']);
});

it('sends the bookmark back with a save re-read, so opening the card next does not reach an older replica',async()=>{
  const cookieAfter=async(path:string)=>{
    const session=withD1Session(new Request(`https://hearthroom.club${path}`),env as any);
    await session.env.DB.prepare('SELECT 1').first();
    return session.finish(new Response('ok')).headers.get('Set-Cookie');
  };
  expect(await cookieAfter('/v1/me/cards/r1/saves?fresh=1')).toContain(`${BOOKMARK_COOKIE}=`);
  expect(await cookieAfter('/v1/me/cards/r1/saves')).toBeNull();
});
