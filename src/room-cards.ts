/** 房間入口要的卡片資料，從版本快照（room-version.ts）接過來；也把「誰在這間房」接給快照的讀取。 */
import type { Context } from "hono";
import type { CardRow } from "./cards";
import type { ProviderId } from "./providers";
import type { RoomCard, RoomCards, RoomNamespace } from "./room-entry";
import {
  captureRoomCardVersion, checkRoomJoinCardEligibility, readActiveRoomCardVersion, releaseRoomCardVersion, setRoomMembershipGateway,
} from "./room-version";
import { HttpError, pickLocale, type Env } from "./types";

type Ctx = Context<{ Bindings: Env }>;
export const roomsOf = (env: Env) => (env.ROOMS as unknown as RoomNamespace | undefined) ?? null;

export function roomCards(lang: (c: Ctx) => string): RoomCards {
  const shown = (c: Ctx, card: CardRow | null, id = 0): RoomCard => !card ? { id, name: "", coverUrl: null } : ({ id: Number(card.id), name: pickLocale(JSON.parse(card.names), lang(c)), coverUrl: card.background_url });
  return {
    async capture(c, { roomId, card, viewer, page }) {
      let which: { cardRef: string; provider?: ProviderId };
      if ("ref" in card) which = { cardRef: card.ref };
      else {
        const now = await readActiveRoomCardVersion(c.env.DB, card.sameAs);
        if (!now) throw new HttpError(404, "ROOM_UNAVAILABLE");
        which = { cardRef: now.source_role_id, provider: now.provider as ProviderId };
      }
      try {
        const made = await captureRoomCardVersion(c.env, {
          roomId, ...which, viewerAllowAdult: viewer.allowAdult, viewerCountryRegion: viewer.countryRegion, hostAuthorization: viewer.authorization || undefined,
          expectedVersion: page.version, expectedRoleId: page.roleId, expectedWorkshopHash: page.workshopHash, expectedAssetVersion: page.assetVersion,
        });
        return { version: made.versionToken, card: shown(c, made.card) };
      } catch (e) {
        // 房間的錯誤碼只有固定幾種；卡片這邊的原因放在 reason，頁面才說得出是哪一種
        if (!(e instanceof HttpError) || e.message === "VERSION_MISMATCH") throw e;
        if (e.status >= 500) throw new HttpError(503, "NETWORK", undefined, { reason: e.message });
        throw new HttpError(403, "NOT_ALLOWED", undefined, { ...e.extra, reason: e.message });
      }
    },
    async check(c, roomId, viewer, joining) {
      const found = await checkRoomJoinCardEligibility(c.env, roomId, viewer, Date.now(), joining ? "join_new" : "member_read");
      if (found.ok) return { ok: true, card: shown(c, found.card, found.room.card_id), version: found.room.version_token, extensions: found.extensions };
      if (found.error === "extension_unusable" && found.card) return { ok: false, reason: "extensions", card: shown(c, found.card), extensions: found.extensions ?? [] };
      return { ok: false, reason: found.error === "adult_content" ? "adult" : found.error === "region_unavailable" ? "region" : found.error === "card_private_unavailable" ? "closed" : "gone" };
    },
    async release(c, roomId) { await releaseRoomCardVersion(c.env, roomId); },
  };
}

/** 只有房裡的人讀得到這間鎖住的卡片；問不到房間服務就當作不在。 */
export const bindRoomMembership = () => setRoomMembershipGateway({
  async membership(env, code, accountKey) {
    const at = roomsOf(env);
    return at ? await at.get(at.idFromName(code.toUpperCase())).membership(accountKey) : null;
  },
  async withdraw(env, roomId) {
    const at = roomsOf(env);
    return at ? await at.get(at.idFromString(roomId)).withdraw() : false;
  },
});
