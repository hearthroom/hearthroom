import { isCardReportReason } from '../shared/card-reports';
import { cardAuthorMemberSql } from './members';
import { HttpError } from './types';

export async function removeCardCover(db: D1Database, input: {
  cardId: string; actorId: string; rating: string | null; status: string; portrait: string | null;
  operationId: string; body: Record<string, unknown>;
}) {
  const { cardId, actorId, rating, status, portrait, operationId, body } = input;
  const { version, reason, confirmed } = body;
  if (typeof version !== 'string' || !isCardReportReason(reason) || confirmed !== true) {
    throw new HttpError(400, 'invalid_arguments');
  }
  const note = reason === 'other' && typeof body.note === 'string' ? body.note.trim() : '';
  if (reason === 'other' && (!note || note.length > 2000)) throw new HttpError(400, 'moderation_reason_required');

  const after = JSON.stringify({ reason, note, version });
  const id = crypto.randomUUID();
  const now = Date.now();
  const author = cardAuthorMemberSql('c');
  const recorded = await db.batch<{ id: string; subject_kind: string; subject_id: string; action: string; after_json: string }>([
    db.prepare(`INSERT INTO audit_log(id,subject_kind,subject_id,actor_member_id,actor_kind,action,reason,after_json,operation_id,created_at)
      SELECT ?,'card',CAST(c.id AS TEXT),?,'human','remove_cover',?,?,?,?
      FROM cards c JOIN card_numbers n ON n.num=c.id
      WHERE c.id=? AND c.status IN ('approved','unlisted') AND c.status=? AND c.rating IS ? AND COALESCE(c.approved_version_id,c.reviewed_hash)=?
        AND c.background_url IS ? AND n.cover_removed_at IS NULL AND (NULLIF(c.background_url,'') IS NOT NULL OR n.cover_alternate_key IS NOT NULL)
        AND ${author}<>? AND EXISTS(SELECT 1 FROM members WHERE id=${author})
        AND EXISTS(SELECT 1 FROM reviewers WHERE member_id=? AND revoked_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM review_agents WHERE member_id=? AND revoked_at IS NULL)
      ON CONFLICT(actor_member_id,operation_id) DO NOTHING`)
      .bind(id,actorId,note || reason,after,operationId,now,cardId,status,rating,version,portrait,actorId,actorId,actorId),
    db.prepare(`INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id)
      SELECT a.id,c.provider,c.source_role_id,a.actor_member_id,a.action,a.reason,'published',a.after_json,a.created_at,a.operation_id
      FROM audit_log a CROSS JOIN cards c ON c.id=? WHERE a.id=?`).bind(cardId,id),
    db.prepare(`UPDATE card_numbers SET cover_removed_at=?,cover_last_removal_at=?,cover_removed_url=?,cover_author_sensitive=0,
      cover_review_sensitive=0,cover_review_url=NULL,cover_alternate_enabled=0,cover_alternate_key=NULL,cover_alternate_digest=NULL
      WHERE num=? AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)`).bind(now,now,portrait,cardId,id),
    // In-app moderation notice. Snapshot the localized names so the author can
    // still identify the work after unlisting or renaming it.
    db.prepare(`INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,extra,delivered,push_at)
      SELECT 'cover-removed:'||a.id,${author},'cover_removed','/cards/'||c.id||'/edit',a.created_at,
        json_object('names',json(c.names),'reason',?,'note',?),1,a.created_at
      FROM audit_log a CROSS JOIN cards c ON c.id=? WHERE a.id=?`).bind(reason,note,cardId,id),
    db.prepare('UPDATE moderation_clock SET revision=revision+1 WHERE id=1 AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)').bind(id),
    db.prepare('SELECT id,subject_kind,subject_id,action,after_json FROM audit_log WHERE actor_member_id=? AND operation_id=?')
      .bind(actorId,operationId),
  ]);
  const row = recorded[5].results[0];
  if (row?.subject_kind !== 'card' || row.subject_id !== cardId || row.action !== 'remove_cover' || row.after_json !== after) {
    throw new HttpError(409, 'cover_removal_conflict');
  }
  return { ok: true, replay: row.id !== id };
}
