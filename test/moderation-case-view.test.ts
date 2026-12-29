import { env } from "cloudflare:test";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { Hono } from "hono";
import {
  reviewUpstream,
  sealedReads,
  settingsReads,
  resetDb,
  makeMember,
  makeReviewer,
  makeAgent,
  role,
  identities,
  bearer,
  restoreUpstream,
} from "./helpers";
import { upstream } from "../src/upstream";
import { upsertCard } from "../src/cards";
import { HttpError, type Env } from "../src/types";
import { cardReportRoutes } from "../src/card-report-routes";
import { reportProposalAllowedSql } from "../src/card-reports";

import { moderationCaseViewRoutes } from "../src/moderation-case-view";

const app = new Hono<{ Bindings: Env }>();
app.route("/", cardReportRoutes);
const summary =
  "SELECT id,status,version_id AS version,expected_epoch AS expectedEpoch,created_by=?1 AS mine FROM moderation_proposals";
const lookup = async (db: D1Database, actor: string, filter: string, value: string | number) => {
  const row = await db
    .prepare(summary + " WHERE " + filter)
    .bind(actor, value)
    .first<{ id: string; status: string; version: string; expectedEpoch: number; mine: number }>();
  return row && { ...row, createdByMe: !!row.mine, canApprove: !row.mine };
};
app.route(
  "/",
  moderationCaseViewRoutes({
    proposalForCard: (db, id, actor) => lookup(db, actor, "card_id=?2 AND status IN ('pending','applying')", id),
    proposalById: async (db, id, actor) => (await lookup(db, actor, "id=?2", id))!,
  }),
);
app.onError((e, c) => {
  if (e instanceof HttpError) return c.json({ error: e.message }, e.status);
  throw e;
});
let card: string;
const request = (path: string, token = "reader", body?: unknown, active = true) =>
  app.request(
    "https://c.test/v1/moderation/card-reports" + path,
    {
      method: body ? "POST" : "GET",
      headers: { ...bearer(token), "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    { ...env, DB: env.DB, MODERATION_V2_ENABLED: active ? "true" : "false" },
  );
const detail = "/group/reports/report/detail";
beforeEach(async () => {
  await resetDb();
  await makeMember(5);
  const author = await makeReviewer(10001);
  await makeReviewer(2);
  await makeReviewer(3);
  await makeAgent(4);
  identities({ author: 10001, handler: 2, reader: 3, agent: 4, player: 5 });
  card = (await upsertCard(env.DB, role({ roleId: "source", name: "Synthetic card", authorNumId: 10001 }), Date.now()))
    .id;
  const db = env.DB;
  await db.batch([
    db
      .prepare(
        "INSERT INTO works(id,member_id,source_provider,source_role_id,created_at) VALUES('work',?,'arkolink','source',1)",
      )
      .bind(author),
    ...["old", "current"].map((v) =>
      db
        .prepare(
          `INSERT INTO hosting_versions(version_id,work_id,member_id,operation_id,source_role_id,provider,hosted_revision_id,card_id,public_role,state,created_at,rating)
      VALUES(?1,'work',?2,?1,'source','arkolink','sealed-'||?1,?3,'{}','approved',1,'G')`,
        )
        .bind(v, author, card),
    ),
    db
      .prepare("UPDATE cards SET approved_version_id='current',approved_hosted_role_id='sealed-current' WHERE id=?")
      .bind(card),
    db
      .prepare(
        `INSERT INTO card_report_groups(id,card_id,provider,source_role_id,author_num_id,names,created_at,due_at)
      VALUES('group',?,'arkolink','source',10001,'{}',10,99)`,
      )
      .bind(card),
    ...[
      ["report", "approved:old"],
      ["next", "approved:current"],
      ["link", "link:old"],
      ["missing", "approved:hash"],
    ].map(([id, v]) =>
      db
        .prepare(
          `INSERT INTO card_reports(id,group_id,card_id,reporter,operation_id,reporter_code,version,reason,note,created_at,due_at)
        VALUES(?1,'group',?2,'member-5',?1,'code',?3,'tags','note',10,99)`,
        )
        .bind(id, card, v),
    ),
    db.prepare("UPDATE members SET display_name=' 洛璃 ' WHERE id='member-2'"),
  ]);
  reviewUpstream((revision) => ({
    document: {
      roleName: "Example",
      roleReadme: "![sun](https://img.test/sun) [map](https://map.test)",
      roleReadmeKo: "시작",
      roleDetailDescKo: "omit-private",
      roleDetailDesc: "private " + revision,
      roleTag: '["story"]',
      roleAvatar: "omit-image",
    },
    authorAsset: { rules: [{ id: "omit-id", find: "expression", replace: "<script>inert</script>" }] },
    worldbooks: [{ worldbookId: "omit-book", entries: [{ content: "private entry" }] }],
    costProfile: { personaChars: 100, privateKey: "omit-secret" },
  }));
});
afterEach(() => {
  restoreUpstream();
  vi.restoreAllMocks();
});

it("allows read-only access across assignment and closure, only for the reported edition", async () => {
  expect((await request(detail, "reader", undefined, false)).status).toBe(404);
  const response = await request(detail);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const data = await response.text();
  expect(data).toContain("private sealed-old");
  expect(JSON.parse(data).detail.document).toMatchObject({
    roleReadmeKo: "시작", readmeMedia: { roleReadme: { imageCount: 1, externalLinks: ["https://map.test"] } },
  });
  expect(data).toContain("private entry");
  expect(data).toContain("personaChars");
  expect(data).not.toMatch(/omit-|member-|sealed-current|hashes/);
  const claim = await request("/group/claim", "handler", { operationId: crypto.randomUUID() });
  expect(claim.status).toBe(200);
  const group = (await claim.json()) as { revision: number; assignee: string };
  expect(group.assignee).toBe("洛璃");
  const close = { operationId: crypto.randomUUID(), revision: group.revision, result: "dismissed", note: "internal" };
  expect((await request("/group/close", "reader", close)).status).toBe(409);
  expect(await (await request("/group/reports/next/detail")).text()).toContain("private sealed-current");
  expect((await request("/group/close", "handler", close)).status).toBe(200);
  expect((await request(detail)).status).toBe(200);
  expect(settingsReads).toHaveLength(0);
});

it("denies mismatched cases, ambiguous versions, missing roles, authors, agents and restricted readers before fetching", async () => {
  for (const who of ["author", "player", "agent"]) expect([403, 404]).toContain((await request(detail, who)).status);
  expect((await request("/other/reports/report/detail")).status).toBe(404);
  for (const id of ["missing", "link"])
    expect(await (await request("/group/reports/" + id + "/detail")).json()).toMatchObject({
      availability: "unavailable",
      detail: null,
      actions: [],
    });
  await env.DB.prepare("UPDATE hosting_versions SET rating='R' WHERE version_id='old'").run();
  expect((await request(detail)).status).toBe(403);
  await env.DB.prepare("UPDATE members SET age_verified_at=1,country_region='CN' WHERE id='member-3'").run();
  expect((await request(detail)).status).toBe(403);
  expect(sealedReads).toHaveLength(0);
  expect(settingsReads).toHaveLength(0);
});

it.each([
  "UPDATE reviewers SET revoked_at=2 WHERE member_id='member-3'",
  "UPDATE hosting_versions SET hosted_revision_id='replacement' WHERE version_id='old'",
  "UPDATE card_reports SET version='approved:other' WHERE id='report'",
  "UPDATE cards SET provider_public_blocked=1",
  "UPDATE works SET member_id='member-3'",
])("discards a late response on %s", async (sql) => {
  const read = upstream.readSealedForReview;
  upstream.readSealedForReview = async (...args) => {
    await env.DB.prepare(sql).run();
    return read(...args);
  };
  const response = await request(detail);
  expect(sealedReads).toHaveLength(1);
  expect([403, 404, 409]).toContain(response.status);
  expect(await response.text()).not.toContain("private");
});

it("distinguishes transient provider failure and missing evidence", async () => {
  upstream.readSealedForReview = async () => {
    throw new HttpError(502, "omit-private");
  };
  expect((await request(detail)).status).toBe(503);
  upstream.readSealedForReview = async () => {
    throw new HttpError(404, "omit-private");
  };
  expect(await (await request(detail)).json()).toMatchObject({ availability: "unavailable", detail: null });
});

it("checks a proposal in the transaction against the handler and exact report", async () => {
  const sql = reportProposalAllowedSql({ reportId: "?1", actorId: "?2", cardId: "?3", versionId: "?4", groupId: "?5" });
  const allowed = (report = "next", actor = "member-2") =>
    env.DB.prepare("SELECT " + sql + " AS ok")
      .bind(report, actor, card, "current", "group")
      .first("ok");
  expect(await allowed()).toBe(0);
  expect((await request("/group/claim", "handler", { operationId: crypto.randomUUID() })).status).toBe(200);
  expect(await allowed()).toBe(1);
  expect(await allowed("report")).toBe(0);
  expect(await allowed("next", "member-3")).toBe(0);
  await env.DB.prepare("UPDATE reviewers SET revoked_at=2 WHERE member_id='member-2'").run();
  expect(await allowed()).toBe(0);
});

async function managed() {
  await env.DB.prepare(
    `INSERT INTO managed_work_access(work_id,provider,source_role_id,access,epoch,restriction,approved_role_id)
    VALUES('work','arkolink','source','public',7,'none','sealed-current')`,
  ).run();
}
async function propose() {
  await managed();
  await env.DB.prepare(
    `INSERT INTO moderation_proposals(id,provider,source_role_id,card_id,author_member_id,version_id,hosted_revision_id,
      expected_epoch,action,reason,created_by,operation_id,created_at,status)
    VALUES('proposal','arkolink','source',?,'member-10001','current','sealed-current',7,'delete','reason','member-2','op',10,'pending')`,
  )
    .bind(card)
    .run();
}
it("uses one display projection for the approved card, report and open proposal, never for the proposer", async () => {
  await propose();
  const base = "/v1/moderation/";
  const read = (path: string, token = "reader") =>
    app.request(
      "https://c.test" + base + path + "/detail",
      { headers: bearer(token) },
      { ...env, DB: env.DB, MODERATION_V2_ENABLED: "true" },
    );
  const proposal = "proposals/proposal";
  const data = (await (await read(proposal)).json()) as { detail: unknown };
  expect(data).toMatchObject({
    proposalId: "proposal",
    version: "current",
    expectedEpoch: 7,
    availability: "available",
    actions: [],
  });
  expect(await (await read("cards/" + card)).json()).toMatchObject({ detail: data.detail, actions: [] });
  expect(await (await request("/group/reports/next/detail")).json()).toMatchObject({
    detail: data.detail,
    actions: [],
    proposal: { canApprove: false, canReject: false, canWithdraw: false },
  });
  expect([403, 404]).toContain((await read(proposal, "handler")).status);
  expect([403, 404]).toContain((await read(proposal, "author")).status);
  await env.DB.prepare("UPDATE moderation_proposals SET status='rejected'").run();
  expect((await read(proposal)).status).toBe(404);
  expect(sealedReads).toHaveLength(3);
});
it.each([false, true])(
  "pins both references or keeps a failed binding unavailable (mismatch: %s)",
  async (mismatch) => {
    if (mismatch) await env.DB.prepare("UPDATE cards SET approved_hosted_role_id='different'").run();
    const { reportOptions, submitCardReport } = await import("../src/card-reports");
    const target = {
      id: Number(card),
      version: "approved:current",
      approvedVersion: "current",
      restricted: false,
      reviewedHash: "",
      names: "{}",
      status: "approved",
      reasons: ["other"] as const,
      bindEvidence: true,
    };
    const { versionToken } = await reportOptions(env.DB, target, null);
    const receipt = await submitCardReport(env.DB, {
      card: target,
      actorId: "member-5",
      reason: "other",
      operationId: "new",
      note: "evidence",
      version: versionToken,
      now: 100,
    });
    const row = await env.DB.prepare("SELECT version_id,hosted_revision_id FROM card_reports WHERE id=?")
      .bind(receipt.id)
      .first();
    expect(row).toEqual({ version_id: "current", hosted_revision_id: mismatch ? null : "sealed-current" });
    await env.DB.prepare("UPDATE hosting_versions SET hosted_revision_id='replaced' WHERE version_id='current'").run();
    const response = await request("/group/reports/" + receipt.id + "/detail");
    expect(await response.json()).toMatchObject({ availability: "unavailable", detail: null, actions: [] });
    expect(sealedReads).toHaveLength(0);
  },
);
it("offers actions only to the current handler on the exact active edition", async () => {
  await managed();
  await request("/group/claim", "handler", { operationId: crypto.randomUUID() });
  const next = "/group/reports/next/detail";
  expect(await (await request(next)).json()).toMatchObject({ actions: [] });
  expect(await (await request(detail, "handler")).json()).toMatchObject({ actions: [] });
  expect(await (await request(next, "handler")).json()).toMatchObject({ actions: ["make_private", "delete"] });
  await env.DB.prepare("UPDATE managed_work_access SET access='private',epoch=8").run();
  expect(await (await request(next, "handler")).json()).toMatchObject({ actions: ["delete"] });
});
it("neutralizes formula names in exports without introducing identity columns", async () => {
  await env.DB.prepare("UPDATE members SET display_name=' =洛璃' WHERE id='member-2'").run();
  const receipt = await request("/group/claim", "handler", { operationId: crypto.randomUUID() });
  const { revision } = (await receipt.json()) as { revision: number };
  await request("/group/close", "handler", {
    operationId: crypto.randomUUID(),
    revision,
    result: "upheld",
    note: "internal",
  });
  const csv = await request("/export", "reader", { from: Date.now() - 60000, to: Date.now() + 60000 });
  expect(csv.status).toBe(200);
  const value = await csv.text();
  expect(value).toContain("'=洛璃");
  expect(value).not.toMatch(/member-|internal|sealed-|private/);
});

it("records only bounded terminal outcomes for evidence requests", async () => {
  await request(detail);
  await request(detail, "agent");
  await request("/group/reports/link/detail");
  upstream.readSealedForReview = async () => {
    throw new Error("private error");
  };
  await request(detail);
  const rows = await env.DB.prepare(
    "SELECT operation,outcome,value FROM ops_metrics WHERE metric='moderation_case_view' ORDER BY outcome",
  ).all();
  expect(rows.results).toEqual(
    ["denied", "error", "success", "unavailable"].map((outcome) => ({ operation: "report", outcome, value: 1 })),
  );
});

it("lets another qualified reviewer take over after a region change", async () => {
  await env.DB.prepare("UPDATE card_report_groups SET restricted=1").run();
  await env.DB.prepare("UPDATE members SET age_verified_at=1").run();
  expect((await request("/group/claim", "handler", { operationId: crypto.randomUUID() })).status).toBe(200);
  await env.DB.prepare("UPDATE members SET country_region='CN' WHERE id='member-2'").run();
  expect((await request("/group/claim", "reader", { operationId: crypto.randomUUID() })).status).toBe(200);
});
it("rechecks human rights in both write predicates even with stale caller authorization", async () => {
  const { claimCardReports, closeCardReports } = await import("../src/card-reports");
  const names = new Map<string, string>();
  await expect(
    claimCardReports(env.DB, "group", "member-4", crypto.randomUUID(), 20, true, names),
  ).rejects.toMatchObject({ status: 409 });
  expect(
    await env.DB.prepare("SELECT assigned_to FROM card_report_groups WHERE id='group'").first("assigned_to"),
  ).toBeNull();
  const group = await claimCardReports(env.DB, "group", "member-2", crypto.randomUUID(), 30, true, names);
  await env.DB.prepare("UPDATE reviewers SET revoked_at=1 WHERE member_id='member-2'").run();
  await expect(
    closeCardReports(
      env.DB,
      {
        groupId: "group",
        actorId: "member-2",
        operationId: crypto.randomUUID(),
        now: 40,
        revision: group.revision,
        result: "dismissed",
        note: "internal",
        message: "",
        allowAdult: true,
      },
      names,
    ),
  ).rejects.toMatchObject({ status: 409 });
  expect(
    await env.DB.prepare("SELECT closed_at FROM card_report_groups WHERE id='group'").first("closed_at"),
  ).toBeNull();
});

it("uses only the last approved edition for a private card and never a submitted draft", async () => {
  await managed();
  await env.DB.prepare("UPDATE managed_work_access SET access='private',epoch=8").run();
  await env.DB.prepare(
    "UPDATE cards SET status='unshared',last_public_version_id='old',approved_version_id=NULL,approved_hosted_role_id=NULL",
  ).run();
  const path = "https://c.test/v1/moderation/cards/" + card + "/detail";
  const read = () =>
    app.request(path, { headers: bearer("reader") }, { ...env, DB: env.DB, MODERATION_V2_ENABLED: "true" });
  expect(await (await read()).json()).toMatchObject({ version: "old", availability: "available", actions: ["delete"] });
  await env.DB.prepare("UPDATE hosting_versions SET state='rejected' WHERE version_id='old'").run();
  expect(await (await read()).json()).toMatchObject({ availability: "unavailable", detail: null, actions: [] });
  expect(sealedReads).toHaveLength(1);
});
