import { upstream } from "../src/upstream";
import worker from "../src/index";
import { env, SELF, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { opsMetrics } from "../src/ops-metrics";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { approveFixtureResponse } from "./hosted-fixture";
import { bearer, identities, makeAgent, makeReviewer, ratingBody, resetDb, restoreUpstream, rolesOnMainSite } from "./helpers";

let cardId: string;
const url = "https://c.test";
const request = (path: string, token = "", body?: object) => SELF.fetch(url + path, {
  method: body ? "POST" : "GET",
  headers: { ...(token ? bearer(token) : {}), "Content-Type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const report = async (reason: string, token = "player", operationId = crypto.randomUUID()) => {
  const path = `/v1/cards/${cardId}/reports`;
  const { versionToken } = await (await request(path)).json() as { versionToken: string };
  return request(path, token, { reason, operationId, versionToken, note: "Private evidence" });
};

beforeEach(async () => {
  await resetDb();
  identities({ author: 10001, player: 20001, other: 20002, reviewer: 30001, reviewer2: 30002, agent: 30003 });
  rolesOnMainSite({ roleId: "report-fixture", authorNumId: 10001 });
  upstream.fetchCommunityStatus = async () => ({ admin: false, featuredUsed: 0, featuredQuota: 50 });
  await makeReviewer(10001);
  await makeReviewer(30001);
  await makeReviewer(30002);
  await makeAgent(30003);
  const posted = await approveFixtureResponse(await request("/v1/cards", "author", {
    roleId: "report-fixture", operationId: crypto.randomUUID(), ...ratingBody(false),
  }));
  expect([200, 201]).toContain(posted.status);
  cardId = ((await posted.json()) as { id: string }).id;
});
afterEach(restoreUpstream);

it("enforces player admission, cover reasons, and duplicates per reason and public version", async () => {
  expect((await report("tags", "")).status).toBe(401);
  expect((await report("tags", "author")).status).toBe(403);
  expect((await report("cover")).status).toBe(400);
  const op = crypto.randomUUID();
  const first = await report("tags", "player", op);
  expect(first.status).toBe(201);
  const receipt = await first.json() as { id: string };
  const replay = await report("tags", "player", op);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ id: receipt.id, replay: true });
  expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM card_reports WHERE card_id=?").bind(cardId).first())
    .toEqual({ count: 1 });
  expect((await report("tags")).status).toBe(409);
  expect((await report("rating")).status).toBe(201);
  const mine = await (await request("/v1/me/card-reports", "player")).text();
  expect(mine).toContain('"reason":"tags"');
  expect(mine).not.toContain("Private evidence");
  expect(await (await request("/v1/me/card-reports", "other")).json()).toMatchObject({ items: [] });
});

it("groups and prioritizes reports, fences claim and closure, and keeps results private", async () => {
  expect((await report("minor")).status).toBe(201);
  expect((await report("tags", "other")).status).toBe(201);
  const root = "/v1/moderation/card-reports";
  expect((await request(root, "agent")).status).toBe(403);
  expect((await request(root, "player")).status).toBe(403);
  const { items: [group] } = await (await request(root, "reviewer")).json() as {
    items: { id: string; count: number; priority: boolean }[];
  };
  expect(group).toMatchObject({ count: 2, priority: true });
  const path = root + "/" + group.id;
  expect(await (await request(root, "author")).json()).toMatchObject({ items: [] });
  expect((await request(path, "author")).status).toBe(404);
  const claimed = await (await request(path + "/claim", "reviewer", { operationId: crypto.randomUUID() })).json() as { revision: number };
  expect(Number.isInteger(claimed.revision)).toBe(true);
  expect((await request(path + "/claim", "reviewer2", { operationId: crypto.randomUUID() })).status).toBe(409);
  const close = { operationId: crypto.randomUUID(), revision: claimed.revision, result: "dismissed", note: "Internal only" };
  expect((await request(path + "/close", "reviewer2", close)).status).toBe(409);
  expect((await request(path + "/close", "reviewer", close)).status).toBe(200);
  expect((await request(path + "/close", "reviewer", close)).status).toBe(200);
  const mine = await (await request("/v1/me/card-reports", "player")).text();
  expect(mine).toContain('"result":"dismissed"');
  expect(mine).not.toContain("Internal only");
  const notices = await env.DB.prepare("SELECT kind, path FROM community_notifications WHERE kind='card_report_result'").all();
  expect(notices.results).toEqual(Array(2).fill({ kind: "card_report_result", path: "/mine/reports" }));
  const metrics = await (await request("/metrics")).text();
  expect(metrics).toContain('hearthroom_card_reports_total{reason="minor",outcome="created"} 1');
  expect(metrics).toContain('hearthroom_card_reports_total{reason="minor",outcome="closed"} 1');
});

it("reopens the same reason after publication changes and counts each overdue receipt once", async () => {
  expect((await report("tags")).status).toBe(201);
  await env.DB.prepare("UPDATE cards SET approved_version_id=? WHERE id=?").bind("published-fixture-v2", cardId).run();
  expect((await report("tags")).status).toBe(201);
  const { markCardReportsOverdue } = await import("../src/card-reports");
  const later = Date.now() + 73 * 3_600_000;
  await markCardReportsOverdue(env.DB, later);
  await markCardReportsOverdue(env.DB, later);
  expect(await (await request("/metrics")).text()).toContain('hearthroom_card_reports_total{reason="tags",outcome="overdue"} 2');
});

it("exports closed reports without free-text notes and checks privileges for reporter codes", async () => {
  expect((await report("minor")).status).toBe(201);
  const root = "/v1/moderation/card-reports";
  const { items: [group] } = await (await request(root, "reviewer")).json() as { items: { id: string }[] };
  const path = root + "/" + group.id;
  const { revision } = await (await request(path + "/claim", "reviewer", { operationId: crypto.randomUUID() })).json() as { revision: number };
  expect((await request(path + "/close", "reviewer", { operationId: crypto.randomUUID(), revision, result: "upheld", note: "Never export this" })).status).toBe(200);
  const bounds = { from: Date.now() - 60_000, to: Date.now() + 60_000 };
  const exported = await request(root + "/export", "reviewer", bounds);
  expect(exported.status).toBe(200);
  const csv = await exported.text();
  expect(csv).toContain('"minor"');
  expect(csv).not.toMatch(/Never export this|Private evidence|reporter_code/);
  expect((await request(root + "/export", "reviewer", { ...bounds, includeCode: true })).status).toBe(403);
});

it("queues one priority reminder per open group and retries unsuccessful delivery", async () => {
  expect((await report("minor")).status).toBe(201);
  expect((await report("minor", "other")).status).toBe(201);
  const { deliverCardReportAlerts } = await import("../src/card-report-alerts");
  const now = Date.now();
  const sent: string[] = [];
  const send = async (url: string, init: RequestInit) => {
    sent.push(String(init.body));
    expect(url).toBe("https://discord.com/api/webhooks/123/test-key");
    return new Response(null, { status: sent.length === 1 ? 503 : 204 });
  };
  await deliverCardReportAlerts(env.DB, undefined, now, send);
  expect(sent).toHaveLength(0);
  await deliverCardReportAlerts(env.DB, "https://discord.com/api/webhooks/123/test-key", now, send);
  await deliverCardReportAlerts(env.DB, "https://discord.com/api/webhooks/123/test-key", now + 1000, send);
  expect(sent).toHaveLength(1);
  await deliverCardReportAlerts(env.DB, "https://discord.com/api/webhooks/123/test-key", now + 600_001, send);
  await deliverCardReportAlerts(env.DB, "https://discord.com/api/webhooks/123/test-key", now + 900_000, send);
  expect(sent).toHaveLength(2);
  expect(sent.every(message => message.includes("review/cards") && !message.includes("Private evidence"))).toBe(true);
});

it("keeps a priority reminder queued when the Discord request times out", async () => {
  expect((await report("minor")).status).toBe(201);
  const { deliverCardReportAlerts } = await import("../src/card-report-alerts");
  const now = Date.now();
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    if (send.mock.calls.length > 1) return new Response(null, { status: 204 });
    expect(init.signal).toBe(deadline.signal);
    return new Promise<Response>((_, reject) => {
      deadline.signal.addEventListener("abort", () => reject(deadline.signal.reason), { once: true });
      deadline.abort(new DOMException("Discord request timed out", "TimeoutError"));
    });
  });
  const delivery = (time: number) => deliverCardReportAlerts(env.DB, "https://discord.com/api/webhooks/123/test-key", time, send);
  const queued = () => env.DB.prepare("SELECT sent_at, next_at FROM card_report_alerts").first();
  try {
    await delivery(now);
    expect(timeout).toHaveBeenCalledWith(8000);
    expect(deadline.signal.aborted).toBe(true);
    expect(await queued()).toEqual({ sent_at: null, next_at: now + 600_000 });
    await delivery(now + 599_999);
    expect(send).toHaveBeenCalledTimes(1);
    await delivery(now + 600_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await queued()).toMatchObject({ sent_at: now + 600_000 });
  } finally {
    timeout.mockRestore();
  }
});

