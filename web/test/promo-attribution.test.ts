import { afterEach, expect, it, vi } from 'vitest';
import links from '../../config/promo-links.json';
import { gaCampaign } from '../src/lib/ga4-payload';
import { refFromQuery, rememberShareRef, pendingShareRef } from '../src/lib/share-ref';
import { createGa4 } from '../src/lib/ga4';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const MALIANG_CODES = [
  'bh-maple-85994', 'bh-hut-maple', 'vc-maple', 'bh-maple-gal',
  'bh-sanguo-6331', 'bh-hut-sanguo', 'vc-sanguo', 'bh-sanguo-indie',
  'bh-hut-fanren', 'vc-fanren', 'bh-fanren-indie', 'dcard-fanren',
  'bh-jinyong', 'bh-jinyong-f2', 'cn-player-jinyong-20261127', 'bh-60603-jinyong-20261130',
  'bh-hut-jinyong-20261201', 'vc-jinyong-20261201', 'bh-hut-fanren-20261201', 'vc-fanren-20261201',
  'bh-hut-infinite-20270102', 'blog-infinite-20270102',
];

// 巴哈 AI 應用 85831 版不帶推薦碼：只驗 GA 歸因，不寫入推薦。
const NOREF_CODES = ['bh-dnd-ai-noref-20261118', 'bh-limbus-ai-noref-20261116'];

