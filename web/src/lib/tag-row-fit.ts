/**
 * 卡片磚標籤列放得下幾顆（遊戲專區 ui.md §3「標籤列規則」與第七輪補充）。
 *
 * 以每顆的自然寬度（flex:none 時的寬）由後往前整顆砍，砍掉的併進「+N」；不用 scrollWidth——
 * 被 flex 壓窄的標籤 scrollWidth 等於它被壓後的寬，量不出截斷（UI/UX 原型第三輪把「Three.js」切成「Three.j」）。
 * 第一顆是「遊戲」標記時永遠留著（pinned）；只剩一顆普通標籤仍放不下，才讓它靠省略號縮（shrinkFirst）。
 *
 * widths：候選標籤的自然寬（已限制在磚上最多幾顆）；rest：候選以外本來就併進 +N 的數量；
 * plus(n)：「+n」那顆的寬。回傳顯示前幾顆、+N 的 N、第一顆要不要縮。
 */
export function fitTagRow(
  widths: readonly number[], available: number, gap: number, rest: number,
  plus: (hidden: number) => number, pinnedFirst = false,
): { shown: number; hidden: number; shrinkFirst: boolean } {
  const count = widths.length;
  const usedBy = (k: number) => {
    const hidden = count - k + rest;
    const tags = widths.slice(0, k).reduce((a, b) => a + b, 0) + gap * Math.max(0, k - 1);
    return tags + (hidden > 0 ? (k > 0 ? gap : 0) + plus(hidden) : 0);
  };
  const min = count === 0 ? 0 : 1;
  let k = count;
  while (k > min && usedBy(k) > available) k--;
  const hidden = count - k + rest;
  const shrinkFirst = k === 1 && !pinnedFirst && usedBy(1) > available;
  return { shown: k, hidden, shrinkFirst };
}
