import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import worker from '../src/index';
import { envWithAssets, resetDb } from './helpers';
import { opsMetrics } from '../src/ops-metrics';
import { promoTarget } from '../src/promo-links';
import links from '../config/promo-links.json';

beforeEach(resetDb);

async function visit(path: string, method = 'GET') {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`https://sukisuki.ai${path}`, { method }), envWithAssets(), ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

it('redirects the published code with its exact original referral and campaign', async () => {
  const response = await visit('/go/bh-slime?ref=ATTACKER&utm_campaign=override&url=https://evil.test');
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/cards/100188?ref=94A9H94Z&utm_source=bahamut&utm_medium=forum&utm_campaign=bh-slime-20261106');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});

it.each(['missing', 'constructor', '__proto__', 'https%3A%2F%2Fevil.test'])('unknown code %s safely returns home', async code => {
  const response = await visit(`/go/${code}`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="unknown"} 1');
});

it.each(['/go', '/go/', '/go/missing/extra'])('malformed short path %s also returns home', async path => {
  const response = await visit(path);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/');
  expect(response.headers.get('cache-control')).toBe('no-store');
});

it('HEAD uses the same temporary redirect', async () => {
  const response = await visit('/go/bh-slime', 'HEAD');
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toContain('/cards/100188?ref=94A9H94Z&');
});

it('a trailing slash uses the same short code', async () => {
  expect((await visit('/go/bh-slime/')).headers.get('location')).toBe(links['bh-slime']);
});

it('invalid configured targets fall back home and emit a bounded failure', async () => {
  const original = links['bh-slime'];
  try {
    links['bh-slime'] = '//evil.test/';
    const response = await visit('/go/bh-slime');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/');
    expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="invalid"} 1');
  } finally { links['bh-slime'] = original; }
});

it.each(['plan', 'topup'])('preserves the existing /go/%s application page', async code => {
  const response = await visit(`/go/${code}`);
  expect(response.status).toBe(200);
  expect(response.headers.get('location')).toBeNull();
});

it.each(['https://evil.test/', '//evil.test/', '/\\evil.test', '/%2f%2fevil.test', '/%5cevil.test', '/a/..//evil.test', '/go/bh-slime', '/en/go/plan', '/%67o/topup', '/cards/100188%0d%0aLocation:evil', '/bad%'])('rejects unsafe configuration %s', value => {
  expect(promoTarget(value)).toBeNull();
});

// 巴哈 AI 應用 85831 版按 owner 裁定不帶推薦碼：落點保留 utm，沒有 ref。
const NOREF_CODES = ['bh-dnd-ai-noref-20261118', 'bh-limbus-ai-noref-20261116'];

const MALIANG_CODES = [
  'bh-maple-85994', 'bh-hut-maple', 'vc-maple', 'bh-maple-gal',
  'bh-sanguo-6331', 'bh-hut-sanguo', 'vc-sanguo', 'bh-sanguo-indie',
  'bh-hut-fanren', 'vc-fanren', 'bh-fanren-indie', 'dcard-fanren',
  'bh-jinyong', 'bh-jinyong-f2', 'cn-player-jinyong-20261127', 'bh-60603-jinyong-20261130',
  'bh-hut-jinyong-20261201', 'vc-jinyong-20261201', 'bh-hut-fanren-20261201', 'vc-fanren-20261201',
  'bh-hut-infinite-20270102', 'blog-infinite-20270102',
];

it('all configured targets are safe local landings with attribution', () => {
  for (const [code, value] of Object.entries(links)) {
    expect(promoTarget(value)).toBe(value);
    const url = new URL(value, 'https://sukisuki.ai');
    expect(url.origin).toBe('https://sukisuki.ai');
    const authorRef = [
      'bh-fate-tm', 'bh-fate-fgo', 'bh-limbus', 'bh-hut-fate-20261201', 'vc-fate-20261201',
      'bh-9009-fate-pool-20261205',
    ].includes(code) ? 'UVTEJ3N6'
      : [
        'bh-trpg-dnd', 'bh-dnd-2206', 'bh-dnd-bg3', 'bh-dnd-indie',
        'bh-dnd-trpg-actions-20261113', 'bh-dnd-ai-start-20261118', 'bh-dnd-trpg-explore-20261126',
        'bh-60603-dnd-20261201', 'cabin-dnd-actions-20261113', 'vocus-dnd-actions-20261113',
        'bh-hut-dnd-20261201', 'vc-dnd-20261201',
        'bh-2206-dnd-update-20261206',
        'bh-60215-wendaolu-20261207',
        'blog-dnd-actions-20261218',
      ].includes(code) ? 'H2DG5Q6Y'
      : ['bh-7506-wh40k-20261229', 'blog-wh40k-20261229'].includes(code) ? 'J626GC8S'
      : ['vc-streamer-20261229', 'blog-streamer-20261229'].includes(code) ? 'SSY9F7ND'
      : ['bh-74860-chinatsu-20270101', 'blog-chinatsu-20270101'].includes(code) ? '3D5DHBHW'
      : code === 'bh-47099-sakiko-20261208' ? 'JNW49DBZ'
      : code === 'bh-60446-shibuya-20261208' ? 'CCCRM85M'
      : code === 'bh-60603-botianji-20261208' ? 'HEZEBZNC'
      : ['bh-60603-evolution-20261208', 'bh-18673-craft-20261228', 'blog-craft-20261228'].includes(code) ? 'RFPEFEJN'
      : ['bh-72822-feixiao-20261202', 'bh-72822-firefly-20261210'].includes(code) ? 'R8P7JNNH'
      : code === 'bh-74604-endfield-20261203' ? 'PD9GXFUC'
      : ['bh-78342-delta-20261203', 'bh-78342-delta-20261211', 'blog-card-delta-20261218'].includes(code) ? 'C3HWHRFQ'
      : code === 'bh-31066-honkai3-20261204' ? 'XSQ2BTYU'
      : ['bh-5818-onepiece-20261216', 'blog-card-onepiece-20261216'].includes(code) ? 'ZYNNAJRA'
      : ['vc-106327-lotm-20261216', 'blog-card-lotm-20261216'].includes(code) ? 'HM37U66G'
      : ['bh-60073-ultra-20261219', 'blog-ultra-20261220'].includes(code) ? 'JJZQN4WZ'
      : ['vc-dragon-20261221', 'blog-dragon-20261221'].includes(code) ? 'MA55NGV5'
      : ['bh-33651-ark-20261221', 'blog-ark-20261221'].includes(code) ? '3UV6DRZ7'
      : ['bh-72822-cyrene-20261223', 'blog-cyrene-20261223'].includes(code) ? 'YBF7QQKG'
      : code === 'bh-72822-kafka-20261223' ? 'R8P7JNNH'
      : ['bh-4889-naruto-20261224', 'blog-naruto-20261224'].includes(code) ? 'RFPEFEJN'
      : ['bh-23379-cyberpunk-20261224', 'blog-cyberpunk-20261224'].includes(code) ? 'J626GC8S'
      : ['bh-86364-echopawn-20261225', 'blog-echopawn-20261225'].includes(code) ? 'CRQR7R9U'
      : ['bh-33651-terra-20261227', 'blog-terra-20261227'].includes(code) ? 'UVTEJ3N6'
      : code === 'blog-farmland-20261227' ? 'HEZEBZNC'
      : code === 'blog-kafka-20261223' ? 'R8P7JNNH'
      : ['bh-40823-misaka-20261222', 'blog-misaka-20261222', 'bh-42388-asuna-20261223', 'blog-asuna-20261223'].includes(code) ? 'PK8CX4Q6'
      : MALIANG_CODES.includes(code) ? '6M9ZV5FS' : '94A9H94Z';
    if (NOREF_CODES.includes(code)) expect(url.searchParams.has('ref')).toBe(false);
    else expect(url.searchParams.get('ref')).toBe(authorRef);
    const [source, medium] = code === 'vocus-dnd-actions-20261113' ? ['vocus', 'social']
      : code === 'cn-player-jinyong-20261127' ? ['player-share', 'social']
      : code.startsWith('blog-') ? ['blog', 'blog']
      : code.startsWith('vc-') ? ['vocus', 'blog']
      : code.startsWith('x-') ? ['x', 'social']
      : code.startsWith('dcard-') ? ['dcard', 'social']
      : code.startsWith('bh-hut-') ? ['bahamut', 'cabin'] : ['bahamut', 'forum'];
    expect(url.searchParams.get('utm_source')).toBe(source);
    expect(url.searchParams.get('utm_medium')).toBe(medium);
    expect(url.searchParams.get('utm_campaign')).toBeTruthy();
  }
});

it.each([
  ['bh-jinyong-f2', 'bahamut', 'forum', 'bh-10859-jinyong-f2-20261127'],
  ['cn-player-jinyong-20261127', 'player-share', 'social', 'cn-player-jinyong-20261127'],
  ['bh-60603-jinyong-20261130', 'bahamut', 'forum', 'bh-60603-jinyong-20261130'],
])('serves the approved Jin Yong short link %s for GET and HEAD', async (code, source, medium, campaign) => {
  for (const method of ['GET', 'HEAD']) {
    const response = await visit(`/go/${code}?ref=OVERRIDE&utm_campaign=other`, method);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`/cards/101602?ref=6M9ZV5FS&utm_source=${source}&utm_medium=${medium}&utm_campaign=${campaign}`);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
});

it.each(['GET', 'HEAD'])('serves the approved Feixiao forum short link for %s', async method => {
  const response = await visit('/go/bh-72822-feixiao-20261202?ref=OVERRIDE&utm_source=override&utm_medium=override&utm_campaign=override', method);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/cards/103393?ref=R8P7JNNH&utm_source=bahamut&utm_medium=forum&utm_campaign=bh-72822-feixiao-20261202');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});

it.each([
  ['bh-74604-endfield-20261203', '/cards/104600', 'PD9GXFUC'],
  ['bh-78342-delta-20261203', '/cards/101036', 'C3HWHRFQ'],
])('serves the approved December 3 forum short link %s for GET and HEAD', async (code, path, ref) => {
  const expected = `${path}?ref=${ref}&utm_source=bahamut&utm_medium=forum&utm_campaign=${code}`;
  for (const method of ['GET', 'HEAD']) {
    const response = await visit(`/go/${code}?ref=OVERRIDE&utm_source=override&utm_medium=override&utm_campaign=override`, method);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(expected);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 2');
});

it.each([
  ['bh-hut-starter-20261203', '/', '94A9H94Z', 'bahamut', 'cabin'],
  ['vc-starter-20261203', '/', '94A9H94Z', 'vocus', 'blog'],
  ['bh-31066-honkai3-20261204', '/cards/102871', 'XSQ2BTYU', 'bahamut', 'forum'],
  ['bh-9009-fate-pool-20261205', '/cards/100376', 'UVTEJ3N6', 'bahamut', 'forum'],
  ['bh-2206-dnd-update-20261206', '/cards/100192', 'H2DG5Q6Y', 'bahamut', 'forum'],
  ['bh-44201-dal-shiori-20261206', '/cards/100194', '94A9H94Z', 'bahamut', 'forum'],
  ['bh-60183-bofuri-20261206', '/cards/100184', '94A9H94Z', 'bahamut', 'forum'],
  ['bh-60215-wendaolu-20261207', '/cards/100162', 'H2DG5Q6Y', 'bahamut', 'forum'],
  ['bh-47099-sakiko-20261208', '/cards/102649', 'JNW49DBZ', 'bahamut', 'forum'],
  ['bh-60446-shibuya-20261208', '/cards/101522', 'CCCRM85M', 'bahamut', 'forum'],
  ['bh-60603-botianji-20261208', '/cards/103275', 'HEZEBZNC', 'bahamut', 'forum'],
  ['bh-60603-evolution-20261208', '/cards/105407', 'RFPEFEJN', 'bahamut', 'forum'],
  ['bh-72822-firefly-20261210', '/cards/103396', 'R8P7JNNH', 'bahamut', 'forum'],
  ['bh-78342-delta-20261211', '/cards/101036', 'C3HWHRFQ', 'bahamut', 'forum'],
  ['bh-5818-onepiece-20261216', '/cards/100545', 'ZYNNAJRA', 'bahamut', 'forum'],
  ['blog-card-onepiece-20261216', '/cards/100545', 'ZYNNAJRA', 'blog', 'blog'],
  ['vc-106327-lotm-20261216', '/cards/106327', 'HM37U66G', 'vocus', 'blog'],
  ['blog-card-lotm-20261216', '/cards/106327', 'HM37U66G', 'blog', 'blog'],
  ['blog-card-bofuri-20261217', '/cards/100184', '94A9H94Z', 'blog', 'blog'],
  ['blog-card-delta-20261218', '/cards/101036', 'C3HWHRFQ', 'blog', 'blog'],
  ['blog-dnd-actions-20261218', '/cards/100192', 'H2DG5Q6Y', 'blog', 'blog'],
  ['bh-60073-ultra-20261219', '/cards/106956', 'JJZQN4WZ', 'bahamut', 'forum'],
  ['vc-newbie-20261219', '/', '94A9H94Z', 'vocus', 'blog'],
  ['blog-newbie-20261219', '/', '94A9H94Z', 'blog', 'blog'],
  ['blog-ultra-20261220', '/cards/106956', 'JJZQN4WZ', 'blog', 'blog'],
  ['vc-dragon-20261221', '/cards/106861', 'MA55NGV5', 'vocus', 'blog'],
  ['blog-dragon-20261221', '/cards/106861', 'MA55NGV5', 'blog', 'blog'],
  ['bh-33651-ark-20261221', '/cards/107383', '3UV6DRZ7', 'bahamut', 'forum'],
  ['blog-ark-20261221', '/cards/107383', '3UV6DRZ7', 'blog', 'blog'],
  ['bh-40823-misaka-20261222', '/cards/101551', 'PK8CX4Q6', 'bahamut', 'forum'],
  ['blog-misaka-20261222', '/cards/101551', 'PK8CX4Q6', 'blog', 'blog'],
  ['bh-42388-asuna-20261223', '/cards/102620', 'PK8CX4Q6', 'bahamut', 'forum'],
  ['blog-asuna-20261223', '/cards/102620', 'PK8CX4Q6', 'blog', 'blog'],
  ['bh-72822-cyrene-20261223', '/cards/101487', 'YBF7QQKG', 'bahamut', 'forum'],
  ['blog-cyrene-20261223', '/cards/101487', 'YBF7QQKG', 'blog', 'blog'],
  ['bh-72822-kafka-20261223', '/cards/103398', 'R8P7JNNH', 'bahamut', 'forum'],
  ['bh-4889-naruto-20261224', '/cards/107794', 'RFPEFEJN', 'bahamut', 'forum'],
  ['blog-naruto-20261224', '/cards/107794', 'RFPEFEJN', 'blog', 'blog'],
  ['bh-23379-cyberpunk-20261224', '/cards/107762', 'J626GC8S', 'bahamut', 'forum'],
  ['blog-cyberpunk-20261224', '/cards/107762', 'J626GC8S', 'blog', 'blog'],
  ['bh-86364-echopawn-20261225', '/cards/107758', 'CRQR7R9U', 'bahamut', 'forum'],
  ['blog-echopawn-20261225', '/cards/107758', 'CRQR7R9U', 'blog', 'blog'],
  ['bh-33651-terra-20261227', '/cards/106897', 'UVTEJ3N6', 'bahamut', 'forum'],
  ['blog-terra-20261227', '/cards/106897', 'UVTEJ3N6', 'blog', 'blog'],
  ['blog-farmland-20261227', '/cards/103275', 'HEZEBZNC', 'blog', 'blog'],
  ['blog-kafka-20261223', '/cards/103398', 'R8P7JNNH', 'blog', 'blog'],
  ['vc-howto-textgame-20261226', '/', '94A9H94Z', 'vocus', 'blog'],
  ['blog-howto-textgame-20261226', '/', '94A9H94Z', 'blog', 'blog'],
  ['bh-74860-chinatsu-20270101', '/cards/102515', '3D5DHBHW', 'bahamut', 'forum'],
  ['blog-chinatsu-20270101', '/cards/102515', '3D5DHBHW', 'blog', 'blog'],
  ['bh-hut-infinite-20270102', '/cards/100409', '6M9ZV5FS', 'bahamut', 'cabin'],
  ['blog-infinite-20270102', '/cards/100409', '6M9ZV5FS', 'blog', 'blog'],
])('serves the approved promotion short link %s for GET and HEAD', async (code, path, ref, source, medium) => {
  const expected = `${path}?ref=${ref}&utm_source=${source}&utm_medium=${medium}&utm_campaign=${code}`;
  for (const method of ['GET', 'HEAD']) {
    const response = await visit(`/go/${code}?ref=OVERRIDE&utm_source=override&utm_medium=override&utm_campaign=override`, method);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(expected);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 2');
});

it.each([
  ['fate', '/cards/100376', 'UVTEJ3N6'],
  ['jinyong', '/cards/101602', '6M9ZV5FS'],
  ['dnd', '/cards/100192', 'H2DG5Q6Y'],
  ['fanren', '/cards/100257', '6M9ZV5FS'],
  ['yearend', '/', '94A9H94Z'],
])('serves the year-end %s links with the approved attribution on each platform', async (name, path, ref) => {
  const platforms = [
    ['bh-hut', 'bahamut', 'cabin'],
    ['vc', 'vocus', 'blog'],
  ];
  for (const [prefix, source, medium] of platforms) {
    const code = `${prefix}-${name}-20261201`;
    const expected = `${path}?ref=${ref}&utm_source=${source}&utm_medium=${medium}&utm_campaign=${code}`;
    for (const method of ['GET', 'HEAD']) {
      const response = await visit(`/go/${code}?ref=OVERRIDE&utm_campaign=override`, method);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(expected);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  }
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 4');
});

it.each(['GET', 'HEAD'])('serves the Date A Live thread update short link for %s', async method => {
  const response = await visit('/go/bh-dal-f2?ref=OVERRIDE&utm_source=override&utm_medium=override&utm_campaign=other', method);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/cards/100194?ref=94A9H94Z&utm_source=bahamut&utm_medium=forum&utm_campaign=bh-44201-dal-shiori-f2-20261128');
  expect(response.headers.get('cache-control')).toBe('no-store');
});

it.each([
  ['bh-hut-dal', 'bahamut', 'cabin'],
  ['vc-dal', 'vocus', 'blog'],
])('serves the approved Date A Live blog campaign %s', async (code, source, medium) => {
  const response = await visit(`/go/${code}?ref=ATTACKER&utm_source=override&utm_medium=override&utm_campaign=override`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`/cards/100194?ref=94A9H94Z&utm_source=${source}&utm_medium=${medium}&utm_campaign=${code}-20261106`);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});

it.each([
  ['vc-howto-doujin', '/guide'],
  ['vc-intro', '/'],
])('keeps the approved Vocus destination and attribution for %s', async (code, path) => {
  const response = await visit(`/go/${code}?ref=ATTACKER&utm_source=override&utm_medium=override&utm_campaign=override&url=https://evil.test`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`${path}?ref=94A9H94Z&utm_source=vocus&utm_medium=blog&utm_campaign=${code}-20261106`);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});

it.each([
  ['bh-bofuri', '/cards/100184', 'bh-bofuri-20261104'],
  ['bh-bofuri-indie', '/cards/100184', 'bh-bofuri-indie-20261105'],
  ['bh-howto-doujin', '/guide', 'bh-howto-doujin-20261104'],
  ['bh-intro', '/', 'bh-intro-20261105'],
  ['bh-novelsim-fantasy', '/cards/100216', 'bh-novelsim-fantasy-20261105'],
  ['bh-cli-dev', '/developers', 'bh-cli-dev-20261106'],
  ['bh-novelsim-mini', '/cards/100216', 'bh-novelsim-mini-20261106'],
])('serves the approved additional campaign %s', async (code, path, campaign) => {
  const response = await visit(`/go/${code}`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`${path}?ref=94A9H94Z&utm_source=bahamut&utm_medium=forum&utm_campaign=${campaign}`);
  expect(response.headers.get('cache-control')).toBe('no-store');
});

it.each([
  ['bh-fate-tm', 'bh-fate-tm-20261105'],
  ['bh-fate-fgo', 'bh-fate-fgo-20261105'],
])('keeps the approved author referral for %s', async (code, campaign) => {
  const response = await visit(`/go/${code}?ref=94A9H94Z`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`/cards/100376?ref=UVTEJ3N6&utm_source=bahamut&utm_medium=forum&utm_campaign=${campaign}`);
  expect(response.headers.get('cache-control')).toBe('no-store');
});

it.each([
  ['bh-trpg-dnd', 'bh-trpg-dnd-20261105'],
  ['bh-dnd-2206', 'bh-dnd-2206-20261105'],
  ['bh-dnd-bg3', 'bh-dnd-bg3-20261106'],
])('keeps the approved D&D author referral for %s', async (code, campaign) => {
  const response = await visit(`/go/${code}?ref=94A9H94Z&utm_campaign=override`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`/cards/100192?ref=H2DG5Q6Y&utm_source=bahamut&utm_medium=forum&utm_campaign=${campaign}`);
  expect(response.headers.get('cache-control')).toBe('no-store');
});

// Approved marketing plan (2026-11-05): each referral is the card author's code.
it.each([
  ['bh-dnd-indie', '/cards/100192', 'H2DG5Q6Y'],
  ['bh-tiandao-mcs', '/cards/100169', '94A9H94Z'],
  ['bh-tiandao-ynxy', '/cards/100169', '94A9H94Z'],
  ['bh-tiandao-ggbh', '/cards/100169', '94A9H94Z'],
  ['bh-bofuri-novel', '/cards/100184', '94A9H94Z'],
  ['bh-mona-ai', '/cards/100271', '94A9H94Z'],
])('serves the approved November 6 author campaign %s', async (code, path, ref) => {
  const response = await visit(`/go/${code}?ref=ATTACKER&utm_campaign=override`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`${path}?ref=${ref}&utm_source=bahamut&utm_medium=forum&utm_campaign=${code}-20261106`);
  expect(response.headers.get('cache-control')).toBe('no-store');
});
it.each([
  ['bh-dal-indie', '20261107'],
  ['bh-dal-galgame', '20261108'],
  ['bh-dal-webgame', '20261109'],
])('serves the approved Date A Live board campaign %s', async (code, date) => {
  const response = await visit(`/go/${code}?ref=ATTACKER&utm_campaign=override&url=https://evil.test`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`/cards/100194?ref=94A9H94Z&utm_source=bahamut&utm_medium=forum&utm_campaign=${code}-${date}`);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});

it.each([
  ['bh-maple-85994', '/cards/100218', 'bahamut', 'forum', '20261108'],
  ['bh-hut-maple', '/cards/100218', 'bahamut', 'cabin', '20261108'],
  ['vc-maple', '/cards/100218', 'vocus', 'blog', '20261108'],
  ['bh-maple-gal', '/cards/100218', 'bahamut', 'forum', '20261112'],
  ['bh-sanguo-6331', '/cards/100240', 'bahamut', 'forum', '20261108'],
  ['bh-hut-sanguo', '/cards/100240', 'bahamut', 'cabin', '20261108'],
  ['vc-sanguo', '/cards/100240', 'vocus', 'blog', '20261108'],
  ['bh-sanguo-indie', '/cards/100240', 'bahamut', 'forum', '20261111'],
  ['bh-hut-fanren', '/cards/100257', 'bahamut', 'cabin', '20261110'],
  ['vc-fanren', '/cards/100257', 'vocus', 'blog', '20261110'],
  ['bh-fanren-indie', '/cards/100257', 'bahamut', 'forum', '20261110'],
])('serves the approved three-cards campaign %s', async (code, path, source, medium, date) => {
  const response = await visit(`/go/${code}?ref=ATTACKER&utm_campaign=override&url=https://evil.test`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`${path}?ref=6M9ZV5FS&utm_source=${source}&utm_medium=${medium}&utm_campaign=${code}-${date}`);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});

it.each([
  ['bh-dnd-trpg-actions-20261113', '/cards/100192', 'H2DG5Q6Y'],
  ['bh-slime-village-20261115', '/cards/100188', '94A9H94Z'],
  ['bh-bofuri-operator-20261116', '/cards/100184', '94A9H94Z'],
  ['bh-dnd-ai-start-20261118', '/cards/100192', 'H2DG5Q6Y'],
])('serves the approved four-day Bahamut plan code %s', async (code, path, ref) => {
  const response = await visit(`/go/${code}?ref=ATTACKER&utm_campaign=override&url=https://evil.test`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`${path}?ref=${ref}&utm_source=bahamut&utm_medium=forum&utm_campaign=${code}`);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});

it('serves the approved X Fengyue import post to the create page with the official code', async () => {
  const response = await visit('/go/x-fengyue-import?ref=ATTACKER&utm_campaign=override&url=https://evil.test');
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/create?ref=94A9H94Z&utm_source=x&utm_medium=social&utm_campaign=x-fengyue-import-20261111');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});

it('serves the approved Dcard Fanren first post to the card with the author ref', async () => {
  const response = await visit('/go/dcard-fanren?ref=ATTACKER&utm_campaign=override&url=https://evil.test');
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe('/cards/100257?ref=6M9ZV5FS&utm_source=dcard&utm_medium=social&utm_campaign=dcard-fanren-20261111');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 1');
});


it.each([
  ['cabin-dnd-actions-20261113', 'bahamut', 'forum'],
  ['vocus-dnd-actions-20261113', 'vocus', 'social'],
  ['bh-60603-dnd-20261201', 'bahamut', 'forum'],
])('serves the approved D&D campaign %s for GET and HEAD', async (code, source, medium) => {
  for (const method of ['GET', 'HEAD']) {
    const response = await visit(`/go/${code}?ref=ATTACKER&utm_source=override&utm_medium=override&utm_campaign=override&url=https://evil.test`, method);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`/cards/100192?ref=H2DG5Q6Y&utm_source=${source}&utm_medium=${medium}&utm_campaign=${code}`);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  expect(await opsMetrics(env.DB)).toContain('hearthroom_promo_redirects_total{operation="redirect",outcome="success"} 2');
});

it.each([
  ['bh-dnd-ai-noref-20261118', '/cards/100192?utm_source=bahamut&utm_medium=forum&utm_campaign=bh-dnd-ai-start-20261118'],
  ['bh-limbus-ai-noref-20261116', '/cards/100498?utm_source=bahamut&utm_medium=forum&utm_campaign=bh-limbus-20261116'],
])('redirects %s without any referral code even when the visitor adds one', async (code, location) => {
  const response = await visit(`/go/${code}?ref=ATTACKER&utm_campaign=override`);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(location);
});