it('every configured landing sends the original campaign and saves the referral', () => {
  for (const [code, path] of Object.entries(links)) {
    const url = new URL(path, 'https://sukisuki.ai');
    expect(gaCampaign(url.href)).toEqual({
      campaign_source: url.searchParams.get('utm_source'),
      campaign_medium: url.searchParams.get('utm_medium'),
      campaign_name: url.searchParams.get('utm_campaign'),
    });
    if (NOREF_CODES.includes(code)) { expect(url.searchParams.has('ref')).toBe(false); continue; }
    rememberShareRef(refFromQuery(url.searchParams.get('ref'))!);
    const expectedRef = [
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
      : code === 'bh-47099-sakiko-20261208' ? 'JNW49DBZ'
      : code === 'bh-60446-shibuya-20261208' ? 'CCCRM85M'
      : code === 'bh-60603-botianji-20261208' ? 'HEZEBZNC'
      : ['bh-60603-evolution-20261208', 'bh-18673-craft-20261228', 'blog-craft-20261228'].includes(code) ? 'RFPEFEJN'
      : ['bh-7506-wh40k-20261229', 'blog-wh40k-20261229'].includes(code) ? 'J626GC8S'
      : ['vc-streamer-20261229', 'blog-streamer-20261229'].includes(code) ? 'SSY9F7ND'
      : ['bh-74860-chinatsu-20270101', 'blog-chinatsu-20270101'].includes(code) ? '3D5DHBHW'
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
    expect(pendingShareRef()?.code).toBe(expectedRef);
  }
});

it.each([
  ['bh-slime', '94A9H94Z', 'bh-slime-20261106', 'bahamut', 'forum', '/cards/_'],
  ['bh-fate-tm', 'UVTEJ3N6', 'bh-fate-tm-20261105', 'bahamut', 'forum', '/cards/_'],
  ['vc-howto-doujin', '94A9H94Z', 'vc-howto-doujin-20261106', 'vocus', 'blog', '/guide'],
  ['vc-intro', '94A9H94Z', 'vc-intro-20261106', 'vocus', 'blog', '/'],
  ['cn-player-jinyong-20261127', '6M9ZV5FS', 'cn-player-jinyong-20261127', 'player-share', 'social', '/cards/_'],
  ['bh-dal-f2', '94A9H94Z', 'bh-44201-dal-shiori-f2-20261128', 'bahamut', 'forum', '/cards/_'],
  ['bh-60603-jinyong-20261130', '6M9ZV5FS', 'bh-60603-jinyong-20261130', 'bahamut', 'forum', '/cards/_'],
  ['bh-60603-dnd-20261201', 'H2DG5Q6Y', 'bh-60603-dnd-20261201', 'bahamut', 'forum', '/cards/_'],
  ['bh-72822-feixiao-20261202', 'R8P7JNNH', 'bh-72822-feixiao-20261202', 'bahamut', 'forum', '/cards/_'],
  ['bh-74604-endfield-20261203', 'PD9GXFUC', 'bh-74604-endfield-20261203', 'bahamut', 'forum', '/cards/_'],
  ['bh-78342-delta-20261203', 'C3HWHRFQ', 'bh-78342-delta-20261203', 'bahamut', 'forum', '/cards/_'],
  ['bh-hut-starter-20261203', '94A9H94Z', 'bh-hut-starter-20261203', 'bahamut', 'cabin', '/'],
  ['vc-starter-20261203', '94A9H94Z', 'vc-starter-20261203', 'vocus', 'blog', '/'],
  ['bh-31066-honkai3-20261204', 'XSQ2BTYU', 'bh-31066-honkai3-20261204', 'bahamut', 'forum', '/cards/_'],
  ['bh-9009-fate-pool-20261205', 'UVTEJ3N6', 'bh-9009-fate-pool-20261205', 'bahamut', 'forum', '/cards/_'],
  ['bh-2206-dnd-update-20261206', 'H2DG5Q6Y', 'bh-2206-dnd-update-20261206', 'bahamut', 'forum', '/cards/_'],
  ['bh-44201-dal-shiori-20261206', '94A9H94Z', 'bh-44201-dal-shiori-20261206', 'bahamut', 'forum', '/cards/_'],
  ['bh-60183-bofuri-20261206', '94A9H94Z', 'bh-60183-bofuri-20261206', 'bahamut', 'forum', '/cards/_'],
  ['bh-60215-wendaolu-20261207', 'H2DG5Q6Y', 'bh-60215-wendaolu-20261207', 'bahamut', 'forum', '/cards/_'],
  ['bh-47099-sakiko-20261208', 'JNW49DBZ', 'bh-47099-sakiko-20261208', 'bahamut', 'forum', '/cards/_'],
  ['bh-60446-shibuya-20261208', 'CCCRM85M', 'bh-60446-shibuya-20261208', 'bahamut', 'forum', '/cards/_'],
  ['bh-60603-botianji-20261208', 'HEZEBZNC', 'bh-60603-botianji-20261208', 'bahamut', 'forum', '/cards/_'],
  ['bh-60603-evolution-20261208', 'RFPEFEJN', 'bh-60603-evolution-20261208', 'bahamut', 'forum', '/cards/_'],
  ['bh-72822-firefly-20261210', 'R8P7JNNH', 'bh-72822-firefly-20261210', 'bahamut', 'forum', '/cards/_'],
  ['bh-78342-delta-20261211', 'C3HWHRFQ', 'bh-78342-delta-20261211', 'bahamut', 'forum', '/cards/_'],
  ['bh-5818-onepiece-20261216', 'ZYNNAJRA', 'bh-5818-onepiece-20261216', 'bahamut', 'forum', '/cards/_'],
  ['blog-card-onepiece-20261216', 'ZYNNAJRA', 'blog-card-onepiece-20261216', 'blog', 'blog', '/cards/_'],
  ['vc-106327-lotm-20261216', 'HM37U66G', 'vc-106327-lotm-20261216', 'vocus', 'blog', '/cards/_'],
  ['blog-card-lotm-20261216', 'HM37U66G', 'blog-card-lotm-20261216', 'blog', 'blog', '/cards/_'],
  ['blog-card-bofuri-20261217', '94A9H94Z', 'blog-card-bofuri-20261217', 'blog', 'blog', '/cards/_'],
  ['blog-card-delta-20261218', 'C3HWHRFQ', 'blog-card-delta-20261218', 'blog', 'blog', '/cards/_'],
  ['blog-dnd-actions-20261218', 'H2DG5Q6Y', 'blog-dnd-actions-20261218', 'blog', 'blog', '/cards/_'],
  ['bh-60073-ultra-20261219', 'JJZQN4WZ', 'bh-60073-ultra-20261219', 'bahamut', 'forum', '/cards/_'],
  ['vc-newbie-20261219', '94A9H94Z', 'vc-newbie-20261219', 'vocus', 'blog', '/'],
  ['blog-newbie-20261219', '94A9H94Z', 'blog-newbie-20261219', 'blog', 'blog', '/'],
  ['blog-ultra-20261220', 'JJZQN4WZ', 'blog-ultra-20261220', 'blog', 'blog', '/cards/_'],
  ['vc-dragon-20261221', 'MA55NGV5', 'vc-dragon-20261221', 'vocus', 'blog', '/cards/_'],
  ['blog-dragon-20261221', 'MA55NGV5', 'blog-dragon-20261221', 'blog', 'blog', '/cards/_'],
  ['bh-33651-ark-20261221', '3UV6DRZ7', 'bh-33651-ark-20261221', 'bahamut', 'forum', '/cards/_'],
  ['blog-ark-20261221', '3UV6DRZ7', 'blog-ark-20261221', 'blog', 'blog', '/cards/_'],
  ['bh-40823-misaka-20261222', 'PK8CX4Q6', 'bh-40823-misaka-20261222', 'bahamut', 'forum', '/cards/_'],
  ['blog-misaka-20261222', 'PK8CX4Q6', 'blog-misaka-20261222', 'blog', 'blog', '/cards/_'],
  ['bh-42388-asuna-20261223', 'PK8CX4Q6', 'bh-42388-asuna-20261223', 'bahamut', 'forum', '/cards/_'],
  ['blog-asuna-20261223', 'PK8CX4Q6', 'blog-asuna-20261223', 'blog', 'blog', '/cards/_'],
  ['bh-72822-cyrene-20261223', 'YBF7QQKG', 'bh-72822-cyrene-20261223', 'bahamut', 'forum', '/cards/_'],
  ['blog-cyrene-20261223', 'YBF7QQKG', 'blog-cyrene-20261223', 'blog', 'blog', '/cards/_'],
  ['bh-72822-kafka-20261223', 'R8P7JNNH', 'bh-72822-kafka-20261223', 'bahamut', 'forum', '/cards/_'],
  ['bh-4889-naruto-20261224', 'RFPEFEJN', 'bh-4889-naruto-20261224', 'bahamut', 'forum', '/cards/_'],
  ['blog-naruto-20261224', 'RFPEFEJN', 'blog-naruto-20261224', 'blog', 'blog', '/cards/_'],
  ['bh-23379-cyberpunk-20261224', 'J626GC8S', 'bh-23379-cyberpunk-20261224', 'bahamut', 'forum', '/cards/_'],
  ['blog-cyberpunk-20261224', 'J626GC8S', 'blog-cyberpunk-20261224', 'blog', 'blog', '/cards/_'],
  ['bh-86364-echopawn-20261225', 'CRQR7R9U', 'bh-86364-echopawn-20261225', 'bahamut', 'forum', '/cards/_'],
  ['blog-echopawn-20261225', 'CRQR7R9U', 'blog-echopawn-20261225', 'blog', 'blog', '/cards/_'],
  ['bh-33651-terra-20261227', 'UVTEJ3N6', 'bh-33651-terra-20261227', 'bahamut', 'forum', '/cards/_'],
  ['blog-terra-20261227', 'UVTEJ3N6', 'blog-terra-20261227', 'blog', 'blog', '/cards/_'],
  ['blog-farmland-20261227', 'HEZEBZNC', 'blog-farmland-20261227', 'blog', 'blog', '/cards/_'],
  ['blog-kafka-20261223', 'R8P7JNNH', 'blog-kafka-20261223', 'blog', 'blog', '/cards/_'],
  ['vc-howto-textgame-20261226', '94A9H94Z', 'vc-howto-textgame-20261226', 'vocus', 'blog', '/'],
  ['blog-howto-textgame-20261226', '94A9H94Z', 'blog-howto-textgame-20261226', 'blog', 'blog', '/'],
  ['bh-74860-chinatsu-20270101', '3D5DHBHW', 'bh-74860-chinatsu-20270101', 'bahamut', 'forum', '/cards/_'],
  ['blog-chinatsu-20270101', '3D5DHBHW', 'blog-chinatsu-20270101', 'blog', 'blog', '/cards/_'],
  ['bh-hut-infinite-20270102', '6M9ZV5FS', 'bh-hut-infinite-20270102', 'bahamut', 'cabin', '/cards/_'],
  ['blog-infinite-20270102', '6M9ZV5FS', 'blog-infinite-20270102', 'blog', 'blog', '/cards/_'],
  // Each platform owns the traffic for its own year-end links.
  ['bh-hut-fate-20261201', 'UVTEJ3N6', 'bh-hut-fate-20261201', 'bahamut', 'cabin', '/cards/_'],
  ['vc-fate-20261201', 'UVTEJ3N6', 'vc-fate-20261201', 'vocus', 'blog', '/cards/_'],
  ['bh-hut-jinyong-20261201', '6M9ZV5FS', 'bh-hut-jinyong-20261201', 'bahamut', 'cabin', '/cards/_'],
  ['vc-jinyong-20261201', '6M9ZV5FS', 'vc-jinyong-20261201', 'vocus', 'blog', '/cards/_'],
  ['bh-hut-dnd-20261201', 'H2DG5Q6Y', 'bh-hut-dnd-20261201', 'bahamut', 'cabin', '/cards/_'],
  ['vc-dnd-20261201', 'H2DG5Q6Y', 'vc-dnd-20261201', 'vocus', 'blog', '/cards/_'],
  ['bh-hut-fanren-20261201', '6M9ZV5FS', 'bh-hut-fanren-20261201', 'bahamut', 'cabin', '/cards/_'],
  ['vc-fanren-20261201', '6M9ZV5FS', 'vc-fanren-20261201', 'vocus', 'blog', '/cards/_'],
  ['bh-hut-yearend-20261201', '94A9H94Z', 'bh-hut-yearend-20261201', 'bahamut', 'cabin', '/'],
  ['vc-yearend-20261201', '94A9H94Z', 'vc-yearend-20261201', 'vocus', 'blog', '/'],
])('initializes sanitized GA4 commands for %s after referral cleanup', (code, ref, campaign, source, medium, page) => {
  const landingUrl = 'https://sukisuki.ai' + links[code as keyof typeof links];
  const cleaned = new URL(landingUrl);
  cleaned.searchParams.delete('ref');
  vi.stubGlobal('location', cleaned);
  vi.stubGlobal('navigator', { userAgent: 'Test', globalPrivacyControl: false });
  const append = document.head.appendChild.bind(document.head);
  vi.spyOn(document.head, 'appendChild').mockImplementation(node => {
    if (node instanceof HTMLScriptElement) node.type = 'text/plain';
    return append(node);
  });
  const ga = createGa4();
  ga.start(true, { landingUrl });
  expect(ga.commands().find(c => c[0] === 'config')?.[2]).toMatchObject({
    campaign_source: source, campaign_medium: medium, campaign_name: campaign,
    page_location: 'https://sukisuki.ai' + page,
  });
  expect(JSON.stringify(ga.commands())).not.toContain(ref);
});
