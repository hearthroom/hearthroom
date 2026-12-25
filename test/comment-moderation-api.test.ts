import {approveFixtureResponse} from './hosted-fixture';
import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ratingBody, bearer, identities, makeAgent, makeMember, makeReviewer, resetDb, restoreUpstream, rolesOnMainSite, testHandle } from "./helpers";
import { upstream } from "../src/upstream";

// 審核人（含 AI 審核帳號）處理留言：佇列、放行／移除／駁回／標記、禁言、關鍵詞、運營設定、統計。
const AUTHOR = 10001;
const FAN = 20001;
const OTHER = 20002;
const MOD = 30001;
const AGENT = 30002;
const MOD2 = 30003;

let cardId = "";
beforeEach(async () => {
  await resetDb();
  identities({ "author-token": AUTHOR, "fan": FAN, "other": OTHER, "mod": MOD, "agent": AGENT });
  rolesOnMainSite({ roleId: "role-1", authorNumId: AUTHOR });
  upstream.fetchCommunityStatus = async () => ({ admin: false, featuredUsed: 0, featuredQuota: 50 });
  await makeReviewer(MOD);
  await makeAgent(AGENT);
  await makeMember(FAN);
  const res = await approveFixtureResponse(await SELF.fetch("https://c.test/v1/cards", {
    method: "POST", headers: { "Content-Type": "application/json", ...bearer("author-token") }, body: JSON.stringify({operationId:crypto.randomUUID(),...({ roleId: "role-1", ...ratingBody(false) })}),
  }));
  cardId = ((await res.json()) as { id: string }).id;
});
afterEach(() => restoreUpstream());

const json = async (r: Response) => (await r.json()) as any;
const list = (token?: string, page = 1) => SELF.fetch(`https://c.test/v1/cards/${cardId}/comments?page=${page}`, { headers: token ? bearer(token) : {} });
const post = (token: string, body: Record<string, unknown>) =>
  SELF.fetch(`https://c.test/v1/cards/${cardId}/comments`, { method: "POST", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify(body) });
const say = async (token: string, content: string, extra: Record<string, unknown> = {}) => (await json(await post(token, { content, ...extra }))).commentId as string;
const report = (token: string, id: string, body: Record<string, unknown>) =>
  SELF.fetch(`https://c.test/v1/comments/${id}/report`, { method: "POST", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify(body) });
const decide = (token: string, id: string, action: string, reason = "理由", operationId: string = crypto.randomUUID()) =>
  SELF.fetch(`https://c.test/v1/moderation/comments/${id}/decision`, { method: "POST", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify({ action, reason, operationId }) });
const count = async (sql: string, ...binds: unknown[]) => (await env.DB.prepare(sql).bind(...binds).first<{ n: number }>())!.n;

