import { createApp, nextTick } from 'vue';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import contract from '../public/contracts/sandbox-contract.json';
import index from '../../docs/stage/index.json';
import { llmsDocs } from '../build/llms-docs';
import en from '../src/locales/en.json';
import ja from '../src/locales/ja.json';
import { renderDoc } from '../src/lib/markdown-toc';
import { loadStageTopic, renderStageTopic, searchStage, stageDocLocale, stageEntries, stageTopics } from '../src/lib/stage-docs';
import StageDocsPage from '../src/pages/StageDocsPage.vue';

const LOCALES = ['en', 'zh-Hant', 'zh-Hans'];
const sources = import.meta.glob('../../docs/stage/*/*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const files = new Map(llmsDocs().map(d => [d.path, d.content]));

describe('stage docs', () => {
  it('ship every topic in every language, with the same fixed anchors', () => {
    expect(index.stageCommit).toBe(contract.stageCommit);
    for (const { id } of index.topics) {
      const [en, ...rest] = LOCALES.map(l => renderStageTopic(sources[`../../docs/stage/${l}/${id}.md`]!));
      for (const other of rest) expect(other.toc.map(t => t.id), id).toEqual(en!.toc.map(t => t.id));
      for (const { html } of [en!, ...rest]) expect(html, id).not.toContain('{#');
    }
    expect(Object.keys(sources)).toHaveLength(index.topics.length * LOCALES.length);
  });

  it('links between topics and to anchors all resolve', () => {
    for (const [path, text] of Object.entries(sources)) {
      const locale = path.split('/').at(-2);
      for (const [, topic, anchor] of text.matchAll(/\]\((?:([a-z0-9-]+)\.md)?(?:#([^)]+))?\)/g)) {
        const target = topic ? sources[`../../docs/stage/${locale}/${topic}.md`] : text;
        expect(target, `${path} → ${topic}`).toBeTruthy();
        if (anchor) expect(renderStageTopic(target!).html, `${path} → ${topic}#${anchor}`).toContain(`id="${anchor}"`);
      }
    }
  });

  it('readers of a language without a translation get the closest one', () => {
    expect(['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko', 'fr'].map(stageDocLocale)).toEqual(['zh-Hant', 'zh-Hans', 'en', 'en', 'en', 'en']);
  });

  it('emits an index, one file per topic and one combined file for AI, without page anchors', () => {
    for (const prefix of ['', 'zh-Hans/', 'en/', 'ja/', 'ko/']) {
      const list = files.get(`${prefix}developers/stage.md`)!;
      for (const { id } of index.topics) {
        expect(list).toContain(`/${prefix}developers/stage/${id}.md)`);
        expect(files.get(`${prefix}developers/stage/${id}.md`)).not.toContain('{#');
        expect(files.get(`${prefix}developers/stage-full.md`)).toContain(files.get(`${prefix}developers/stage/${id}.md`)!.split('\n')[0]!);
      }
      // 合成一份的檔案不在 stage/ 底下，主題之間的連結要寫完整網址
      const linked = [...files.get(`${prefix}developers/stage-full.md`)!.matchAll(/\]\(([^)#]*\.md)/g)].map(m => m[1]!);
      expect(linked.length).toBeGreaterThan(50);
      for (const url of new Set(linked)) expect(files.has(url.replace(/^https:\/\/[^/]+\//, '')), url).toBe(true);
    }
    expect(files.get('llms-full.txt')).toContain(files.get('en/developers/stage-full.md')!.trimEnd());
  });

  it('a heading keeps its fixed anchor, a table row can be linked, and other documents are unchanged', () => {
    const source = '## Title here {#fixed}\n\n| Name | Meaning |\n|---|---|\n| `BUSY` | Wait. |\n';
    expect(renderDoc(source, { anchoredRows: true })).toMatchObject({ toc: [{ level: 2, id: 'fixed', text: 'Title here' }] });
    expect(renderDoc(source, { anchoredRows: true }).html).toContain('<tr id="BUSY">');
    expect(renderDoc(source).html).not.toContain('<tr id');
    // 條目的小節不占用固定錨點的名字
    expect(renderDoc('### a\n\n#### Errors\n\n## All {#errors}\n', { anchoredRows: true }).toc.at(-1)).toMatchObject({ id: 'errors' });
  });

  it('code that can be pasted into a card has a copy button; types do not', () => {
    const { html } = renderStageTopic('```js\nsdk.save.keys()\n```\n\n```ts\ntype A = 1\n```\n', 'Copy <1>');
    expect(html.match(/class="btn btn--sm stage-copy"/g)).toHaveLength(1);
    expect(html).toMatch(/sdk\.save\.keys\(\)[\s\S]*stage-copy">Copy &#60;1&#62;<\/button>[\s\S]*type A/);
    expect(renderStageTopic('```js\na\n```\n').html).not.toContain('stage-copy');
  });

  it('search puts the named method first and finds words in guides', async () => {
    const topics = stageTopics('en');
    const entries = (await Promise.all(topics.map(async t => stageEntries(t, await loadStageTopic('en', t.id))))).flat();
    expect(searchStage(entries, 'save.set')[0]).toMatchObject({ topic: 'saves', id: 'sdk.save.set' });
    expect(entries.find(e => e.id === 'sdk.save.set')!.text).toMatch(/^save a value under a key/);
    expect(searchStage(entries, 'another device').some(h => h.topic === 'saves')).toBe(true);
    // 程式碼搜得到，摘要只放說明文字
    const byCode = searchStage(entries, 'visibilitychange document.hidden');
    expect(byCode[0]).toMatchObject({ id: 'save-often' });
    expect(byCode[0]!.text).not.toContain('document.hidden');
    expect(searchStage(entries, 'zzzz')).toEqual([]);
  });
});

describe('stage docs page', () => {
  let app: ReturnType<typeof createApp> | undefined;
  afterEach(() => { app?.unmount(); document.body.innerHTML = ''; });
  async function open(path: string, locale = 'en') {
    const component = StageDocsPage;
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/:locale(en|ja)/developers/stage', component }, { path: '/:locale(en|ja)/developers/stage/:topic', component }, { path: '/:rest(.*)*', component: { template: '<i />' } },
    ] });
    await router.push(path);
    const el = document.body.appendChild(document.createElement('div'));
    app = createApp({ template: '<RouterView />' });
    app.use(router).use(createI18n({ legacy: false, locale, messages: { en, ja } }));
    app.mount(el);
    return { el, router };
  }

  it('lists the topics, opens one and marks it in the contents', async () => {
    const { el, router } = await open('/en/developers/stage');
    await vi.waitFor(() => expect(el.querySelectorAll('.stage-card')).toHaveLength(index.topics.length));
    await router.push('/en/developers/stage/saves');
    await vi.waitFor(() => expect(el.querySelector('[id="sdk.save.get"]')).not.toBeNull());
    expect(el.querySelector('.toc a[href="#sdk.save.get"]')).not.toBeNull();
    expect(el.querySelector('.toc__source')!.getAttribute('href')).toBe('/en/developers/stage/saves.md');
    expect(document.title).toContain('Saves and cache');
  });

  it('links to other topics are page addresses, so a new tab shows the page and a click stays in it', async () => {
    const { el, router } = await open('/en/developers/stage/input');
    await vi.waitFor(() => expect(el.querySelector('.doc a')).not.toBeNull());
    const links = [...el.querySelectorAll<HTMLAnchorElement>('.doc a')];
    expect(links.filter(a => /\.md(#|$)/.test(a.getAttribute('href')!))).toEqual([]);
    const link = links.find(a => a.getAttribute('href') === '/en/developers/stage/messages#send')!;
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/en/developers/stage/messages#send'));
  });

  it('copies the code of the box whose button is pressed', async () => {
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { el } = await open('/en/developers/stage/saves');
    await vi.waitFor(() => expect(el.querySelectorAll('.stage-copy').length).toBeGreaterThan(3));
    const box = [...el.querySelectorAll('.stage-code')].find(b => b.textContent!.includes("sdk.cache.remove('names')"))!;
    box.querySelector<HTMLElement>('.stage-copy')!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^sdk\.cache\.remove\('names'\)\s*$/)));
    vi.unstubAllGlobals();
  });

  it('every search entry leads to an element of its page', () => {
    for (const topic of index.topics) {
      const source = sources[`../../docs/stage/en/${topic.id}.md`]!;
      const page = document.createElement('div');
      page.innerHTML = renderStageTopic(source).html;
      const ids = new Set([...page.querySelectorAll('[id]')].map(e => e.id));
      expect(stageEntries({ id: topic.id, title: topic.title.en, summary: '' } as never, source).map(e => e.id).filter(id => id && !ids.has(id)), topic.id).toEqual([]);
    }
  });

  it('choosing a topic while results are shown closes them; opening a result in a new tab does not', async () => {
    const { el, router } = await open('/en/developers/stage/saves');
    const box = el.querySelector<HTMLInputElement>('.stage-search input')!;
    const type = async () => { box.value = 'save.limits'; box.dispatchEvent(new Event('input')); await vi.waitFor(() => expect(el.querySelector('.stage-list .stage-card')).not.toBeNull()); };
    await type();
    const hit = el.querySelector<HTMLElement>('.stage-list .stage-card')!;
    hit.addEventListener('click', e => e.preventDefault());
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    await nextTick();
    expect(box.value).toBe('save.limits');
    await router.push('/en/developers/stage/messages');
    await vi.waitFor(() => expect(box.value).toBe(''));
  });

  it('clearing the search goes back to where the reader was', async () => {
    const { el } = await open('/en/developers/stage/saves');
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(3000);
    const box = el.querySelector<HTMLInputElement>('.stage-search input')!;
    const type = async (value: string) => { box.value = value; box.dispatchEvent(new Event('input')); await nextTick(); await nextTick(); };
    await type('save');
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    await type('');
    expect(scrollTo).toHaveBeenLastCalledWith(0, 3000);
    vi.restoreAllMocks();
  });

  it('searches every topic and returns to the page when a result is chosen', async () => {
    const { el, router } = await open('/en/developers/stage');
    const input = el.querySelector<HTMLInputElement>('[data-testid="stage-search"]')!;
    input.value = 'save.limits'; input.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(el.querySelector('.stage-card strong')?.textContent).toBe('sdk.save.limits'));
    (el.querySelector('.stage-card') as HTMLElement).click();
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/en/developers/stage/saves#sdk.save.limits'));
    await nextTick();
    expect(input.value).toBe('');
  });

  it('tells readers which languages exist when theirs is not one of them', async () => {
    const { el } = await open('/ja/developers/stage', 'ja');
    await vi.waitFor(() => expect(el.textContent).toContain(ja['developers.stage.languages']));
  });

  it('names in the first column of a table break only at their own joints', () => {
    const { html } = renderStageTopic('# T\n\n| Name | Meaning |\n|---|---|\n| `CONTEXT_UNAVAILABLE` | See `A_B`. |\n| `select.audience` | x |\n');
    expect(html).toContain('CONTEXT_<wbr>UNAVAILABLE</code>');
    expect(html).toContain('select.<wbr>audience</code>');
    expect(html).toContain('>A_B</code>');
    expect(html).toMatch(/id="CONTEXT_UNAVAILABLE"/);
  });
});
