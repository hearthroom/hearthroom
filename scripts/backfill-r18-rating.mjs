// One-off 2026-12-11 R18 restoration. Preview and readback use only SELECT.
// Apply reuses the audited moderation endpoint and its existing permissions.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    remote: { type: "boolean", default: false },
    plan: { type: "string" },
    site: { type: "string" },
    "persist-to": { type: "string" },
  },
});
const [command = "preview"] = positionals;
const mode = values.remote ? "remote" : "local";
if (positionals.length > 1 || !["preview", "apply", "readback"].includes(command)) {
  throw new Error("Usage: node scripts/backfill-r18-rating.mjs [preview|apply|readback] [--remote] [--plan PATH] [--site URL]");
}
if (values.remote && !process.env.CLOUDFLARE_ACCOUNT_ID) throw new Error("Set the target Cloudflare account first.");
if (values.remote && values["persist-to"]) throw new Error("--persist-to selects local D1 storage.");
const scope = values.remote ? process.env.CLOUDFLARE_ACCOUNT_ID : values["persist-to"] ?? ".wrangler/state";

function query(sql) {
  const args = ["--no-install", "wrangler", "d1", "execute", "DB", `--${mode}`, "--json", "--command", sql];
  if (values["persist-to"]) args.push("--persist-to", values["persist-to"]);
  const result = JSON.parse(execFileSync("npx", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
  if (!result[0]?.success) throw new Error("D1 query failed.");
  return result[0].results;
}

function candidates() {
  return query(`WITH r18_evidence AS (
    SELECT card_id, submitted_at AS occurred_at FROM review_submissions
    WHERE rating='R' AND reopen_of IS NULL AND flip_of IS NULL
    UNION ALL
    SELECT CAST(card_id AS INTEGER), created_at FROM hosting_versions WHERE rating='R' AND submission_id IS NOT NULL
    UNION ALL
    SELECT CAST(subject_id AS INTEGER), created_at FROM audit_log
    WHERE subject_kind='card' AND action='rating_correction'
      AND (json_extract(before_json, '$.rating')='R' OR json_extract(after_json, '$.rating')='R')
  ), last_r18 AS (
    SELECT card_id, MAX(occurred_at) AS occurred_at FROM r18_evidence GROUP BY card_id
  )
  SELECT c.id, c.rating, c.status, c.approved_version_id AS approvedVersionId,
    f.rating AS floor, f.set_at AS floorSetAt,
    COALESCE(
      (SELECT w.member_id FROM works w WHERE w.source_provider=c.provider AND w.source_role_id=c.source_role_id),
      (SELECT mc.owner_member_id FROM member_connections mc WHERE mc.provider=c.provider AND mc.external_id=CAST(c.author_num_id AS TEXT)),
      (SELECT mi.member_id FROM member_identities mi WHERE mi.provider=c.provider AND mi.external_id=CAST(c.author_num_id AS TEXT)),
      c.provider||':'||c.author_num_id
    ) AS author
  FROM last_r18 e JOIN cards c ON c.id=e.card_id LEFT JOIN review_rating_floors f ON f.card_id=c.id
  WHERE c.rating IS NOT 'R' AND (f.set_at IS NULL OR f.rating='R' OR f.set_at<e.occurred_at)
  ORDER BY c.id`);
}

function planned({ author: _author, id, ...expected }) {
  return { id, expected };
}

function validPlanEntry(entry) {
  return Number.isSafeInteger(entry.id) && entry.id > 0 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(entry.operationId);
}

function readback(plan) {
  if (plan.cards.length === 0) return new Set();
  const input = plan.cards.map(({ id, operationId }) => `(${id},'${operationId}')`).join(",");
  const rows = query(`WITH plan(id, operation) AS (VALUES ${input})
    SELECT c.id FROM plan p JOIN cards c ON c.id=p.id
    JOIN audit_log a ON a.subject_kind='card' AND a.subject_id=CAST(c.id AS TEXT)
      AND a.action='rating_correction' AND a.operation_id=p.operation
    JOIN review_rating_floors f ON f.card_id=c.id AND f.rating='R' AND f.set_at=a.created_at
    LEFT JOIN hosting_versions v ON v.version_id=c.approved_version_id
    WHERE c.rating='R' AND (c.approved_version_id IS NULL OR v.rating='R')
      AND NOT EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=c.id AND s.status='pending' AND s.rating IS NOT 'R')`);
  return new Set(rows.map(({ id }) => id));
}

if (command === "preview") {
  const rows = candidates();
  if (values.plan) {
    const cards = rows.map(row => ({ ...planned(row), operationId: randomUUID() }));
    writeFileSync(values.plan, JSON.stringify({ version: 1, mode, scope, cards }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  }
  console.log(JSON.stringify({
    cards: rows.length,
    authors: new Set(rows.map(({ author }) => author)).size,
    unclassified: rows.filter(({ rating }) => rating === null).length,
    withoutApprovedVersion: rows.filter(({ approvedVersionId }) => approvedVersionId === null).length,
  }));
} else {
  if (!values.plan) throw new Error("Supply the reviewed preview with --plan.");
  const plan = JSON.parse(readFileSync(values.plan, "utf8"));
  if (plan.version !== 1 || plan.mode !== mode || plan.scope !== scope || !Array.isArray(plan.cards)
    || !plan.cards.every(validPlanEntry) || new Set(plan.cards.map(({ id }) => id)).size !== plan.cards.length) {
    throw new Error("Preview does not match the selected D1 scope.");
  }
  const completed = readback(plan);
  if (command === "apply") {
    const site = new URL(values.site ?? (values.remote ? "https://sukisuki.ai" : "http://127.0.0.1:8787"));
    if ((values.remote && site.origin !== "https://sukisuki.ai")
      || (!values.remote && !["127.0.0.1", "localhost"].includes(site.hostname))) {
      throw new Error("D1 and moderation site must use the same environment.");
    }
    const token = process.env.R18_MODERATION_TOKEN;
    if (!token) throw new Error("Set the authorized review manager's bearer in R18_MODERATION_TOKEN.");
    const current = new Map(candidates().map(row => [row.id, planned(row).expected]));
    const pending = plan.cards.filter(({ id }) => !completed.has(id));
    if (pending.some(({ id, expected }) => JSON.stringify(current.get(id)) !== JSON.stringify(expected))) {
      throw new Error("The candidate set changed. Generate a fresh preview before applying.");
    }
    let applied = 0;
    for (const { id, expected, operationId } of pending) {
      const response = await fetch(new URL(`/v1/moderation/cards/${id}/rating`, site), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ rating: "R", reason: "恢復有歷史紀錄的 R18 分級", operationId, expected }),
      });
      if (!response.ok) {
        console.log(JSON.stringify({ appliedThisRun: applied, planned: plan.cards.length, status: response.status }));
        throw new Error("Moderation stopped. Run readback before retrying the same preview.");
      }
      applied++;
    }
  }
  const verified = command === "readback" ? completed : readback(plan);
  console.log(JSON.stringify({ planned: plan.cards.length, verified: verified.size, pending: plan.cards.length - verified.size }));
  if (verified.size !== plan.cards.length) process.exitCode = 1;
}
