// @vitest-environment node
import { readNativeFixture } from '../../stage/src/test-support/native-fixture';
import { expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

it('keeps the card name in view while the table scrolls to its group and Remove button', async () => {
  const chrome = process.env.CHROME_BIN || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
  expect(chrome, 'Chrome is required for responsive geometry').toBeTruthy();
  const page = readFileSync('src/pages/ReviewEventEditPage.vue', 'utf8');
  expect(page).toContain('class="evf-table evf-cards"');
  const styles = [readFileSync('src/styles/tokens.css', 'utf8'), readFileSync('src/styles/base.css', 'utf8'), page.match(/<style scoped>([\s\S]*?)<\/style>/)![1]].join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'review-events-sticky-')), file = join(dir, 'fixture.html');
  const row = '<tr><th scope="row">Synthetic card with a long name</th><td>Synthetic author</td><td><span class="chip">Hidden by a reviewer</span></td><td><select class="input evf-pick"><option>Group 1</option></select></td><td><button class="btn btn--sm">Remove</button></td></tr>';
  writeFileSync(file, `<style>${styles}</style><section class="panel evf" style="width:360px"><div class="evf-scroll"><table class="evf-table evf-cards"><thead><tr><th>Card</th><th>Author</th><th>Status</th><th>Group</th><th></th></tr></thead><tbody>${row}</tbody></table></div></section><pre id="result"></pre>
    <script>const s=document.querySelector('.evf-scroll'),n=document.querySelector('tbody th'),r=e=>e.getBoundingClientRect();s.scrollLeft=9999;const b=r(document.querySelector('button')),p=r(document.querySelector('select'));
    document.querySelector('#result').textContent=JSON.stringify({scrolled:s.scrollLeft,name:r(n).left-r(s).left,onTop:document.elementFromPoint(r(n).left+12,r(n).top+r(n).height/2)===n,clear:p.left>=r(n).right-1&&b.right<=r(s).right+1,opaque:!/, 0\\)|transparent/.test(getComputedStyle(n).backgroundColor)});</script>`);
  let clean = false;
  try {
    const run = await readNativeFixture(chrome!, file, { profile: join(dir, 'profile'), ready: "!!document.querySelector('#result')?.textContent", timeout: 20000, windowSize: '600,600' });
    clean = true;
    expect(run.status, run.stderr).toBe(0);
    const got = JSON.parse(run.stdout.match(/<pre id="result">([^<]+)<\/pre>/)![1]!);
    expect(got.scrolled).toBeGreaterThan(50);
    expect(got).toMatchObject({ name: 0, onTop: true, clear: true, opaque: true });
  } finally { if (clean) rmSync(dir, { recursive: true, force: true }); }
}, 30000);