it("requires a fresh revision if another report arrives after the reviewer saw the case", async () => {
  expect((await report("tags")).status).toBe(201);
  const root = "/v1/moderation/card-reports";
  const { items: [group] } = await (await request(root, "reviewer")).json() as { items: { id: string }[] };
  const path = root + "/" + group.id;
  const { revision } = await (await request(path + "/claim", "reviewer", { operationId: crypto.randomUUID() })).json() as { revision: number };
  expect((await report("minor", "other")).status).toBe(201);
  const close = { operationId: crypto.randomUUID(), revision, result: "dismissed", note: "Reviewed" };
  expect((await request(path + "/close", "reviewer", close)).status).toBe(409);
  const fresh = await (await request(path, "reviewer")).json() as { revision: number; count: number };
  expect(fresh.count).toBe(2);
  expect((await request(path + "/close", "reviewer", { ...close, revision: fresh.revision })).status).toBe(200);
});

it("rejects a report started before the public version changed", async () => {
  const path = `/v1/cards/${cardId}/reports`;
  const options = await (await request(path, "player")).json() as { versionToken: string };
  expect(options.versionToken).toMatch(/^[a-f0-9]{64}$/);
  await env.DB.prepare("UPDATE cards SET approved_version_id=? WHERE id=?").bind("published-fixture-v2", cardId).run();
  const response = await request(path, "player", {
    reason: "tags", versionToken: options.versionToken, operationId: crypto.randomUUID(),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: "card_report_card_changed" });
  expect((await report("tags")).status).toBe(201);
});

