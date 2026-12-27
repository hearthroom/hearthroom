import { Hono, type Context } from "hono";
import { evaluateRating, isRating } from "../shared/content-rating";
import { moderationSettings } from "../shared/moderation-settings";
import { reportedVersionSql, matchesEdition } from "./card-reports";
import { CARD_NUMBER } from "./cards";
import { cardAuthorMemberSql, requireReviewer } from "./members";
import { moderationV2Enabled } from "./moderation-v2";
import { recordOpsMetric } from "./metrics-buffer";
import { DEFAULT_PROVIDER } from "./providers";
import { reviewLength } from "./review-length";
import type { ReviewSettings } from "./review-snapshot";
import { IMAGE_HOSTS } from "./shortcut";
import { HttpError, type Env } from "./types";
import { upstream } from "./upstream";

type Target =
  { kind: "card"; id: string } | { kind: "report"; id: string; group: string } | { kind: "proposal"; id: string };
type Evidence = {
  card: number;
  source: string;
  work: string;
  author: string;
  authorName: string;
  authorNumber: number;
  version: string | null;
  revision: string | null;
  rating: string | null;
  answers: string | null;
  submittedAt: number;
  tags: string | null;
  fandom: string | null;
  epoch: number | null;
  access: string | null;
  current: number;
  restricted: number;
  verified: number;
  region: string | null;
  eligible: number;
  reviewerSince: number;
  claimRevision: number | null;
  handler: string | null;
  closed: number | null;
};

// Always start a new primary session. A bookmark or the session that authorized
// the first read cannot establish that rights still hold after the issuer call.
async function evidence(env: Env, target: Target, actor: string) {
  const db = (env.proofShadowDb ?? env.DB).withSession("first-primary");
  const report = target.kind === "report";
  const proposal = target.kind === "proposal";
  const source = report
    ? `card_reports r JOIN card_report_groups g ON g.id=r.group_id AND g.id=?4
      AND r.card_id=g.card_id AND r.closed_at IS g.closed_at
    JOIN cards c ON c.id=g.card_id AND c.provider=g.provider AND c.source_role_id=g.source_role_id
      AND c.author_num_id=g.author_num_id`
    : proposal
      ? `moderation_proposals p JOIN cards c ON c.id=p.card_id AND c.provider=p.provider
      AND c.source_role_id=p.source_role_id`
      : "cards c";
  const version = report
    ? reportedVersionSql("r", "v")
    : proposal
      ? "v.version_id=p.version_id AND v.hosted_revision_id=p.hosted_revision_id"
      : matchesEdition("c", "v");
  const match = report
    ? "r.id=?1"
    : proposal
      ? `p.id=?1 AND p.status='pending' AND p.decided_by IS NULL AND p.decided_at IS NULL
      AND p.author_member_id=w.member_id AND p.created_by<>?2`
      : "c.id=?1";
  const row = await db
    .prepare(
      `SELECT c.id AS card,c.source_role_id AS source,w.id AS work,w.member_id AS author,
      c.author_name AS authorName,c.author_num_id AS authorNumber,v.version_id AS version,v.hosted_revision_id AS revision,
      v.rating,v.rating_answers AS answers,v.created_at AS submittedAt,
      json_extract(v.public_role,'$.tags') AS tags,json_extract(v.public_role,'$.fandom') AS fandom,
      a.epoch,a.access,(${matchesEdition("c", "v")}) AS current,
      (c.rating IS 'R' OR v.rating IS 'R' OR ${report ? "g.restricted=1" : proposal ? "p.rating IS 'R'" : "0"}
        OR a.access IS 'unlisted' OR EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=c.id AND s.status='pending' AND s.rating='R')) AS restricted,
      m.age_verified_at IS NOT NULL AS verified,m.country_region AS region,h.granted_at AS reviewerSince,
      (a.sync_state='complete' AND a.restriction='none' AND a.confirmed_moderation_revision=a.moderation_revision
        AND c.public_blocked=0 ${proposal ? "AND p.expected_epoch=a.epoch" : ""}) AS eligible,
      ${
        report
          ? "g.revision AS claimRevision,CASE WHEN g.claimed_at IS NOT NULL THEN g.assigned_to END AS handler,g.closed_at AS closed"
          : "NULL AS claimRevision,NULL AS handler,NULL AS closed"
      }
    FROM ${source}
    ${report ? "LEFT JOIN" : "JOIN"} works w ON w.source_provider=c.provider AND w.source_role_id=c.source_role_id
    JOIN members m ON m.id=?2
    JOIN reviewers h ON h.member_id=m.id AND h.revoked_at IS NULL
    LEFT JOIN managed_work_access a ON a.work_id=w.id AND a.provider=c.provider AND a.source_role_id=c.source_role_id
    LEFT JOIN hosting_versions v ON ${version} AND v.card_id=c.id AND v.work_id=w.id AND v.member_id=w.member_id
      AND v.source_role_id=c.source_role_id AND v.provider=c.provider AND v.state='approved'
      AND v.hosted_revision_id<>c.source_role_id AND v.hosted_revision_id<>''
    WHERE ${match} AND c.provider=?3 AND c.provider_public_blocked=0 AND ${cardAuthorMemberSql("c")}<>?2
      AND NOT EXISTS(SELECT 1 FROM member_connections mc WHERE mc.provider=c.provider AND mc.external_id=CAST(c.author_num_id AS TEXT)
        AND (mc.owner_member_id=?2 OR mc.owner_member_id<>w.member_id))
      AND NOT EXISTS(SELECT 1 FROM member_identities mi WHERE mi.provider=c.provider AND mi.external_id=CAST(c.author_num_id AS TEXT) AND mi.member_id=?2)
      AND NOT EXISTS(SELECT 1 FROM review_agents ai WHERE ai.member_id=?2 AND ai.revoked_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM reviewer_card_deletions d WHERE d.card_id=c.id AND d.state<>'restored')
      AND NOT EXISTS(SELECT 1 FROM permanent_card_removals x WHERE x.provider=c.provider AND x.source_role_id=c.source_role_id AND x.removed=1)`,
    )
    .bind(target.id, actor, DEFAULT_PROVIDER, ...(report ? [target.group] : []))
    .first<Evidence>();
  if (!row) throw new HttpError(404, "not_found");
  if (row.restricted && !row.verified) throw new HttpError(403, "age_verification_required");
  if (row.restricted && row.region === "CN") throw new HttpError(403, "region_unavailable");
  return row;
}

