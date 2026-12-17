/**
 * 測試分組管理工具（scripts/test-group.mjs）產生的 SQL，直接打測試資料庫：
 * 寫入跟稽核一起、沒變更不記稽核、稽核不留帳號編號、分組不存在或沒登入過就不動。
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { plan } from "../scripts/test-group.mjs";
import { makeMember, resetDb } from "./helpers";

const ACCOUNT = 6201;
let n = 0;
const ctx = () => ({ provider: "arkolink", now: 1797300000000 + ++n, op: `op-${n}`, id: () => `audit-${n}-${Math.random()}` });

/** 跑一個指令，像 CLI 一樣：先檢查 require，再一次送出整批寫入，回傳 CLI 會印的那句。 */
async function cli(...argv: string[]): Promise<string> {
  const step = plan(argv, ctx());
  if (step.error) return step.error;
  const value = async (sql: string) => Object.values((await env.DB.prepare(sql).first()) ?? {})[0];
  if (step.read) return step.format(await value(step.read));
  if (step.require && !Number(await value(step.require.sql))) return step.require.error;
  if (!step.write) throw new Error("unreachable");
  // 一句一句分開送：稽核不能依賴同一個連線上前一句的狀態
  for (const sql of step.write.slice(0, -1)) await env.DB.prepare(sql).run();
  const changed = Number(await value(step.write.at(-1)!));
  return changed > 0 ? step.done : "no change";
}
const audits = async () => (await env.DB.prepare(
  "SELECT subject_kind AS kind, subject_id AS subject, action, after_json AS after FROM audit_log WHERE subject_kind IN ('test_group','feature_gate') ORDER BY created_at",
).all()).results;

beforeEach(async () => { await resetDb(); await env.DB.prepare("DELETE FROM audit_log WHERE subject_kind IN ('test_group','feature_gate')").run(); });

describe("test-group CLI", () => {
  it("adds and removes a signed-in account, with one audit row per real change and no account number in it", async () => {
    await makeMember(ACCOUNT);
    expect(await cli("add", "game-preview", String(ACCOUNT))).toBe("已加入分組。");
    expect(await cli("add", "game-preview", String(ACCOUNT))).toBe("no change");
    expect(await cli("has", "game-preview", String(ACCOUNT))).toBe("在分組裡");
    expect(await cli("count", "game-preview")).toBe("game-preview：1 人");
    expect(await cli("remove", "game-preview", String(ACCOUNT))).toBe("已從分組移除。");
    expect(await cli("remove", "game-preview", String(ACCOUNT))).toBe("no change");
    expect(await cli("has", "game-preview", String(ACCOUNT))).toBe("不在分組裡");
    const rows = await audits();
    expect(rows.map((r) => r.action)).toEqual(["member_add", "member_remove"]);
    // 稽核只記站內成員 id（不是帳號編號）
    const member = await env.DB.prepare("SELECT member_id FROM member_identities WHERE external_id=?").bind(String(ACCOUNT)).first("member_id");
    for (const row of rows) expect(JSON.parse(String(row.after))).toEqual({ member });
  });

  it("does not add someone who never signed in, or into a group that does not exist", async () => {
    expect(await cli("add", "game-preview", "6299")).toBe("這個帳號還沒在綺夢社登入過；請他先登入一次再加。");
    await makeMember(ACCOUNT);
    expect(await cli("add", "no-such", String(ACCOUNT))).toBe("no change");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM test_group_members").first("n")).toBe(0);
    expect(await audits()).toEqual([]);
  });

  it("switches the events gate into its own group", async () => {
    expect(await cli("gate", "events", "group", "events-preview")).toBe("no change");
    expect(await cli("gate", "events", "on")).toBe("已切換；各伺服器節點最多 30 秒內生效。");
    expect(await cli("gate", "events", "group", "events-preview")).toBe("已切換；各伺服器節點最多 30 秒內生效。");
    expect(await env.DB.prepare("SELECT group_id FROM feature_gates WHERE feature='events'").first("group_id")).toBe("events-preview");
  });

  it("keeps FEATURES in step with the Worker", async () => {
    const { FEATURES } = await import("../src/feature-gates");
    const script = await import("../scripts/test-group.mjs?raw");
    expect(script.default).toContain(`const FEATURES = [${FEATURES.map((f) => `"${f}"`).join(", ")}];`);
  });

  it("switches the gate and refuses a group that does not exist", async () => {
    expect(await cli("gate", "games", "on")).toBe("已切換；各伺服器節點最多 30 秒內生效。");
    expect(await cli("gate", "games", "on")).toBe("no change");
    expect(await cli("gate", "games", "group", "no-such")).toBe("no change");
    expect(await env.DB.prepare("SELECT mode FROM feature_gates WHERE feature='games'").first("mode")).toBe("on");
    expect(await cli("create", "qa-two", "QA", "two")).toBe("已建立分組。");
    expect(await cli("gate", "games", "group", "qa-two")).toBe("已切換；各伺服器節點最多 30 秒內生效。");
    expect(await env.DB.prepare("SELECT group_id FROM feature_gates WHERE feature='games'").first("group_id")).toBe("qa-two");
    expect((await audits()).map((r) => `${r.kind}:${r.action}`)).toEqual(["feature_gate:mode", "test_group:create", "feature_gate:mode"]);
  });

  it("finds a linked account the same way sign-in does", async () => {
    const owner = await makeMember(ACCOUNT);
    await makeMember(6202);
    await env.DB.prepare("INSERT INTO member_connections (provider, external_id, owner_member_id, linked_at) VALUES ('arkolink', '6202', ?, 1)").bind(owner).run();
    expect(await cli("add", "game-preview", "6202")).toBe("已加入分組。");
    expect(await env.DB.prepare("SELECT member_id FROM test_group_members").first("member_id")).toBe(owner);
    expect(await cli("has", "game-preview", String(ACCOUNT))).toBe("在分組裡");
  });

  it("rejects malformed input before touching the database", () => {
    for (const argv of [["add", "Bad", "1"], ["add", "game-preview", "0"], ["add", "game-preview", "1; DROP"], ["gate", "games", "group"],
      ["gate", "games", "on", "game-preview"], ["gate", "other", "on"], ["create", "x"], ["nope"]]) {
      expect(plan(argv, ctx()).error, argv.join(" ")).toBeTruthy();
    }
  });
});
