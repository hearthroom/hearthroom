import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { makeAgent, makeReviewer, resetDb } from "./helpers";
import { reviewerNames, UNSET_REVIEWER } from "../src/reviewer-name";

beforeEach(async () => {
  await resetDb();
});
const rename = (id: string, name: string) =>
  env.DB.prepare("UPDATE members SET display_name=? WHERE id=?").bind(name, id).run();

it("numbers staff independently of the page, preserves historical actors and resolves current names", async () => {
  const first = await makeReviewer(30101);
  const second = await makeReviewer(30102);
  const agent = await makeAgent(30103);
  await env.DB.prepare("UPDATE reviewers SET granted_at=1,revoked_at=2 WHERE member_id=?").bind(first).run();
  for (const id of [first, second, agent]) await rename(id, "  洛璃　");
  expect(await reviewerNames(env.DB, [second])).toEqual(new Map([[second, "洛璃（2）"]]));
  const all = await reviewerNames(env.DB);
  expect(all.get(first)).toBe("洛璃（1）");
  expect(all.get(agent)).toBe("AI");
  await rename(first, "安心院");
  expect((await reviewerNames(env.DB)).get(second)).toBe("洛璃");
});

it("never falls back to handles or accepts forged staff labels and sequence numbers", async () => {
  const id = await makeReviewer(30101);
  expect(UNSET_REVIEWER).toBe("審核員（未設定）");
  for (const name of ["", "alice", "系統", "洛璃（2）", "洛璃(２)", "洛璃\u202e", "審核員（未設定）"]) {
    await rename(id, name);
    expect((await reviewerNames(env.DB, [id])).get(id)).toBe(UNSET_REVIEWER);
  }
});

it("resolves the current actor and history without returning staff IDs or changing the legacy response", async () => {
  const { readLengthExemption } = await import("../src/review-length-exemption");
  const id = await makeReviewer(30101);
  await rename(id, "安心院");
  await env.DB.prepare(
    "INSERT INTO audit_log(id,subject_kind,subject_id,actor_member_id,actor_kind,action,operation_id,created_at) VALUES('evt','review_length_exemption','12',?,'human','enable','op',1)",
  )
    .bind(id)
    .run();
  const legacy = await readLengthExemption(env.DB, 12);
  const current = await readLengthExemption(env.DB, 12, await reviewerNames(env.DB));
  expect(current.history[0].actor).toBe("安心院");
  expect(legacy.history[0].actor).not.toBe("安心院");
  expect(JSON.stringify(current)).not.toContain(id);
});
