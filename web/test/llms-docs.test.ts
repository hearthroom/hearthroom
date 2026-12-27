import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { llmsDocs, llmsHeaders, LLMS_DOC_PATHS } from '../build/llms-docs';
import llms from '../public/llms.txt?raw';
import guideEn from '../../docs/guide/card-authoring.en.md?raw';
import guideZhHant from '../../docs/guide/card-authoring.zh-Hant.md?raw';
import developersEn from '../../docs/developers.md?raw';
import developersJa from '../../docs/developers/ja.md?raw';
import community from '../../docs/community-openapi.json';
import { SITE_HOSTS } from '../../shared/site-hosts';

/**
 * 站上的 /guide 與 /developers 把文件打包進前端程式，agent 抓不到原文。建置時另外產一份
 * Markdown 孿生檔（同一條路徑加 .md，語言跟著前綴走）、兩份 OpenAPI 原檔、以及一份把英文
 * 文件接起來的 /llms-full.txt。這裡守的是「產出哪些路徑、每一份裝的是哪個語言的哪份文件」。
 */
const docs = new Map(llmsDocs().map(d => [d.path, d]));
/** 頁面上的站內連結，在離開網頁的 Markdown 裡是完整網址，而且指到 Markdown 版。 */
const published = (md: string) => md.replace(/\]\((\/\S*developers\/stage\S*?)\)/g, '](https://sukisuki.ai$1.md)');

