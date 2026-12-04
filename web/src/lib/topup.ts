export const CONSOLE_ORIGIN = "https://console.arkolink.com";
export const PAY_PAGE = CONSOLE_ORIGIN + "/pay/hearthroom";

/** 兌換碼與收支明細使用同一個錢包入口。 */
export const WALLET_PAGE = CONSOLE_ORIGIN + "/me/wallet";

export function topUpUrl(back: string = location.href): string {
  const url = new URL(PAY_PAGE);
  url.searchParams.set("back", back);
  url.hash = "top-up";
  return url.href;
}

/** 綺夢社付款頁以 plan 開啟月卡分頁。 */
export function planUrl(plan: string, back: string = location.href): string {
  const url = new URL(PAY_PAGE);
  url.searchParams.set("plan", plan);
  url.searchParams.set("back", back);
  return url.href;
}
