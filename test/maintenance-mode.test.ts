import { env, SELF, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/index';
const MAINTENANCE_KEY = 'site_maintenance';
import { opsMetrics } from '../src/ops-metrics';
import { resetDb, recordD1 } from './helpers';
import { resetMaintenanceMemo } from '../src/maintenance';

beforeEach(resetDb);
async function setState(value: unknown) {
  await env.DB.prepare('INSERT OR REPLACE INTO community_settings(key,value,updated_at) VALUES(?,?,1)').bind(MAINTENANCE_KEY,JSON.stringify(value)).run();
  // 開關讀取在同一個 Worker 實例內共用 30 秒；測試切換後立刻驗證，先清掉共用的那份
  resetMaintenanceMemo();
}
it('defaults off, stays enabled after the ETA and reports primary state (shared at most 30 seconds per instance)',async()=>{
  expect(await (await SELF.fetch('https://sukisuki.ai/v1/maintenance')).json()).toEqual({enabled:false,endsAt:null,messages:{}});
  await setState({enabled:true,endsAt:1,messages:{en:'Upgrade in progress'}});
  const response=await SELF.fetch('https://sukisuki.ai/v1/maintenance');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(await response.json()).toMatchObject({enabled:true,endsAt:1,messages:{en:'Upgrade in progress'}});
});
it('blocks new API/proxy operations before auth or Provider, including websockets',async()=>{
  await setState({enabled:true,endsAt:null});
  for(const [path,method,headers] of [['/v1/me','GET',{}],['/v1/cards','POST',{}],['/v1/cards/file.css','DELETE',{}],['/arkolink-api/open/v1/chat','POST',{}],['/arkolink-api/open/v1/socket','GET',{Upgrade:'websocket'}]] as const){
    const r=await SELF.fetch('https://sukisuki.ai'+path,{method,headers});
    expect(r.status,path).toBe(503);expect(r.headers.get('retry-after')).toBe('15');
    expect(await r.json()).toMatchObject({error:'site_maintenance'});
  }
  expect(await opsMetrics(env.DB)).toContain('hearthroom_maintenance_requests_total{surface="api",outcome="blocked"}');
});

it('fences the internal provider writers during the cutover and leaves the envelope operator reachable', async () => {
  await setState({enabled:true});
  await env.DB.prepare("INSERT INTO community_settings (key,value,updated_at) VALUES('provider_cutover','true',1)").run();
  for (const path of ['/internal/workshop/events','/internal/workshop/sync','/internal/qa/accounts','/internal/enforcement/notices']) {
    const response=await SELF.fetch('https://sukisuki.ai'+path,{method:'POST'});
    expect(response.status,path).toBe(503);
    expect(await response.json()).toEqual({error:'provider_cutover'});
  }
  const operator=await SELF.fetch('https://sukisuki.ai/internal/auth/provider-envelope',{method:'POST'});
  expect(operator.status).toBe(403);
  await env.DB.prepare("DELETE FROM community_settings WHERE key='provider_cutover'").run();
  expect((await SELF.fetch('https://sukisuki.ai/internal/community/draft-transfer-gate',{method:'POST'})).status).toBe(503);
  const unfenced=await SELF.fetch('https://sukisuki.ai/internal/workshop/events',{method:'POST'});
  expect(await unfenced.text()).not.toContain('"provider_cutover"');
});
it('serves the SPA shell for all entrypoints including play and sandbox without Provider calls',async()=>{
  await setState({enabled:true,endsAt:null});
  const assets=vi.fn(async()=>new Response('<html><head></head><body><div id="app"></div></body></html>',{headers:{'Content-Type':'text/html'}}));
  for(const url of ['https://sukisuki.ai/','https://sukisuki.ai/en/cards/123','https://sukisuki.ai/mine','https://sukisuki.ai/play/123','https://play.sukisuki.ai/123','https://c123.sukisuki.ai/sandbox/index.html']){
    const ctx=createExecutionContext();
    const r=await worker.fetch(new Request(url,{headers:{Accept:'text/html'}}),{...env,ASSETS:{fetch:assets} as unknown as Fetcher},ctx);
    expect(r.status,url).toBe(503);expect(r.headers.get('cache-control')).toContain('no-store');
    expect(await r.text()).toContain('id="app"');await waitOnExecutionContext(ctx);
  }
  expect(assets).toHaveBeenCalledTimes(6);
});
it('invalid state never silently opens admission, and off restores normal routing',async()=>{
  await setState({enabled:'yes'});
  expect((await SELF.fetch('https://sukisuki.ai/v1/maintenance')).status).toBe(503);
  expect((await SELF.fetch('https://sukisuki.ai/v1/me')).status).toBe(503);
  await setState({enabled:false});
  expect((await SELF.fetch('https://sukisuki.ai/v1/health')).status).toBe(200);
});
it('keeps pages and APIs available when the primary maintenance read fails', async () => {
  const primaryRead = vi.fn(async () => { throw new Error('D1 temporarily unavailable'); });
  const db = new Proxy(env.DB, {
    get(binding, key) {
      if (key === 'withSession') {
        return (constraint: Parameters<D1Database['withSession']>[0]) => constraint === 'first-primary'
          ? {prepare: () => ({bind: () => ({first: primaryRead})})}
          : binding.withSession(constraint);
      }
      const value = Reflect.get(binding, key);
      return typeof value === 'function' ? value.bind(binding) : value;
    },
  });
  const assets = {fetch: async () => new Response('<html><head></head><body>Home</body></html>', {
    headers: {'Content-Type': 'text/html'},
  })} as unknown as Fetcher;
  const ctx = createExecutionContext();
  const settings = {...env, DB: db, ASSETS: assets};
  resetMaintenanceMemo();
  const home = await worker.fetch(new Request('https://sukisuki.ai/', {headers: {Accept: 'text/html'}}), settings, ctx);
  const health = await worker.fetch(new Request('https://sukisuki.ai/v1/health'), settings, ctx);
  const status = await worker.fetch(new Request('https://sukisuki.ai/v1/maintenance'), settings, ctx);
  await waitOnExecutionContext(ctx);

  expect(primaryRead).toHaveBeenCalledTimes(3);
  expect(home.status).toBe(200);
  expect(await home.text()).toContain('<body>Home</body>');
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ok: true});
  expect(status.status).toBe(503);
  expect(status.headers.get('Cache-Control')).toBe('no-store');
  expect(await status.json()).toEqual({error: 'maintenance_status_unavailable'});
  expect(await opsMetrics(env.DB)).toContain('hearthroom_maintenance_requests_total{surface="status",outcome="error"} 3\n');

  await setState({enabled: true});
  expect(await (await SELF.fetch('https://sukisuki.ai/v1/health')).json()).toMatchObject({error: 'site_maintenance'});
  await setState({enabled: false});
  expect((await SELF.fetch('https://sukisuki.ai/v1/health')).status).toBe(200);
});

