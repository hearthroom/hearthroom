/** 邀請頁的資料與進房（主站的房間入口）。面板與規則在 rooms.ts。 */
import { communityRequest } from "./community";
import type { RoomInvite, RoomInviteSource } from "./rooms";

/** 進房拿到的入場券只有半分鐘、只能用一次，遊玩頁會自己再要一張；這裡只先確定進得去。 */
export interface RoomPass { code: string; roleId: string; ticket: string; page: number; version: string; url: string }

export const enterRoom = (code: string, options: { spectator: boolean; resume?: number }, token: string) =>
  communityRequest<RoomPass>(`/rooms/${encodeURIComponent(code)}/enter`, token, "POST", options);

export function roomInviteSource(deps: { token(): Promise<string | null>; go(pass: RoomPass): Promise<unknown> }): RoomInviteSource {
  return {
    load: (code, token) => communityRequest<RoomInvite>(`/rooms/${encodeURIComponent(code)}/invite`, token),
    async enter(code, options) {
      const token = await deps.token();
      if (!token) throw new Error("session required");
      await deps.go(await enterRoom(code, options, token));
    },
  };
}