it("allows a new eligible reviewer to claim when the current reviewer was revoked", async () => {
  expect((await report("minor")).status).toBe(201);
  const root = "/v1/moderation/card-reports";
  const { items: [group] } = await (await request(root, "reviewer")).json() as { items: { id: string }[] };
  const path = root + "/" + group.id;
  expect((await request(path + "/claim", "reviewer", { operationId: crypto.randomUUID() })).status).toBe(200);
  await env.DB.prepare(`UPDATE reviewers SET revoked_at=? WHERE member_id=(
    SELECT member_id FROM member_identities WHERE external_id='30001'
  )`).bind(Date.now()).run();
  expect((await (await request(path, "reviewer2")).json()) as object).toMatchObject({ assigned: false });
  const claim = await request(path + "/claim", "reviewer2", { operationId: crypto.randomUUID() });
  expect(claim.status).toBe(200);
  expect(await claim.json()).toMatchObject({ mine: true });
  expect(await env.DB.prepare("SELECT action FROM audit_log WHERE subject_id=? AND action='reclaimed'").bind(group.id).first()).not.toBeNull();
});

it("keeps restricted card names and report text behind the reviewer age gate", async () => {
  expect((await report("minor")).status).toBe(201);
  await env.DB.prepare("UPDATE cards SET rating='R' WHERE id=?").bind(cardId).run();
  const root = "/v1/moderation/card-reports";
  const { items: [group] } = await (await request(root, "reviewer")).json() as { items: { id: string; names: object }[] };
  expect(group).toMatchObject({ names: {}, artwork: "" });
  const res = await request(root + "/" + group.id, "reviewer");
  expect(res.status).toBe(403);
  expect(await res.text()).not.toContain("Private evidence");
  await env.DB.prepare(`UPDATE members SET age_verified_at=? WHERE id=(
    SELECT member_id FROM member_identities WHERE external_id='30001'
  )`).bind(Date.now()).run();
  const allowed = await request(root + "/" + group.id, "reviewer");
  expect(allowed.status).toBe(200);
  expect(await allowed.text()).toContain("Private evidence");
});