it('does not turn an obsolete cold-isolate schema probe into site maintenance', async () => {
  const probe = vi.fn(() => { throw new Error('D1_ERROR: D1 DB is overloaded (7429)'); });
  const db = new Proxy(env.DB, {
    get(binding, key) {
      if (key === 'prepare') {
        return (sql: string) => sql.includes('pragma_table_info') ? probe() : binding.prepare(sql);
      }
      const value = Reflect.get(binding, key);
      return typeof value === 'function' ? value.bind(binding) : value;
    },
  });
  const ctx = createExecutionContext();
  const list = await worker.fetch(new Request('https://sukisuki.ai/v1/cards?zone=zh&limit=5'), {...env, DB: db}, ctx);
  await waitOnExecutionContext(ctx);
  expect(list.status).toBe(200);
  expect(await list.json()).toMatchObject({items:[]});
  expect(probe).not.toHaveBeenCalled();
});

it('shows an auto-recovering shell on browser auth pages while holding machine auth operations',async()=>{
 await setState({enabled:true});
 const assets=async()=>new Response('<html><head></head><body><div id="app"></div></body></html>',{headers:{'Content-Type':'text/html'}});
 for(const path of ['/auth/callback?code=example','/auth/route/issue','/auth/route/complete']){
  const ctx=createExecutionContext();
  const r=await worker.fetch(new Request('https://sukisuki.ai'+path,{headers:{Accept:'text/html'}}),{...env,ASSETS:{fetch:assets} as unknown as Fetcher},ctx);
  expect(r.headers.get('content-type'),path).toContain('text/html');expect(await r.text()).toContain('hearthroom-maintenance-shell');await waitOnExecutionContext(ctx);
 }
 const r=await SELF.fetch('https://sukisuki.ai/auth/route/prepare',{method:'POST'});expect(r.status).toBe(503);expect(r.headers.get('content-type')).toContain('application/json');
});
it('restores same-site sandbox documents by reloading their original shell and supports opaque-origin status checks',async()=>{
 await setState({enabled:true});
 const ctx=createExecutionContext();
 const r=await worker.fetch(new Request('https://sukisuki.ai/sandbox/'),{...env,ASSETS:{fetch:async()=>new Response('<html><head></head></html>',{headers:{'Content-Type':'text/html'}})} as unknown as Fetcher},ctx);
 expect(await r.text()).toContain('content="sandbox"');await waitOnExecutionContext(ctx);
 expect((await SELF.fetch('https://sukisuki.ai/v1/maintenance',{headers:{Origin:'null'}})).headers.get('Access-Control-Allow-Origin')).toBe('*');
});