describe("處理", () => {
  it("放行：清掉標記、離開待審；留言一直公開，回覆數與通知不重複；留稽核", async () => {
    const root = await say("fan", "頂層");
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const reply = (await json(await post("other", { content: "違禁回覆", rootId: root, parentId: root }))).commentId;
    const summary = async () => (await json(await SELF.fetch("https://c.test/v1/moderation/summary", { headers: bearer("mod") }))).comments;
    expect(await summary()).toBe(1);
    expect((await queue("held")).map((i) => i.id)).toEqual([reply]);
    expect((await decide("mod", reply, "release")).status).toBe(200);
    expect(await summary()).toBe(0);
    expect(await queue("held")).toEqual([]);
    expect(await rowOf(reply)).toMatchObject({ status: "visible", hold_reason: null });
    const top = (await json(await list("other"))).comments[0];
    expect(top.replyCount).toBe(1);
    expect(top.replies[0].content).toBe("違禁回覆");
    expect(await count("SELECT COUNT(*) AS n FROM community_notifications WHERE kind='comment_reply'")).toBe(1);
    const a = await env.DB.prepare("SELECT actor_kind, action FROM audit_log WHERE subject_id=? AND action='release'").bind(reply).first();
    expect(a).toEqual({ actor_kind: "human", action: "release" });
  });

  it("沒有標記的留言不能放行", async () => {
    const id = await say("fan", "普通");
    expect((await decide("mod", id, "release")).status).toBe(409);
  });

  it("兩個人同時放行同一則：一個成功一個衝突，回覆數、稽核、通知都只有一次", async () => {
    const root = await say("fan", "頂層");
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const reply = (await json(await post("other", { content: "違禁回覆", rootId: root, parentId: root }))).commentId;
    const codes = (await Promise.all([decide("mod", reply, "release"), decide("mod", reply, "release")])).map((r) => r.status).sort();
    expect(codes).toEqual([200, 409]);
    expect(await count("SELECT reply_count AS n FROM comments WHERE id=?", root)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_id=? AND action='release'", reply)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM community_notifications WHERE kind='comment_reply'")).toBe(1);
  });

  // 兩個請求是否真的交錯取決於排程，所以多跑幾輪；正確的實作每一輪都過。
  it("同一個操作編號連點放行：只生效一次，第二次什麼都不寫", async () => {
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    for (let round = 1; round <= 4; round++) {
      const root = await say("fan", "頂層 " + round);
      const reply = (await json(await post("other", { content: "違禁回覆 " + round, rootId: root, parentId: root }))).commentId;
      const op = crypto.randomUUID();
      const codes = (await Promise.all([decide("mod", reply, "release", "理由", op), decide("mod", reply, "release", "理由", op)])).map((r) => r.status).sort();
      expect(codes).toEqual([200, 409]);
      expect(await count("SELECT reply_count AS n FROM comments WHERE id=?", root)).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_id=? AND action='release'", reply)).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM community_notifications WHERE kind='comment_reply'")).toBe(round);
    }
  });

  it("同一個操作編號連點移除：回覆數只減一次，移除通知只有一則", async () => {
    for (let round = 1; round <= 3; round++) { // 每輪 fan 留兩則，3 輪剛好在每分鐘 6 則的上限內
      const root = await say("fan", "頂層 " + round);
      const reply = await say("other", "回覆 " + round, { rootId: root, parentId: root });
      await say("fan", "再一則 " + round, { rootId: root, parentId: root });
      expect(await count("SELECT reply_count AS n FROM comments WHERE id=?", root)).toBe(2);
      const op = crypto.randomUUID();
      const codes = (await Promise.all([decide("mod", reply, "remove", "廣告", op), decide("mod", reply, "remove", "廣告", op)])).map((r) => r.status).sort();
      expect(codes).toEqual([200, 409]);
      expect(await count("SELECT reply_count AS n FROM comments WHERE id=?", root)).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_id=? AND action='remove'", reply)).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM community_notifications WHERE kind='comment_removed'")).toBe(round);
    }
  });

  it("移除要理由；留言者收到站內通知；未結檢舉一起結案", async () => {
    const id = await say("fan", "廣告");
    await report("other", id, { reason: "spam" });
    expect((await decide("mod", id, "remove", "")).status).toBe(400);
    expect((await decide("mod", id, "remove", "廣告")).status).toBe(200);
    expect(await env.DB.prepare("SELECT removal_source FROM comments WHERE id=?").bind(id).first()).toEqual({ removal_source: "manual_violation" });
    const note = await env.DB.prepare("SELECT kind, delivered FROM community_notifications WHERE event_key=?").bind("removed:" + id).first();
    expect(note).toEqual({ kind: "comment_removed", delivered: 1 });
    const r = await env.DB.prepare("SELECT resolution FROM comment_reports WHERE comment_id=?").bind(id).first<{ resolution: string }>();
    expect(r!.resolution).toBe("removed");
    expect((await decide("mod", id, "release")).status).toBe(409);
    const q = await json(await SELF.fetch("https://c.test/v1/moderation/comments?tab=removed", { headers: bearer("mod") }));
    expect(q.items[0]).toMatchObject({ id, status: "removed", moderationReason: "廣告", reports: { total: 1, byReason: { spam: 1 } }, author: { handle: testHandle(FAN) } });
  });

  it("駁回檢舉：因檢舉達門檻的標記一併清掉，檢舉結案；留言從頭到尾都公開", async () => {
    await env.DB.prepare("INSERT INTO community_settings VALUES ('commentReportFoldThreshold','1',NULL,1)").run();
    const id = await say("fan", "正常的話");
    expect((await report("other", id, { reason: "abuse" })).status).toBe(200);
    expect((await json(await list("other"))).total).toBe(1);
    expect((await json(await SELF.fetch("https://c.test/v1/moderation/comments?tab=held", { headers: bearer("mod") }))).items[0]).toMatchObject({ id, status: "visible", holdReason: "reports", reports: { total: 1, byReason: { abuse: 1 } } });
    expect((await decide("mod", id, "dismiss", "")).status).toBe(400);
    expect(await json(await decide("mod", id, "dismiss", "沒問題"))).toEqual({ id, status: "visible" });
    expect(await rowOf(id)).toMatchObject({ status: "visible", hold_reason: null });
    expect((await json(await list("other"))).total).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM comment_reports WHERE comment_id=? AND resolution='dismissed'", id)).toBe(1);
  });

  it("尚未結案的檢舉只影響被檢舉的那一則", async () => {
    await env.DB.prepare("INSERT INTO community_settings VALUES ('commentReportFoldThreshold','1',NULL,1), ('commentRemovalThreshold','3',NULL,1), ('commentRemovalWindowDays','30',NULL,1), ('commentRemovalReviewDays','7',NULL,1)").run();
    const reported = await say("fan", "被檢舉的留言");
    expect((await report("other", reported, { reason: "spam" })).status).toBe(200);
    expect(await rowOf(reported)).toMatchObject({ status: "visible", hold_reason: "reports" });
    expect(await rowOf(await say("fan", "同一人下一則留言"))).toMatchObject({ status: "visible", hold_reason: null });
  });

  it("兩次人工移除加一次批次清理不進待審；第三次人工移除才標記後續公開留言", async () => {
    const configure = (key: string, value: number) => env.DB.prepare("INSERT INTO community_settings VALUES (?,?,NULL,1)").bind(key, String(value));
    await env.DB.batch([
      configure("commentRemovalThreshold", 3),
      configure("commentRemovalWindowDays", 30),
      configure("commentRemovalReviewDays", 7),
    ]);
    const manual = await say("fan", "第一則違規");
    const second = await say("fan", "第二則違規");
    const third = await say("fan", "第三則違規");
    const batch = await say("fan", "批次清理");
    expect((await decide("mod", manual, "remove")).status).toBe(200);
    expect((await decide("mod", second, "remove")).status).toBe(200);
    await env.DB.prepare("UPDATE comments SET status='removed', removal_source='system_batch', deleted_at=?1, moderated_at=?1 WHERE id=?2").bind(Date.now(), batch).run();
    const normal = await say("fan", "沒有達到門檻");
    expect(await rowOf(normal)).toMatchObject({ status: "visible", hold_reason: null });

    expect((await decide("mod", third, "remove")).status).toBe(200);
    const queued = await say("fan", "達到門檻後的留言");
    expect(await rowOf(queued)).toMatchObject({ status: "visible", hold_reason: "recent_removal" });
    expect((await json(await list("other"))).comments).toContainEqual(expect.objectContaining({ commentId: queued, status: "visible" }));
    const queue = await json(await SELF.fetch("https://c.test/v1/moderation/comments?tab=held&reason=recent_removal", { headers: bearer("mod") }));
    expect(queue.items.map((item: { id: string }) => item.id)).toEqual([queued]);
    const metrics = await (await SELF.fetch("https://c.test/metrics")).text();
    expect(metrics).toContain('hearthroom_comment_removal_review_total{reason="recent_removals",outcome="success"} 1');
    expect(metrics).toContain('hearthroom_comment_removal_review_total{reason="none",outcome="success"} 5');
  });

  it("AI 只能放行或標記；移除、禁言、改設定 403 且什麼都不寫", async () => {
    const id = await say("fan", "看起來可疑");
    expect((await decide("agent", id, "remove")).status).toBe(403);
    expect((await env.DB.prepare("SELECT status FROM comments WHERE id=?").bind(id).first<{ status: string }>())!.status).toBe("visible");
    expect(await json(await decide("agent", id, "flag", "疑似廣告"))).toEqual({ id, status: "visible" });
    expect((await json(await list("other"))).total).toBe(1);
    const q = await json(await SELF.fetch("https://c.test/v1/moderation/comments?tab=held", { headers: bearer("mod") }));
    expect(q.items[0]).toMatchObject({ id, status: "visible", suggestedBy: "ai", holdReason: "ai" });
    const a = await env.DB.prepare("SELECT actor_kind FROM audit_log WHERE subject_id=? AND action='flag'").bind(id).first<{ actor_kind: string }>();
    expect(a!.actor_kind).toBe("ai");
    const handle = (await json(await list("mod"))).comments[0]?.handle ?? testHandle(FAN);
    const mute = await SELF.fetch(`https://c.test/v1/moderation/members/${handle}/comment-mute`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("agent") }, body: JSON.stringify({ days: 7, reason: "x", operationId: crypto.randomUUID() }) });
    expect(mute.status).toBe(403);
    expect((await json(mute)).error).toBe("agent_not_allowed");
    const settings = await SELF.fetch("https://c.test/v1/moderation/settings", { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("agent") }, body: JSON.stringify({ settings: { commentMaxLinks: 1 }, operationId: crypto.randomUUID() }) });
    expect(settings.status).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM community_settings")).toBe(0);
    const metrics = await (await SELF.fetch("https://c.test/metrics")).text();
    expect(metrics).toContain('hearthroom_comment_moderation_total{action="remove",outcome="denied"} 1');
  });

  it("不能處理自己的留言；非審核人 403", async () => {
    const id = await say("mod", "我自己的");
    expect((await decide("mod", id, "remove", "x")).status).toBe(403);
    expect((await decide("fan", id, "remove", "x")).status).toBe(403);
  });
});

