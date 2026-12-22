/**
 * 匯入暫停（2026-12-22，安心院裁定全部先關）：選檔、續傳、確認與重試都停用，已停住的不給「繼續重建」。
 * 正在整理的照常顯示進度，讀紀錄、刪除、取消照常。伺服器另有暫停開關，這裡只負責把話說清楚。
 * 新匯入方法上線時連同這個檔、importChat.closed.*、import-closed.test.ts 與 rebuild-progress.test.ts 的 vi.mock 一起刪掉。
 */
export const IMPORTS_CLOSED: boolean = true;
