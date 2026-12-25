/** stage 的 card-context.ts 會帶到一個瀏覽器用的型別檔；只有型別檢查會讀到，不會包進房間服務。 */
declare const document: { hidden: boolean; visibilityState: string; addEventListener(type: string, fn: () => void): void; removeEventListener(type: string, fn: () => void): void };
