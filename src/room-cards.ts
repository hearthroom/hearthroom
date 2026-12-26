/** 房間入口要的卡片資料，從版本快照（room-version.ts）接過來；也把「誰在這間房」接給快照的讀取。 */
import type { Context } from "hono";
import type { CardRow } from "./cards";
import { requireMember, type Member } from "./members";
import type { ProviderId } from "./providers";
import { openRoomAi } from "./room-ai-open";
import type { RoomCard, RoomCards, RoomNamespace } from "./room-entry";
import {
  captureRoomCardVersion, checkRoomJoinCardEligibility, readActiveRoomCardVersion, releaseRoomCardVersion, roomAccessModeOf, setRoomMembershipGateway, touchRoomCardVersion, type RoomCardAccessMode,
} from "./room-version";
import { HttpError, pickLocale, type Env } from "./types";

type Ctx = Context<{ Bindings: Env }>;
export const roomsOf = (env: Env) => (env.ROOMS as unknown as RoomNamespace | undefined) ?? null;

/** 房間的錯誤碼只有固定幾種；卡片這邊的原因放在 reason，頁面才說得出是哪一種。 */
function refusedCard(e: unknown): unknown {
  if (!(e instanceof HttpError) || e.message === "VERSION_MISMATCH") return e;
  return e.status >= 500 ? new HttpError(503, "NETWORK", undefined, { reason: e.message }) : new HttpError(403, "NOT_ALLOWED", undefined, { ...e.extra, reason: e.message });
}

export function roomCards(lang: (c: Ctx) => string): RoomCards {
  const shown = (c: Ctx, card: CardRow | null, id = 0): RoomCard => !card ? { id, name: "", coverUrl: null } : ({ id: Number(card.id), name: pickLocale(JSON.parse(card.names), lang(c)), coverUrl: card.background_url });
  const callerMember = async (c: Ctx): Promise<Member | null> => {
    if (!c.req?.header?.("Authorization")) return null;
    try { return await requireMember(c); } catch (err) {
      if (err instanceof HttpError && err.status === 401) return null;
      throw err;
    }
  };
  return {
    async capture(c, { roomId, card, viewer, page, keepDays }) {
      let which: { cardRef: string; provider?: ProviderId; previousAccessMode?: RoomCardAccessMode };
      if ("ref" in card) which = { cardRef: card.ref };
      else {
        const now = await readActiveRoomCardVersion(c.env.DB, card.sameAs);
        if (!now) throw new HttpError(404, "ROOM_UNAVAILABLE");
        which = { cardRef: now.source_role_id, provider: now.provider as ProviderId, previousAccessMode: roomAccessModeOf(now) };
      }
      const member = await callerMember(c);
      try {
        const made = await captureRoomCardVersion(c.env, {
          roomId, ...which, keepDays, viewerAllowAdult: viewer.allowAdult, viewerCountryRegion: viewer.countryRegion, hostAuthorization: viewer.authorization || undefined,
          viewerMemberId: member?.id, viewerExternalId: member?.externalId, viewerProvider: member?.provider,
          conversationId: page.conversationId,
          expectedVersion: page.version, expectedRoleId: page.roleId, expectedWorkshopHash: page.workshopHash, expectedAssetVersion: page.assetVersion,
        });
        return { version: made.versionToken, card: shown(c, made.card), hostPay: made.hostPay, roomSupported: made.roomSupported };
      } catch (e) {
        throw refusedCard(e);
      }
    },
    async check(c, roomId, viewer, joining) {
      const member = await callerMember(c);
      let found: Awaited<ReturnType<typeof checkRoomJoinCardEligibility>>;
      try {
        found = await checkRoomJoinCardEligibility(
          c.env,
          roomId,
          { ...viewer, memberId: member?.id, externalId: member?.externalId, provider: member?.provider },
          Date.now(),
          joining ? "join_new" : "member_read",
        );
      } catch (e) {
        throw refusedCard(e);
      }
      if (found.ok) return { ok: true, card: shown(c, found.card, found.room.card_id), sourceRoleId: found.room.source_role_id, version: found.room.version_token, extensions: found.extensions };
      // 擴充的分級跟卡片一樣對待：看不到的人連擴充的名字與房裡的人都看不到
      const kept = (reason: string) => found.error === "extension_unusable" && found.extensions?.some((x) => x.reason === reason);
      if (kept("region_unavailable")) return { ok: false, reason: "region" };
      if (kept("adult_content")) return { ok: false, reason: "adult" };
      if (found.error === "extension_unusable" && found.card) return { ok: false, reason: "extensions", card: shown(c, found.card), extensions: found.extensions ?? [] };
      if (found.error === "room_card_not_supported") return { ok: false, reason: "unsupported" };
      return { ok: false, reason: found.error === "adult_content" ? "adult" : found.error === "region_unavailable" ? "region" : found.error === "card_private_unavailable" ? "closed" : "gone" };
    },
    openAi: (c, roomId, room, declared) => openRoomAi(c.env, roomId, room, lang(c), declared),
    async touch(c, roomId, keepDays) { await touchRoomCardVersion(c.env, roomId, keepDays); },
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
