import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

test('package prepare only sets core.hooksPath when unset so npm ci preserves public push checks', (t) => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const prepare = pkg.scripts?.prepare;
  assert.equal(typeof prepare, 'string');
  const dir = mkdtempSync(join(tmpdir(), 'hearthroom-prepare-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (cmd, args) => {
    const result = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, `${cmd} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  };
  run('git', ['init', '-q']);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'prepare-fixture', version: '1.0.0', scripts: { prepare } }));
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({
    name: 'prepare-fixture', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: { '': { name: 'prepare-fixture', version: '1.0.0' } },
  }));
  run('git', ['config', 'core.hooksPath', '/tmp/public-hooks-keep']);
  run('npm', ['ci', '--no-audit', '--no-fund']);
  assert.equal(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '/tmp/public-hooks-keep');
  run('git', ['config', '--unset', 'core.hooksPath']);
  run('npm', ['ci', '--no-audit', '--no-fund']);
  assert.equal(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '.githooks');
});

test('independent clone can run npm install and push with .githooks active', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hearthroom-external-clone-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const prepare = pkg.scripts?.prepare;
  assert.equal(typeof prepare, 'string');
  const hook = readFileSync(new URL('../.githooks/pre-push', import.meta.url), 'utf8');
  const remote = join(dir, 'origin.git'), seed = join(dir, 'seed'), clone = join(dir, 'clone');
  const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(git(dir, 'init', '-q', '--bare', '--initial-branch=main', remote).status, 0);
  assert.equal(git(dir, 'init', '-q', '--initial-branch=main', seed).status, 0);
  mkdirSync(join(seed, '.githooks'), { recursive: true });
  writeFileSync(join(seed, 'package.json'), JSON.stringify({ name: 'external-hearthroom-fixture', version: '1.0.0', scripts: { prepare } }));
  writeFileSync(join(seed, 'package-lock.json'), JSON.stringify({
    name: 'external-hearthroom-fixture', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: { '': { name: 'external-hearthroom-fixture', version: '1.0.0' } },
  }));
  writeFileSync(join(seed, '.githooks', 'pre-push'), hook, { mode: 0o755 });
  chmodSync(join(seed, '.githooks', 'pre-push'), 0o755);
  assert.equal(git(seed, 'add', '-A').status, 0);
  const initial = git(seed, '-c', 'user.name=External', '-c', 'user.email=external@example.test', 'commit', '-qm', 'Clone fixture');
  assert.equal(initial.status, 0, initial.stderr);
  assert.equal(git(seed, 'remote', 'add', 'origin', remote).status, 0);
  const seeded = git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  assert.equal(seeded.status, 0, seeded.stderr);

  assert.equal(git(dir, 'clone', '-q', remote, clone).status, 0);
  const install = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: clone, encoding: 'utf8' });
  assert.equal(install.status, 0, `${install.stdout}\n${install.stderr}`);
  assert.equal(git(clone, 'config', '--get', 'core.hooksPath').stdout.trim(), '.githooks');
  writeFileSync(join(clone, 'external-change.txt'), 'external contributor change\n');
  assert.equal(git(clone, 'add', 'external-change.txt').status, 0);
  const change = git(clone, '-c', 'user.name=External', '-c', 'user.email=external@example.test', 'commit', '-qm', 'External change');
  assert.equal(change.status, 0, change.stderr);
  const push = git(clone, 'push', 'origin', 'HEAD:refs/heads/main');
  assert.equal(push.status, 0, push.stderr);
  assert.equal(git(dir, '--git-dir', remote, 'rev-parse', '--verify', 'refs/heads/main').status, 0, 'external push must publish');
});

test('monorepo push under .githooks stops instead of skipping the public hooks check', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hearthroom-monorepo-push-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const publicHooks = join(dir, 'monorepo', '.claude', 'scripts', 'git-hooks', 'public');
  mkdirSync(publicHooks, { recursive: true });
  writeFileSync(join(publicHooks, 'pre-push'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  const repo = join(dir, 'monorepo', 'hearthroom'), remote = join(dir, 'remote.git');
  mkdirSync(join(repo, '.githooks'), { recursive: true });
  const hook = readFileSync(new URL('../.githooks/pre-push', import.meta.url), 'utf8');
  writeFileSync(join(repo, '.githooks', 'pre-push'), hook, { mode: 0o755 });
  chmodSync(join(repo, '.githooks', 'pre-push'), 0o755);
  const run = (cwd, args, options) => spawnSync('git', args, { cwd, encoding: 'utf8', ...options });
  assert.equal(run(dir, ['init', '-q', '--bare', '--initial-branch=main', remote]).status, 0);
  assert.equal(run(repo, ['init', '-q', '--initial-branch=main']).status, 0);
  assert.equal(run(repo, ['config', 'core.hooksPath', '.githooks']).status, 0);
  writeFileSync(join(repo, 'sample.txt'), 'safe\n');
  assert.equal(run(repo, ['add', 'sample.txt']).status, 0);
  const commit = run(repo, ['-c', 'user.name=Suki', '-c', 'user.email=suki@sukisuki.ai', 'commit', '-qm', 'sample']);
  assert.equal(commit.status, 0, commit.stderr);
  assert.equal(run(repo, ['remote', 'add', 'origin', remote]).status, 0);
  const push = run(repo, ['push', 'origin', 'HEAD:refs/heads/main']);
  assert.notEqual(push.status, 0);
  assert.match(push.stderr, /public repository hooks are not active/);
  assert.doesNotMatch(push.stderr, /\.claude|\.githooks|公開倉/);
  assert.notEqual(run(dir, ['--git-dir', remote, 'rev-parse', '--verify', 'refs/heads/main']).status, 0, 'blocked push must not publish');
});
