import {legacyPolicyFixture} from './work-policy-fixture';
import worker from "../src/index";
import { SELF, env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ratingBody, bearer, identities, makeReviewer, resetDb, restoreUpstream, reviewOff, reviewOn, reviewUpstream, rolesOnMainSite } from "./helpers";
import { CLAIM_TTL_MS, statusAmong, unhold } from "../src/review";

// 冷凍並討論（審核員 2026-11-08）：先把一張卡擋下來討論。冷凍中誰都不能通過或駁回，
// 任何審核員都能解凍（D-20261222-26）：解別人的要寫理由，並通知原冷凍人；管理員設的也一樣。
// 冷凍掛在卡上：作者重送新版本照樣冷凍。
const AUTHOR = 10001, REVIEWER_A = 20001, REVIEWER_B = 20002, MANAGER = 20003;

beforeEach(async () => {
  await resetDb();legacyPolicyFixture();
  identities({ "author-token": AUTHOR, "rev-a": REVIEWER_A, "rev-b": REVIEWER_B, "mgr": MANAGER });
  rolesOnMainSite({ roleId: "role-1", authorNumId: AUTHOR });
  reviewUpstream();
  reviewOn();
  await makeReviewer(REVIEWER_A);
  await makeReviewer(REVIEWER_B);
  const mgr = await makeReviewer(MANAGER);
  await env.DB.prepare("UPDATE reviewers SET role='manager' WHERE member_id=?").bind(mgr).run();
});
afterEach(() => { restoreUpstream(); reviewOff(); });

const submit = async () => {
  const pending = await env.DB.prepare("SELECT v.operation_id FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id WHERE v.source_role_id='role-1' AND s.status='pending'").first<{ operation_id: string }>();
  return SELF.fetch("https://c.test/v1/cards", { method: "POST", headers: { "Content-Type": "application/json", ...bearer("author-token") }, body: JSON.stringify({ roleId: "role-1", ...ratingBody(false), operationId: pending?.operation_id ?? crypto.randomUUID() }) });
};
const queue = async (token: string) => ((await (await SELF.fetch("https://c.test/v1/review/queue", { headers: bearer(token) })).json()) as { items: any[] }).items;
const generations = new Map<string, string>();
const act = async (id: string, action: string, token: string, body?: unknown) => {
  const res = await SELF.fetch(`https://c.test/v1/review/${id}/${action}`, { method: "POST", headers: { "Content-Type": "application/json", ...bearer(token) }, body: JSON.stringify({ ...((body ?? {}) as object), ...(action === "claim" ? {} : { generation: generations.get(id + token) }) }) });
  if (action === "claim" && res.ok) generations.set(id + token, ((await res.clone().json()) as any).generation);
  return res;
};
const code = async (res: Response) => ((await res.json()) as any).error;
const detail = async (id: string, token: string) => SELF.fetch(`https://c.test/v1/review/${id}/detail`, { headers: bearer(token) });
const pendingId = async () => (await queue("rev-a"))[0].id as string;
const freeze = async (token = "rev-a", reason?: string) => {
  await submit();
  const id = await pendingId();
  expect((await act(id, "claim", token)).status).toBe(200);
  expect((await act(id, "hold", token, { reason })).status).toBe(200);
  return id;
};
/** 解凍都要指明是哪一次冷凍；預設是現在這一次。 */
const heldAt = async () => (await env.DB.prepare("SELECT created_at FROM review_holds").first<{ created_at: number }>())!.created_at;
const release = async (id: string, token: string, reason?: string, at?: number) => act(id, "unhold", token, { reason, heldAt: at ?? await heldAt() });
const notices = async () => (await env.DB.prepare("SELECT member_id, actor_id, path, extra FROM community_notifications WHERE kind='review_hold_released'").all<{ member_id: string; actor_id: string; path: string; extra: string }>()).results;
const releases = async () => (await env.DB.prepare("SELECT actor_member_id AS actor, reason FROM audit_log WHERE subject_kind='review_hold' AND action='release'").all<{ actor: string; reason: string }>()).results;
const metric = async (operation: string, outcome: string) =>
  (await env.DB.prepare("SELECT value FROM ops_metrics WHERE metric='review_hold' AND operation=? AND outcome=?").bind(operation, outcome).first<{ value: number }>())?.value ?? 0;