function image(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return "";
  const url = new URL(value);
  return url.protocol === "https:" && IMAGE_HOSTS.has(url.host) && !url.username && !url.password && !url.search
    ? url.href
    : "";
}

function ratingAnswers(value: string | null) {
  if (value)
    try {
      return evaluateRating(JSON.parse(value));
    } catch {
      /* unsupported questionnaire */
    }
  return null;
}

// Keep display text separate from the snapshot fingerprint, workflow controls,
// raw resource IDs, issuer metadata and executable card components.
function display(settings: ReviewSettings, row: Evidence) {
  const doc = settings.document as Record<string, unknown>;
  const fields = moderationSettings(settings);
  const rating = ratingAnswers(row.answers);
  const cost = settings.costProfile as Record<string, unknown> | undefined;
  const count = (key: string) => (typeof cost?.[key] === "number" ? cost[key] : 0);
  let tags: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.tags || (typeof doc.roleTag === "string" ? doc.roleTag : "[]"));
    if (Array.isArray(parsed)) tags = parsed.filter((tag): tag is string => typeof tag === "string");
  } catch {
    /* Some older editions have plain-text tags. */
  }
  const worldbooks = fields.worldbooks.map((book, i) => ({
    ...book,
    worldbookId: String(i),
    entries: book.entries.map((entry, j) => ({ ...entry, entryId: String(j) })),
  }));
  return {
    authorName: row.authorName,
    submittedAt: row.submittedAt,
    fandom: row.fandom ?? "",
    tags,
    rating: isRating(row.rating) ? row.rating : null,
    ratingDescriptors: rating?.descriptors ?? [],
    ratingAnswers: rating?.answers ?? null,
    document: {
      ...fields.document,
      roleAvatar: image(doc.roleAvatar),
      roleBackground: image(doc.roleBackground),
      roleShareImage: image(doc.roleShareImage),
      roleTag: JSON.stringify(tags),
    },
    greetings: fields.greetings,
    world: fields.world,
    worldbooks,
    worldbook: worldbooks[0] ?? null,
    worldbookAvailable: settings.worldbookAvailable !== false,
    authorAsset: {
      rules: fields.rules.map((rule, i) => ({ ...rule, id: String(i) })),
      openingPage: fields.openingPage,
      openingPageTruncated: fields.openingPageTruncated,
      cardCss: fields.cardCss,
      mountLayer: fields.mountLayer,
      mountTrigger: fields.mountTrigger,
      pageMode: fields.pageMode,
      cardFormat: fields.cardFormat,
      openingMode: fields.openingMode,
      permissions: fields.permissions,
    },
    reviewLength: reviewLength(settings),
    costProfile: {
      personaChars: count("personaChars"),
      worldbookEntryCount: count("worldbookEntryCount"),
      worldbookEnabledCount: count("worldbookEnabledCount"),
      worldbookConstantCount: count("worldbookConstantCount"),
      estimatedConstantTokens: count("estimatedConstantTokens"),
      estimatedMaxTokens: count("estimatedMaxTokens"),
    },
  };
}

