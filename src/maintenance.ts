import { MAINTENANCE_KEY, maintenanceOff, parseMaintenance, type MaintenanceState } from '../shared/maintenance';
import { allowedApiProxyRequest, apiProxyRequestPath } from './api-proxy';
import { isSandboxHost } from './sandbox';
import { bumpOp } from './ops-metrics';
import type { Env } from './types';
export { MAINTENANCE_KEY };

class InvalidMaintenanceState extends Error {}
export const PUBLIC_CANDIDATE_PROJECTION_KEY = 'public_candidate_projection_cache';
export const PROVIDER_CUTOVER_KEY = 'provider_cutover';
export const INDEXED_CATALOG_KEY = 'indexed_catalog';
const CARD_QUALITY_UI_KEY = 'card_quality_ui';
const providerWriters = new Set([
  '/internal/enforcement/notices',
  '/internal/qa/accounts',
  '/internal/workshop/events',
  '/internal/workshop/sync',
]);

export async function providerWritersPaused(db: D1Database): Promise<boolean> {
  const primary = typeof db.withSession === 'function' ? db.withSession('first-primary') : db;
  return await primary.prepare('SELECT value FROM community_settings WHERE key=?')
    .bind(PROVIDER_CUTOVER_KEY).first<string>('value') === 'true';
}

function parseStoredMaintenance(value?: string | null): MaintenanceState {
  if (value === null || value === undefined) return maintenanceOff();
  try {
    return parseMaintenance(JSON.parse(value));
  } catch (cause) {
    throw new InvalidMaintenanceState('Invalid maintenance configuration', {cause});
  }
}

/** Scheduled and library paths read maintenance directly from the primary. */
export async function readMaintenance(db: D1Database): Promise<MaintenanceState> {
  const primary=typeof db.withSession==='function' ? db.withSession('first-primary') : db;
  const row=await primary.prepare('SELECT value FROM community_settings WHERE key=?').bind(MAINTENANCE_KEY).first<{value:string}>();
  return parseStoredMaintenance(row?.value);
}

async function readAdmission(db: D1Database) {
  const primary = typeof db.withSession === 'function' ? db.withSession('first-primary') : db;
  const row = await primary.prepare(`SELECT (SELECT value FROM community_settings WHERE key=?) AS value,
    (SELECT value FROM community_settings WHERE key=?) AS public_projection,
    (SELECT value FROM community_settings WHERE key=?) AS card_quality_ui,
    (SELECT value FROM community_settings WHERE key=?) AS indexed_catalog`)
    .bind(MAINTENANCE_KEY, PUBLIC_CANDIDATE_PROJECTION_KEY, CARD_QUALITY_UI_KEY, INDEXED_CATALOG_KEY)
    .first<{ value: string | null; public_projection: string | null; card_quality_ui: string | null; indexed_catalog: string | null }>();
  return {
    maintenance: parseStoredMaintenance(row?.value),
    publicProjection: row?.public_projection === 'true',
    cardQualityUi: row?.card_quality_ui === 'true',
    indexedCatalog: row?.indexed_catalog === 'true',
  };
}
// Cache only settled settings. In-flight D1 I/O belongs to the request that started it.
type Admission = Awaited<ReturnType<typeof readAdmission>>;
type AdmissionSnapshot = { at: number; value: Admission };
let maintenanceMemo = new WeakMap<D1Database, AdmissionSnapshot>();
export const MAINTENANCE_MEMO_MS = 30_000;
let cacheVersion = 'v2';
export function resetMaintenanceMemo() {
  maintenanceMemo = new WeakMap();
  cacheVersion = crypto.randomUUID();
}

