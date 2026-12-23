/**
 * 遊玩頁替卡片開成人內容聲明窗：玩家按了卡片裡的開關、而那個作者 DLC 分級較高時用。
 * 聲明窗由 PlayPage 畫；一次只有一個，新的一次或離開頁面都當作前一次沒有確認。
 */
import { reactive } from "vue";

export const adultAsk = reactive({ open: false });
let answer: ((confirmed: boolean) => void) | null = null;

export function askAdult(): Promise<boolean> {
  settleAdultAsk(false);
  adultAsk.open = true;
  return new Promise((resolve) => { answer = resolve; });
}

export function settleAdultAsk(confirmed: boolean): void {
  adultAsk.open = false;
  answer?.(confirmed);
  answer = null;
}