// Use the proposal service's authorized presentation, without coupling either
// route module to the other's initialization order.
type Proposal = {
  id: string;
  status: string;
  createdByMe: boolean;
  version: string;
  expectedEpoch: number;
  canApprove: boolean;
};
interface Proposals {
  proposalById(db: D1Database, id: string, actor: string): Promise<Proposal>;
  proposalForCard(db: D1Database, id: number, actor: string): Promise<Proposal | null>;
}
async function readCase(env: Env, target: Target, actor: string, { proposalById, proposalForCard }: Proposals) {
  const before = await evidence(env, target, actor);
  const db = env.proofShadowDb ?? env.DB;
  const proposal =
    target.kind === "proposal"
      ? await proposalById(db, target.id, actor)
      : await proposalForCard(db, before.card, actor);
  if (
    target.kind === "proposal" &&
    (!proposal || proposal.id !== target.id || proposal.status !== "pending" || proposal.createdByMe)
  ) {
    throw new HttpError(404, "not_found");
  }
  let detail = null;
  if (before.revision && before.version && (target.kind !== "card" || before.eligible)) {
    try {
      const settings = await upstream.readSealedForReview(env, before.revision, DEFAULT_PROVIDER, "moderation");
      detail = display(settings, before);
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 404)) throw new HttpError(503, "visibility_sync_pending");
    }
  }
  const after = await evidence(env, target, actor);
  if (Object.keys(before).some((key) => before[key as keyof Evidence] !== after[key as keyof Evidence]))
    throw new HttpError(409, "moderation_conflict");
  const actions: ("make_private" | "delete")[] = [];
  if (
    detail &&
    !proposal &&
    before.current &&
    before.eligible &&
    target.kind !== "proposal" &&
    (target.kind === "card" || (before.handler === actor && before.closed === null))
  ) {
    if (before.access === "public" || before.access === "unlisted") actions.push("make_private");
    actions.push("delete");
  }
  return {
    cardId: before.card,
    version: before.version ?? "",
    expectedEpoch: before.epoch ?? 0,
    availability: detail ? ("available" as const) : ("unavailable" as const),
    detail,
    actions,
    ...(proposal
      ? {
          proposal: {
            ...proposal,
            ...(target.kind === "report" ? { canReject: false, canWithdraw: false } : {}),
            canApprove:
              target.kind !== "report" &&
              !!detail &&
              !!before.current &&
              !!before.eligible &&
              proposal.version === before.version &&
              proposal.expectedEpoch === before.epoch &&
              proposal.canApprove,
          },
        }
      : {}),
    ...(target.kind === "report" ? { reportGroupId: target.group, reportId: target.id } : {}),
    ...(target.kind === "proposal" ? { proposalId: target.id } : {}),
  };
}
export type ModerationCaseView = Awaited<ReturnType<typeof readCase>>;

export function moderationCaseViewRoutes(proposals: Proposals) {
  const routes = new Hono<{ Bindings: Env }>();
  async function view(c: Context<{ Bindings: Env }>, target: Target) {
    c.header("Cache-Control", "private, no-store");
    if (!moderationV2Enabled(c.env)) throw new HttpError(404, "not_found");
    try {
      const actor = await requireReviewer(c);
      if (target.kind === "card" && !CARD_NUMBER.test(target.id)) throw new HttpError(404, "not_found");
      const result = await readCase(c.env, target, actor.id, proposals);
      await recordOpsMetric(c.env.DB, "moderation_case_view", target.kind, result.detail ? "success" : "unavailable");
      return c.json(result);
    } catch (error) {
      await recordOpsMetric(
        c.env.DB,
        "moderation_case_view",
        target.kind,
        error instanceof HttpError && error.status < 500 ? "denied" : "error",
      );
      if (error instanceof HttpError) throw error;
      throw new HttpError(503, "visibility_sync_pending");
    }
  }
  routes.get("/v1/moderation/cards/:id/detail", (c) => view(c, { kind: "card", id: c.req.param("id") }));
  routes.get("/v1/moderation/proposals/:id/detail", (c) => view(c, { kind: "proposal", id: c.req.param("id") }));
  routes.get("/v1/moderation/card-reports/:groupId/reports/:reportId/detail", (c) =>
    view(c, {
      kind: "report",
      id: c.req.param("reportId"),
      group: c.req.param("groupId"),
    }),
  );
  return routes;
}