async function cachedAdmission(db: D1Database, binding: D1Database, origin: string, ctx: ExecutionContext): Promise<Admission> {
  const memo = maintenanceMemo;
  const now = Date.now();
  const cached = memo.get(binding);
  if (cached && now - cached.at < MAINTENANCE_MEMO_MS) return cached.value;
  const key = origin + '/.well-known/hearthroom-cache/admission/' + cacheVersion;
  const cache = await caches.open('hearthroom-admission').catch(() => undefined);
  let value: Admission | undefined;
  try {
    const hit = await cache?.match(key);
    const entry = await hit?.json<AdmissionSnapshot>();
    if (entry && Number.isSafeInteger(entry.at) && now >= entry.at && now - entry.at < MAINTENANCE_MEMO_MS
        && typeof entry.value.indexedCatalog === 'boolean' && typeof entry.value.publicProjection === 'boolean' && typeof entry.value.cardQualityUi === 'boolean') {
      value = {...entry.value, maintenance: parseMaintenance(entry.value.maintenance)};
    }
  } catch { /* Fall through to the primary on a cache error or invalid snapshot. */ }
  if (!value) {
    value = await readAdmission(db);
    if (cache) ctx.waitUntil(cache.put(key, Response.json({at: now, value}, {
      headers: {'Cache-Control':'public, max-age=30'},
    })).catch(() => {}));
  }
  // A cache hit gets at most 30 more seconds in this isolate. Never republish it.
  if ((memo.get(binding)?.at ?? -Infinity) <= now) memo.set(binding, {at: now, value});
  return value;
}
const STATIC = /\.(?:js|mjs|css|png|webp|jpe?g|gif|svg|ico|woff2?|ttf|map|webmanifest|txt|xml|atom)$/i;
const noStore={'Cache-Control':'no-store','Retry-After':'15'};
/** Runs before sessions, identity reads, HTML metadata, proxy upgrades and Provider calls. */
export async function maintenanceResponse(
  request:Request,env:Env,ctx:ExecutionContext, controls?: { publicProjection: boolean; cardQualityUi?: boolean; indexedCatalog?: boolean }, binding = env.DB,
):Promise<Response|null> {
  const url=new URL(request.url),path=url.pathname;
  if (providerWriters.has(path)) {
    try {
      if (await providerWritersPaused(binding)) {
        ctx.waitUntil(bumpOp(env.DB,'maintenance','internal','blocked'));
        return Response.json({error:'provider_cutover'},{status:503,headers:noStore});
      }
    } catch {
      return Response.json({error:'maintenance_status_unavailable'},{status:503,headers:noStore});
    }
  }
  // Preserve local proxy refusals without a DB/Provider call.
  const proxy = apiProxyRequestPath(path);
  if (proxy && !allowedApiProxyRequest(request)) return null;
  const sandboxAsset=isSandboxHost(url.host)&&/^\/(?:assets|mascot)\//.test(path);
  const browserAuth=/^\/auth(?:\/|$)/.test(path)&&['GET','HEAD'].includes(request.method)&&request.headers.get('Accept')?.includes('text/html');
  const api=!!proxy||(/^\/(?:v1|auth)(?:\/|$)/.test(path)&&!browserAuth);
  if(path==='/metrics'||path.startsWith('/internal/')||(!api&&!sandboxAsset&&STATIC.test(path)))return null;
  const status=path==='/v1/maintenance';
  const document=['GET','HEAD'].includes(request.method)&&(!path.split('/').pop()?.includes('.')||path.endsWith('.html')||request.headers.get('Accept')?.includes('text/html'));
  if(!status&&!api&&!document&&!sandboxAsset)return null;
  let state:MaintenanceState;
  try {
    const admission = await cachedAdmission(env.DB, binding, url.origin, ctx);
    state = admission.maintenance;
    if (controls) {
      controls.publicProjection = admission.publicProjection;
      controls.cardQualityUi = admission.cardQualityUi;
      controls.indexedCatalog = admission.indexedCatalog;
    }
  }
  catch (error) {
    ctx.waitUntil(bumpOp(env.DB,'maintenance','status','error'));
    // Let the requested route handle its own dependencies. Pollers still need
    // an explicit error so they do not dismiss an active maintenance notice.
    if (!status && !(error instanceof InvalidMaintenanceState)) return null;
    return Response.json({error:'maintenance_status_unavailable'}, {status:503,headers:noStore});
  }
  if(status)return Response.json(state,{headers:{'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'}});
  if(!state.enabled)return null;
  // Only while active: the isolated maintenance shell needs its public SPA assets.
  if(sandboxAsset)return env.ASSETS.fetch(request);
  ctx.waitUntil(bumpOp(env.DB,'maintenance',api?'api':'page','blocked'));
  if(api)return Response.json({error:'site_maintenance',maintenance:state},{status:503,headers:noStore});
  const shell=await env.ASSETS.fetch(new Request(new URL('/',url),{headers:{Accept:'text/html'}}));
  const headers=new Headers(shell.headers);
  for(const key of ['ETag','Last-Modified','Content-Length'])headers.delete(key);
  for(const [key,value] of Object.entries(noStore))headers.set(key,value);
  headers.set('X-Robots-Tag','noindex');
  // A direct sandbox shell resumes its original host document instead of a site route.
  const content=(await shell.text()).replace('<head>','<head><meta name="hearthroom-maintenance-shell" content="'+(isSandboxHost(url.host)||path.startsWith('/sandbox/')?'sandbox':'site')+'">');
  return new Response(request.method==='HEAD'?null:content,{status:503,headers});
}