describe("禁言與關鍵詞", () => {
  it("禁言 7 天後不能留言；解除後可以；兩次都有稽核", async () => {
    const handle = testHandle(FAN);
    await say("fan", "先說一句");
    const put = await SELF.fetch(`https://c.test/v1/moderation/members/${handle}/comment-mute`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("mod") }, body: JSON.stringify({ days: 7, reason: "洗版", operationId: crypto.randomUUID() }) });
    expect(put.status).toBe(200);
    expect((await post("fan", { content: "還能說？" })).status).toBe(403);
    const delRes = await SELF.fetch(`https://c.test/v1/moderation/members/${handle}/comment-mute`, { method: "DELETE", headers: { "Content-Type": "application/json", ...bearer("mod") }, body: JSON.stringify({ reason: "誤判", operationId: crypto.randomUUID() }) });
    expect(delRes.status).toBe(204);
    expect((await post("fan", { content: "恢復了" })).status).toBe(201);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='member'").first<{ n: number }>();
    expect(n!.n).toBe(2);
  });

  it("關鍵詞新增後立刻生效", async () => {
    const add = await SELF.fetch("https://c.test/v1/moderation/comment-keywords", { method: "POST", headers: { "Content-Type": "application/json", ...bearer("mod") }, body: JSON.stringify({ pattern: "代儲", operationId: crypto.randomUUID() }) });
    expect(add.status).toBe(200);
    const body = await json(await post("fan", { content: "有人要代儲嗎" }));
    expect(body.status).toBe("visible");
    expect(await rowOf(body.commentId)).toMatchObject({ hold_reason: "keyword" });
  });
});

