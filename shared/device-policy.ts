/**
 * 會用到裝置權限的卡在 device.<站台> 玩。那個網域只執行平台自己的檔案，規則只有這一份：
 * Worker 送出的頁面（src/device-host.ts）與靜態檔標頭（web/build/llms-docs.ts 寫進 _headers）都用它。
 */

/** web/index.html 那段首繪前腳本的雜湊。改了那段就要更新；對不上時建置會停下來（web/build/llms-docs.ts）。 */
export const DEVICE_INLINE_SCRIPT = "sha256-CtdF+zq3mE3+TmohWDAcISU4urmEoR2sdMOl4nw+03Y=";

/** 主站的一個小頁面，只用來搬沒送出的草稿與顯示偏好。用沒有副檔名的寫法：資源層會把 .html 轉走。 */
export const DEVICE_BRIDGE_PATH = "/device-bridge";

/** 那個小頁面只跑平台自己的檔案、不連任何地方，也只有同一個站台的 device. 放得進框架。 */
export const bridgePolicy = (root: string): string =>
  `default-src 'none'; script-src https://${root}/assets/; base-uri 'none'; form-action 'none'; frame-ancestors https://device.${root}`;

export const DEVICE_PERMISSIONS = "microphone=(self)";

export const devicePolicy = (root: string): string => [
  `script-src https://device.${root}/assets/ '${DEVICE_INLINE_SCRIPT}'`,
  "worker-src blob:",
  // 卡片的框架各自一個子網域；主站本身不在萬用寫法裡，所以小頁面要單獨列。
  `frame-src https://*.${root} https://${root}${DEVICE_BRIDGE_PATH}`,
  "form-action 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");
