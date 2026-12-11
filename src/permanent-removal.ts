import { DEFAULT_PROVIDER, type ProviderId } from './providers';
import { HttpError, type Env } from './types';
import { workPolicyGateway } from './work-policy';

export async function assertNotPermanentlyRemoved(db: D1Database, provider: ProviderId, source: string): Promise<void> {
  const blocked = await db.prepare(
    'SELECT removed FROM permanent_card_removals WHERE provider=? AND source_role_id=?',
  ).bind(provider, source).first<number>('removed');
  if (blocked) throw new HttpError(409, 'visibility_restricted');
}

export async function syncPermanentRemoval(env: Env, cardId: string) {
  const db = env.DB;
  const card = await db.prepare('SELECT provider, source_role_id FROM cards WHERE id=?').bind(cardId)
    .first<{provider: ProviderId; source_role_id: string}>();
  if (!card || card.provider !== DEFAULT_PROVIDER) throw new HttpError(404, 'card_not_found');
  const {provider, source_role_id: source} = card;
  const state = await workPolicyGateway.permanentRemoval(env, provider, source);
  if (!state) throw new HttpError(404, 'card_not_found');

  const now = Date.now();
  const identity = [provider, source, state.revision, Number(state.removed)];
  const current = `EXISTS (SELECT 1 FROM permanent_card_removals p
    WHERE p.provider=? AND p.source_role_id=? AND p.revision=? AND p.removed=?)`;
  const updateCard = db.prepare(`UPDATE cards SET public_blocked=CASE WHEN ?=1 THEN 1 ELSE
    COALESCE((SELECT m.public_blocked FROM moderation_state m
      WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id), 0) END
    WHERE provider=? AND source_role_id=? AND ${current}`).bind(Number(state.removed), provider, source, ...identity);

  const result = await db.batch([
    db.prepare(`INSERT INTO permanent_card_removals(provider,source_role_id,revision,removed,synced_at)
      VALUES(?,?,?,?,?) ON CONFLICT(provider,source_role_id) DO UPDATE SET
      revision=excluded.revision, removed=excluded.removed, synced_at=excluded.synced_at
      WHERE excluded.revision>permanent_card_removals.revision`).bind(...identity, now),
    db.prepare('UPDATE moderation_clock SET revision=revision+1 WHERE id=1 AND changes()>0'),
    updateCard,
    ...(state.removed ? [
      db.prepare(`DELETE FROM review_snapshots WHERE submission_id IN (
        SELECT id FROM review_submissions WHERE card_id=? AND status='pending'
      ) AND ${current}`).bind(cardId, ...identity),
      db.prepare(`UPDATE review_submissions SET status='superseded', claimed_by=NULL, claimed_at=NULL, decided_at=?
        WHERE card_id=? AND status='pending' AND ${current}`).bind(now, cardId, ...identity),
    ] : []),
  ]);
  if (!result[2].meta.changes) throw new HttpError(409, 'visibility_operation_conflict');
  return state;
}