describe("運營設定", () => {
  it("只有應用管理員能改；別的審核人只讀", async () => {
    upstream.fetchCommunityStatus = async (_env, token) => ({ admin: token === "mod", featuredUsed: 0, featuredQuota: 50 });
    identities({ "author-token": AUTHOR, fan: FAN, other: OTHER, mod: MOD, mod2: MOD2 });
    await makeReviewer(MOD2);
    const settings = { commentMaxLinks: 1, commentRemovalThreshold: 3, commentRemovalWindowDays: 30, commentRemovalReviewDays: 7 };
    const put = (token: string, patch = settings) => SELF.fetch("https://c.test/v1/moderation/settings", { method: "PUT", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify({ settings: patch, operationId: crypto.randomUUID() }) });
    expect((await put("mod2")).status).toBe(403);
    expect((await put("mod", { ...settings, commentRemovalThreshold: 0 })).status).toBe(400);
    expect((await put("mod")).status).toBe(200);
    const read = await json(await SELF.fetch("https://c.test/v1/moderation/settings", { headers: bearer("mod2") }));
    expect(read).toEqual({
      settings: {
        commentNewAccountDays: null,
        commentReportFoldThreshold: null,
        memberBlockLimit: null,
        roomReportDailyLimit: null,
        roomReportEvidenceLimit: null,
        roomReportEvidenceMaxDays: null,
        ...settings,
      },
      canEdit: false,
    });
  });
});

describe("統計與指標", () => {
  it("統計算得出待審與處理時間；/metrics 有固定標籤", async () => {
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const id = (await json(await post("fan", { content: "違禁" }))).commentId;
    let s = await json(await SELF.fetch("https://c.test/v1/moderation/comments/stats", { headers: bearer("mod") }));
    expect(s.held).toBe(1);
    expect(s.holdReasons7d.keyword).toBe(1);
    await decide("mod", id, "release");
    s = await json(await SELF.fetch("https://c.test/v1/moderation/comments/stats", { headers: bearer("mod") }));
    expect(s.held).toBe(0);
    expect(s.medianHandleMs7d).toBeGreaterThanOrEqual(0);
    const metrics = await (await SELF.fetch("https://c.test/metrics")).text();
    expect(metrics).toContain('hearthroom_comment_moderation_total{action="flag",outcome="success"} 1');
    expect(metrics).toContain('hearthroom_comment_moderation_total{action="release",outcome="success"} 1');
  });

  it("標記率：近 7 天新留言中曾被標記的比例（放行過的也算）；近 7 天檢舉數", async () => {
    const stats = async () => json(await SELF.fetch("https://c.test/v1/moderation/comments/stats", { headers: bearer("mod") }));
    expect(await stats()).toMatchObject({ holdRate7d: null, reports7d: 0 });
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const released = (await json(await post("fan", { content: "違禁一" }))).commentId;
    await decide("mod", released, "release"); // 放行後 hold_reason 清空，仍算曾被標記
    const plain = await say("fan", "普通");
    const old = (await json(await post("fan", { content: "違禁二" }))).commentId;
    await env.DB.prepare("UPDATE comments SET created_at = ? WHERE id = ?").bind(Date.now() - 8 * 86_400_000, old).run();
    expect((await report("other", plain, { reason: "spam" })).status).toBe(200);
    expect((await report("mod", plain, { reason: "abuse" })).status).toBe(200);
    await env.DB.prepare("UPDATE comment_reports SET created_at = ? WHERE reporter_member_id = (SELECT member_id FROM member_identities WHERE external_id = ?)").bind(Date.now() - 8 * 86_400_000, String(MOD)).run();
    expect(await stats()).toMatchObject({ holdRate7d: 0.5, reports7d: 1 });
  });

  it("AI 對已移除的留言再標記一次：已移除分頁不顯示 AI 建議，留著原本的原因", async () => {
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const id = (await json(await post("fan", { content: "違禁" }))).commentId;
    expect((await decide("mod", id, "remove", "廣告")).status).toBe(200);
    expect((await decide("agent", id, "flag", "像是廣告")).status).toBe(200);
    expect((await queue("removed"))[0]).toMatchObject({ id, holdReason: "keyword", suggestedBy: null, moderationReason: "廣告" });
  });

  it("標記率：AI 對已移除的留言再標記一次，不算被標記", async () => {
    const stats = async () => json(await SELF.fetch("https://c.test/v1/moderation/comments/stats", { headers: bearer("mod") }));
    const id = await say("fan", "普通");
    expect((await decide("mod", id, "remove")).status).toBe(200);
    expect((await decide("agent", id, "flag")).status).toBe(200);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_id = ? AND action = 'flag'", id)).toBe(1);
    expect((await stats()).holdRate7d).toBe(0);
  });
});

const del = (token: string, id: string) => SELF.fetch(`https://c.test/v1/comments/${id}`, { method: "DELETE", headers: bearer(token) });
const queue = async (tab: string) => (await json(await SELF.fetch(`https://c.test/v1/moderation/comments?tab=${tab}`, { headers: bearer("mod") }))).items as any[];
const rowOf = (id: string) => env.DB.prepare("SELECT status, deleted_at, hold_reason, moderation_reason FROM comments WHERE id=?").bind(id).first<any>();

