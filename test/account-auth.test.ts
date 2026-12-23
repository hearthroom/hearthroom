import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { upstream } from '../src/upstream';
import { recordD1, resetDb } from './helpers';
import { accountAuthMaintenance, openAuth, sealAuth } from '../src/account-auth';
import { DEFAULT_PROVIDER } from '../src/providers';
import type { Env } from '../src/types';
import { ADULT_CONSENT_VERSION } from '../shared/adult-consent';

const origin = 'https://hearthroom.club';
const authEnv = () => ({ ...env, AUTH_ENABLED: 'true', AUTH_SILENT_ENABLED:'true', AUTH_ALLOWED_ORIGINS: origin,
  AUTH_KEYRING: JSON.stringify({ active: 'test', keys: { test: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' } }),
  AUTH_METRICS_SECRET: 'metrics-test-only', ...envOverride });
// 預設模擬沒設固定客戶端的自架部署（動態註冊路徑）；固定客戶端的測試自己設。
let envOverride: Record<string, string> = {ARKOLINK_CLIENT_ID:''};
let background: Promise<unknown>[] | undefined;
const context = { waitUntil: (p: Promise<unknown>) => { background?.push(p); }, passThroughOnException() {} } as ExecutionContext;
let cookies: Record<string, string> = {};
function cookieHeader() { return Object.entries(cookies).map(([k,v])=>`${k}=${v}`).join('; '); }
async function request(path: string, body?: unknown, extra: Record<string,string> = {}) {
  const response = await worker.fetch(new Request(origin + '/v1/auth/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin, 'X-Hearthroom-Request': '1', Cookie: cookieHeader(), 'Content-Type':'application/json', ...extra },
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
  }), authEnv(), context);
  receiveCookies(response);
  return response;
}
function receiveCookies(response: Response) {
  for (const c of response.headers.getSetCookie()) {
    const pair = c.split(';')[0]; const eq = pair.indexOf('=');
    cookies[pair.slice(0,eq)]=pair.slice(eq+1);
  }
}
beforeEach(async()=>{ await resetDb(); cookies={}; envOverride={ARKOLINK_CLIENT_ID:''}; });
afterEach(()=>{ background=undefined; vi.restoreAllMocks(); });

it('adds exact pro auth origins without replacing the existing allowlist or CSRF checks', async()=>{
  envOverride.AUTH_ADDITIONAL_ORIGINS='https://sukisuki.pro,https://www.sukisuki.pro,https://play.sukisuki.pro';
  expect((await request('config')).status).toBe(200);
  const www=await worker.fetch(new Request('https://www.sukisuki.pro/v1/auth/config'),authEnv(),context);
  expect(www.status).toBe(301);
  expect(www.headers.get('location')).toBe('https://sukisuki.pro/v1/auth/config');
  for(const host of ['sukisuki.pro','play.sukisuki.pro']){
    const r=await worker.fetch(new Request(`https://${host}/v1/auth/config`),authEnv(),context);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(await r.json()).toEqual({managed:true,previousProvider:(authEnv() as Env).AUTH_PREVIOUS_PROVIDER_NAMESPACE,browserGrantBridge:false});
    const cross=await worker.fetch(new Request(`https://${host}/v1/auth/start`,{
      method:'POST',headers:{Origin:origin,'X-Hearthroom-Request':'1','Content-Type':'application/json'},body:'{}',
    }),authEnv(),context);
    expect(cross.status).toBe(403);
  }
  for(const host of ['sukisuki.pro.evil.test','evil.sukisuki.pro','c1.sukisuki.pro']){
    const r=await worker.fetch(new Request(`https://${host}/v1/auth/config`),authEnv(),context);
    expect([403,404]).toContain(r.status);
  }
});

it('advertises managed auth only with complete configuration and rejects cross-origin starts', async()=>{
  envOverride.AUTH_PREVIOUS_PROVIDER_NAMESPACE='';
  expect(await (await request('config')).json()).toEqual({managed:true});
  const r=await request('start',{provider:'arkolink',returnTo:'/me'},{Origin:'https://attacker.test'});
  expect(r.status).toBe(403);
});

function providers(){
  let serial=0;
  const identity=new Map<string,number>();
  vi.spyOn(upstream,'fetchMe').mockImplementation(async(_env,token)=>{
    const id=identity.get(token);if(!id)throw new Error('invalid access');
    return {accountNumId:id,nickName:'Test account',avatar:''};
  });
  vi.spyOn(upstream,'fetchMyRoles').mockResolvedValue({items:[],hasNext:false} as any);
  const network=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
    // Match the production Workers fetch boundary: redirect:error throws before I/O.
    if(init?.redirect==='error')throw new TypeError('Workers fetch only supports follow or manual redirects');
    const url=String(input);
    if(url.endsWith('/oauth/register'))return Response.json({client_id:url.includes('api.previous-provider.test')?'harbor-client':'luna-client'});
    if(url.endsWith('/oauth/revoke'))return new Response('',{status:200});
    if(url.endsWith('/open/v1/me/referral'))return Response.json({registeredAt:new Date().toISOString()});
    if(url.endsWith('/oauth/token')){
      const body=new URLSearchParams(String(init?.body)),id=Number(body.get('code')||'22');
      const accessToken=`test-access-${++serial}`;identity.set(accessToken,id);
      return Response.json({access_token:accessToken,refresh_token:`test-refresh-${serial}`,expires_in:3600});
    }
    throw new Error('unexpected upstream');
  });
  return {network,identity};
}
async function login(provider:string,id:number,linkFrom?:string){
  const start=await request('start',{provider,returnTo:'/me',linkFrom});
  expect(start.status).toBe(200);
  const url=new URL((await start.json() as any).url);
  const response=await request('complete',{code:String(id),state:url.searchParams.get('state')});
  expect(response.status).toBe(200);
  return response.json() as Promise<any>;
}
async function connection(path:string,provider:string,token:string,choice={}){
  return worker.fetch(new Request(origin+'/v1/me/connections'+path,{method:'POST',headers:{Origin:origin,Cookie:cookieHeader(),'X-Hearthroom-Request':'1','X-Provider':'arkolink','Content-Type':'application/json'},body:JSON.stringify({provider,token,...choice})}),authEnv(),context);
}
it('requires fresh provider sign-in after a site logout until the next successful sign-in', async()=>{
  providers();
  const authorize = async () => {
    const start = await request('start', {provider: DEFAULT_PROVIDER, returnTo: '/play/example'});
    expect(start.status).toBe(200);
    return new URL((await start.json() as {url: string}).url);
  };
  expect((await authorize()).searchParams.get('prompt')).toBeNull();
  await login(DEFAULT_PROVIDER, 22);
  const logout = await request('logout', {});
  expect(logout.status).toBe(200);
  expect(logout.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^__Host-hr-reauth=[A-Za-z0-9_-]{43};.*HttpOnly/));
  expect((await request('start', {provider: DEFAULT_PROVIDER, silent: true})).status).toBe(503);
  const retry = await authorize();
  expect(retry.searchParams.get('prompt')).toBe('login');
  expect(retry.searchParams.get('code_challenge_method')).toBe('S256');
  expect((await request('cancel', {})).status).toBe(200);
  const next = await authorize();
  expect(next.searchParams.get('prompt')).toBe('login');
  const done = await request('complete', {code: '31', state: next.searchParams.get('state')});
  expect(done.status).toBe(200);
  expect(await done.json()).toMatchObject({returnTo: '/play/example'});
  const session = await request('session', {provider: DEFAULT_PROVIDER});
  expect(await session.json()).toMatchObject({me: {accountNumId: 31}});
  expect((await authorize()).searchParams.get('prompt')).toBeNull();
});