it("uses current cover protection when a pending card is marked sensitive", async () => {
  await env.DB.prepare("UPDATE cards SET background_url='https://assets.example/cover.png' WHERE id=?").bind(cardId).run();
  expect((await report("tags")).status).toBe(201);
  await env.DB.prepare(`UPDATE card_numbers SET cover_review_sensitive=1 WHERE num=?`).bind(cardId).run();
  const { items: [group] } = await (await request("/v1/moderation/card-reports", "reviewer")).json() as { items: object[] };
  expect(group).toMatchObject({ artwork: "", coverSensitive: true });
});

it("lets an age-verified reviewer take over when a claimed card becomes restricted", async () => {
  expect((await report("minor")).status).toBe(201);
  const root = "/v1/moderation/card-reports";
  const { items: [group] } = await (await request(root, "reviewer")).json() as { items: { id: string }[] };
  const path = root + "/" + group.id;
  expect((await request(path + "/claim", "reviewer", { operationId: crypto.randomUUID() })).status).toBe(200);
  await env.DB.prepare("UPDATE cards SET rating='R' WHERE id=?").bind(cardId).run();
  await env.DB.prepare(`UPDATE members SET age_verified_at=? WHERE id=(
    SELECT member_id FROM member_identities WHERE external_id='30002'
  )`).bind(Date.now()).run();
  const res = await request(path + "/claim", "reviewer2", { operationId: crypto.randomUUID() });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ assigned: true, mine: true });
});

it("records dispositions completed by an earlier assignee after the case is taken over", async () => {
  expect((await report("tags")).status).toBe(201);
  const root = "/v1/moderation/card-reports";
  const { items: [group] } = await (await request(root, "reviewer")).json() as { items: { id: string }[] };
  const path = root + "/" + group.id;
  expect((await request(path + "/claim", "reviewer", { operationId: crypto.randomUUID() })).status).toBe(200);
  const action = await request("/v1/moderation/cases", "reviewer", {
    cardId, action: "delist", confirmImmediateDelist: true, reason: "Confirmed during review", operationId: crypto.randomUUID(),
  });
  expect([200, 201]).toContain(action.status);
  await env.DB.prepare(`UPDATE reviewers SET revoked_at=? WHERE member_id=(
    SELECT member_id FROM member_identities WHERE external_id='30001'
  )`).bind(Date.now()).run();
  const next = await request(path + "/claim", "reviewer2", { operationId: crypto.randomUUID() });
  expect(next.status).toBe(200);
  const claimed = await next.json() as { revision: number; actions: string[] };
  expect(claimed.actions).toEqual(["visibility"]);
  const closed = await request(path + "/close", "reviewer2", {
    revision: claimed.revision, result: "upheld", note: "Verified earlier disposition", operationId: crypto.randomUUID(),
  });
  expect(await closed.json()).toMatchObject({ disposition: "visibility" });
});