describe("留言廣告詞", () => {
  const addKeyword = (pattern: string, category: string) =>
    SELF.fetch("https://c.test/v1/moderation/comment-keywords", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer("mod") },
      body: JSON.stringify({ pattern, category, operationId: crypto.randomUUID() }),
    });
  const replies = (root: string, token?: string) =>
    SELF.fetch(`https://c.test/v1/cards/${cardId}/comments/${root}/replies`, { headers: token ? bearer(token) : {} });

  it("比對等價的關鍵詞不能同時在一般與廣告詞類別", async () => {
    expect((await addKeyword("Synthetic Ads", "general")).status).toBe(200);
    const conflict = await addKeyword("ＳＹＮＴＨＥＴＩＣ ＡＤＳ", "advertising");
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toMatchObject({ error: "comment_keyword_category_conflict" });
    const visible = await say("fan", "Synthetic Ads");
    expect(await rowOf(visible)).toMatchObject({ status: "visible", hold_reason: "keyword" });
  });

  it("廣告詞的留言及回覆僅作者可讀，放行才公開並增加一次回覆數", async () => {
    await addKeyword("測試廣告", "advertising");
    const root = await say("other", "公開根留言");
    const hiddenTop = await say("fan", "測試廣告主文");
    const hiddenReply = await say("fan", "測試廣告回覆", { rootId: root, parentId: root });

    const other = await json(await list("other"));
    expect(other.total).toBe(1);
    expect(other.comments.map((c: { commentId: string }) => c.commentId)).toEqual([root]);
    expect(other.comments[0].replyCount).toBe(0);
    expect((await json(await replies(root, "other"))).replies).toEqual([]);
    const own = await json(await list("fan"));
    expect(own.comments.map((c: { commentId: string }) => c.commentId)).toContain(hiddenTop);
    expect((await json(await replies(root, "fan"))).replies).toEqual([
      expect.objectContaining({ commentId: hiddenReply, status: "visible" }),
    ]);
    expect((await report("other", hiddenTop, { reason: "spam" })).status).toBe(404);
    expect((await queue("held")).map((r) => [r.id, r.holdReason])).toEqual(expect.arrayContaining([
      [hiddenTop, "advertising_keyword"], [hiddenReply, "advertising_keyword"],
    ]));

    const outcomes = await Promise.all([decide("mod", hiddenReply, "release"), decide("mod", hiddenReply, "release")]);
    expect(outcomes.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await json(await list("other"))).comments[0].replyCount).toBe(1);
    expect((await json(await replies(root, "other"))).replies.map((r: { commentId: string }) => r.commentId)).toEqual([hiddenReply]);
    expect(await count("SELECT COUNT(*) AS n FROM community_notifications WHERE kind='comment_reply'")).toBe(1);
  });

  it("本人刪除與放行同時送出時，公開回覆數仍正確", async () => {
    await addKeyword("測試廣告", "advertising");
    const root = await say("other", "公開留言");
    const reply = await say("fan", "測試廣告回覆", { rootId: root });
    const remove = () => SELF.fetch(`https://c.test/v1/comments/${reply}`, { method: "DELETE", headers: bearer("fan") });
    const [release, deletion] = await Promise.all([decide("mod", reply, "release"), remove()]);
    expect([200, 404, 409]).toContain(release.status);
    expect([204, 409]).toContain(deletion.status);
    if (deletion.status === 409) expect((await remove()).status).toBe(204);
    expect((await json(await list("other"))).comments[0].replyCount).toBe(0);
    expect(await rowOf(reply)).toMatchObject({ status: "deleted" });
  });

  it("聯絡方式照常公開，放行扣除廣告詞命中，第三次有效命中才禁言", async () => {
    await addKeyword("測試廣告", "advertising");
    const contact = await say("fan", "VX 12345678");
    expect(await rowOf(contact)).toMatchObject({ status: "visible", hold_reason: "contact_info" });
    const falsePositive = await say("fan", "測試廣告誤判");
    const second = await say("fan", "測試廣告一");
    expect((await decide("mod", falsePositive, "release")).status).toBe(200);
    await say("fan", "測試廣告二");
    expect(await count("SELECT COUNT(*) AS n FROM comment_mutes")).toBe(0);

    const beforeMute = Date.now();
    const third = await post("fan", { content: "測試廣告三" });
    expect(third.status).toBe(201);
    const muted = await post("fan", { content: "下一則" });
    expect(muted.status).toBe(403);
    const until = (await json(muted)).until;
    expect(until).toBeGreaterThanOrEqual(beforeMute + 7 * 86_400_000);
    expect(until).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000);
    expect((await queue("held")).find((r) => r.id === second).author.mutedUntil).toBe(until);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='member' AND actor_kind='system' AND action='mute'")).toBe(1);
    const unmute = await SELF.fetch(`https://c.test/v1/moderation/members/${testHandle(FAN)}/comment-mute`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...bearer("mod") },
      body: JSON.stringify({ reason: "已確認誤判", operationId: crypto.randomUUID() }),
    });
    expect(unmute.status).toBe(204);
    expect((await queue("held")).find((r) => r.id === second).author.mutedUntil).toBe(false);
    expect((await post("fan", { content: "解除禁言後的留言" })).status).toBe(201);
  });
});

