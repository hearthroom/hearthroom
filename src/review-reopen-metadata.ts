import type { ResolvedFandom } from "./fandom";
import { HttpError, type Localized } from "./types";
import { buildSearchName, buildSearchText } from "./upstream";

type ReopenSubmission = {
  id: string;
  card_id: string;
  reopen_of: string | null;
  content_hash: string;
  reopen_metadata: string | null;
  claim_generation: string;
};

type Metadata = { tags?: string[]; fandom?: ResolvedFandom };
type ReviewCard = {
  approved_version_id: string | null;
  tags: string;
  fandom: string;
  fandom_qid: string | null;
  fandom_key: string;
  names: string;
  summaries: string;
  author_name: string;
  tags_override: string | null;
  fandom_override: string | null;
};

export const PUBLIC_REOPEN_SOURCE = "public-card";

// The same predicate is used for the read, save, and approval transaction.
export const currentReopenVersion = `
  c.id=s.card_id AND c.status='approved' AND (
    (s.reopen_of='${PUBLIC_REOPEN_SOURCE}' AND c.approved_version_id IS NULL AND c.reviewed_hash=s.content_hash)
    OR EXISTS (
      SELECT 1 FROM hosting_versions v JOIN review_submissions original ON original.id=v.submission_id
      WHERE v.version_id=c.approved_version_id AND original.id=s.reopen_of AND original.status='approved'
    )
  )`;

export const cardForReopen = (db: D1Database, submissionId: string) =>
  db.prepare(`SELECT c.approved_version_id,c.tags,c.fandom,c.fandom_key,c.fandom_qid,c.names,c.summaries,c.author_name,
    m.tags_override,m.fandom_override
    FROM review_submissions s JOIN cards c ON ${currentReopenVersion}
    LEFT JOIN moderation_state m ON m.provider=c.provider AND m.source_role_id=c.source_role_id
    WHERE s.id=?`).bind(submissionId).first<ReviewCard>();

function metadataView(card: ReviewCard, draft: Metadata) {
  const fandom = card.fandom_override === null ? draft.fandom : undefined;
  return {
    tags: (card.tags_override === null ? draft.tags : undefined) ?? JSON.parse(card.tags) as string[],
    fandom: fandom?.fandom ?? card.fandom,
    fandomId: (fandom ? fandom.qid : card.fandom_qid) ?? undefined,
    tagsLocked: card.tags_override !== null,
    fandomLocked: card.fandom_override !== null,
  };
}

export async function reopenMetadataView(db: D1Database, s: ReopenSubmission) {
  const card = await cardForReopen(db, s.id);
  return card ? {
    ...metadataView(card, JSON.parse(s.reopen_metadata ?? "{}") as Metadata),
    publicTags: JSON.parse(card.tags) as string[],
    publicFandom: card.fandom,
    publicFandomId: card.fandom_qid ?? undefined,
  } : {};
}

function metadataChanges(card: ReviewCard, draft: Metadata): Metadata {
  const tags = draft.tags && JSON.stringify(draft.tags) !== JSON.stringify(JSON.parse(card.tags)) ? draft.tags : undefined;
  const fandom = draft.fandom && (draft.fandom.key !== card.fandom_key || draft.fandom.fandom !== card.fandom ||
    draft.fandom.qid !== card.fandom_qid) ? draft.fandom : undefined;
  if ((tags && card.tags_override !== null) || (fandom && card.fandom_override !== null)) {
    throw new HttpError(409, "review_reopen_metadata_locked");
  }
  return { tags, fandom };
}

export async function stageReopenMetadata(db: D1Database, s: ReopenSubmission, input: {
  memberId: string;
  now: number;
  claimTtl: number;
  tags?: string[];
  fandom?: ResolvedFandom;
}) {
  const card = await cardForReopen(db, s.id);
  if (!card) throw new HttpError(409, "review_reopen_stale");
  const existing = JSON.parse(s.reopen_metadata ?? "{}") as Metadata;
  const draft = metadataChanges(card, {
    tags: input.tags ?? (card.tags_override === null ? existing.tags : undefined),
    fandom: input.fandom ?? (card.fandom_override === null ? existing.fandom : undefined),
  });
  const result = await db.prepare(`UPDATE review_submissions AS s SET reopen_metadata=?
    WHERE s.id=? AND s.status='pending' AND s.claimed_by=? AND s.claim_generation=? AND s.claimed_at>?
    AND s.reopen_metadata IS ? AND EXISTS (
      SELECT 1 FROM cards c WHERE ${currentReopenVersion}
      AND c.tags=? AND c.fandom=? AND c.fandom_key=? AND c.fandom_qid IS ?
      AND NOT EXISTS (SELECT 1 FROM moderation_state m WHERE m.provider=c.provider AND m.source_role_id=c.source_role_id
        AND (m.tags_override IS NOT ? OR m.fandom_override IS NOT ?))
      AND (c.rating IS NOT 'R' OR EXISTS (SELECT 1 FROM members WHERE id=? AND age_verified_at IS NOT NULL))
    )`).bind(draft.tags || draft.fandom ? JSON.stringify(draft) : null, s.id, input.memberId, s.claim_generation,
      input.now - input.claimTtl, s.reopen_metadata, card.tags, card.fandom, card.fandom_key, card.fandom_qid,
      card.tags_override, card.fandom_override, input.memberId).run();
  if (!result.meta.changes) {
    if (!await cardForReopen(db, s.id)) throw new HttpError(409, "review_reopen_stale");
    throw new HttpError(409, "review_reopen_metadata_changed");
  }
  return metadataView(card, draft);
}

