/** 邀請頁的資料與進房（主站的房間入口）。面板與規則在 rooms.ts。 */
import { communityRequest } from "./community";
import type { RoomInvite, RoomInviteSource } from "./rooms";

/** 進房拿到的入場券只有半分鐘、只能用一次，遊玩頁會自己再要一張；這裡只先確定進得去。 */
export interface RoomPass { code: string; /** 遊玩頁網址上的那一個：卡號，還沒登記的草稿是角色編號。 */ card: number | string; ticket: string; page: number; version: string; url: string }

export const enterRoom = (code: string, options: { spectator: boolean; resume?: number }, token: string) =>
  communityRequest<RoomPass>(`/rooms/${encodeURIComponent(code)}/enter`, token, "POST", options);

/** 進房前的資料；已經在房裡的人也讀得到。 */
export const roomInvite = (code: string, token: string) => communityRequest<RoomInvite>(`/rooms/${encodeURIComponent(code)}/invite`, token);

export function roomInviteSource(deps: { token(): Promise<string | null>; go(pass: RoomPass): Promise<unknown> }): RoomInviteSource {
  return {
    load: roomInvite,
    async enter(code, options) {
      const token = await deps.token();
      if (!token) throw new Error("session required");
      await deps.go(await enterRoom(code, options, token));
    },
  };
}