it("separates overdue groups and fences explicit takeovers by revision and previous assignment", async () => {
  await report("tags");
  const root = "/v1/moderation/card-reports";
  const read = async (suffix: string, who = "reviewer") => (await request(root + suffix, who)).json() as Promise<any>;
  const { items: [group] } = await read("");
  const path = root + "/" + group.id;
  const claim = (who: string, revision?: number) => request(path + "/claim", who, { operationId: crypto.randomUUID(), revision });
  const { revision } = await (await claim("reviewer")).json() as { revision: number };
  expect((await claim("reviewer2", revision)).status).toBe(409);
  expect(await read("/stats")).toMatchObject({ pending: 1, mine: 1, overdue: 0, closedTotal: 0 });
  const due = Date.now() - 60_000;
  await env.DB.prepare("UPDATE card_report_groups SET due_at=?, names=?").bind(due, JSON.stringify({en: "Named receipt"})).run();
  for (const tab of ["open", "mine", "closed"]) expect(await read("?tab=" + tab)).toMatchObject({ items: [] });
  expect(await read("/stats")).toMatchObject({ pending: 0, mine: 0, overdue: 1 });
  for (const q of [cardId, "receipt"]) expect(await read("?tab=overdue&q=" + q)).toMatchObject({ items: [{ id: group.id, mine: true }] });
  expect(await read("?tab=overdue&q=absent")).toMatchObject({ items: [] });
  expect((await claim("author", revision)).status).toBe(404);
  expect((await claim("reviewer2")).status).toBe(409);
  expect((await claim("reviewer2", revision - 1)).status).toBe(409);
  // Older assignments may have no initial claim event. The takeover still records its predecessor.
  await env.DB.prepare("DELETE FROM audit_log WHERE action='claimed' AND subject_id=?").bind(group.id).run();
  expect(await (await claim("reviewer2", revision)).json()).toMatchObject({ mine: true, revision: revision+1, dueAt: due });
  expect(await read("/" + group.id)).toMatchObject({ mine: false, canTakeOver: false });
  expect((await claim("reviewer", revision + 1)).status).toBe(409);
  expect((await request(path + "/close", "reviewer", { operationId: crypto.randomUUID(), revision, result: "dismissed", note: "late" })).status).toBe(409);
  expect((await claim("reviewer2", revision)).status).toBe(409);
  await env.DB.prepare("UPDATE reviewers SET revoked_at=? WHERE member_id=(SELECT assigned_to FROM card_report_groups)").bind(Date.now()).run();
  expect((await claim("reviewer")).status).toBe(409);
  expect(await read("/"+group.id)).toMatchObject({formerHandler:true});
  expect(await env.DB.prepare("SELECT count(*) AS n FROM audit_log WHERE action='reclaimed'").first()).toEqual({ n: 1 });
  expect(await (await request("/metrics")).text()).toContain('hearthroom_card_report_requests_total{operation="takeover",outcome="success"} 1');
});

it("does not reveal restricted names through search or public content in staff details", async () => {
  await report("tags");
  const root = "/v1/moderation/card-reports";
  const { items: [group] } = await (await request(root, "reviewer")).json() as any;
  const detail = await (await request(root + "/" + group.id, "reviewer")).json() as any;
  expect(Object.keys(detail.content).sort()).toEqual(["names", "summaries", "tags", "welcome"]);
  await env.DB.prepare("UPDATE cards SET public_blocked=1 WHERE id=?").bind(cardId).run();
  expect(await (await request(root + "/" + group.id, "reviewer")).json()).toMatchObject({content:null});
  await env.DB.prepare("UPDATE card_report_groups SET restricted=1,names=?").bind(JSON.stringify({en:"Hidden"})).run();
  expect(await (await request(root + "?q=Hidden", "reviewer")).json()).toMatchObject({items:[]});
  expect(await (await request(root + "?q=" + cardId, "reviewer")).json()).toMatchObject({items:[{restricted:true, names:{}, artwork:""}]});
  expect((await request(root + "/" + group.id, "reviewer")).status).toBe(403);
});

