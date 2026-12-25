import { Room as RealRoom } from "../src/room";
export { default } from "../src/dev";

/** 測試的時鐘是停住的，鬧鐘卻照真的時間響。設到很久以後，就只有測試自己推進時間時才會響。 */
export const FAR = 1_000 * 86_400_000;
/** 測試送的記號：前面收到的都處理完才原樣送回，等到它回來，就代表之前送的、該收的都到了。 */
export const MARK = "mark:";

/** 對外只有計費伺服器；沒有假的就像連不上。 */
export const outside: { billing: ((url: string, init: RequestInit) => Promise<Response>) | null; /** 主站的開關；null 是沒有綁定。 */ gate: ((people: string[]) => Promise<unknown>) | null } = { billing: null, gate: null };

export class Room extends RealRoom {
  private handling = new Set<Promise<void>>();
  /** 測試會把時鐘往前撥，但 ping 的時間由執行環境記、撥不動；連線靜默另外在真的執行環境裡量。 */
  protected heardAt() { return Date.now(); }
  protected post(url: string, init: RequestInit) { return outside.billing ? outside.billing(url, init) : Promise.reject(new TypeError("no network")); }
  protected askGate(people: string[]) { return outside.gate ? outside.gate(people) : super.askGate(people); }
  /** 跟計費伺服器的往來也要等它做完。 */
  protected background(work: Promise<void>) { const done = work.catch(() => {}); this.handling.add(done); void done.finally(() => { this.handling.delete(done); }); super.background(work); }
  protected setAlarm(at: number) { return super.setAlarm(at + FAR); }
  protected async alarmTime() { const at = await super.alarmTime(); return at === null ? null : at - FAR; }
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string" && message.startsWith(MARK)) {
      const conn = (ws.deserializeAttachment() as { conn?: string } | null)?.conn ?? "";
      await Promise.allSettled([...this.handling]);
      try { ws.send(`${message}|${conn}`); } catch { /* 等的時候已經斷了 */ }
      return;
    }
    const work = super.webSocketMessage(ws, message);
    this.handling.add(work);
    try { await work; } finally { this.handling.delete(work); }
  }
}
