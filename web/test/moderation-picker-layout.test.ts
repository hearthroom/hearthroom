// @vitest-environment happy-dom
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, nextTick } from 'vue';
import { expect, it } from 'vitest';
import { readNativeFixture } from '../../stage/src/test-support/native-fixture';
import ModerationSearch from '../src/components/ModerationSearch.vue';
import { applyLocale, i18n } from '../src/lib/i18n';

it('scrolls long English tag choices without pushing Apply outside the phone sheet', async () => {
  const chrome = process.env.CHROME_BIN || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
  expect(chrome).toBeTruthy();
  await applyLocale('en');
  const host = document.createElement('div');
  const app = createApp(ModerationSearch, { tab: 'cards', q: '', tags: [], loading: false }).use(i18n);
  app.mount(host);
  host.querySelector<HTMLButtonElement>('.picker > button')!.click();
  await nextTick();
  const markup = host.innerHTML;
  app.unmount();

  const styles = ['tokens', 'base'].map(name => readFileSync('src/styles/' + name + '.css', 'utf8')).join('\n')
    + readFileSync('src/components/ModerationSearch.vue', 'utf8').split('<style scoped>')[1]!.split('</style>')[0];
  const dir = mkdtempSync(join(tmpdir(), 'moderation-picker-'));
  const file = join(dir, 'picker.html');
  writeFileSync(file, `<!doctype html><iframe width="390" height="844" style="border:0"></iframe><pre id="result"></pre>
    <script>
      const frame = document.querySelector('iframe');
      const d = frame.contentDocument;
      d.open();
      d.write(${JSON.stringify('<!doctype html><html lang="en"><style>' + styles + '</style><body>' + markup + '</body></html>')});
      d.close();
      const options = d.querySelector('.picker-options');
      const button = d.querySelector('.picker-panel .btn--primary');
      const r = button.getBoundingClientRect();
      document.querySelector('#result').textContent = JSON.stringify({
        bottom: r.bottom, height: frame.clientHeight, scrollable: options.scrollHeight > options.clientHeight,
        hit: button.contains(d.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
      });
    </script>`);
  const run = await readNativeFixture(chrome!, file, { profile: join(dir, 'profile'), ready: "!!document.querySelector('#result')?.textContent", timeout: 20000, windowSize: '430,900' });
  rmSync(dir, { recursive: true, force: true });
  expect(run.error, run.stderr).toBeUndefined();
  expect(run.status, run.stderr).toBe(0);
  const result = JSON.parse(run.stdout.match(/<pre id="result">([^<]+)<\/pre>/)![1]);
  expect(result.bottom).toBeLessThanOrEqual(result.height);
  expect(result.hit).toBe(true);
  expect(result.scrollable).toBe(true);
}, 60000);
