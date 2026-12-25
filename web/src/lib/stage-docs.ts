/**
 * 舞台 API 文件（/developers/stage）：內容是 docs/stage/<語言>/<主題>.md，由 scripts/public-sandbox-contract.mjs
 * 從舞台產生，不在這裡手改。日文與韓文還沒有譯文，先讀英文，頁面上會說明。
 */
import index from '../../../docs/stage/index.json';
import { developerLocale, type DeveloperLocale } from './developer-docs';
import { renderDoc, type TocItem } from './markdown-toc';

export type StageDocLocale = 'en' | 'zh-Hant' | 'zh-Hans';
export interface StageTopic { id: string; title: string; summary: string }
export interface StageHit { topic: string; topicTitle: string; id: string; title: string; text: string; code: string }

const FALLBACK: Record<DeveloperLocale, StageDocLocale> = { 'zh-Hant': 'zh-Hant', 'zh-Hans': 'zh-Hans', en: 'en', ja: 'en', ko: 'en' };
export const stageDocLocale = (code: string): StageDocLocale => FALLBACK[developerLocale(code)];
export const STAGE_TOPIC_IDS: readonly string[] = index.topics.map(t => t.id);
export const stageTopics = (locale: StageDocLocale): StageTopic[] =>
  index.topics.map(({ id, title, summary }) => ({ id, title: title[locale], summary: summary[locale] }));

const files = import.meta.glob('../../../docs/stage/*/*.md', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;
const loaded = new Map<string, Promise<string>>();
export function loadStageTopic(locale: StageDocLocale, id: string): Promise<string> {
  const path = `../../../docs/stage/${locale}/${id}.md`;
  const load = files[path];
  if (!load) return Promise.reject(new Error(`unknown stage topic ${id}`));
  let hit = loaded.get(path);
  if (!hit) {
    hit = load();
    hit.catch(() => loaded.delete(path));
    loaded.set(path, hit);
  }
  return hit;
}

/**
 * 可以直接貼進卡片的程式碼才有複製鍵；型別（ts）只是給人看的。
 * 正文裡的主題連結寫成 saves.md#sdk.save.get，給 AI 的 Markdown 也讀得通；給了 pathOf 就換成網頁的網址。
 */
export function renderStageTopic(source: string, copyLabel = '', pathOf?: (topic: string) => string): { html: string; toc: TocItem[] } {
  const doc = renderDoc(source, { anchoredRows: true }), { toc } = doc;
  // 表格第一欄的長名稱（CONTEXT_UNAVAILABLE、select.audience）在窄螢幕只從底線或點後面換行，不從字中間斷
  let html = doc.html.replace(/(<tr[^>]*>\s*<td[^>]*>)([\s\S]*?)(<\/td>)/g, (_, open, cell, close) => open + cell.replace(/<code>[^<]*<\/code>/g, (code: string) => code.replace(/([_.])(?=\w)/g, '$1<wbr>')) + close);
  if (pathOf) html = html.replace(/(<a [^>]*?href=")([a-z0-9-]+)\.md(?=[#"])/g, (_, open, topic) => open + pathOf(topic));
  if (!copyLabel) return { html, toc };
  const label = copyLabel.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  return { toc, html: html.replace(/<pre><code class="[^"]*language-(?!ts\b)[a-z]+[^"]*">[\s\S]*?<\/pre>/g, pre => `<div class="stage-code">${pre}<button type="button" class="btn btn--sm stage-copy">${label}</button></div>`) };
}

/** 搜尋的單位：每個標題底下的一段，和表格裡有固定連結的每一列。 */
export function stageEntries(topic: StageTopic, source: string): StageHit[] {
  const out: StageHit[] = [];
  const base = { topic: topic.id, topicTitle: topic.title };
  let current: StageHit = { ...base, id: '', title: topic.title, text: '', code: '' };
  out.push(current);
  let fence = false;
  const lines = source.split('\n').slice(1);
  for (const [i, line] of lines.entries()) {
    if (line.startsWith('```')) { fence = !fence; continue; }
    // 程式碼搜得到，但不放進摘要
    if (fence) { current.code += ` ${line}`; continue; }
    // 條目裡的「參數」「錯誤」這些小節名每條都有，不拿來搜尋
    if (line.startsWith('#### ')) continue;
    const heading = /^#{2,3} (.+?) \{#(\S+)\}$/.exec(line);
    if (heading) out.push(current = { ...base, id: heading[2]!, title: heading[1]!.replace(/`/g, ''), text: '', code: '' });
    else {
      // 表頭沒有固定連結
      if (/^\|[-:| ]+\|$/.test(line) || /^\|[-:| ]+\|$/.test(lines[i + 1] ?? '')) continue;
      const row = /^\| `([^`]+)` \| (.+) \|$/.exec(line), name = row?.[1]!.replace(/\\\|/g, '|');
      if (row) out.push({ ...base, id: name!, title: name!, text: plain(row[2]!), code: '' });
      else if (line.trim()) current.text += ` ${plain(line)}`;
    }
  }
  // 「名稱」那一行重複了標題，摘要從說明開始
  return out.map(e => ({ ...e, text: e.text.trim().replace(`${e.title} — `, '').replace(`${e.title} - `, '') }));
}
const plain = (text: string) => text.replace(/[`*|]/g, '').replace(/^- /, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

/** 每個詞都要出現；名稱相符的在前，再來是標題，最後才是內文。 */
export function searchStage(entries: StageHit[], query: string, limit = 12): StageHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored = entries.flatMap((entry, order) => {
    const title = entry.title.toLowerCase(), all = `${title} ${entry.text.toLowerCase()} ${entry.code.toLowerCase()}`;
    if (!words.every(w => all.includes(w))) return [];
    const inTitle = words.filter(w => title.includes(w)).length;
    const exact = title === words.join(' ') || title.endsWith(`.${words.join(' ')}`);
    return [{ entry, order, score: (exact ? 100 : 0) + inTitle * 10 }];
  });
  return scored.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, limit).map(s => s.entry);
}

/** 搜尋結果底下那一行：從相符的地方開始的一小段。 */
export function excerpt(text: string, query: string, length = 90): string {
  const at = Math.max(0, ...query.toLowerCase().split(/\s+/).filter(Boolean).map(w => text.toLowerCase().indexOf(w)));
  const from = at > 30 ? at - 20 : 0;
  return (from ? '…' : '') + text.slice(from, from + length) + (text.length > from + length ? '…' : '');
}
