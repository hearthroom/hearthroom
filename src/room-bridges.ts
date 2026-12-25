/** 檢舉與封鎖要跟房間服務拿的東西。沒綁房間服務就回 null，由呼叫端說「暫時不能用」。 */
import { getCard, isAdult } from "./cards";
import type { RoomBlockSyncBridge } from "./member-blocks";
import { roomsOf } from "./room-cards";
import { DEFAULT_ROOM_RETENTION_MS, type RoomReportBridge } from "./room-reports";
import type { Env } from "./types";

const roomAt = (env: Env, code: string) => { const at = roomsOf(env)!; const id = at.idFromName(code); return { id: id.toString(), room: at.get(id) }; };

export const roomBlockBridge = (env: Env): RoomBlockSyncBridge | null => roomsOf(env) && {
  resolveMemberAccount: async (code, requester, memberId) => roomAt(env, code).room.accountOf(requester, memberId),
  setMutes: async (code, accountKey, mutes, revision) => roomAt(env, code).room.setMutes(accountKey, mutes, revision),
};

export const roomReportBridge = (env: Env): RoomReportBridge | null => roomsOf(env) && {
  async extractEvidence({ roomCode, reporterAccountKey, targetMemberId, anchorSeq }) {
    const { id, room } = roomAt(env, roomCode);
    const found = await room.evidence(reporterAccountKey, targetMemberId, anchorSeq ?? null);
    if (!found.ok) return found;
    const { target, version, endedAt, people, messages } = found.evidence;
    const played = await env.DB.prepare("SELECT card_id, card_name FROM member_recent_rooms WHERE member_id = ? AND room_code = ?")
      .bind(reporterAccountKey, roomCode).first<{ card_id: number | null; card_name: string }>();
    const [card, pinned] = await Promise.all([
      played?.card_id ? getCard(env.DB, String(played.card_id)) : null,
      env.DB.prepare("SELECT is_unlisted FROM room_card_versions WHERE room_id = ?").bind(id).first<{ is_unlisted: number }>(),
    ]);
    // 房內的成員代號不進證據：對方、自己，其他人照出現的順序編號
    const others: string[] = [];
    const roleOf = (from: string): "target" | "reporter" | `other_${number}` => {
      if (from === targetMemberId) return "target";
      if (from === found.evidence.reporter) return "reporter";
      if (!others.includes(from)) others.push(from);
      return `other_${others.indexOf(from) + 1}`;
    };
    return {
      ok: true,
      evidence: {
        roomCode, targetAccountKey: target, cardId: played?.card_id ?? null, cardName: played?.card_name, cardVersion: version,
        // 查不到卡片時當作限制級，只給能看的審核員；不公開（1）與作者測試房（2）一併受限
        restricted: !card || isAdult(card) || Boolean(pinned?.is_unlisted),
        roomEndedAt: endedAt, retentionMs: DEFAULT_ROOM_RETENTION_MS, participantAccountKeys: people,
        messages: messages.map(({ seq, at, from, lead, text }) => ({ seq, at, speakerRole: roleOf(from), asLead: lead, text })),
      },
    };
  },
};