describe("冷凍並討論", () => {
  it("冷凍中誰都不能通過或駁回，冷凍人自己也不行", async () => {
    const id = await freeze();
    // 冷凍後放回領取：別人領得到、讀得到，一起討論
    expect((await act(id, "claim", "rev-b")).status).toBe(200);
    expect((await detail(id, "rev-b")).status).toBe(200);
    const approve = await act(id, "stamp", "rev-b", { verdict: "approve" });
    expect(approve.status).toBe(409);
    expect(await code(approve)).toBe("review_held");
    const reject = await act(id, "stamp", "rev-b", { verdict: "reject", note: "不行" });
    expect(reject.status).toBe(409);
    expect(await code(reject)).toBe("review_held");
    await act(id, "release", "rev-b");
    await act(id, "claim", "rev-a");
    expect(await code(await act(id, "stamp", "rev-a", { verdict: "approve" }))).toBe("review_held");
    const row = await env.DB.prepare("SELECT status FROM review_submissions WHERE id=?").bind(id).first<{ status: string }>();
    expect(row!.status).toBe("pending");
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM review_stamps").first<{ n: number }>())!.n).toBe(0);
  });

  it("資料庫也擋：繞過程式直接寫審核章會失敗", async () => {
    const id = await freeze();
    await act(id, "claim", "rev-b");
    const s = (await env.DB.prepare("SELECT claimed_by, claim_generation FROM review_submissions WHERE id=?").bind(id).first<{ claimed_by: string; claim_generation: string }>())!;
    await expect(env.DB.prepare("INSERT INTO review_stamps (submission_id, member_id, verdict, note, created_at, claim_generation) VALUES (?, ?, 'approve', '', ?, ?)")
      .bind(id, s.claimed_by, Date.now(), s.claim_generation).run()).rejects.toThrow(/review_held/);
  });

  it("要先領著才能冷凍；已經冷凍的不能再冷凍", async () => {
    await submit();
    const id = await pendingId();
    const unclaimed = await act(id, "hold", "rev-a");
    expect(unclaimed.status).toBe(409);
    // 跟蓋章同一道門：沒領就沒有領取代號
    expect(await code(unclaimed)).toBe("claim changed");
    // 領過又放回、拿舊代號來也不行
    await act(id, "claim", "rev-a");
    await act(id, "release", "rev-a");
    expect(await code(await act(id, "hold", "rev-a"))).toBe("claim this submission first");
    expect(await env.DB.prepare("SELECT 1 FROM review_holds").first()).toBeNull();
    await act(id, "claim", "rev-a");
    expect((await act(id, "hold", "rev-a")).status).toBe(200);
    await act(id, "claim", "rev-b");
    expect(await code(await act(id, "hold", "rev-b"))).toBe("review_already_held");
  });

  it("冷凍人自己解凍：不必先領，也不必寫理由，不發通知", async () => {
    const id = await freeze();
    await act(id, "claim", "rev-b");
    // 冷凍人沒領（單子正被 B 領著）也能解凍
    expect((await release(id, "rev-a")).status).toBe(200);
    expect((await act(id, "stamp", "rev-b", { verdict: "approve" })).status).toBe(200);
    expect(await notices()).toEqual([]);
    expect(await metric("hold", "success")).toBe(1);
    expect(await metric("release", "success")).toBe(1);
  });

  it("一般審核員能解別人的冷凍，要寫理由；原冷凍人收到通知", async () => {
    const id = await freeze("rev-a", "人設疑似取自別張卡");
    const noReason = await release(id, "rev-b", "  ");
    expect(noReason.status).toBe(400);
    expect(await code(noReason)).toBe("review_hold_reason_required");
    expect(await env.DB.prepare("SELECT 1 FROM review_holds").first()).not.toBeNull();
    expect((await release(id, "rev-b", "已確認是原創")).status).toBe(200);
    expect(await env.DB.prepare("SELECT 1 FROM review_holds").first()).toBeNull();
    const sent = await notices();
    expect(sent).toEqual([{ member_id: `member-${REVIEWER_A}`, actor_id: `member-${REVIEWER_B}`, path: `/review/${id}`, extra: JSON.stringify({ reason: "已確認是原創" }) }]);
    const audit = await env.DB.prepare("SELECT action, reason FROM audit_log WHERE subject_kind='review_hold' ORDER BY created_at, rowid").all<{ action: string; reason: string }>();
    expect(audit.results).toEqual([{ action: "hold", reason: "人設疑似取自別張卡" }, { action: "release", reason: "已確認是原創" }]);
    await act(id, "claim", "rev-b");
    expect((await act(id, "stamp", "rev-b", { verdict: "approve" })).status).toBe(200);
  });

  it("管理員設的冷凍，一般審核員也能解；管理員解別人的一樣要寫理由", async () => {
    const id = await freeze("mgr");
    expect((await release(id, "rev-b", "可以審了")).status).toBe(200);
    await act(id, "claim", "rev-a");
    await act(id, "hold", "rev-a");
    expect(await code(await release(id, "mgr"))).toBe("review_hold_reason_required");
    expect((await release(id, "mgr", "討論完了")).status).toBe(200);
    expect(await metric("release", "denied")).toBe(1);
  });

  it("原冷凍人已經不是審核員就不通知", async () => {
    const id = await freeze();
    await env.DB.prepare("UPDATE reviewers SET revoked_at=1 WHERE member_id=?").bind(`member-${REVIEWER_A}`).run();
    expect((await release(id, "rev-b", "冷凍人已不在審核群")).status).toBe(200);
    expect(await notices()).toEqual([]);
    expect(await releases()).toHaveLength(1);
  });

  it("自己的作品照常能審、能冷凍、能解自己下的冷凍；被別人冷凍時不能自己解，管理員兼作者一樣", async () => {
    await submit();
    const id = await pendingId();
    const author = (await env.DB.prepare("SELECT member_id FROM hosting_versions WHERE submission_id=?").bind(id).first<{ member_id: string }>())!.member_id;
    await env.DB.prepare("INSERT INTO reviewers (member_id, granted_at, granted_by) VALUES (?, 1, 'test')").bind(author).run();
    expect((await act(id, "claim", "author-token")).status).toBe(200);
    expect((await act(id, "hold", "author-token", { reason: "等我補開場" })).status).toBe(200);
    expect((await queue("author-token"))[0].hold).toMatchObject({ byMe: true, canRelease: true });
    expect((await release(id, "author-token")).status).toBe(200);
    // 別人解他下的冷凍，他一樣收到通知
    await act(id, "claim", "author-token");
    await act(id, "hold", "author-token");
    expect((await release(id, "rev-b", "開場已補")).status).toBe(200);
    expect(await notices()).toMatchObject([{ member_id: author }]);

    await act(id, "claim", "rev-a");
    await act(id, "hold", "rev-a", { reason: "先討論" });
    for (const role of ["reviewer", "manager"]) {
      await env.DB.prepare("UPDATE reviewers SET role=? WHERE member_id=?").bind(role, author).run();
      expect((await queue("author-token"))[0].hold).toMatchObject({ reason: "先討論", byMe: false, canRelease: false });
      expect((await act(id, "claim", "author-token")).status).toBe(200);
      expect(((await (await detail(id, "author-token")).json()) as any).submission.hold).toMatchObject({ canRelease: false });
      const denied = await release(id, "author-token", "放行");
      expect(denied.status).toBe(403);
      expect(await code(denied)).toBe("review_own_card");
      expect(await code(await act(id, "stamp", "author-token", { verdict: "approve" }))).toBe("review_held");
      await act(id, "release", "author-token");
    }
    expect(await env.DB.prepare("SELECT 1 FROM review_holds").first()).not.toBeNull();
    // 審核員可以審自己的卡（owner 2026-12-22）：別人解凍後照常
    expect((await release(id, "rev-b", "可以審了")).status).toBe(200);
    expect((await act(id, "claim", "author-token")).status).toBe(200);
    expect((await act(id, "stamp", "author-token", { verdict: "approve" })).status).toBe(200);
  });

  it("只解看到的那一次：後來重新冷凍、沒指明哪一次都不解", async () => {
    const id = await freeze();
    const first = await heldAt();
    await release(id, "rev-a");
    await act(id, "claim", "rev-a");
    await act(id, "hold", "rev-a", { reason: "又發現一處" });
    await env.DB.prepare("UPDATE review_holds SET created_at=created_at+1").run();
    for (const at of [first, undefined]) {
      const stale = await act(id, "unhold", "rev-b", { reason: "可以審了", heldAt: at });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ error: "review_hold_changed", hold: { reason: "又發現一處" } });
    }
    expect(await env.DB.prepare("SELECT 1 FROM review_holds").first()).not.toBeNull();
  });

  it("重送解凍：同一個人回第一次的結果，不重複通知；別人後到回已解凍", async () => {
    const id = await freeze();
    const at = await heldAt();
    expect((await release(id, "rev-b", "可以審了", at)).status).toBe(200);
    const again = await release(id, "rev-b", "可以審了", at);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ hold: null });
    const late = await release(id, "mgr", "可以審了", at);
    expect(late.status).toBe(409);
    expect(await code(late)).toBe("review_not_held");
    expect(await notices()).toHaveLength(1);
    expect(await metric("release", "success")).toBe(1);
  });

  it("重送舊的解凍時卡已重新冷凍：不能說成已解凍", async () => {
    const id = await freeze("rev-a", "先討論");
    const first = await heldAt();
    expect((await release(id, "rev-b", "可以審了", first)).status).toBe(200);
    await act(id, "claim", "mgr");
    expect((await act(id, "hold", "mgr", { reason: "又發現一處" })).status).toBe(200);
    const again = await release(id, "rev-b", "可以審了", first);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "review_hold_changed", hold: { reason: "又發現一處" } });
    expect((await queue("rev-b"))[0].hold).toMatchObject({ reason: "又發現一處" });
  });

  it("轉人工的單對作者藏起來：作者亂填冷凍時間解凍，也讀不到冷凍人與理由", async () => {
    const id = await freeze("rev-a", "先討論");
    const author = (await env.DB.prepare("SELECT member_id FROM hosting_versions WHERE submission_id=?").bind(id).first<{ member_id: string }>())!.member_id;
    await env.DB.prepare("INSERT INTO reviewers (member_id, granted_at, granted_by) VALUES (?, 1, 'test')").bind(author).run();
    await env.DB.prepare("UPDATE review_submissions SET manual_review_id='manual-1' WHERE id=?").bind(id).run();
    const res = await release(id, "author-token", "放行", 1);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "review_own_card" });
  });

  it("兩人同時解凍只有一個生效", async () => {
    const id = await freeze();
    const at = await heldAt();
    const now = Date.now();
    const other = { submissionId: id, memberId: `member-${REVIEWER_B}`, reason: "B 解的", heldAt: at, now };
    // 管理員讀完現況、正要寫入時，B 先解完了
    let raced = false;
    const db = new Proxy(env.DB, { get: (target, key) => key === "batch" && !raced
      ? async (list: D1PreparedStatement[]) => { raced = true; await unhold(env.DB, other); return target.batch(list); }
      : typeof (target as any)[key] === "function" ? (target as any)[key].bind(target) : (target as any)[key] });
    await expect(unhold(db, { submissionId: id, memberId: `member-${MANAGER}`, reason: "管理員解的", heldAt: at, now })).rejects.toMatchObject({ status: 409, message: "review_not_held" });
    expect(raced).toBe(true);
    expect(await releases()).toEqual([{ actor: `member-${REVIEWER_B}`, reason: "B 解的" }]);
    expect((await notices()).map((n) => n.actor_id)).toEqual([`member-${REVIEWER_B}`]);
  });

  it("重送冷凍：回目前狀態；已經解凍的不會再鎖上", async () => {
    const id = await freeze();
    const again = await act(id, "hold", "rev-a");
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ hold: { byMe: true } });
    await release(id, "rev-b", "可以審了");
    const late = await act(id, "hold", "rev-a");
    expect(late.status).toBe(200);
    expect(await late.json()).toEqual({ hold: null });
    expect(await env.DB.prepare("SELECT 1 FROM review_holds").first()).toBeNull();
    expect(await metric("hold", "success")).toBe(1);
  });

  it("審核紀錄看得到誰、何時、為什麼冷凍與解凍", async () => {
    const id = await freeze("rev-a", "先討論");
    await release(id, "rev-b", "可以審了");
    await act(id, "claim", "rev-b");
    const res = await SELF.fetch(`https://c.test/v1/review/${id}/timeline`, { headers: bearer("rev-b") });
    const items = ((await res.json()) as any).items.filter((i: any) => i.action === "hold" || i.action === "unhold");
    expect(items).toMatchObject([{ action: "hold", mine: false, note: "先討論", at: expect.any(Number) }, { action: "unhold", mine: true, note: "可以審了", at: expect.any(Number) }]);
  });

  it("冷凍不過期：領取逾時、放回都不影響", async () => {
    const id = await freeze();
    await env.DB.prepare("UPDATE review_submissions SET claimed_at=? WHERE id=?").bind(Date.now() - CLAIM_TTL_MS * 100, id).run();
    await act(id, "claim", "rev-b");
    expect(await code(await act(id, "stamp", "rev-b", { verdict: "approve" }))).toBe("review_held");
  });

  it("新制下佇列與詳情用同名序號，解凍仍按身分判斷", async () => {
    const id = await freeze();
    await env.DB.prepare("UPDATE members SET display_name='海棠' WHERE id IN (?,?)")
      .bind(`member-${REVIEWER_A}`, `member-${REVIEWER_B}`).run();
    expect((await queue("rev-b"))[0].hold.holder).toBe("海棠");
    expect((await act(id, "claim", "rev-b")).status).toBe(200);
    const read = async (path: string) => {
      const ctx = createExecutionContext();
      const request = new Request("https://c.test/v1/review/" + path, { headers: bearer("rev-b") });
      const response = await worker.fetch(request, { ...env, MODERATION_V2_ENABLED: "true" }, ctx);
      await waitOnExecutionContext(ctx);
      expect(response.status).toBe(200);
      return response.json();
    };
    const hold = { holder: "海棠（1）", byMe: false };
    expect(await read("queue")).toMatchObject({ items: [{ id, hold }] });
    expect(await read(id + "/detail")).toMatchObject({ submission: { id, hold } });
  });

  it("佇列與審核頁標出冷凍與冷凍人；作者那邊照樣是審核中", async () => {
    const id = await freeze();
    const mine = (await queue("rev-a"))[0];
    expect(mine.hold).toMatchObject({ byMe: true, at: expect.any(Number) });
    const theirs = (await queue("rev-b"))[0];
    expect(theirs.hold).toMatchObject({ byMe: false, holder: expect.any(String), reason: "" });
    expect((await queue("mgr"))[0].hold).toMatchObject({ byMe: false });
    await act(id, "claim", "rev-b");
    const body = (await (await detail(id, "rev-b")).json()) as any;
    expect(body.submission.hold).toMatchObject({ byMe: false });
    // 冷凍人沒領也能打開審核頁（才找得到解凍）
    expect((await detail(id, "rev-a")).status).toBe(200);

    const author = await statusAmong(env.DB, ["role-1"]);
    expect(author.get("role-1")!.status).toBe("pending");
    expect(JSON.stringify([...author.values()])).not.toMatch(/hold/i);
  });

  it("作者撤銷登記再重新送審：卡號不變，冷凍照樣在", async () => {
    const id = await freeze();
    const card = (await env.DB.prepare("SELECT id FROM cards").first<{ id: number }>())!.id;
    expect((await SELF.fetch("https://c.test/v1/cards/role-1", { method: "DELETE", headers: bearer("author-token") })).status).toBe(204);
    expect((await submit()).status).toBeLessThan(300);
    const next = await pendingId();
    expect(next).not.toBe(id);
    expect((await env.DB.prepare("SELECT id FROM cards").first<{ id: number }>())!.id).toBe(card);
    expect((await queue("rev-b"))[0].hold).toMatchObject({ byMe: false });
    await act(next, "claim", "rev-b");
    expect(await code(await act(next, "stamp", "rev-b", { verdict: "approve" }))).toBe("review_held");
  });

  it("作者重送新版本：冷凍跟著卡走", async () => {
    const id = await freeze();
    await SELF.fetch("https://c.test/v1/cards/role-1/edit", { method: "POST", headers: bearer("author-token") });
    expect((await submit()).status).toBeLessThan(300);
    const next = await pendingId();
    expect(next).not.toBe(id);
    expect((await queue("rev-b"))[0].hold).toMatchObject({ byMe: false });
    await act(next, "claim", "rev-b");
    expect(await code(await act(next, "stamp", "rev-b", { verdict: "approve" }))).toBe("review_held");
    expect((await release(next, "rev-a")).status).toBe(200);
    expect((await act(next, "stamp", "rev-b", { verdict: "approve" })).status).toBe(200);
  });
});
