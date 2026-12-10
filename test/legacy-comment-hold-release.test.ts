import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { legacyCommentHoldSQL } from "../deploy/release-legacy-comment-holds.mts";
import { auditStmt } from "../src/audit";
import { makeMember, resetDb } from "./helpers";

beforeEach(resetDb);

it("只放行切換前由舊帳號規則標記的留言，保留其他審核證據並防止重複稽核", async () => {
  const cutover = Date.UTC(2026, 11, 9);
  const memberId = await makeMember(40201);
  const reporter = await makeMember(40202);
  await env.DB.prepare("INSERT INTO blog_columns (id,slug,name,created_at,updated_at,parent_id) VALUES ('fixture-group','fixture-group','{}',1,1,NULL), ('fixture-column','fixture-column','{}',1,1,'fixture-group')").run();
  await env.DB.prepare("INSERT INTO blog_posts (id,slug,column_id,author_member_id,status,locale,title,body_md,created_at,updated_at) VALUES ('fixture-post','fixture-post','fixture-column',?,'published','en','Fixture','Fixture',1,1)")
    .bind(memberId).run();
  const add = async (id: string, details: { reason?: string; time?: number; audited?: boolean } = {}) => {
    const { reason = "recent_removal", time = cutover - 1, audited = true } = details;
    await env.DB.prepare("INSERT INTO comments (id,card_id,post_id,member_id,content,created_at,status,hold_reason) VALUES (?,0,'fixture-post',?,'Fixture content',?,'visible',?)")
      .bind(id, memberId, time, reason).run();
    if (audited) await auditStmt(env.DB, {
      subjectKind: "comment", subjectId: id, actorMemberId: null, actorKind: "system",
      action: "flag", reason, operationId: `hold:${id}`, after: { status: "visible", holdReason: reason }, now: time,
    }).run();
  };
  await add("legacy");
  await add("reported");
  await add("ai");
  await add("keyword", { reason: "keyword" });
  await add("new-policy", { time: cutover });
  await add("missing-audit", { audited: false });
  await add("orphan-post");
  await env.DB.prepare("UPDATE comments SET post_id='nonexistent' WHERE id='orphan-post'").run();
  await env.DB.prepare("INSERT INTO comment_reports (id,target_kind,comment_id,reporter_member_id,reason,created_at) VALUES ('fixture-report','post','reported',?,'spam',?)").bind(reporter, cutover).run();
  await auditStmt(env.DB, {
    subjectKind: "comment", subjectId: "ai", actorMemberId: reporter, actorKind: "ai",
    action: "flag", reason: "Synthetic AI flag", operationId: "fixture-ai-flag", now: cutover,
  }).run();

  const apply = () => env.DB.batch(legacyCommentHoldSQL(cutover, "apply").map(query => env.DB.prepare(query)));
  const count = () => env.DB.prepare(legacyCommentHoldSQL(cutover, "count")[0]!).first();
  const state = (id: string) => env.DB.prepare("SELECT status, hold_reason, content FROM comments WHERE id=?").bind(id).first();
  expect(await count()).toMatchObject({ held: 6, eligible: 1, reported_only: 0, released_audits: 0 });
  await apply();
  expect(await state("legacy")).toEqual({ status: "visible", hold_reason: null, content: "Fixture content" });
  await apply();
  for (const id of ["reported", "ai", "new-policy", "missing-audit", "orphan-post"]) {
    expect(await state(id)).toMatchObject({ status: "visible", hold_reason: "recent_removal" });
  }
  expect(await state("keyword")).toMatchObject({ hold_reason: "keyword" });
  expect(await count()).toMatchObject({ held: 5, eligible: 0, reported_only: 0, released_audits: 1 });
  expect(await env.DB.prepare("SELECT resolved_at FROM comment_reports WHERE id='fixture-report'").first()).toEqual({ resolved_at: null });
  expect((await env.DB.prepare("SELECT subject_id, actor_kind, before_json, after_json FROM audit_log WHERE action='release'").all()).results).toEqual([{
    subject_id: "legacy", actor_kind: "system",
    before_json: '{"status":"visible","holdReason":"recent_removal"}',
    after_json: '{"status":"visible","holdReason":null}',
  }]);
});
