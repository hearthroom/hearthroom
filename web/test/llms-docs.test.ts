import { describe, expect, it } from 'vitest';
import { llmsDocs, llmsHeaders, LLMS_DOC_PATHS } from '../build/llms-docs';
import llms from '../public/llms.txt?raw';
import guideEn from '../../docs/guide/card-authoring.en.md?raw';
import guideZhHant from '../../docs/guide/card-authoring.zh-Hant.md?raw';
import developersEn from '../../docs/developers.md?raw';
import developersJa from '../../docs/developers/ja.md?raw';
import community from '../../docs/community-openapi.json';

/**
 * 站上的 /guide 與 /developers 把文件打包進前端程式，agent 抓不到原文。建置時另外產一份
 * Markdown 孿生檔（同一條路徑加 .md，語言跟著前綴走）、兩份 OpenAPI 原檔、以及一份把英文
 * 文件接起來的 /llms-full.txt。這裡守的是「產出哪些路徑、每一份裝的是哪個語言的哪份文件」。
 */
const docs = new Map(llmsDocs().map(d => [d.path, d]));

describe('llms docs emitted at build', () => {
  it('emits one Markdown twin per documentation page and locale, following the URL prefix rule', () => {
    // 預設語言（繁中）不帶前綴，其餘帶；跟 router 的網址規則一致
    for (const p of ['guide.md', 'developers.md', 'zh-Hans/guide.md', 'en/guide.md', 'ja/guide.md', 'ko/guide.md', 'zh-Hans/developers.md', 'en/developers.md', 'ja/developers.md', 'ko/developers.md']) {
      expect(docs.has(p), p).toBe(true);
    }
    expect(docs.get('guide.md')!.content).toBe(guideZhHant);
    expect(docs.get('en/guide.md')!.content).toBe(guideEn);
    expect(docs.get('ja/developers.md')!.content.startsWith(developersJa)).toBe(true);
    expect(docs.get('en/developers.md')!.content.startsWith(developersEn)).toBe(true);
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
    expect(full.content).toContain(developersEn.trimEnd());
    expect(full.content).toContain(guideEn.trimEnd());
    expect(full.content.indexOf(developersEn.trimEnd())).toBeLessThan(full.content.indexOf(guideEn.trimEnd()));
  });

  it('declares a UTF-8 content type for every emitted file and for llms.txt itself', () => {
    // 沒有 charset 的 text/plain 在瀏覽器裡會被猜成本機編碼，中日韓文字全部亂碼
    const headers = llmsHeaders();
    const rules = new Map([...headers.matchAll(/^(\/\S+)\n {2}Content-Type: (.+)$/gm)].map(m => [m[1]!, m[2]!]));
    expect(rules.get('/llms.txt')).toBe('text/plain; charset=utf-8');
    for (const d of docs.values()) expect(rules.get(`/${d.path}`), d.path).toBe(d.contentType);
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
    expect(setup.content).not.toContain('api.harperharbor.com');
    expect(setup.content.replaceAll('harperharbor.com', '')).not.toMatch(/HarperHarbor|\bHarbor\b|LunaTalk|owner/i);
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
});