describe("AI 審核帳號只有留言審核的權限", () => {
  it("不能刪別人的留言；看留言時也沒有刪除鍵", async () => {
    const id = await say("fan", "普通留言");
    expect((await json(await list("agent"))).comments[0].canDelete).toBe(false);
    const res = await del("agent", id);
    expect(res.status).toBe(403);
    expect(await rowOf(id)).toMatchObject({ status: "visible", deleted_at: null });
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_id=?", id)).toBe(0);
  });

  it("不能領卡片審核、蓋章、看卡片審核佇列與案件；留言審核照常放行、標記", async () => {
    const agentPost = (path: string, body: unknown) => SELF.fetch(`https://c.test${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...bearer("agent") }, body: JSON.stringify(body) });
    for (const res of [
      await agentPost("/v1/review/s-1/claim", {}),
      await agentPost("/v1/review/s-1/stamp", { verdict: "approve", note: "", generation: "g" }),
      await SELF.fetch("https://c.test/v1/review/queue", { headers: bearer("agent") }),
      await SELF.fetch("https://c.test/v1/moderation/cases", { headers: bearer("agent") }),
    ]) {
      expect(res.status).toBe(403);
      expect((await json(res)).error).toBe("agent_not_allowed");
    }
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const held = (await json(await post("fan", { content: "違禁" }))).commentId;
    expect((await decide("agent", held, "release")).status).toBe(200);
    const id = await say("fan", "看起來可疑");
    expect((await decide("agent", id, "flag", "疑似廣告")).status).toBe(200);
    expect((await SELF.fetch("https://c.test/v1/review/queue", { headers: bearer("mod") })).status).toBe(200);
  });
});

describe("AI 的建議只在待審時出現", () => {
  it("AI 標記一則已經被規則標記的留言：待審佇列看得到 AI 建議與理由，原本的標記原因保留", async () => {
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const id = (await json(await post("fan", { content: "違禁" }))).commentId;
    expect(await json(await decide("agent", id, "flag", "像是廣告"))).toEqual({ id, status: "visible" });
    expect((await queue("held"))[0]).toMatchObject({ id, holdReason: "keyword", suggestedBy: "ai", moderationReason: "像是廣告" });
  });

  it("AI 標記後被放行，之後又因檢舉達門檻被標記：不再顯示 AI 建議；放行與駁回都清掉標記原因", async () => {
    const id = await say("fan", "正常的話");
    await decide("agent", id, "flag", "疑似廣告");
    expect((await decide("mod", id, "release")).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ status: "visible", hold_reason: null, moderation_reason: null });
    await env.DB.prepare("INSERT INTO community_settings VALUES ('commentReportFoldThreshold','1',NULL,1)").run();
    expect((await report("other", id, { reason: "spam" })).status).toBe(200);
    expect((await queue("held"))[0]).toMatchObject({ id, holdReason: "reports", suggestedBy: null, moderationReason: null });
    expect((await decide("mod", id, "dismiss", "沒問題")).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ status: "visible", hold_reason: null, moderation_reason: null });
  });
});

describe("留言被刪掉時檢舉一起結案", () => {
  it("留言者刪掉被檢舉的頂層：頂層與回覆的檢舉都結案，統計不再算它們", async () => {
    const root = await say("fan", "頂層");
    const reply = await say("author-token", "回覆", { rootId: root });
    await report("other", root, { reason: "spam" });
    await report("other", reply, { reason: "abuse" });
    expect((await json(await SELF.fetch("https://c.test/v1/moderation/comments/stats", { headers: bearer("mod") }))).openReports).toBe(2);
    expect((await del("fan", root)).status).toBe(204);
    expect(await count("SELECT COUNT(*) AS n FROM comment_reports WHERE resolved_at IS NOT NULL AND resolution='deleted'")).toBe(2);
    expect((await json(await SELF.fetch("https://c.test/v1/moderation/comments/stats", { headers: bearer("mod") }))).openReports).toBe(0);
  });

  it("統計只算還看得到的留言上的未結檢舉", async () => {
    const id = await say("fan", "留言");
    await report("other", id, { reason: "spam" });
    await env.DB.prepare("UPDATE comments SET status='removed', deleted_at=1 WHERE id=?").bind(id).run();
    expect((await json(await SELF.fetch("https://c.test/v1/moderation/comments/stats", { headers: bearer("mod") }))).openReports).toBe(0);
  });
});

describe("刪除只生效一次", () => {
  // 後到的那一個若在刪除完成後才讀，看到的是「已經不在」（404）；真的交錯時是衝突（409）。兩種都不能是 500。
  it("兩個請求同時刪同一則回覆：一個成功、另一個回已不在或衝突，回覆數只減一次、稽核只有一筆", async () => {
    for (let round = 1; round <= 3; round++) {
      const root = await say("fan", "頂層 " + round);
      const reply = await say("other", "回覆 " + round, { rootId: root });
      await say("author-token", "再一則 " + round, { rootId: root });
      const codes = (await Promise.all([del("mod", reply), del("mod", reply)])).map((r) => r.status).sort();
      expect(codes[0]).toBe(204);
      expect([404, 409]).toContain(codes[1]);
      expect(await count("SELECT reply_count AS n FROM comments WHERE id=?", root)).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_id=?", reply)).toBe(1);
    }
  });
});

describe("被標記的回覆的通知", () => {
  it("發表時就通知；放行不再通知第二次", async () => {
    const root = await say("fan", "頂層");
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const reply = (await json(await post("other", { content: "違禁回覆", rootId: root, parentId: root }))).commentId;
    const created = await count("SELECT created_at AS n FROM comments WHERE id=?", reply);
    expect(await count("SELECT created_at AS n FROM community_notifications WHERE kind='comment_reply'")).toBe(created);
    await decide("mod", reply, "release");
    expect(await count("SELECT COUNT(*) AS n FROM community_notifications WHERE kind='comment_reply'")).toBe(1);
  });
});

describe("禁言的回應帶到期時間", () => {
  it("限期禁言回到期時間；永久禁言回 null", async () => {
    const handle = testHandle(FAN);
    const mute = (days: number | null) => SELF.fetch(`https://c.test/v1/moderation/members/${handle}/comment-mute`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("mod") }, body: JSON.stringify({ days, reason: "洗版", operationId: crypto.randomUUID() }) });
    const until = (await json(await mute(7))).until as number;
    let res = await post("fan", { content: "還能說？" });
    expect(res.status).toBe(403);
    expect(await json(res)).toEqual({ error: "comment_muted", until });
    await mute(null);
    res = await post("fan", { content: "還能說？" });
    expect(await json(res)).toEqual({ error: "comment_muted", until: null });
  });
});

describe("留言列表告訴被禁言的人", () => {
  it("被禁言的本人在列表上拿到到期時間（永久是 null）；別人與訪客沒有這個欄位", async () => {
    const handle = testHandle(FAN);
    const mute = (days: number | null) => SELF.fetch(`https://c.test/v1/moderation/members/${handle}/comment-mute`, { method: "PUT", headers: { "Content-Type": "application/json", ...bearer("mod") }, body: JSON.stringify({ days, reason: "洗版", operationId: crypto.randomUUID() }) });
    expect("mutedUntil" in (await json(await list("fan")))).toBe(false);
    const until = (await json(await mute(7))).until as number;
    expect((await json(await list("fan"))).mutedUntil).toBe(until);
    expect("mutedUntil" in (await json(await list("other")))).toBe(false);
    expect("mutedUntil" in (await json(await list("other")))).toBe(false);
    await mute(null);
    expect((await json(await list("fan"))).mutedUntil).toBeNull();
  });
});

describe("待審分頁", () => {
  it("依原因篩選；不認得的原因 400", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)"),
      env.DB.prepare("INSERT INTO community_settings VALUES ('commentMaxLinks','0',NULL,1)"),
    ]);
    const keyword = await say("fan", "違禁");
    const links = await say("fan", "看 https://a.test");
    const ids = async (q: string) => ((await json(await SELF.fetch(`https://c.test/v1/moderation/comments?tab=held${q}`, { headers: bearer("mod") }))).items as any[]).map((i) => i.id).sort();
    expect(await ids("")).toEqual([keyword, links].sort());
    expect(await ids("&reason=keyword")).toEqual([keyword]);
    expect(await ids("&reason=too_many_links")).toEqual([links]);
    expect((await SELF.fetch("https://c.test/v1/moderation/comments?tab=held&reason=duplicate", { headers: bearer("mod") })).status).toBe(400);
  });

  it("有標記又被檢舉的留言只在待審出現，被檢舉分頁不重複列", async () => {
    await env.DB.prepare("INSERT INTO comment_keywords (id, pattern, created_by, created_at) VALUES ('k1','違禁','test',1)").run();
    const flagged = await say("fan", "違禁");
    const plain = await say("fan", "普通");
    await report("other", flagged, { reason: "spam" });
    await report("other", plain, { reason: "spam" });
    expect((await queue("held")).map((i) => i.id)).toEqual([flagged]);
    expect((await queue("reported")).map((i) => i.id)).toEqual([plain]);
  });
});

