import { Room as RealRoom } from "../src/room";
export { default } from "../src/dev";
/** 測試會把時鐘往前撥，但 ping 的時間由執行環境記、撥不動；連線靜默另外在真的執行環境裡量。 */
export class Room extends RealRoom { protected heardAt() { return Date.now(); } }