describe('llms docs emitted at build', () => {
  it('emits one Markdown twin per documentation page and locale, following the URL prefix rule', () => {
    // 預設語言（繁中）不帶前綴，其餘帶；跟 router 的網址規則一致
    for (const p of ['guide.md', 'developers.md', 'zh-Hans/guide.md', 'en/guide.md', 'ja/guide.md', 'ko/guide.md', 'zh-Hans/developers.md', 'en/developers.md', 'ja/developers.md', 'ko/developers.md']) {
      expect(docs.has(p), p).toBe(true);
    }
    expect(docs.get('guide.md')!.content).toBe(published(guideZhHant));
    expect(docs.get('en/guide.md')!.content).toBe(published(guideEn));
    expect(docs.get('ja/developers.md')!.content.startsWith(published(developersJa))).toBe(true);
    expect(docs.get('en/developers.md')!.content.startsWith(published(developersEn))).toBe(true);
    // 開發者文件的孿生檔要告訴讀者 OpenAPI 原檔在哪（頁面上有展開的端點，Markdown 裡沒有）
    expect(docs.get('en/developers.md')!.content).toContain('/developers/community-openapi.json');
    expect(docs.get('en/developers.md')!.content).toContain('/developers/integration-openapi.json');
    for (const d of docs.values()) if (d.path.endsWith('.md')) expect(d.contentType).toBe('text/markdown; charset=utf-8');
  });

  it('serves both OpenAPI sources from the site unchanged', () => {
    expect(JSON.parse(docs.get('developers/community-openapi.json')!.content)).toEqual(community);
    expect(docs.get('developers/integration-openapi.json')!.contentType).toBe('application/json; charset=utf-8');
  });

  it('assembles llms-full.txt from llms.txt and the English documentation', () => {
    const full = docs.get('llms-full.txt')!;
    expect(full.content).not.toContain('https://hearthroom.club/v1');
    expect(full.content).not.toContain('Base URL | `https://hearthroom.club`');
    expect(full.contentType).toBe('text/plain; charset=utf-8');
    expect(full.content.startsWith(llms.trimEnd())).toBe(true);
    const [developers, guide] = [published(developersEn).trimEnd(), published(guideEn).trimEnd()];
    expect(full.content).toContain(developers);
    expect(full.content).toContain(guide);
    expect(full.content.indexOf(developers)).toBeLessThan(full.content.indexOf(guide));
  });

  it('every link to the Stage API in every edition opens a file that is served', () => {
    let seen = 0;
    for (const d of docs.values()) {
      if (!d.path.endsWith('.md') && !d.path.endsWith('.txt')) continue;
      expect(d.content.match(/\]\(\/\S*developers\/stage\S*?\)/g), d.path).toBeNull();
      for (const [, path] of d.content.matchAll(/https:\/\/sukisuki\.ai\/((?:[a-zA-Z-]+\/)?developers\/stage[^\s)#]*\.md)/g)) { seen++; expect(docs.has(path!), `${d.path}: ${path}`).toBe(true); }
    }
    expect(seen).toBeGreaterThan(100);
  });

  it('declares a UTF-8 content type for every emitted file and for llms.txt itself', () => {
    // 沒有 charset 的 text/plain 在瀏覽器裡會被猜成本機編碼，中日韓文字全部亂碼
    const headers = llmsHeaders();
    const rules = new Map([...headers.matchAll(/^(\/\S+)\n {2}Content-Type: (.+)$/gm)].map(m => [m[1]!, m[2]!]));
    expect(rules.get('/llms.txt')).toBe('text/plain; charset=utf-8');
    // 跟資源層同一種比對：* 對到任意一段，整條路徑都要符合
    const typeOf = (path: string) => [...rules].filter(([rule]) => new RegExp(`^${rule.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(path)).map(([, type]) => type);
    for (const d of docs.values()) expect(typeOf(`/${d.path}`), d.path).toEqual([d.contentType]);
    // 同路徑的網頁不能被標成 Markdown
    for (const page of ['/developers/stage', '/developers/stage/saves', '/en/developers/stage/saves']) expect(typeOf(page), page).toEqual([]);
    for (const type of rules.values()) expect(type).toMatch(/; charset=utf-8$/);
    expect(rules.size).toBeLessThanOrEqual(100); // 資源層 _headers 的規則上限
  });

  it('serves the agent setup instructions at the site root, and llms.txt points to them', () => {
    // 「讓 AI Agent 幫你寫卡」按鈕複製的那句話叫 Agent 來讀這份；語言不分前綴，英文最省 token
    const setup = docs.get('agent-setup.md')!;
    expect(setup.contentType).toBe('text/markdown; charset=utf-8');
    for (const step of ['claude plugin install hearthroom@hearthroom-skills', 'codex plugin add hearthroom@hearthroom-skills', 'hearthroom auth login', 'hearthroom version']) {
      expect(setup.content, step).toContain(step);
    }
    expect(setup.content).toContain('api.arkolink.com');
    expect(setup.content).toContain('console.arkolink.com');
    expect(setup.content).toContain('the API origin that issued them');
    expect(setup.content).not.toMatch(/owner/i);
    expect(llms).toContain('(https://sukisuki.ai/agent-setup.md)');
  });

  it('exposes the emitted paths so llms.txt can link to them', () => {
    expect(new Set(LLMS_DOC_PATHS)).toEqual(new Set(docs.keys()));
    for (const p of LLMS_DOC_PATHS) expect(p, p).not.toMatch(/^\//);
  });
});

describe('資源層 _headers 的快取規則', () => {
  it('蘇綺與分級標章這些沒有 hash 的圖快取一小時，不再每換一頁都問一次', async () => {
    const { assetHeaders } = await import('../build/llms-docs');
    const headers = assetHeaders();
    for (const path of ['/mascot/*', '/rating/*']) {
      expect(headers, path).toContain(`${path}\n  Cache-Control: public, max-age=3600, stale-while-revalidate=86400`);
    }
    // charset 那幾條照樣在
    expect(headers).toContain(llmsHeaders());
  });

  it('靜態檔直接出的時候，device. 的每一條路徑也帶同一份規則', async () => {
    const { assetHeaders } = await import('../build/llms-docs');
    const { devicePolicy } = await import('../../shared/device-policy');
    const headers = assetHeaders();
    for (const root of SITE_HOSTS) {
      expect(headers).toContain(`https://device.${root}/*\n  Content-Security-Policy: ${devicePolicy(root)}\n  Permissions-Policy: microphone=(self)\n  Cross-Origin-Opener-Policy: same-origin\n  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex, nofollow`);
    }
    expect(headers.split('\n').filter(line => line && !line.startsWith(' ')).length).toBeLessThanOrEqual(100);
    for (const line of headers.split('\n')) expect(line.length).toBeLessThanOrEqual(2000);
  });

  it('首繪前腳本改了、規則裡的雜湊沒跟著改，建置要停下來', async () => {
    const { checkInlineScript } = await import('../build/llms-docs');
    const page = readFileSync('index.html', 'utf8');
    expect(() => checkInlineScript(page)).not.toThrow();
    expect(() => checkInlineScript(page.replace('<script>', '<script>;'))).toThrow(/DEVICE_INLINE_SCRIPT/);
    expect(() => checkInlineScript(page.replace('</head>', '<script>1</script></head>'))).toThrow(/DEVICE_INLINE_SCRIPT/);
  });
});
