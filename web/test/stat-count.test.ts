// 人氣類數字（熱度、聊過人數、收藏、主頁數據）的寫法，五語一律 K／M（owner 2026-11-30，任務 2026-11-30-heat-number-format）：
// 未滿 1 萬寫全數；1 萬起 K、100 萬起 M，最多一位小數、小數 0 不寫；截位不進位（顯示不能比實際多）。
// 卡片磚整數三位數起不帶小數。本人看自己的主頁 99,999 以內寫全數。
import { afterEach, expect, it } from 'vitest';
import { i18n } from '../src/lib/i18n';
import { compact, compactTile, statAbbreviated, statCount } from '../src/lib/format';

afterEach(() => { i18n.global.locale.value = 'zh-Hant'; });

const LOCALES = ['zh-Hant', 'zh-Hans', 'ja', 'ko', 'en'];

// [數值, compact／statCount, compactTile]
const table: [number, string, string][] = [
  [0, '0', '0'],
  [856, '856', '856'],
  [9_999, '9,999', '9,999'],
  [10_000, '10K', '10K'],
  [10_400, '10.4K', '10.4K'],
  [19_999, '19.9K', '19.9K'],
  [99_999, '99.9K', '99.9K'],
  [125_000, '125K', '125K'],
  [125_400, '125.4K', '125K'],
  [999_999, '999.9K', '999K'],
  [1_000_000, '1M', '1M'],
  [1_230_000, '1.2M', '1.2M'],
  [1_299_999, '1.2M', '1.2M'],
  [12_345_678, '12.3M', '12.3M'],
  [123_456_789, '123.4M', '123M'],
];

it.each(LOCALES)('%s：K／M，不用萬', (locale) => {
  i18n.global.locale.value = locale as never;
  for (const [n, full, tile] of table) {
    expect(compact(n), `${locale} compact ${n}`).toBe(full);
    expect(statCount(n), `${locale} statCount ${n}`).toBe(full);
    expect(compactTile(n), `${locale} compactTile ${n}`).toBe(tile);
  }
});

it('帶小數的值也截位：9,999.6 寫 9,999，不進位成 10,000', () => {
  expect(compact(9_999.6)).toBe('9,999');
});

it('縮寫才可點開看確切值：一萬起算', () => {
  expect(statAbbreviated(9_999)).toBe(false);
  expect(statAbbreviated(10_000)).toBe(true);
});

it('本人看自己：99,999 以內寫全數，之後同他人', () => {
  expect(statCount(12_345, { own: true })).toBe('12,345');
  expect(statCount(99_999, { own: true })).toBe('99,999');
  expect(statCount(100_000, { own: true })).toBe('100K');
  expect(statCount(123_456, { own: true })).toBe('123.4K');
  expect(statAbbreviated(99_999, { own: true })).toBe(false);
});