describe("帳號留言批次移除", () => {
  const bulk = (handle: string, token: string, body?: Record<string, unknown>) =>
    SELF.fetch(`https://c.test/v1/moderation/members/${handle}/comment-bulk-remove`, {
      method: body ? "POST" : "GET",
      headers: { ...bearer(token), "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });

  it("預覽、重新計數、整批禁言及移除；同操作重送回原結果", async () => {
    const handle = testHandle(FAN);
    const root = await say("other", "保留頂層");
    const first = await say("fan", "廣告回覆", { rootId: root, parentId: root });
    await say("other", "保留回覆", { rootId: root, parentId: root });
    const second = await say("fan", "廣告主文");
    const deleted = await say("fan", "自刪留言");
    await env.DB.prepare("UPDATE comments SET status='deleted', deleted_at=? WHERE id=?").bind(Date.now(), deleted).run();
    await report("other", second, { reason: "spam" });
    const preview = await bulk(handle, "mod");
    expect(preview.status).toBe(200);
    expect(await json(preview)).toMatchObject({ total: 2, replies: 1, cards: 1, posts: 0, workshops: 0, mutedUntil: false });
    await say("fan", "預覽後新增");
    const body = { days: 7, reason: "廣告", operationId: crypto.randomUUID() };
    const responses = await Promise.all([bulk(handle, "mod", body), bulk(handle, "mod", body)]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    const result = await json(responses[0]);
    expect(result).toMatchObject({ removed: 3, until: expect.any(Number) });
    expect(await json(responses[1])).toEqual(result);
    expect(await count("SELECT reply_count AS n FROM comments WHERE id=?", root)).toBe(1);
    expect(await env.DB.prepare("SELECT status, removal_source FROM comments WHERE id=?").bind(first).first())
      .toEqual({ status: "removed", removal_source: "system_batch" });
    expect(await rowOf(deleted)).toMatchObject({ status: "deleted" });
    expect(await count("SELECT COUNT(*) AS n FROM comment_reports WHERE comment_id=? AND resolution='removed'", second)).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE subject_kind='comment' AND action='remove'")).toBe(3);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action='comment_bulk_remove'")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM reward_event_outbox WHERE type='comment_removed'")).toBe(3);
    const notes = await json(await SELF.fetch("https://c.test/v1/me/community/notifications", { headers: bearer("fan") }));
    expect(notes.items.filter((n: { kind: string }) => n.kind === "comment_removed")).toEqual([
      expect.objectContaining({ extra: { count: 3, reason: "廣告" } }),
    ]);
    expect((await post("fan", { content: "禁言後不能留言" })).status).toBe(403);
    expect(await json(await bulk(handle, "mod"))).toMatchObject({ total: 0, mutedUntil: result.until });
    expect((await bulk(handle, "mod", { ...body, operationId: crypto.randomUUID() })).status).toBe(409);

    const metrics = await (await SELF.fetch("https://c.test/metrics")).text();
    expect(metrics).toContain('hearthroom_comment_moderation_total{action="bulk_remove",outcome="success"} 1');
    expect(metrics).toContain('hearthroom_comment_bulk_removed_total{operation="bulk_remove",outcome="success"} 3');
  });

  it("保留收回的卡片留言及不可公開的工坊留言", async () => {
    const visible = await say("fan", "公開卡片");
    await env.DB.prepare(`INSERT INTO cards (id,source_role_id,provider,author_num_id,registered_at,last_synced_at,status)
      VALUES (490003,'private-fixture','arkolink',10001,1,1,'unshared')`).run();
    await env.DB.prepare(`INSERT INTO workshop_policies(provider,work_id,card_id,allow_new,consent_version,revision,updated_at)
      VALUES('arkolink','work-1',?,1,2,1,1)`).bind(cardId).run();
    await env.DB.prepare(`INSERT INTO workshops(id,card_id,provider,work_id,source_role_id,author_num_id,
      version_no,moderation_state,owner_state,created_at,updated_at)
      VALUES ('public-ws',?1,'arkolink','work-1','role-1',10001,1,'approved','visible',1,1),
        ('hidden-ws',?1,'arkolink','work-1','role-1',10001,1,'approved','hidden_by_owner',1,1)`).bind(cardId).run();
    await env.DB.prepare(`INSERT INTO comments(id,card_id,workshop_id,member_id,content,created_at) VALUES
      ('withdrawn',490003,NULL,'member-20001','收回卡片舊留言',1),
      ('public-workshop',0,'public-ws','member-20001','公開工坊留言',1),
      ('hidden-workshop',0,'hidden-ws','member-20001','隱藏工坊舊留言',1)`).run();
    expect(await json(await bulk(testHandle(FAN), "mod"))).toMatchObject({ total: 2, cards: 1, workshops: 1 });
    expect(await json(await bulk(testHandle(FAN), "mod", { days: 7, reason: "廣告", operationId: crypto.randomUUID() }))).toMatchObject({ removed: 2 });
    expect(await rowOf(visible)).toMatchObject({ status: "removed" });
    expect(await rowOf("public-workshop")).toMatchObject({ status: "removed" });
    expect(await rowOf("hidden-workshop")).toMatchObject({ status: "visible" });
    expect(await rowOf("withdrawn")).toMatchObject({ status: "visible" });
  });

  it("JSON null 不是批次命令", async () => {
    const res = await SELF.fetch(`https://c.test/v1/moderation/members/${testHandle(FAN)}/comment-bulk-remove`, {
      method: "POST", headers: { ...bearer("mod"), "Content-Type": "application/json" }, body: "null",
    });
    expect(res.status).toBe(400);
  });

  it("禁止 AI、非審核人及對自己執行；批次失敗回滾所有寫入", async () => {
    const comment = await say("fan", "公開留言");
    const handle = testHandle(FAN);
    const body = { days: null, reason: "廣告", operationId: crypto.randomUUID() };
    for (const [target, token] of [[handle, "agent"], [handle, "other"], [testHandle(MOD), "mod"]]) {
      expect((await bulk(target, token)).status).toBe(403);
      expect((await bulk(target, token, body)).status).toBe(403);
    }
    expect((await bulk(handle, "mod", { ...body, reason: " " })).status).toBe(400);
    await env.DB.prepare("CREATE TRIGGER test_bulk_failure BEFORE INSERT ON community_notifications BEGIN SELECT RAISE(ABORT,'test transaction failure'); END").run();
    try {
      expect((await bulk(handle, "mod", body)).status).toBe(500);
    } finally {
      await env.DB.prepare("DROP TRIGGER test_bulk_failure").run();
    }
    expect(await rowOf(comment)).toMatchObject({ status: "visible" });
    expect(await count("SELECT COUNT(*) AS n FROM comment_mutes")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM audit_log WHERE action IN ('comment_bulk_remove','remove')")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM reward_event_outbox WHERE type='comment_removed'")).toBe(0);
    expect(await json(await bulk(handle, "mod", body))).toEqual({ removed: 1, until: null });
  });
});