it('keeps a newer logout when an older sign-in response arrives afterward', async()=>{
  providers();
  await login(DEFAULT_PROVIDER, 22);
  expect((await request('logout', {})).status).toBe(200);
  const start = await request('start', {provider: DEFAULT_PROVIDER});
  const url = new URL((await start.json() as {url: string}).url);
  expect(url.searchParams.get('prompt')).toBe('login');

  const beforeResponse = {...cookies};
  const completion = await request('complete', {code: '31', state: url.searchParams.get('state')});
  expect(completion.status).toBe(200);

  // Logout reaches the Worker before the earlier response reaches the browser.
  cookies = beforeResponse;
  expect((await request('logout', {})).status).toBe(200);
  receiveCookies(completion);
  expect((await request('session', {provider: DEFAULT_PROVIDER})).status).toBe(401);
  const retry = await request('start', {provider: DEFAULT_PROVIDER});
  expect(new URL((await retry.json() as {url: string}).url).searchParams.get('prompt')).toBe('login');
});

it('counts managed interactive success and silent miss by UI locale and edge country', async()=>{
  providers();
  background=[];
  const headers={'CF-IPCountry':'HK','language':'en'};
  const start=await request('start',{provider:'arkolink',locale:'zh-Hant'},headers);
  const state=new URL((await start.json() as {url:string}).url).searchParams.get('state');
  expect((await request('complete',{state,code:'42'},headers)).status).toBe(200);
  expect((await request('session',{provider:'arkolink',firstEntry:'interactive'},{...headers,language:'zh-Hant'})).status).toBe(200);
  expect((await request('session',{provider:'arkolink'},headers)).status).toBe(200);
  const silent=await request('start',{provider:'arkolink',silent:true,locale:'ja'},headers);
  const silentState=new URL((await silent.json() as {url:string}).url).searchParams.get('state');
  expect(await (await request('complete',{state:silentState,error:'login_required'},headers)).json())
    .toMatchObject({authenticated:false});
  await Promise.all(background);

  const metrics=await (await worker.fetch(new Request(origin+'/metrics'),authEnv(),context)).text();
  expect(metrics).toContain('auth_funnel_attempts_total{step="hearthroom_start",mode="interactive",app="hearthroom",locale="zh-Hant",country="HK",result="ok",code="none"} 1');
  expect(metrics).toContain('auth_funnel_attempts_total{step="hearthroom_callback",mode="interactive",app="hearthroom",locale="zh-Hant",country="HK",result="ok",code="none"} 1');
  expect(metrics).toContain('auth_funnel_attempts_total{step="hearthroom_session",mode="interactive",app="hearthroom",locale="zh-Hant",country="HK",result="ok",code="none"} 1');
  expect(metrics).toContain('auth_funnel_attempts_total{step="hearthroom_callback",mode="silent",app="hearthroom",locale="ja",country="HK",result="fail",code="login_required"} 1');
  expect(metrics).toContain('auth_funnel_attempts_total{step="hearthroom_first_entry",mode="interactive",app="hearthroom",locale="zh-Hant",country="HK",result="ok",code="none"} 1');
  expect(metrics).not.toContain(silentState);
});