/** Build the public projection and audit for the same D1 batch as the approval stamp. */
export async function reopenApprovalMetadata(db: D1Database, s: ReopenSubmission, input: { memberId: string; now: number }) {
  const card = await cardForReopen(db, s.id);
  if (!card) throw new HttpError(409, "review_reopen_stale");
  const draft = JSON.parse(s.reopen_metadata ?? "{}") as Metadata;
  const { tags, fandom } = metadataChanges(card, {
    tags: card.tags_override === null ? draft.tags : undefined,
    fandom: card.fandom_override === null ? draft.fandom : undefined,
  });
  // Guard the values used to compute search terms and audits against other writers.
  const check = `
    AND c.tags=? AND c.fandom=? AND c.fandom_key=? AND c.fandom_qid IS ?
    AND c.names=? AND c.summaries=? AND c.author_name=?
    AND NOT EXISTS (SELECT 1 FROM moderation_state m WHERE m.provider=c.provider AND m.source_role_id=c.source_role_id
      AND (m.tags_override IS NOT ? OR m.fandom_override IS NOT ?))`;
  const values = [card.tags, card.fandom, card.fandom_key, card.fandom_qid, card.names, card.summaries,
    card.author_name, card.tags_override, card.fandom_override];

  const writes: D1PreparedStatement[] = [];
  const guard = `EXISTS (
    SELECT 1 FROM review_stamps st JOIN review_submissions s ON s.id=st.submission_id
    WHERE s.id=? AND s.status='pending' AND st.member_id=? AND st.created_at=? AND st.claim_generation=?
  )`;
  const receipt = [s.id, input.memberId, input.now, s.claim_generation];
  const set: string[] = [];
  const versionSet: string[] = [];
  const cardValues: Array<string | null> = [];
  const versionValues: Array<string | null> = [];
  const audit = (action: "tags" | "fandom", before: string, after: string) => db.prepare(`
    INSERT INTO moderation_events(id,provider,source_role_id,actor,action,reason,before_value,after_value,created_at,operation_id,review_notice_id)
    SELECT ?,provider,source_role_id,?,?,'review',?,?,?,?,? FROM cards WHERE id=? AND ${guard}
  `).bind(crypto.randomUUID(), input.memberId, action, before, after, input.now, crypto.randomUUID(), s.id, s.card_id, ...receipt);

  if (tags) {
    const raw = JSON.stringify(tags);
    const search = buildSearchText({ summaries: JSON.parse(card.summaries) as Localized, tags, authorName: card.author_name });
    set.push("tags=?", "search_text=?");
    cardValues.push(raw, search);
    versionSet.push("'$.tags',json(?)", "'$.searchText',?", "'$.reopenTagsEdited',json('true')");
    versionValues.push(raw, search);
    writes.push(audit("tags", card.tags, raw));
  }
  if (fandom) {
    const search = buildSearchName({ names: JSON.parse(card.names) as Localized, fandom: fandom.fandom, fandomSearch: fandom.search });
    set.push("fandom=?", "fandom_key=?", "fandom_qid=?", "search_name=?");
    cardValues.push(fandom.fandom, fandom.key, fandom.qid, search);
    versionSet.push("'$.fandom',?", "'$.fandomKey',?", "'$.fandomQid',?", "'$.fandomSearch',?", "'$.searchName',?");
    versionValues.push(fandom.fandom, fandom.key, fandom.qid, fandom.search, search);
    writes.push(audit("fandom", card.fandom, fandom.fandom));
  }
  if (!set.length) return null;
  if (card.approved_version_id) writes.push(db.prepare(`
    UPDATE hosting_versions SET public_role=json_set(public_role,${versionSet.join(",")})
    WHERE version_id=? AND ${guard}
  `).bind(...versionValues, card.approved_version_id, ...receipt));
  writes.push(db.prepare(`UPDATE cards SET ${set.join(",")} WHERE id=? AND ${guard}`).bind(...cardValues, s.card_id, ...receipt));
  writes.push(db.prepare(`UPDATE moderation_clock SET revision=revision+1 WHERE id=1 AND ${guard}`).bind(...receipt));
  return { check, values, writes };
}
