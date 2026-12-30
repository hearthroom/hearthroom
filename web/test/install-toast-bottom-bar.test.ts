// @vitest-environment node
// 安裝提示要停在頁面底部操作列的上方：兩邊都看得到、按得到。用真的 Chrome 量版面。
import { readNativeFixture } from '../../stage/src/test-support/native-fixture';
import { expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';

const read = (path: string) => readFileSync(path, 'utf8');
const styles = (path: string) => [...read(path).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(match => match[1]).join('\n');

/** 瀏覽器裡跑的是產品那份量測程式（只剝掉型別與 export）。 */
function directive(): string {
  const path = 'src/lib/bottom-bar.ts';
  if (!existsSync(path)) return 'const vBottomBar={mounted(){},updated(){},unmounted(){}};';
  return ts.transpileModule(read(path), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText.replace(/^export /gm, '');
}

const toast = '<section class="install"><div class="install__row"><div class="install__text"><p class="install__title">Add to your home screen</p><p class="install__body">Open it like an app, full screen, without opening the browser first.</p></div><button class="btn btn--icon btn--sm install__close">×</button></div><div class="install__actions"><button class="btn btn--sm btn--ghost">Later</button><button class="btn btn--sm btn--primary">Install</button></div></section>';
const cta = '<div class="role__cta"><button class="btn btn--primary">Start chatting</button></div>';
const footer = '<footer class="preset-editor__foot"><button class="btn btn--primary">Save</button></footer>';
const tall = (px: number) => `<div style="height:${px}px"></div>`;
const BARS = '.role__cta,.dock,.preset-editor__foot,.savebar,.library__bottom,.ws-ed__bar,.decisions';

interface Scenario { name: string; width: number; height: number; sheet: string; body: string; run: string }

const card = () => styles('src/pages/CardPage.vue');
const landing = () => styles('src/pages/LandingPage.vue');
const preset = () => styles('src/pages/PresetEditorPage.vue');
const mount = (selector: string, value = 'undefined') => `vBottomBar.mounted(document.querySelector('${selector}'),{value:${value}});`;

const scenarios = (): Scenario[] => [
  ...([[360, 740], [390, 844], [768, 1024], [812, 375]] as const).map(([width, height]) => ({ name: `card-${width}`, width, height, sheet: card(), body: cta + toast, run: mount('.role__cta') })),
  { name: 'none-390', width: 390, height: 844, sheet: '', body: toast, run: '' },
  { name: 'none-1280', width: 1280, height: 800, sheet: '', body: toast, run: '' },
  { name: 'card-desktop', width: 1280, height: 800, sheet: card(), body: cta + toast, run: mount('.role__cta') },
  { name: 'card-left', width: 390, height: 844, sheet: card(), body: cta + toast, run: `${mount('.role__cta')}const c=document.querySelector('.role__cta');vBottomBar.unmounted(c);c.remove();` },
  { name: 'landing-hidden', width: 390, height: 844, sheet: landing(), body: `<div class="lp"><div class="dock"><a class="btn btn--lg" href="#">Play</a></div></div>${toast}`, run: mount('.dock', 'false') },
  { name: 'landing-shown', width: 390, height: 844, sheet: landing(), body: `<div class="lp"><div class="dock"><a class="btn btn--lg" href="#">Play</a></div></div>${toast}`, run: `${mount('.dock', 'false')}const d=document.querySelector('.dock');d.style.transition='none';d.classList.add('dock--on');vBottomBar.updated(d,{value:true});` },
  { name: 'sticky-390', width: 390, height: 844, sheet: preset(), body: `${tall(2000)}${footer}${toast}`, run: mount('.preset-editor__foot') },
  // 內容短的頁面：黏底列沒貼到底。離底很遠時提示不動；快到底、會被提示蓋到時照樣讓開
  { name: 'sticky-short', width: 390, height: 844, sheet: preset(), body: `${tall(500)}${footer}${toast}`, run: mount('.preset-editor__foot') },
  { name: 'sticky-near-bottom', width: 390, height: 844, sheet: preset(), body: `${tall(690)}${footer}${toast}`, run: mount('.preset-editor__foot') },
  // 其餘每條列各用自己那一頁的樣式
  ...([['savebar', 'src/components/profile/ProfileHero.vue', 390, 844], ['savebar', 'src/components/profile/ProfileHero.vue', 1280, 800], ['library__bottom', 'src/pages/LibraryPage.vue', 390, 844], ['dock', 'src/pages/StudioPage.vue', 390, 844], ['ws-ed__bar', 'src/components/workshop/editor/WorkshopEditor.vue', 390, 844], ['decisions', 'src/components/ModerationCaseView.vue', 390, 844]] as const)
    .map(([bar, path, width, height]) => ({ name: `${path.split('/').pop()!.replace('.vue', '')}-${width}`, width, height, sheet: styles(path), body: `${tall(2000)}<div class="${bar}"><button class="btn btn--primary">Save</button></div>${toast}`, run: mount(`.${bar}`) })),
];

it('keeps the install prompt above a fixed bottom bar, and unmoved without one', async () => {
  const chrome = process.env.CHROME_BIN || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].find(existsSync);
  expect(chrome, 'Chrome is required for fixed-position layout').toBeTruthy();
  const tokens = read('src/styles/tokens.css');
  const base = read('src/styles/base.css');
  const toastSheet = styles('src/components/InstallToast.vue');
  const code = directive();
  const list = scenarios();
  const measure = `const box=e=>e&&e.getBoundingClientRect();const hit=e=>{const r=box(e);const t=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return t===e||e.contains(t)};const t=box(document.querySelector('.install'));const bar=document.querySelector('${BARS}');const on=bar&&['fixed','sticky'].includes(getComputedStyle(bar).position)&&(!bar.closest('.lp')||bar.classList.contains('dock--on'));parent.results[NAME]={bottom:t.bottom,top:t.top,barTop:on?box(bar).top:null,buttons:[...document.querySelectorAll('.install button')].every(hit),barButtons:on?[...bar.querySelectorAll('button,a')].every(hit):true};parent.done()`;
  const frames = list.map(({ name, width, height, sheet, body, run }) => {
    // 只量停下來的位置：畫面外的 iframe 動畫會被節流，量到的是半路
    const markup = `<style>${tokens}\n${base}\n${sheet}\n${toastSheet}\n.install{transition:none}body{overflow-x:clip}</style>${body}<script>${code}\n${run}\nconst NAME=${JSON.stringify(name)};setTimeout(()=>{${measure}},600)</script>`;
    return `<iframe style="border:0;width:${width}px;height:${height}px" srcdoc="${markup.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`;
  }).join('');
  const dir = mkdtempSync(join(tmpdir(), 'install-toast-bar-'));
  let clean = false;
  try {
    const file = join(dir, 'fixture.html');
    writeFileSync(file, `<script>window.results={};window.done=()=>{if(Object.keys(results).length===${list.length})document.querySelector('#result').textContent=JSON.stringify(results)}</script><pre id="result"></pre>${frames}`);
    const run = await readNativeFixture(chrome!, file, { profile: join(dir, 'profile'), ready: "!!document.querySelector('#result')?.textContent", timeout: 20000 });
    clean = true;
    expect(run.error, run.stderr).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    const json = run.stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1];
    expect(json, run.stdout).toBeTruthy();
    const rows = JSON.parse(json!) as Record<string, { bottom: number; top: number; barTop: number | null; buttons: boolean; barButtons: boolean }>;
    for (const name of ['card-360', 'card-390', 'card-768', 'card-812', 'landing-shown', 'sticky-390', 'sticky-near-bottom', 'ProfileHero-390', 'ProfileHero-1280', 'LibraryPage-390', 'StudioPage-390', 'WorkshopEditor-390', 'ModerationCaseView-390']) {
      expect(rows[name]!.barTop, `${name} bar`).not.toBeNull();
      expect.soft(rows[name]!.bottom, `${name}: prompt ends above the bar`).toBeLessThanOrEqual(rows[name]!.barTop!);
      expect.soft(rows[name]!.top, `${name}: prompt stays on screen`).toBeGreaterThanOrEqual(0);
      expect.soft(rows[name]!.buttons, `${name}: prompt buttons`).toBe(true);
      expect.soft(rows[name]!.barButtons, `${name}: bar buttons`).toBe(true);
    }
    // 沒有底部列時，位置和改動前一模一樣
    expect(rows['none-390']!.bottom, 'none-390').toBe(844 - 12);
    expect(rows['none-1280']!.bottom, 'none-1280').toBe(800 - 24);
    expect(rows['card-desktop']!.bottom, 'card-desktop').toBe(800 - 24);
    expect(rows['card-left']!.bottom, 'card-left').toBe(844 - 12);
    expect(rows['landing-hidden']!.bottom, 'landing-hidden').toBe(844 - 12);
    expect(rows['sticky-short']!.bottom, 'sticky-short').toBe(844 - 12);
  } finally { if (clean) rmSync(dir, { recursive: true, force: true }); }
}, 40000);

// 有安裝提示的頁面上，每一條貼底的操作列都要登記
it.each([
  ['src/pages/CardPage.vue', 'role__cta'],
  ['src/pages/LandingPage.vue', 'dock'],
  ['src/components/profile/ProfileHero.vue', 'savebar'],
  ['src/pages/LibraryPage.vue', 'library__bottom'],
  ['src/pages/PresetEditorPage.vue', 'preset-editor__foot'],
  ['src/pages/StudioPage.vue', 'dock'],
  ['src/components/workshop/editor/WorkshopEditor.vue', 'ws-ed__bar'],
  ['src/components/ModerationCaseView.vue', 'decisions'],
])('%s registers its bottom bar', (path, name) => {
  const tag = read(path).match(new RegExp(`<(?:div|footer|section)\\b[^\\n]*class="${name}"[^\\n]*`))?.[0];
  expect(tag, `${name} element`).toContain('v-bottom-bar');
});
