// @vitest-environment node
/**
 * 手機上通行證獎勵表轉成一列一個等級、三欄三種通行證（owner 2026-12-12：手機不要左右滑），
 * 表與整頁都不比畫面寬；格子裡的 .sr-only（position:absolute）也不能把整頁撐寬
 * （ui-sim-test 2026-12-08 BUG-1：390 寬的手機整頁變 810，底部的升級提示跑到畫面外）。
 */
import { readNativeFixture } from '../../stage/src/test-support/native-fixture';
import { expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('fits the phone reward grid inside the viewport without sideways scrolling', async () => {
  const chrome = process.env.CHROME_BIN || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
  expect(chrome, 'Chrome is required for responsive geometry').toBeTruthy();
  const page = readFileSync('src/pages/PassPage.vue', 'utf8');
  const styles = [readFileSync('src/styles/tokens.css', 'utf8'), readFileSync('src/styles/base.css', 'utf8'), ...[...page.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1])].join('\n');
  const cols = Array.from({ length: 10 }, (_, i) => `<div class="pass-grid__col" style="--l:${i + 1}"><b>Lv${i + 1}</b><span class="sr-only">${(i + 1) * 3} stars needed</span></div>`).join('');
  const tierRow = (t: number, name: string) => `<div class="pass-grid__rowh" style="--t:${t}"><b>${name}</b></div>` + Array.from({ length: 10 }, (_, i) => `<div class="pass-cell" style="--t:${t};--l:${i + 1}"><span class="pass-cell__art"></span><small class="pass-cell__name">Snowy Night Cat and Christmas Pet Outfit</small><span class="sr-only">Claimed</span><span class="pass-cell__credits">+16,000</span></div>`).join('');
  const cells = tierRow(1, 'Free') + tierRow(2, 'Standard') + tierRow(3, 'Premium');
  const content = `<!doctype html><meta name="viewport" content="width=device-width"><style>${styles}</style><div class="page pass-page"><section class="panel pass-track"><div class="pass-grid" style="--cols:10"><div class="pass-grid__corner"></div>${cols}${cells}</div></section></div><pre id="result"></pre><script>document.querySelector('#result').textContent=JSON.stringify({page:document.scrollingElement.scrollWidth,track:document.querySelector('.pass-track').scrollWidth});</script>`;
  const dir = mkdtempSync(join(tmpdir(), 'pass-track-overflow-'));
  let clean = false;
  try {
    const file = join(dir, 'fixture.html');
    writeFileSync(file, `<iframe style="width:390px;height:844px;border:0"></iframe><pre id="result"></pre><script>const f=document.querySelector('iframe');f.contentDocument.open();f.contentDocument.write(${JSON.stringify(content).replaceAll('</script>', '<\\/script>')});f.contentDocument.close();document.querySelector('#result').textContent=f.contentDocument.querySelector('#result').textContent;</script>`);
    const run = await readNativeFixture(chrome!, file, { profile: join(dir, 'profile'), ready: "!!document.querySelector('#result')?.textContent", timeout: 20000, windowSize: '390,900' });
    clean = true;
    expect(run.error, run.stderr).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    const row = JSON.parse(run.stdout.match(/<pre id="result">([^<]+)<\/pre>/)![1]);
    // 表不在框裡橫向捲動，整頁也不變寬
    expect(row.track).toBeLessThanOrEqual(390);
    expect(row.page).toBeLessThanOrEqual(390);
  } finally { if (clean) rmSync(dir, { recursive: true, force: true }); }
}, 60000);

// 聖誕主題右下角的「今日禮物」：en、ja 的標籤比禮盒寬，手機上要往左長，右緣不出螢幕（ui-sim-test W-2）
it('keeps the long gift label inside a 390px phone screen', async () => {
  const chrome = process.env.CHROME_BIN || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
  expect(chrome, 'Chrome is required for responsive geometry').toBeTruthy();
  const gift = readFileSync('src/components/skin/SkinGiftEntry.vue', 'utf8');
  const styles = [readFileSync('src/styles/tokens.css', 'utf8'), readFileSync('src/styles/base.css', 'utf8'), ...[...gift.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1])].join('\n');
  const content = `<!doctype html><meta name="viewport" content="width=device-width"><style>${styles}</style><a class="skin-gift"><img width="72" height="67" alt=""><span class="skin-gift__label">Today's gift</span></a><pre id="result"></pre><script>const r=document.querySelector('.skin-gift__label').getBoundingClientRect();document.querySelector('#result').textContent=JSON.stringify({left:r.left,right:r.right,width:r.width,view:innerWidth});</script>`;
  const dir = mkdtempSync(join(tmpdir(), 'gift-label-'));
  let clean = false;
  try {
    const file = join(dir, 'fixture.html');
    writeFileSync(file, `<iframe style="width:390px;height:844px;border:0"></iframe><pre id="result"></pre><script>const f=document.querySelector('iframe');f.contentDocument.open();f.contentDocument.write(${JSON.stringify(content).replaceAll('</script>', '<\\/script>')});f.contentDocument.close();document.querySelector('#result').textContent=f.contentDocument.querySelector('#result').textContent;</script>`);
    const run = await readNativeFixture(chrome!, file, { profile: join(dir, 'profile'), ready: "!!document.querySelector('#result')?.textContent", timeout: 20000, windowSize: '390,900' });
    clean = true;
    expect(run.error, run.stderr).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    const row = JSON.parse(run.stdout.match(/<pre id="result">([^<]+)<\/pre>/)![1]);
    // 標籤真的比 70px 的禮盒寬，這個檢查才有意義
    expect(row.width).toBeGreaterThan(70);
    expect(row.right, JSON.stringify(row)).toBeLessThanOrEqual(row.view);
  } finally { if (clean) rmSync(dir, { recursive: true, force: true }); }
}, 60000);
