// @vitest-environment node
/**
 * 手機頁首的聖誕通行證入口（owner 2026-12-08）：360 寬以上才放、44px 可點；320 寬收起，字標不被截。
 * 首頁是最擠的一頁（多一顆 R18 開關）；其他圖示用實測寬度（R18 34、通知 34、頭像 50）代替元件本身。
 * 測試的 Chrome 是桌機指標，把 (pointer: coarse) 當成成立，量的是手機上的樣子。
 */
import { readNativeFixture } from '../../stage/src/test-support/native-fixture';
import { siteName } from '../../shared/site-name';
import { expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const blocks = (file: string) => [...readFileSync(file, 'utf8').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]);

it('shows the pass entry at 360px with a 44px target and hides it at 320px, the site name whole in both', async () => {
  const chrome = process.env.CHROME_BIN || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
  expect(chrome, 'Chrome is required for responsive geometry').toBeTruthy();
  const styles = [readFileSync('src/styles/tokens.css', 'utf8'), readFileSync('src/styles/base.css', 'utf8'), ...blocks('src/App.vue'), ...blocks('src/components/pass/PassEntry.vue')]
    .join('\n').replace(/:deep\(([^)]*)\)/g, '$1').replaceAll('(pointer: coarse)', 'all');
  const box = (cls: string, w: number) => `<span class="${cls}" style="display:inline-flex;width:${w}px;height:34px"></span>`;
  const header = (locale: string) => `<!doctype html><html lang="${locale}"><meta name="viewport" content="width=device-width"><style>${styles}</style>
<header class="header"><div class="header__inner"><a class="brand"><img class="brand__mark" width="28" height="28" alt=""><span class="brand__name">${siteName(locale)}</span></a>
<nav class="nav"><a class="nav__item">Board</a></nav><div class="account"><a class="search-go"><svg viewBox="0 0 20 20"></svg></a>${box('r18', 34)}
<a class="gh pass-entry"><svg viewBox="0 0 20 20"></svg></a>${box('bell', 34)}${box('acct', 50)}</div></div></header>`;
  const cases = [320, 360].flatMap(w => ['zh-Hant', 'en', 'ja'].map(locale => ({ w, locale })));
  const dir = mkdtempSync(join(tmpdir(), 'pass-entry-fit-'));
  let clean = false;
  try {
    const file = join(dir, 'fixture.html');
    const frames = cases.map(c => `<iframe style="width:${c.w}px;height:80px;border:0;display:block"></iframe>`).join('');
    writeFileSync(file, `${frames}<pre id="result"></pre><script>const docs=${JSON.stringify(cases.map(c => header(c.locale))).replaceAll('</script>', '<\\/script>')};
const frames=[...document.querySelectorAll('iframe')];frames.forEach((f,i)=>{f.contentDocument.open();f.contentDocument.write(docs[i]);f.contentDocument.close();});
setTimeout(()=>{document.querySelector('#result').textContent=JSON.stringify(frames.map(f=>{const d=f.contentDocument,p=d.querySelector('.pass-entry'),n=d.querySelector('.brand__name'),r=p.getBoundingClientRect();
return {shown:getComputedStyle(p).display!=='none',w:Math.round(r.width),h:Math.round(r.height),right:Math.round(r.right),view:d.documentElement.clientWidth,nameWhole:getComputedStyle(n).display!=='none'&&n.scrollWidth<=n.clientWidth}}));},300);</script>`);
    const run = await readNativeFixture(chrome!, file, { profile: join(dir, 'profile'), ready: "!!document.querySelector('#result')?.textContent", timeout: 20000, windowSize: '400,900' });
    clean = true;
    expect(run.error, run.stderr).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    const rows: { shown: boolean; w: number; h: number; right: number; view: number; nameWhole: boolean }[] = JSON.parse(run.stdout.match(/<pre id="result">([^<]+)<\/pre>/)![1]);
    rows.forEach((row, i) => {
      const { w, locale } = cases[i], at = `${w}px ${locale} ${JSON.stringify(row)}`;
      expect(row.nameWhole, at).toBe(true);
      if (w === 320) expect(row.shown, at).toBe(false);
      else { expect(row.shown, at).toBe(true); expect([row.w, row.h], at).toEqual([44, 44]); expect(row.right, at).toBeLessThanOrEqual(row.view); }
    });
  } finally { if (clean) rmSync(dir, { recursive: true, force: true }); }
}, 60000);