it('requests prompt=none with the existing PKCE, state and return path',async()=>{
  providers();
  const response=await request('start',{provider:'arkolink',silent:true,returnTo:'/en/cards/123?x=y#last'});
  const url=new URL((await response.json() as any).url);
  expect(url.searchParams.get('prompt')).toBe('none');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.get('state')).toBeTruthy();
});
it('keeps silent authorization disabled until explicitly enabled without blocking interactive login',async()=>{
  const p=providers();envOverride.AUTH_SILENT_ENABLED='false';
  expect((await request('start',{provider:'arkolink',silent:true})).status).toBe(503);
  expect(p.network).not.toHaveBeenCalled();
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_auth_attempts').first<any>()).n).toBe(0);
  expect((await request('start',{provider:'arkolink'})).status).toBe(200);
});
it.each(['login_required','consent_required','interaction_required','account_selection_required'])('settles a silent %s without signup or upstream calls',async(error)=>{
  const p=providers(),response=await request('start',{provider:'arkolink',silent:true,returnTo:'/me'});
  const url=new URL((await response.json() as any).url),state=url.searchParams.get('state');p.network.mockClear();
  const done=await request('complete',{state,error});
  expect(done.status).toBe(200);
  expect(await done.json()).toEqual({silent:true,authenticated:false,error,returnTo:'/me'});
  expect(p.network).not.toHaveBeenCalled();
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM members').first<any>()).n).toBe(0);
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_sessions').first<any>()).n).toBe(0);
  expect((await request('complete',{state,error})).status).toBe(400);
  const metrics=await worker.fetch(new Request(origin+'/internal/auth/metrics',{headers:{Authorization:'Bearer metrics-test-only'}}),authEnv(),context);
  expect(await metrics.text()).toContain(`operation="silent",provider="site",outcome="${error}"} 1`);
});
it('does not accept an error callback for an interactive flow or for a different browser',async()=>{
  providers();
  let url=new URL((await (await request('start',{provider:'arkolink'})).json() as any).url);
  expect((await request('complete',{state:url.searchParams.get('state'),error:'login_required'})).status).toBe(400);
  url=new URL((await (await request('start',{provider:'arkolink',silent:true})).json() as any).url);cookies={};
  expect((await request('complete',{state:url.searchParams.get('state'),error:'login_required'})).status).toBe(400);
});
it('silently restores an existing member but never creates a member on a successful upstream code',async()=>{
  providers();await login('harbor',22);cookies={};
  let url=new URL((await (await request('start',{provider:'arkolink',silent:true})).json() as any).url);
  const success=await request('complete',{state:url.searchParams.get('state'),code:'22'});
  expect(success.status).toBe(200);expect(await success.json()).toMatchObject({silent:true,authenticated:true});
  expect((await request('session',{})).status).toBe(200);cookies={};
  url=new URL((await (await request('start',{provider:'arkolink',silent:true})).json() as any).url);
  const denied=await request('complete',{state:url.searchParams.get('state'),code:'99'});
  expect(denied.status).toBe(200);expect(await denied.json()).toMatchObject({silent:true,authenticated:false,error:'consent_required'});
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM members').first<any>()).n).toBe(1);
  expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM account_credentials WHERE external_id='99'").first<any>()).n).toBe(0);
});
it('recovers the Harbor grant on a clean device without exposing another account',async()=>{
 const p=providers();await login('harbor',22);cookies={};await login('harbor',22);
 const a=await (await request('token',{provider:'arkolink'})).json() as any;
 expect(p.identity.get(a.accessToken)).toBe(22);
 cookies={};await login('harbor',99);
 const b=await (await request('token',{provider:'arkolink'})).json() as any;
 expect(p.identity.get(b.accessToken)).toBe(99);expect(b.accessToken).not.toBe(a.accessToken);
});
it('ciphertexts cannot be swapped between accounts and old keys remain readable',async()=>{
 const encrypted=await sealAuth(authEnv(),'credential:arkolink:22:one',{secret:'private'});
 await expect(openAuth(authEnv(),'credential:arkolink:99:one',encrypted)).rejects.toThrow('auth_credentials_unavailable');
 const rotated={...authEnv(),AUTH_KEYRING:JSON.stringify({active:'next',keys:{test:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',next:btoa('b'.repeat(32))}})};
 expect(await openAuth(rotated,'credential:arkolink:22:one',encrypted)).toEqual({secret:'private'});
});
it('keeps revocation retries durable without deleting the community session',async()=>{
 const p=providers();await login('harbor',22);const real=p.network.getMockImplementation()!;
 p.network.mockImplementation(async(input,init)=>String(input).endsWith('/oauth/revoke')?new Response('',{status:503}):real(input,init));
 expect(await (await request('disconnect',{provider:'arkolink'})).json()).toEqual({ok:true,pending:true});
 expect((await request('token',{provider:'arkolink'})).status).toBe(401);
 expect((await request('session',{provider:'arkolink'})).status).toBe(200);
 expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_auth_revocations').first<any>()).n).toBe(1);
 p.network.mockImplementation(real);await env.DB.prepare('UPDATE account_auth_revocations SET retry_at=0').run();await accountAuthMaintenance(authEnv());
 expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_auth_revocations').first<any>()).n).toBe(0);
});

it('requires CSRF protection even for token reads, denies unconfigured origins, and never logs secrets in metrics',async()=>{
  providers();await login('harbor',22);
  expect((await request('token',{provider:'arkolink'},{'X-Hearthroom-Request':''})).status).toBe(403);
  const r=await worker.fetch(new Request(origin+'/internal/auth/metrics',{headers:{Authorization:'Bearer metrics-test-only'}}),authEnv(),context);
  const text=await r.text();expect(text).toContain('hearthroom_auth_operations_total');expect(text).not.toContain('test-access');expect(text).not.toContain('22');
  const config=await worker.fetch(new Request('https://attacker.test/v1/auth/config'),authEnv(),context);
  expect(config.status).toBe(403);
});

async function expire(provider='arkolink'){
  const row=await env.DB.prepare('SELECT * FROM account_credentials WHERE provider=?').bind(provider).first<any>();
  const purpose=`credential:${provider}:${row.external_id}:${row.generation}`;
  const pair=await openAuth<any>(authEnv(),purpose,row.payload);pair.expiresAt=0;
  await env.DB.prepare('UPDATE account_credentials SET expires_at=0,payload=? WHERE generation=?').bind(await sealAuth(authEnv(),purpose,pair),row.generation).run();
  return row;
}

it('refreshes a saved credential into an envelope that binds its account and generation', async () => {
  providers();
  await login(DEFAULT_PROVIDER, 22);
  const legacy = await expire();
  envOverride.CREDENTIAL_ENVELOPE_V2 = 'true';

  expect((await request('token', {provider: DEFAULT_PROVIDER})).status).toBe(200);
  const row = await env.DB.prepare('SELECT external_id, generation, payload FROM account_credentials').first<{
    external_id: string; generation: string; payload: string;
  }>();
  expect(row!.generation).toBe(legacy.generation);
  expect(JSON.parse(row!.payload).v).toBe(2);
  expect(await openAuth(authEnv(), `credential-v2:${row!.external_id}:${row!.generation}`, row!.payload))
    .toMatchObject({accessToken: 'test-access-2', refreshToken: 'test-refresh-2'});
  await expect(openAuth(authEnv(), `credential-v2:99:${row!.generation}`, row!.payload))
    .rejects.toThrow('auth_credentials_unavailable');
  await expect(openAuth(authEnv(), `credential-v2:${row!.external_id}:different`, row!.payload))
    .rejects.toThrow('auth_credentials_unavailable');
  expect((await request('token', {provider: DEFAULT_PROVIDER})).status).toBe(200);
});

it('moves the managed login page to Arkolink while existing and new grants refresh at their original issuer', async () => {
  const { network } = providers();
  const original = 'https://api.previous-provider.test';
  const arkolink = 'https://api.arkolink.com';
  const resource = original + '/open/v1';
  envOverride.ARKOLINK_CLIENT_ID = 'hearthroom-fixed-client';
  // Stored sign-ins stay on their issuer's audience here; moving them is covered in credential-audience.test.ts.
  await login('harbor', 22);
  const session = cookies['__Host-hr-session'];
  expect(session).toBeTruthy();
  envOverride.ARKOLINK_AUTHORIZATION_ORIGIN = arkolink;

  await expire();
  expect((await request('token', { provider: 'arkolink' })).status).toBe(200);
  const refreshed = await request('session', {});
  expect(refreshed.status).toBe(200);
  expect(cookies['__Host-hr-session']).toBe(session);

  const start = await request('start', { provider: 'arkolink' });
  expect(start.status).toBe(200);
  const authorize = new URL((await start.json() as { url: string }).url);
  expect(authorize.origin + authorize.pathname).toBe(arkolink + '/oauth/authorize');
  expect(authorize.searchParams.get('resource')).toBe(resource);
  expect((await request('complete', { state: authorize.searchParams.get('state'), code: '22' })).status).toBe(200);
  await expire();
  expect((await request('token', { provider: 'arkolink' })).status).toBe(200);

  const tokenCalls = network.mock.calls.filter(([target]) => String(target).endsWith('/oauth/token'));
  expect(tokenCalls.map(([target, options]) => [target, new URLSearchParams(String(options?.body)).get('resource')]))
    .toEqual(Array.from({ length: 4 }, () => [original + '/oauth/token', resource]));
  expect(await env.DB.prepare('SELECT count(*) AS n FROM members').first()).toMatchObject({ n: 1 });
});
it('exchanges each managed login at its original issuer across the default switch', async () => {
  const { network } = providers();
  const old = 'https://api.previous-provider.test';
  const next = 'https://api.arkolink.com';
  envOverride.ARKOLINK_CLIENT_ID = 'hearthroom-fixed-client';
  envOverride.ARKOLINK_AUTHORIZATION_ORIGIN = next;
  const startAt = async (base:string) => {
    const started = await request('start', { provider:'arkolink' });
    expect(started.status).toBe(200);
    const url = new URL((await started.json() as {url:string}).url);
    expect(url.searchParams.get('resource')).toBe(base+'/open/v1');
    return url.searchParams.get('state');
  };
  const legacy = await startAt(old);
  envOverride.ARKOLINK_API_BASE = next;
  expect((await request('complete', {state:legacy, code:'22'})).status).toBe(200);
  const fresh = await startAt(next);
  expect((await request('complete', {state:fresh, code:'22'})).status).toBe(200);
  expect(await env.DB.prepare('SELECT audience FROM account_credentials').first()).toMatchObject({audience:'arkolink'});
  await expire();
  expect((await request('token',{provider:'arkolink'})).status).toBe(200);
  expect((await request('disconnect',{provider:'arkolink'})).status).toBe(200);
  const requests = network.mock.calls.filter(([target]) => String(target).includes('/oauth/'));
  expect(requests.map(([target, options]) => [target, new URLSearchParams(String(options?.body)).get('resource')])).toEqual([
    [old+'/oauth/token',old+'/open/v1'],
    [next+'/oauth/token',next+'/open/v1'],
    [next+'/oauth/token',next+'/open/v1'],
    [next+'/oauth/revoke',null],
  ]);
});

it('uses edge-supported non-following requests for registration, exchange, refresh and revoke',async()=>{
  const p=providers();await login('harbor',22);await expire();
  expect((await request('token',{provider:'arkolink'})).status).toBe(200);
  expect((await request('disconnect',{provider:'arkolink'})).status).toBe(200);
  expect(p.network.mock.calls.map(([url])=>new URL(String(url)).pathname)).toEqual([
    '/oauth/register','/oauth/token','/oauth/token','/oauth/revoke',
  ]);
  for(const [,init] of p.network.mock.calls)expect(init?.redirect).toBe('manual');
});

it('rejects a provider registration redirect without creating a flow or sending another request',async()=>{
  const p=providers();
  p.network.mockResolvedValue(new Response(null,{status:307,headers:{Location:'https://attacker.test/receive'}}));
  expect((await request('start',{provider:'arkolink'})).status).toBe(503);
  expect(p.network).toHaveBeenCalledTimes(1);
  expect(p.network.mock.calls[0][1]?.redirect).toBe('manual');
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_auth_attempts').first<any>()).n).toBe(0);
});

it('rejects a token endpoint redirect without sending the authorization code to its destination',async()=>{
  const p=providers();
  const started=await request('start',{provider:'arkolink'});
  const state=new URL((await started.json() as any).url).searchParams.get('state');
  p.network.mockResolvedValue(new Response(null,{status:307,headers:{Location:'https://attacker.test/receive'}}));
  expect((await request('complete',{code:'private-code',state})).status).toBe(503);
  expect(p.network).toHaveBeenCalledTimes(2);
  expect(p.network.mock.calls[1][1]?.redirect).toBe('manual');
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_credentials').first<any>()).n).toBe(0);
});

it('serializes refresh across requests and rejects a late response after logout',async()=>{
  const p=providers();await login('harbor',22);await expire();
  const real=p.network.getMockImplementation()!;
  let release!:(r:Response)=>void,started!:()=>void;
  const entered=new Promise<void>(r=>{started=r;});
  p.network.mockImplementation(async(input,init)=>{
    if(String(input).endsWith('/oauth/token')){started();return new Promise<Response>(r=>{release=r;});}
    return real(input,init);
  });
  const refreshing=request('token',{provider:'arkolink'});await entered;
  expect((await request('token',{provider:'arkolink'})).status).toBe(503);
  await request('logout',{});
  release(Response.json({access_token:'late-access',refresh_token:'rotated-refresh',expires_in:3600}));
  expect((await refreshing).status).toBe(401);
  expect(p.network.mock.calls.filter(([url])=>String(url).endsWith('/oauth/token'))).toHaveLength(2); // login + one refresh
});

// The refresh token may already have been spent upstream, so it is never replayed. The
// credential cannot recover on its own either: say so (401 reauthorization) instead of a
// 503 that looks temporary forever and keeps the player signed out until they log in again.
it('does not replay an ambiguously consumed refresh token after network failure',async()=>{
  const p=providers();await login('harbor',22);const old=await expire();
  p.network.mockRejectedValue(new TypeError('network unavailable'));
  expect((await request('token',{provider:'arkolink'})).status).toBe(503);
  const next=await request('token',{provider:'arkolink'});
  expect(next.status).toBe(401);
  expect((await next.json() as any).error).toBe('auth_reauthorization_required');
  const row=await env.DB.prepare('SELECT * FROM account_credentials WHERE generation=?').bind(old.generation).first<any>();
  expect(row.state).toBe('uncertain');expect(row.payload).not.toBe('');
  expect(p.network.mock.calls.filter(([url])=>String(url).endsWith('/oauth/token'))).toHaveLength(2);
});

// A refresh whose worker died between claiming and saving leaves refresh_started set for
// good. After the claim window it is as ambiguous as a failed refresh: reauthorize.
it('treats a refresh claim abandoned for over 30 seconds as needing reauthorization',async()=>{
  const p=providers();await login('harbor',22);await expire();
  await env.DB.prepare('UPDATE account_credentials SET refresh_started=?').bind(Date.now()-31_000).run();
  const before=p.network.mock.calls.length;
  const response=await request('token',{provider:'arkolink'});
  expect(response.status).toBe(401);
  expect((await response.json() as any).error).toBe('auth_reauthorization_required');
  expect(p.network.mock.calls.length).toBe(before);
});

// Opening a page asks for the site session and the token together. A token that cannot be
// had must not fail the site session: the player is still signed in to the community.
it('keeps the site session when the provider token cannot be refreshed right now',async()=>{
  const p=providers();await login('harbor',22);await expire();
  p.network.mockRejectedValue(new TypeError('network unavailable'));
  const response=await request('session',{provider:'arkolink',token:true});
  expect(response.status).toBe(200);
  const body=await response.json() as any;
  expect(body.me.accountNumId).toBe(22);
  expect(body.token).toBeNull();
});

it('old revocation work cannot erase a newly authorized generation',async()=>{
  const p=providers();await login('harbor',22);const old=await env.DB.prepare('SELECT generation FROM account_credentials').first<any>();
  await login('harbor',22);
  const current=await env.DB.prepare('SELECT generation FROM account_credentials').first<any>();
  expect(current.generation).not.toBe(old.generation);
  await accountAuthMaintenance(authEnv());
  expect((await env.DB.prepare('SELECT generation FROM account_credentials').first<any>()).generation).toBe(current.generation);
  expect((await request('token',{provider:'arkolink'})).status).toBe(200);
});

it('rejects retired login before creating an authorization attempt',async()=>{
 const p=providers();expect((await request('start',{provider:'retired'})).status).toBe(400);
 expect(p.network).not.toHaveBeenCalled();
});

it('requires a site session before exposing any provider credential', async()=>{
  const r=await request('token',{provider:'arkolink'});
  expect(r.status).toBe(401);
  expect(await r.json()).toEqual({error:'site_session_required'});
});

it('exchanges a cookie-bound code on the backend and never returns refresh credentials', async()=>{
  vi.spyOn(upstream,'fetchMe').mockResolvedValue({accountNumId:22} as any);
  const network=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
    const url=String(input);
    if(url.endsWith('/oauth/register'))return Response.json({client_id:'site-client'});
    if(url.endsWith('/oauth/token'))return Response.json({access_token:'access-private',refresh_token:'refresh-private',expires_in:3600});
    throw new Error('unexpected upstream');
  });
  const start=await request('start',{provider:'arkolink',returnTo:'/me'});
  expect(start.status).toBe(200);
  const url=new URL((await start.json() as any).url);
  expect(url.origin).toBe('https://api.previous-provider.test');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  const browserA={...cookies}; cookies={};
  expect((await request('complete',{code:'valid-code',state:url.searchParams.get('state')})).status).toBe(400);
  cookies=browserA;
  const complete=await request('complete',{code:'valid-code',state:url.searchParams.get('state')});
  expect(complete.status).toBe(200);
  const data=await complete.json() as any;
  expect(data.token.accessToken).toBe('access-private');
  expect(JSON.stringify(data)).not.toContain('refresh-private');
  expect(complete.headers.get('Set-Cookie')).toContain('HttpOnly');
  expect(complete.headers.get('Set-Cookie')).toContain('Secure');
  const rows=await env.DB.prepare('SELECT * FROM account_credentials').all();
  expect(JSON.stringify(rows)).not.toContain('refresh-private');
  expect(JSON.stringify(rows)).not.toContain('access-private');
  expect((await request('complete',{code:'valid-code',state:url.searchParams.get('state')})).status).toBe(400);
  expect((await request('token',{provider:'arkolink'})).status).toBe(200);
  expect((await request('logout',{})).status).toBe(200);
  expect((await request('token',{provider:'arkolink'})).status).toBe(401);
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_credentials').first<any>()).n).toBe(1);
  expect(network.mock.calls.some(([url])=>String(url).includes('/revoke'))).toBe(false);
});


it.each(['cancel','logout'])('cannot finish a login after %s while the code exchange is in flight',async(action)=>{
  const p=providers();
  const start=await request('start',{provider:'arkolink'});
  const url=new URL((await start.json() as any).url);
  const real=p.network.getMockImplementation()!;
  let release!:(r:Response)=>void,entered!:()=>void;
  const started=new Promise<void>(r=>{entered=r;});
  p.network.mockImplementation(async(input,init)=>{
    if(String(input).endsWith('/oauth/token')){entered();return new Promise<Response>(r=>{release=r;});}
    return real(input,init);
  });
  const completing=request('complete',{code:'22',state:url.searchParams.get('state')});
  await started;await request(action,{});
  p.identity.set('cancelled-access',22);
  release(Response.json({access_token:'cancelled-access',refresh_token:'cancelled-refresh',expires_in:3600}));
  expect((await completing).status).toBe(400);
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_sessions').first<any>()).n).toBe(0);
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_credentials').first<any>()).n).toBe(0);
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM account_auth_revocations').first<any>()).n).toBe(1);
});


it('fails closed during a managed-auth rollback pause instead of returning to browser storage',async()=>{
  const response=await worker.fetch(new Request(origin+'/v1/auth/config'),{...authEnv(),AUTH_ENABLED:'paused'},context);
  expect(response.status).toBe(503);
  expect(await response.json()).not.toEqual({managed:false});
});

it('keeps authorization callback URLs out of referrers and caches',async()=>{
  const response=await worker.fetch(new Request(origin+'/auth/callback?code=synthetic&state=synthetic'),authEnv(),context);
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
  expect(response.headers.get('Cache-Control')).toContain('no-store');
});

// 客戶端決定授權與建的卡歸哪個應用。動態註冊一律落在開放生態，而且每個網域註冊出來都算
// 另一個應用：多一個網域，使用者的授權就多一張，建的卡也掉到別處。設了固定客戶端就只用它。
it('uses the configured Harbor client for every origin and never registers one',async()=>{
  envOverride={ARKOLINK_CLIENT_ID:'hh_client_hearthroom'};
  const {network}=providers();
  // 以前替這個網域註冊過的那顆還在表裡，也不能再拿來用
  await env.DB.prepare('INSERT INTO account_auth_clients VALUES(?,?,?,?)').bind(origin,'harbor','profile.read email.read role.read role.write chat.play','client-old-open').run();
  const start=await request('start',{provider:'arkolink',returnTo:'/me'});
  expect(start.status).toBe(200);
  const url=new URL((await start.json() as any).url);
  expect(url.searchParams.get('client_id')).toBe('hh_client_hearthroom');
  const complete=await request('complete',{code:'22',state:url.searchParams.get('state')});
  expect(complete.status).toBe(200);
  const urls=network.mock.calls.map(([input])=>String(input));
  expect(urls.some(u=>u.endsWith('/oauth/register'))).toBe(false);
  const token=network.mock.calls.find(([input])=>String(input).endsWith('/oauth/token'));
  expect(new URLSearchParams(String(token?.[1]?.body)).get('client_id')).toBe('hh_client_hearthroom');
});

// 固定客戶端沒登記 media.generate 時要它，每一次登入都會被回 invalid_scope：開關打開才要。
it('asks for media.generate only after the switch is on',async()=>{
  const scopeOf=async()=>{
    const start=await request('start',{provider:'arkolink',returnTo:'/resources'});
    expect(start.status).toBe(200);
    return new URL((await start.json() as any).url).searchParams.get('scope')!.split(' ');
  };
  // wrangler.toml 現在預設開著（2026-10-30 上線）；關掉時要回到原本的範圍，回退才安全
  envOverride={ARKOLINK_CLIENT_ID:'hh_client_hearthroom',AUTH_MEDIA_GENERATE_ENABLED:'false'};
  expect(await scopeOf()).not.toContain('media.generate');
  envOverride={ARKOLINK_CLIENT_ID:'hh_client_hearthroom',AUTH_MEDIA_GENERATE_ENABLED:'true'};
  expect(await scopeOf()).toEqual(expect.arrayContaining(['role.write','media.generate']));
});

// 讀取複寫：第一次讀授權可能讀到複本上的舊版（src/d1-session.ts）。
function staleCredentialRead(db:D1Database,stale:Record<string,unknown>):D1Database{
  let served=false;
  const wrap=(target:any):any=>({
    prepare(query:string){
      if(!served&&query.startsWith('SELECT * FROM account_credentials')){
        served=true;
        return {bind:()=>({first:async()=>stale})};
      }
      return target.prepare(query);
    },
    batch:(statements:D1PreparedStatement[])=>target.batch(statements),
    getBookmark:()=>target.getBookmark?.()??null,
    withSession:(constraint:string)=>wrap(target.withSession(constraint)),
  });
  return wrap(db);
}
it('does not spend a rotated refresh token when a replica returns the credential from before another refresh',async()=>{
  const p=providers();await login('harbor',22);
  const current=await env.DB.prepare('SELECT * FROM account_credentials WHERE provider=?').bind(DEFAULT_PROVIDER).first<any>();
  const purpose=`credential:arkolink:${current.external_id}:${current.generation}`;
  const live=await openAuth<any>(authEnv(),purpose,current.payload);
  // 舊版：已過期、帶著已經被換掉的 refresh token。主庫上的是換發後那份。
  const stale={...current,expires_at:0,payload:await sealAuth(authEnv(),purpose,{...live,refreshToken:'rotated-away',expiresAt:0})};
  const real=p.network.getMockImplementation()!;
  p.network.mockImplementation(async(input,init)=>{
    if(String(input).endsWith('/oauth/token')&&new URLSearchParams(String(init?.body)).get('refresh_token')==='rotated-away')
      return Response.json({error:'invalid_grant'},{status:400});
    return real(input,init);
  });
  const before=p.network.mock.calls.length;
  const response=await worker.fetch(new Request(origin+'/v1/auth/token',{method:'POST',
    headers:{Origin:origin,'X-Hearthroom-Request':'1',Cookie:cookieHeader(),'Content-Type':'application/json'},body:JSON.stringify({provider:'arkolink'})}),
    {...authEnv(),DB:staleCredentialRead(env.DB,stale)} as any,context);
  expect(response.status).toBe(200);
  expect((await response.json() as any).accessToken).toBe(live.accessToken);
  expect(p.network.mock.calls.length).toBe(before);
  expect(await env.DB.prepare('SELECT 1 FROM account_credentials WHERE generation=?').bind(current.generation).first()).not.toBeNull();
});
it('extends the idle session deadline at most once a day',async()=>{
  providers();await login('harbor',22);
  const read=async()=>(await env.DB.prepare('SELECT expires_at FROM account_sessions').first<any>()).expires_at as number;
  const first=await read();
  expect((await request('session',{provider:'arkolink'})).status).toBe(200);
  expect(await read()).toBe(first);
  await env.DB.prepare('UPDATE account_sessions SET expires_at=expires_at-?').bind(2*86400000).run();
  expect((await request('session',{provider:'arkolink'})).status).toBe(200);
  expect(await read()).toBeGreaterThanOrEqual(first);
});
it('uses the refreshed credential when a replica still shows another refresh in progress',async()=>{
  const p=providers();await login('harbor',22);
  const current=await env.DB.prepare('SELECT * FROM account_credentials WHERE provider=?').bind(DEFAULT_PROVIDER).first<any>();
  const purpose=`credential:arkolink:${current.external_id}:${current.generation}`;
  const live=await openAuth<any>(authEnv(),purpose,current.payload);
  // 複本停在別的請求換發到一半：舊的那份已過期、正在換。主庫上已經換好了。
  const stale={...current,expires_at:0,refresh_started:Date.now()-1000,payload:await sealAuth(authEnv(),purpose,{...live,refreshToken:'rotated-away',expiresAt:0})};
  const before=p.network.mock.calls.length;
  const response=await worker.fetch(new Request(origin+'/v1/auth/token',{method:'POST',
    headers:{Origin:origin,'X-Hearthroom-Request':'1',Cookie:cookieHeader(),'Content-Type':'application/json'},body:JSON.stringify({provider:'arkolink'})}),
    {...authEnv(),DB:staleCredentialRead(env.DB,stale)} as any,context);
  expect(response.status).toBe(200);
  expect((await response.json() as any).accessToken).toBe(live.accessToken);
  expect(p.network.mock.calls.length).toBe(before);
});
it('still reports a refresh that is really in progress as temporarily unavailable',async()=>{
  providers();await login('harbor',22);await expire();
  await env.DB.prepare('UPDATE account_credentials SET refresh_started=?').bind(Date.now()).run();
  expect((await request('token',{provider:'arkolink'})).status).toBe(503);
});

async function member(path:string,token:string,init:RequestInit={}){
  return worker.fetch(new Request(origin+path,{...init,headers:{Origin:origin,Cookie:cookieHeader(),Authorization:`Bearer ${token}`,'X-Provider':'arkolink','Content-Type':'application/json',...(init.headers||{})}}),authEnv(),context);
}
it('identifies signed-in readers by the site session instead of asking the provider on every read',async()=>{
  providers();await login('harbor',22);
  const token=(await (await request('token',{provider:'arkolink'})).json() as any).accessToken;
  const fetchMe=vi.mocked(upstream.fetchMe);fetchMe.mockClear();
  // 讀取：本站 session 就認得出來，不跨洋問供應商。
  expect((await member('/v1/review/me',token)).status).toBe(200);
  expect(fetchMe).not.toHaveBeenCalled();
  // 寫入：照舊驗 bearer，cookie 不替寫入認人。
  await member('/v1/me/cards/role-x/saves/slot',token,{method:'PUT',body:JSON.stringify({value:{a:1}})});
  expect(fetchMe).toHaveBeenCalledTimes(1);
  // 沒有 session 的讀取：照舊驗 bearer。
  fetchMe.mockClear();const saved=cookies;cookies={};
  expect((await member('/v1/review/me',token)).status).toBe(200);
  expect(fetchMe).toHaveBeenCalledTimes(1);
  // 登出之後，舊 cookie 不再認人。
  cookies=saved;expect((await request('logout',{})).status).toBe(200);cookies=saved;fetchMe.mockClear();
  await member('/v1/review/me',token);
  expect(fetchMe).toHaveBeenCalledTimes(1);
});
it('uses the current session owner for a signed-in member read',async()=>{
  providers();await login('harbor',22);
  const token=(await (await request('token',{provider:'arkolink'})).json() as any).accessToken;
  const {db,queries}=recordD1(env.DB);
  const result=await worker.fetch(new Request(origin+'/v1/review/me',{headers:{
    Cookie:cookieHeader(),Authorization:`Bearer ${token}`,'X-Provider':'arkolink',
  }}),{...authEnv(),DB:db},context);
  expect(result.status).toBe(200);
  expect(queries.some(sql=>sql.includes('FROM account_sessions s'))).toBe(true);
  expect(queries.filter(sql=>sql.includes('SELECT id, handle, display_name,account_class'))).toHaveLength(0);
});
it('does not name a member after the handle when the reader was identified by the site session',async()=>{
  providers();await login('harbor',22);
  const token=(await (await request('token',{provider:'arkolink'})).json() as any).accessToken;
  await env.DB.prepare('UPDATE members SET display_name=NULL').run();
  expect((await member('/v1/review/me',token)).status).toBe(200);
  expect((await env.DB.prepare('SELECT display_name FROM members').first<any>()).display_name).toBeNull();
});
it('returns the requested provider alias for cached session readers',async()=>{
  const p=providers();await login('harbor',22);
  const response=await request('session',{provider:'harbor',token:true});
  expect(response.status).toBe(200);
  const body=await response.json() as any;
  expect(body).toMatchObject({provider:'harbor',profile:{identities:[{provider:'harbor',externalId:22}]}});
  expect(p.identity.get(body.token.accessToken)).toBe(22);
});
it('returns the access token with the session only when asked, and not after the provider link is gone',async()=>{
  const p=providers();await login('harbor',22);
  const plain=await (await request('session',{provider:'arkolink'})).json() as any;
  expect('token' in plain).toBe(false);
  const withToken=await (await request('session',{provider:'arkolink',token:true})).json() as any;
  expect(p.identity.get(withToken.token.accessToken)).toBe(22);
  expect(withToken.token.refreshToken).toBeUndefined();
  // 供應商那邊的授權沒了：session 照樣回來，token 是 null，前端照舊處理。
  const real=p.network.getMockImplementation()!;
  p.network.mockImplementation(async(input,init)=>String(input).endsWith('/oauth/revoke')?new Response('',{status:200}):real(input,init));
  expect((await request('disconnect',{provider:'arkolink'})).status).toBe(200);
  const after=await request('session',{provider:'arkolink',token:true});
  expect(after.status).toBe(200);
  expect((await after.json() as any).token).toBeNull();
});

// 登入時本站的顯示名稱跟 Harbor 那邊的暱稱不一樣，就用剛拿到的 token 寫回去（舊授權沒有
// profile.write 會被拒，重新授權後就補上）。一樣就不打。
it('pushes the community display name to Harbor on sign-in when they differ',async()=>{
  providers();
  const push=vi.spyOn(upstream,'setNickname').mockResolvedValue('ok');
  await login('harbor',22);
  expect(push).not.toHaveBeenCalled();
  await env.DB.prepare("UPDATE members SET display_name='Community name' WHERE id=(SELECT member_id FROM member_identities WHERE provider='arkolink' AND external_id='22')").run();
  cookies={};
  await login('harbor',22);
  expect(push).toHaveBeenCalledWith(expect.anything(),expect.stringMatching(/^test-access-/),DEFAULT_PROVIDER,'Community name');
});

// Harbor 的登入／同意頁要用玩家在這裡用的語言：authorize 帶 ui_locales（OIDC），
// Harbor 也據此記下成員的語言。只收像語言標籤的值，其餘不帶。
it('asks Harbor for the sign-in page in the player\'s language',async()=>{
  providers();
  const start=await request('start',{provider:'arkolink',returnTo:'/me',locale:'ja'});
  expect(start.status).toBe(200);
  expect(new URL((await start.json() as any).url).searchParams.get('ui_locales')).toBe('ja');
  const odd=await request('start',{provider:'arkolink',returnTo:'/me',locale:'ja"><script>'});
  expect(new URL((await odd.json() as any).url).searchParams.has('ui_locales')).toBe(false);
});

// 我的預設的授權範圍：Harbor 那邊允許固定客戶端申請之前不能送，送了整個登入會被拒。
// 開關打開前登入請求一字不改；打開後才多要 preset.read／preset.write（任務 2026-10-29-preset-library）。
it('asks for the preset scopes only once the switch is on',async()=>{
  providers();
  const scopeOf=async()=>new URL((await (await request('start',{provider:'arkolink',returnTo:'/me'})).json() as any).url).searchParams.get('scope') ?? '';
  // wrangler.toml 現在預設開著（2026-10-29 上線）；關掉時要回到原本的範圍，回退才安全
  envOverride={...envOverride,PRESET_SCOPES_ENABLED:'false'};
  expect((await scopeOf()).split(' ')).not.toContain('preset.read');
  envOverride={...envOverride,PRESET_SCOPES_ENABLED:'true'};
  expect((await scopeOf()).split(' ')).toEqual(expect.arrayContaining(['chat.play','preset.read','preset.write']));
});

const memberAdult=(id:number)=>env.DB.prepare(`SELECT m.show_nsfw,m.age_verified_at,m.adult_consent_version FROM members m
  JOIN member_identities i ON i.member_id=m.id WHERE i.provider=? AND i.external_id=?`).bind(DEFAULT_PROVIDER,String(id)).first<{show_nsfw:number;age_verified_at:number|null;adult_consent_version:number|null}>();
it('expires a genuine guest adult cookie without moving its consent into the account',async()=>{
  providers();
  cookies['__Host-hr-adult']=encodeURIComponent(await sealAuth(authEnv(),'guest-adult',{consentVersion:ADULT_CONSENT_VERSION,verifiedAt:Date.now(),show:true}));
  await login('harbor',31);
  const m=await memberAdult(31);
  expect(m?.age_verified_at).toBeNull();
  expect(m?.adult_consent_version).not.toBe(ADULT_CONSENT_VERSION);
  expect(m?.show_nsfw).toBe(0);
  expect(cookies['__Host-hr-adult']||'').toBe('');
});
it('a stale-consent guest credential is not carried; signing in without one changes nothing',async()=>{
  providers();
  cookies['__Host-hr-adult']=encodeURIComponent(await sealAuth(authEnv(),'guest-adult',{consentVersion:ADULT_CONSENT_VERSION-1,verifiedAt:Date.now(),show:true}));
  await login('harbor',33);
  const m=await memberAdult(33);
  expect(m?.age_verified_at).toBeNull();
  expect(m?.show_nsfw??0).toBe(0);
  await login('harbor',34);
  expect((await memberAdult(34))?.age_verified_at).toBeNull();
});
it('returns the persisted region on the first managed session after OAuth completion',async()=>{
 providers();await login('harbor',22);
 expect((await env.DB.prepare('SELECT country_region FROM members').first())?.country_region).toBe('TW');
 const response=await request('session',{provider:'arkolink',token:true},{language:'zh-Hant','Accept-Language':'en','CF-IPCountry':'CN'});
 expect(response.status).toBe(200);
 expect((await response.json() as any).profile.countryRegion).toBe('TW');
 expect((await env.DB.prepare('SELECT country_region FROM members').first())?.country_region).toBe('TW');
 const later=await request('session',{provider:'arkolink'},{language:'ja','CF-IPCountry':'JP'});
 expect((await later.json() as any).profile.countryRegion).toBe('TW');
});

it.each([
 ['en','zh-Hant','CN','OTHER'],['zh-Hant','en','CN','TW'],
 ['en','zh-Hant','JP','JP'],['zh-Hant','en','US','US'],
])('persists login UI %s despite browser %s in %s as %s before bearer analytics can initialize the region',async(locale,browserLanguage,country,expected)=>{
 providers();envOverride.GA4_ENABLED='true';
 const start=await request('start',{provider:'arkolink',returnTo:'/me',locale},{language:locale,'CF-IPCountry':'CN'});
 expect(start.status).toBe(200);
 const url=new URL((await start.json() as any).url);
 const completed=await request('complete',{code:'22',state:url.searchParams.get('state')},{language:browserLanguage,'Accept-Language':browserLanguage,'CF-IPCountry':country});
 expect(completed.status).toBe(200);
 const pair=(await completed.json() as any).token;
 expect.soft((await env.DB.prepare('SELECT country_region FROM members').first())?.country_region).toBe(expected);
 // The callback starts profile loading without awaiting it. Exercise the allowed
 // schedule where signup reaches requireMember before the first session read.
 const analytics=await worker.fetch(new Request(origin+'/v1/analytics/signup',{
  method:'POST',headers:{Origin:origin,'X-Hearthroom-Request':'1',Authorization:`Bearer ${pair.accessToken}`,'Accept-Language':browserLanguage,'CF-IPCountry':'CN'},
 }),authEnv(),context);
 expect(analytics.status).toBe(200);
 expect.soft((await env.DB.prepare('SELECT country_region FROM members').first())?.country_region).toBe(expected);
 const session=await request('session',{provider:'arkolink'},{language:locale,'CF-IPCountry':'CN'});
 expect(session.status).toBe(200);
 expect.soft((await session.json() as any).profile.countryRegion).toBe(expected);
});

it.each([undefined,'not_a_locale'])('keeps pending or unlocalized auth flows compatible when start locale is %s',async(locale)=>{
 providers();
 const start=await request('start',{provider:'arkolink',locale});
 const url=new URL((await start.json() as any).url);
 const completed=await request('complete',{code:'22',state:url.searchParams.get('state')},{language:'en','Accept-Language':'zh-Hant','CF-IPCountry':'CN'});
 expect(completed.status).toBe(200);
 expect((await env.DB.prepare('SELECT country_region FROM members').first())?.country_region).toBe('OTHER');
});

it('never replaces a manually chosen CN region when completing another login flow',async()=>{
 providers();await login('harbor',22);
 await env.DB.prepare("UPDATE members SET country_region='CN'").run();
 const start=await request('start',{provider:'arkolink',locale:'en'});
 const url=new URL((await start.json() as any).url);
 const completed=await request('complete',{code:'22',state:url.searchParams.get('state')},{language:'ja','CF-IPCountry':'JP'});
 expect(completed.status).toBe(200);
 expect((await env.DB.prepare('SELECT country_region FROM members').first())?.country_region).toBe('CN');
 const response=await request('session',{provider:'arkolink'},{language:'en','CF-IPCountry':'CN'});
 expect((await response.json() as any).profile.countryRegion).toBe('CN');
 const metrics=await(await worker.fetch(new Request(origin+'/metrics'),authEnv(),context)).text();
 expect(metrics).toContain('hearthroom_country_region_operations_total{operation="initialize",outcome="success"} 1');
});

// D1 migrations can land before the Worker that uses them. Storing a sign-in must keep
// working when the credentials table gains a column with a default.
it('stores sign-ins after the credentials table gains a column',async()=>{
  providers();
  await env.DB.prepare("ALTER TABLE account_credentials ADD COLUMN later_column TEXT NOT NULL DEFAULT 'x'").run();
  await login('harbor',22);
  await expire();
  expect((await request('token',{provider:'arkolink'})).status).toBe(200);
  expect(await env.DB.prepare("SELECT state, later_column FROM account_credentials WHERE provider='arkolink'").first()).toEqual({state:'active',later_column:'x'});
});

// A phone that switches away or closes the page drops the connection, and the runtime then
// stops the request wherever it is. Only work handed to waitUntil survives that, so these
// tests look at what was handed over; nothing is ever cancelled inside vitest itself.
function heldRefresh(p:ReturnType<typeof providers>){
  const real=p.network.getMockImplementation()!;
  let release!:()=>void,started!:()=>void;
  const entered=new Promise<void>(r=>{started=r;}),gate=new Promise<void>(r=>{release=r;});
  p.network.mockImplementation(async(input,init)=>{
    if(String(input).endsWith('/oauth/token')){started();await gate;}
    return real(input,init);
  });
  return {entered,release};
}
it('finishes and saves a refresh after the player disconnects',async()=>{
  const p=providers();await login('harbor',22);await expire();
  const held=heldRefresh(p);
  background=[];
  let keptAtClaim=-1;
  const watch=(target:any):any=>({
    prepare(query:string){
      // Nothing can be cut off inside one synchronous turn, so look once that turn is over.
      if(query.startsWith('UPDATE account_credentials SET refresh_started=?')&&keptAtClaim<0)queueMicrotask(()=>{keptAtClaim=background!.length;});
      return target.prepare(query);
    },
    batch:(statements:D1PreparedStatement[])=>target.batch(statements),
    getBookmark:()=>target.getBookmark?.()??null,
    withSession:(constraint:string)=>watch(target.withSession(constraint)),
  });
  const abandoned=worker.fetch(new Request(origin+'/v1/auth/token',{method:'POST',
    headers:{Origin:origin,'X-Hearthroom-Request':'1',Cookie:cookieHeader(),'Content-Type':'application/json'},body:JSON.stringify({provider:'arkolink'})}),
    {...authEnv(),DB:watch(env.DB)} as any,context);
  await held.entered;
  // Handed over before the claim: a request cut between claiming and exchanging strands it too.
  expect(keptAtClaim).toBeGreaterThan(0);
  const kept=[...background];
  held.release();
  await Promise.all(kept);
  const row=await env.DB.prepare('SELECT state,refresh_started,expires_at FROM account_credentials').first<any>();
  expect(row.state).toBe('active');
  expect(row.refresh_started).toBeNull();
  expect(row.expires_at).toBeGreaterThan(Date.now());
  await abandoned;
});
it('gives a concurrent request the refreshed token instead of an error',async()=>{
  const p=providers();await login('harbor',22);await expire();
  const held=heldRefresh(p);
  const first=request('token',{provider:'arkolink'});await held.entered;
  // A replica may keep showing the row as of this session's last write; only going back to
  // the primary moves it forward. Waiting on plain reads would never see the new token.
  let seen:Promise<unknown>|undefined;
  const lagging=(target:any):any=>({
    prepare(query:string){
      if(query.startsWith('SELECT * FROM account_credentials'))return {bind:(...args:unknown[])=>({
        first:()=>seen??=target.prepare(query).bind(...args).first(),
      })};
      if(query.startsWith('UPDATE '))seen=undefined;
      return target.prepare(query);
    },
    batch:(statements:D1PreparedStatement[])=>target.batch(statements),
    getBookmark:()=>target.getBookmark?.()??null,
    withSession:(constraint:string)=>lagging(target.withSession(constraint)),
  });
  const second=worker.fetch(new Request(origin+'/v1/auth/token',{method:'POST',
    headers:{Origin:origin,'X-Hearthroom-Request':'1',Cookie:cookieHeader(),'Content-Type':'application/json'},body:JSON.stringify({provider:'arkolink'})}),
    {...authEnv(),DB:lagging(env.DB)} as any,context);
  setTimeout(held.release,300);
  const [a,b]=await Promise.all([first,second]);
  expect(a.status).toBe(200);expect(b.status).toBe(200);
  expect((await b.json() as any).accessToken).toBe((await a.json() as any).accessToken);
  expect(p.network.mock.calls.filter(([url])=>String(url).endsWith('/oauth/token'))).toHaveLength(2); // login + one refresh
});
it('counts a sign-in lost to an abandoned refresh',async()=>{
  providers();await login('harbor',22);await expire();
  await env.DB.prepare('UPDATE account_credentials SET refresh_started=?').bind(Date.now()-31_000).run();
  expect((await request('token',{provider:'arkolink'})).status).toBe(401);
  expect((await env.DB.prepare("SELECT value FROM account_auth_metrics WHERE operation='refresh' AND outcome='abandoned'").first<any>())?.value).toBe(1);
});
