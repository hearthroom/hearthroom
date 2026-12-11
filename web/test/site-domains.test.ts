import { describe, expect, it, vi, afterEach } from 'vitest';
import { isPlayHost, playAppUrl } from '../src/lib/site';
import wrangler from '../../wrangler.toml?raw';
afterEach(() => vi.unstubAllGlobals());
describe('official domain families', () => {
  for (const root of ['hearthroom.club', 'sukisuki.ai', 'sukisuki.chat', 'sukisuki.pro', 'qimengchat.com', 'qimengchat1.com']) {
    it(`keeps card apps on ${root} and deploys the matching routes`, () => {
      vi.stubGlobal('location', { hostname: root, origin: `https://${root}` });
      expect(playAppUrl('card-1', 'en')).toBe(`https://play.${root}/card-1/?lang=en`);
      expect(isPlayHost(`play.${root}`)).toBe(true);
      expect(isPlayHost(`play.${root}.evil.test`)).toBe(false);
      if (['sukisuki.chat', 'sukisuki.pro', 'qimengchat.com', 'qimengchat1.com'].includes(root)) {
        expect(wrangler).toContain(`pattern = "${root}/*", zone_name = "${root}"`);
        expect(wrangler).not.toContain(`pattern = "${root}", custom_domain = true`);
        expect(wrangler).not.toContain(`pattern = "www.${root}", custom_domain = true`);
      } else {
        expect(wrangler).toContain(`pattern = "${root}", custom_domain = true`);
      }
      expect(wrangler).toContain(`pattern = "*.${root}/*", zone_name = "${root}"`);
    });
  }
});

it('registers the three managed session origins for the new route', () => {
  const origins = /^AUTH_ADDITIONAL_ORIGINS = "([^"]+)"$/m.exec(wrangler)?.[1].split(',') ?? [];
  for (const root of ['qimengchat.com', 'qimengchat1.com']) {
    for (const prefix of ['', 'www.', 'play.']) expect(origins).toContain(`https://${prefix}${root}`);
  }
});
