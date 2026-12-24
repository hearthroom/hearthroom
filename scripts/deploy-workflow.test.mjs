import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('deployed heat cron runs hourly at :52 separately from existing maintenance', () => {
  const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const crons = /^crons\s*=\s*(\[[^\n]+\])/m.exec(config)?.[1];
  assert.deepEqual(JSON.parse(crons ?? '[]'), ['17 * * * *', '52 * * * *', '*/5 * * * *', '23 16 * * *', '* * * * *', '1-59/2 * * * *', '8 * * * *']);
});

// scheduled() routes by the exact cron string. Two strings that fire at the same times (for
// example '* * * * *' and '*/1 * * * *') would run two invocations every minute and make the
// split between them depend on string matching alone, so every cron here fires at different times.
function expandField(field, min, max) {
  const values = new Set();
  for (const part of field.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText ? Number(stepText) : 1;
    const [from, to] = range === '*' ? [min, max] : range.includes('-') ? range.split('-').map(Number) : [Number(range), stepText ? max : Number(range)];
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return [...values].sort((a, b) => a - b).join(',');
}
const schedule = (cron) => cron.split(/\s+/).map((field, i) => expandField(field, ...[[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]][i])).join(' ');

test('every cron trigger fires on its own set of times', () => {
  const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const crons = JSON.parse(/^crons\s*=\s*(\[[^\n]+\])/m.exec(config)?.[1] ?? '[]');
  assert.equal(schedule('*/1 * * * *'), schedule('* * * * *'));
  const seen = new Map();
  for (const cron of crons) {
    assert.ok(!seen.has(schedule(cron)), `${cron} fires at the same times as ${seen.get(schedule(cron))}`);
    seen.set(schedule(cron), cron);
  }
});

test('API proxy requests reach the Worker instead of the static SPA', () => {
  const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const routes = /run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1] ?? '';
  const patterns = [...routes.matchAll(/"([^"]+)"/g)].map(match => match[1]);
  for (const suffix of ['', '/open/v1/me', '/open/v1/conversation/ws']) {
    const path = '/arkolink-api' + suffix;
    assert.ok(patterns.some(pattern => pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern), path);
  }
});

test('numeric card-app entrypoints reach current work permission and noindex handling',()=>{
 const config=readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8');
 const routes=/run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1]??'';
 const patterns=[...routes.matchAll(/"([^"]+)"/g)].map(match=>match[1]);
 for(const card of ['100001','200001','999999999999'])for(const suffix of ['','/']){
  const path=`/${card}${suffix}`;
  assert.ok(patterns.some(pattern=>pattern.endsWith('*')?path.startsWith(pattern.slice(0,-1)):path===pattern),`${path} bypasses work permission and noindex handling`);
 }
});

test('guide HTML reaches the Worker before the static SPA shell in every locale', () => {
  const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const routes = /run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1] ?? '';
  const patterns = [...routes.matchAll(/"([^"]+)"/g)].map(match => match[1]);
  for (const prefix of ['', '/zh-Hans', '/en', '/ja', '/ko']) {
    for (const suffix of ['', '/']) {
      const path = `${prefix}/guide${suffix}`;
      assert.ok(patterns.some(pattern => pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern), `${path} bypasses the Worker metadata handler`);
    }
  }
});

test('all site page entrypoints reach the Worker for the initial localized manifest', () => {
  const config = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const routes = /run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1] ?? '';
  const patterns = [...routes.matchAll(/"([^"]+)"/g)].map(match => match[1]);
  const router = readFileSync(new URL('../web/src/router.ts', import.meta.url), 'utf8');
  const pages = router.slice(router.indexOf('const pages:'), router.indexOf('const playAppPages'));
  const paths = new Set(['/', ...[...pages.matchAll(/^  (?:\.\.\.\(stageSite \? \[)?\{ path: "([a-z0-9][^"]*)"/gm)].map(match => `/${match[1].replace(/:[^/]+/g, "example")}`)]);
  for (const path of paths) {
    assert.ok(patterns.some(pattern => pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern), `${path} bypasses manifest localization`);
  }
});

test('review playback authority callback reaches the Worker instead of the SPA fallback',()=>{
 const config=readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8');
 const routes=/run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1]??'';
 const patterns=[...routes.matchAll(/"([^"]+)"/g)].map(match=>match[1]);
 const path='/internal/review/11111111-1111-4111-8111-111111111111/play-access';
 assert.ok(patterns.some(p=>p.endsWith('*')?path.startsWith(p.slice(0,-1)):path===p),'review callback bypasses authority handler');
});

test('Harbor account notice callback reaches the Worker instead of the asset layer',()=>{
 const config=readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8');
 const routes=/run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1]??'';
 const patterns=[...routes.matchAll(/"([^"]+)"/g)].map(match=>match[1]);
 const path='/internal/enforcement/notices';
 assert.ok(patterns.some(p=>p.endsWith('*')?path.startsWith(p.slice(0,-1)):path===p),'enforcement notice POST is swallowed by static assets (405)');
});

test('sitemap files reach the Worker instead of the SPA shell',()=>{
 const config=readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8');
 const routes=/run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1]??'';
 const patterns=[...routes.matchAll(/"([^"]+)"/g)].map(match=>match[1]);
 for(const path of ['/sitemap.xml','/sitemap-pages.xml','/sitemap-cards-1.xml','/sitemap-cards-12.xml']){
  assert.ok(patterns.some(p=>p.endsWith('*')?path.startsWith(p.slice(0,-1)):path===p),`${path} bypasses Worker`);
 }
});

test('Provider moderation webhook reaches the Worker instead of the asset layer',()=>{
 const config=readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8');
 const routes=/run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1]??'';
 const patterns=[...routes.matchAll(/"([^"]+)"/g)].map(match=>match[1]);
 const path='/internal/provider/moderation-webhook';
 assert.ok(patterns.some(p=>p.endsWith('*')?path.startsWith(p.slice(0,-1)):path===p),'moderation webhook bypasses Worker');
});

test('any internal endpoint reaches the Worker instead of answering with the SPA page',()=>{
 const config=readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8');
 const routes=/run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1]??'';
 const patterns=[...routes.matchAll(/"([^"]+)"/g)].map(match=>match[1]);
 for(const path of ['/internal/cards/restricted','/internal/not-added-yet']){
  assert.ok(patterns.some(p=>p.endsWith('*')?path.startsWith(p.slice(0,-1)):path===p),`${path} bypasses Worker`);
 }
});

test('Workshop internal sync callbacks and public detail entrypoints reach the Worker instead of static assets',()=>{
 const config=readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8');
 const routes=/run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(config)?.[1]??'';
 const patterns=[...routes.matchAll(/"([^"]+)"/g)].map(match=>match[1]);
 for (const path of ['/internal/workshop/events', '/internal/workshop/sync', '/workshops/ws-example']) {
  assert.ok(patterns.some(p=>p.endsWith('*')?path.startsWith(p.slice(0,-1)):path===p),`${path} bypasses Worker`);
 }
});