it('shares admission settings for 30 seconds, then sees the new settings', async () => {
  await setState({enabled:false});
  const startedAt = Date.now();
  vi.useFakeTimers({now: startedAt, toFake: ['Date']});
  try {
    const status = async () => await (await SELF.fetch('https://sukisuki.ai/v1/maintenance')).json();
    expect(await status()).toMatchObject({enabled:false});
    await env.DB.prepare('INSERT OR REPLACE INTO community_settings(key,value,updated_at) VALUES(?,?,1)')
      .bind(MAINTENANCE_KEY, JSON.stringify({enabled:true,endsAt:null,messages:{}})).run();
    vi.setSystemTime(startedAt + 29_999);
    expect(await status()).toMatchObject({enabled:false});
    vi.setSystemTime(startedAt + 30_000);
    expect(await status()).toMatchObject({enabled:true});
  } finally { vi.useRealTimers(); }
});

it('shares the edge snapshot between cold bindings but scheduled work always reads the primary',async()=>{
  const {readMaintenance} = await import('../src/maintenance');
  const {db, queries} = recordD1(env.DB);
  await setState({enabled:false});
  async function status(binding:D1Database) {
    const ctx=createExecutionContext();
    const r=await worker.fetch(new Request('https://sukisuki.ai/v1/maintenance'),{...env,DB:binding},ctx);
    await waitOnExecutionContext(ctx);
    return r.json();
  }
  const start = Date.now();
  vi.useFakeTimers({now: start, toFake: ['Date']});
  try {
    expect(await status(env.DB)).toMatchObject({enabled:false});
    await env.DB.prepare("UPDATE community_settings SET value=? WHERE key=?").bind(JSON.stringify({enabled:true}),MAINTENANCE_KEY).run();
    vi.setSystemTime(start + 29_999);
    expect(await status(db)).toMatchObject({enabled:false});
    expect(queries.filter(sql=>sql.includes('community_settings'))).toEqual([]);
    expect((await readMaintenance(env.DB)).enabled).toBe(true);
    vi.setSystemTime(start + 59_998);
    expect(await status(db)).toMatchObject({enabled:false});
    vi.setSystemTime(start + 59_999);
    expect(await status(db)).toMatchObject({enabled:true});
    expect(queries.filter(sql=>sql.includes('community_settings'))).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});