it("does not mix today's public preview into a version-bound report after an overdue takeover", async () => {
  await report("tags");
  const root = "/v1/moderation/card-reports";
  const { items: [group] } = await (await request(root, "reviewer")).json() as any;
  await env.DB.prepare("UPDATE members SET display_name='冬青' WHERE id='member-30001'").run();
  const claimed = await (await request(root + "/" + group.id + "/claim", "reviewer", {operationId: crypto.randomUUID()})).json() as any;
  expect(claimed.content).toBeTruthy();
  await env.DB.prepare("UPDATE card_report_groups SET due_at=1 WHERE id=?").bind(group.id).run();
  const read = async (path: string, token: string, body?: object) => {
    const ctx = createExecutionContext();
    const req = new Request(url + root + path, {
      method: body ? "POST" : "GET",
      headers: { ...bearer(token), "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const res = await worker.fetch(req, { ...env, MODERATION_V2_ENABLED: "true" }, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };
  expect(await (await read("?tab=overdue&q=" + cardId, "reviewer2")).json()).toMatchObject({
    items: [{ assignee: "冬青", canTakeOver: true, mine: false }],
  });
  const path = "/" + group.id + "/claim";
  const result = await (await read(path, "reviewer2", { operationId: crypto.randomUUID(), revision: claimed.revision })).json() as any;
  expect(result).toMatchObject({ content: null, mine: true });
  expect((await read(path, "reviewer", { operationId: crypto.randomUUID(), revision: result.revision })).status).toBe(409);
});

it("delivers priority card report alerts via real workerd fetch (rejects 3xx, counts error/sent without URL leak, skips closed cases)", async () => {
  expect((await report("minor")).status).toBe(201);
  const openGroup = await env.DB.prepare("SELECT id FROM card_report_groups WHERE closed_at IS NULL").first<{ id: string }>();
  expect(openGroup?.id).toBeTruthy();

  // 插入一筆已結案但未送出提醒的舊案，補送時必須略過不洗版
  const closedGroupId = "closed-backlog-group";
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO card_report_groups (id, card_id, provider, source_role_id, author_num_id, names, priority, count, revision, created_at, due_at, closed_at, result) VALUES (?1, ?2, 'arkolink', 'report-fixture', 10001, '{}', 1, 1, 2, ?3, ?4, ?5, 'dismissed')",
    ).bind(closedGroupId, Number(cardId), now - 7_200_000, now - 3_600_000, now - 1_800_000),
    env.DB.prepare("INSERT INTO card_report_alerts (group_id, next_at) VALUES (?1, ?2)").bind(closedGroupId, now - 7_200_000),
  ]);

  const { deliverCardReportAlerts } = await import("../src/card-report-alerts");
  const webhookPath = "/api/webhooks/888000222/secret-card-alert-token";
  const webhookUrl = `https://discord.com${webhookPath}`;
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const replies = [
    new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } }),
    new Response(null, { status: 204 }),
  ];
  let seenRequests = 0;
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    // Real workerd Request constructor rejects redirect:"error" before any network I/O.
    const req = new Request(input, init);
    expect(req.redirect).toBe("manual");
    seenRequests++;
    return replies.shift()!;
  });
  try {
    // 1. 302 重定向視為失敗、不跟轉、記 error 計數、log 不洩漏 webhook 網址
    await deliverCardReportAlerts(env.DB, webhookUrl, now);
    expect(seenRequests).toBe(1);
    expect(warnSpy).toHaveBeenCalled();
    expect(warnSpy.mock.calls.flat().join(" ")).not.toContain("secret-card-alert-token");
    expect(warnSpy.mock.calls.flat().join(" ")).not.toContain("discord.com");

    // 2. 10 分鐘後重試收到 204 成功，只送未結案那 1 筆，已結案舊案完全不送
    await deliverCardReportAlerts(env.DB, webhookUrl, now + 600_001);
    expect(seenRequests).toBe(2);

    const openAlert = await env.DB.prepare("SELECT sent_at FROM card_report_alerts WHERE group_id = ?").bind(openGroup!.id).first<{ sent_at: number | null }>();
    const closedAlert = await env.DB.prepare("SELECT sent_at FROM card_report_alerts WHERE group_id = ?").bind(closedGroupId).first<{ sent_at: number | null }>();
    expect(openAlert?.sent_at).toBe(now + 600_001);
    expect(closedAlert?.sent_at).toBeNull();

    const metrics = await opsMetrics(env.DB);
    expect(metrics).toContain('hearthroom_card_report_alerts_total{operation="alert",outcome="error"} 1');
    expect(metrics).toContain('hearthroom_card_report_alerts_total{operation="alert",outcome="sent"} 1');
  } finally {
    fetchSpy.mockRestore();
    warnSpy.mockRestore();
  }
});
