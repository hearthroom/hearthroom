/**
 * 介紹頁封面牆的排法（ui.md v8 §4.3）。純函數，方便測。
 *
 * 桌機五欄、每欄六張；手機只顯示第 2、4 欄。名單照排名來（總榜與月榜交錯），
 * 所以前 12 張輪流放進第 2、4 欄，手機看到的就是最前面的 12 張；其餘依序放第 1、3、5 欄。
 * 不足 30 張時第 1、3、5 欄從頭重複補滿（規格允許 12–29 張時略有重複）。少於 12 張整面牆不畫。
 */
export const WALL_MIN = 12;
export const WALL_PER_COLUMN = 6;
/** 五欄的寬、漂移週期（秒，v9 放慢為 1.3 倍）、方向、起點延遲（秒）、視差係數 */
export const WALL_COLUMNS = [
  { width: 190, period: 109, up: true, delay: -14, parallax: -0.06 },
  { width: 230, period: 130, up: false, delay: -48, parallax: 0.05 },
  { width: 200, period: 120, up: true, delay: -75, parallax: -0.09 },
  { width: 230, period: 140, up: false, delay: -30, parallax: 0.07 },
  { width: 190, period: 99, up: true, delay: -58, parallax: -0.05 },
] as const;
/** 手機顯示的欄（0 起算） */
export const PHONE_COLUMNS = [1, 3] as const;

export function wallColumns<T>(items: readonly T[]): T[][] | null {
  if (items.length < WALL_MIN) return null;
  const columns: T[][] = WALL_COLUMNS.map(() => []);
  const phone = items.slice(0, WALL_MIN);
  phone.forEach((item, i) => columns[PHONE_COLUMNS[i % 2]].push(item));
  const rest = items.slice(WALL_MIN, WALL_MIN + WALL_PER_COLUMN * 3);
  const others = [0, 2, 4];
  for (let i = 0; i < WALL_PER_COLUMN * 3; i++) {
    const item = rest[i] ?? items[(i - rest.length) % items.length];
    columns[others[i % 3]].push(item);
  }
  return columns;
}

/** 封面的寬高比夾在 0.5–1.25；沒載入前用 3:4 */
export const tileRatio = (w?: number, h?: number) => (w && h ? Math.min(1.25, Math.max(0.5, w / h)) : 0.75);

/** 欄中心離視窗中心的距離 × 係數，夾在 ±70px */
export const columnShift = (centerOffset: number, coef: number) => Math.max(-70, Math.min(70, centerOffset * coef));
