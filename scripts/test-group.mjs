#!/usr/bin/env node
/**
 * 測試分組與功能開關的管理工具（任務 2026-12-14-game-zone-frontend，test-group-design.md）。
 *
 *   node scripts/test-group.mjs add <分組> <帳號編號> [--local]      把一個帳號加進分組
 *   node scripts/test-group.mjs remove <分組> <帳號編號> [--local]   從分組移除
 *   node scripts/test-group.mjs has <分組> <帳號編號> [--local]      查一個帳號在不在分組裡
 *   node scripts/test-group.mjs count <分組> [--local]               分組有幾個人
 *   node scripts/test-group.mjs create <分組> <名稱> [--local]       建一個分組
 *   node scripts/test-group.mjs gate <功能> off|on [--local]         功能全站關／全開
 *   node scripts/test-group.mjs gate <功能> group <分組> [--local]   功能只對某分組開
 *
 * 帳號編號是使用者在主站的公開數字 ID。要先在綺夢社登入過一次（站內成員是第一次登入時由伺服器建立的，這裡不代建）。
 * 每個寫入跟一筆稽核在同一次執行裡（audit_log，主題 test_group／feature_gate；沒有實際變更就不記）。
 * 稽核與輸出都只用站內成員 id，不印帳號編號，也不碰信箱。走 wrangler d1 execute：遠端需要能部署的 Cloudflare 登入態，--local 打本機資料庫。
 * SQL 由 plan() 產生，test/test-group-cli.test.ts 拿它打測試資料庫。
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const FEATURES = ["games", "events", "rooms", "room_ai", "room_save", "microphone"];
const GROUP = /^[a-z][a-z0-9-]{1,39}$/;
const ACCOUNT = /^[1-9]\d{0,11}$/;
export const NO_CHANGE = "沒有變更：已經是這個狀態，或分組不存在（count 可查分組）。";

const q = (v) => `'${String(v).replaceAll("'", "''")}'`;

/**
 * 把一個指令翻成要跑的 SQL。回傳其中一種：
 *   { error }                                     參數不對
 *   { read, format(value) }                       查詢：read 的第一欄交給 format
 *   { require?: { sql, error }, write, done }     寫入：require 查到 0 就停；write 最後一句回傳這次寫了幾筆稽核
 *
 * 稽核看資料本身決定要不要寫（這次的時間戳有沒有落在那一列上、移除前那一列在不在），
 * 不靠跨語句的 changes()：wrangler 本機與遠端回傳的形狀不同，一次送多句時也不保證連線狀態。
 */
export function plan(argv, { provider, now, op, id }) {
  const [command, group, ...rest] = argv;
  // 跟登入時認人的順序一樣：先看帳號連結，再看原始身分
  const memberOf = (account) => `COALESCE((SELECT owner_member_id FROM member_connections WHERE provider=${q(provider)} AND external_id=${q(account)}),
    (SELECT member_id FROM member_identities WHERE provider=${q(provider)} AND external_id=${q(account)}))`;
  const audit = (kind, subject, action, after, when) =>
    `INSERT INTO audit_log (id, subject_kind, subject_id, actor_member_id, actor_kind, action, reason, before_json, after_json, operation_id, created_at)
    SELECT ${q(id())}, ${q(kind)}, ${q(subject)}, NULL, 'human', ${q(action)}, 'test-group CLI', '{}', ${after}, ${q(op)}, ${now} WHERE EXISTS (${when});`;
  const write = (statements, done, require) => ({ require, write: [...statements, `SELECT COUNT(*) AS changed FROM audit_log WHERE operation_id=${q(op)};`], done });
  const membership = (account) => `SELECT 1 FROM test_group_members WHERE group_id=${q(group)} AND member_id=${memberOf(account)}`;
  const needGroup = !GROUP.test(group ?? "");
  const account = rest[0];
  const needAccount = needGroup || !ACCOUNT.test(account ?? "");

  switch (command) {
    case "add":
      if (needAccount) return { error: "要給分組代號與帳號編號。" };
      return write([
        `INSERT OR IGNORE INTO test_group_members (group_id, member_id, added_at) SELECT ${q(group)}, ${memberOf(account)}, ${now} WHERE EXISTS (SELECT 1 FROM test_groups WHERE id=${q(group)}) AND ${memberOf(account)} IS NOT NULL;`,
        audit("test_group", group, "member_add", `json_object('member', ${memberOf(account)})`, `${membership(account)} AND added_at=${now}`),
      ], "已加入分組。", {
        sql: `SELECT ${memberOf(account)} IS NOT NULL AS n;`,
        error: "這個帳號還沒在綺夢社登入過；請他先登入一次再加。",
      });
    case "remove":
      if (needAccount) return { error: "要給分組代號與帳號編號。" };
      return write([
        audit("test_group", group, "member_remove", `json_object('member', ${memberOf(account)})`, membership(account)),
        `DELETE FROM test_group_members WHERE group_id=${q(group)} AND member_id=${memberOf(account)};`,
      ], "已從分組移除。");
    case "has":
      if (needAccount) return { error: "要給分組代號與帳號編號。" };
      return { read: `SELECT COUNT(*) AS n FROM test_group_members WHERE group_id=${q(group)} AND member_id=${memberOf(account)};`,
        format: (n) => (Number(n) > 0 ? "在分組裡" : "不在分組裡") };
    case "count":
      if (needGroup) return { error: "要給分組代號。" };
      return { read: `SELECT COUNT(*) AS n FROM test_group_members WHERE group_id=${q(group)};`, format: (n) => `${group}：${Number(n ?? 0)} 人` };
    case "create": {
      const title = rest.join(" ").trim();
      if (needGroup || !title || title.length > 60) return { error: "要給分組代號（小寫英數與連字號）與 60 字以內的名稱。" };
      return write([
        `INSERT OR IGNORE INTO test_groups (id, title, created_at) VALUES (${q(group)}, ${q(title)}, ${now});`,
        audit("test_group", group, "create", `json_object('title', ${q(title)})`, `SELECT 1 FROM test_groups WHERE id=${q(group)} AND created_at=${now}`),
      ], "已建立分組。");
    }
    case "gate": {
      const feature = group;
      const [mode, target] = rest;
      if (!FEATURES.includes(feature) || !["off", "on", "group"].includes(mode) || (mode === "group") !== GROUP.test(target ?? "")) {
        return { error: `功能是 ${FEATURES.join("、")} 之一；off／on 不帶分組，group 要帶分組代號。` };
      }
      const groupId = mode === "group" ? q(target) : "NULL";
      return write([
        `UPDATE feature_gates SET mode=${q(mode)}, group_id=${groupId}, updated_at=${now} WHERE feature=${q(feature)} AND (mode IS NOT ${q(mode)} OR group_id IS NOT ${groupId})${mode === "group" ? ` AND EXISTS (SELECT 1 FROM test_groups WHERE id=${groupId})` : ""};`,
        audit("feature_gate", feature, "mode", `json_object('mode', ${q(mode)}, 'group', ${groupId})`, `SELECT 1 FROM feature_gates WHERE feature=${q(feature)} AND updated_at=${now}`),
      ], "已切換；各伺服器節點最多 30 秒內生效。");
    }
    default:
      return { error: "不認得的指令。" };
  }
}

function main() {
  const argv = process.argv.slice(2);
  const local = argv.includes("--local");
  const provider = /CURRENT_PROVIDER_ID\s*=\s*'([a-z]+)'/.exec(readFileSync(new URL("../shared/provider-id.ts", import.meta.url), "utf8"))?.[1];
  const fail = (message) => {
    console.error(message);
    console.error("用法見 scripts/test-group.mjs 開頭說明。");
    process.exit(2);
  };
  if (!provider) fail("讀不到目前的供應商代號（shared/provider-id.ts）。");

  const run = (sql) => {
    const r = spawnSync("npx", ["wrangler", "d1", "execute", "DB", local ? "--local" : "--remote", "--json", "--command", sql],
      { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
    if (r.status !== 0) {
      console.error(r.stdout);
      process.exit(r.status ?? 1);
    }
    return JSON.parse(r.stdout);
  };
  const lastValue = (results) => Object.values(results.at(-1)?.results?.[0] ?? {})[0];

  const step = plan(argv.filter((a) => a !== "--local"), { provider, now: Date.now(), op: crypto.randomUUID(), id: () => crypto.randomUUID() });
  if (step.error) fail(step.error);
  if (step.read) {
    console.log(step.format(lastValue(run(step.read))));
    return;
  }
  if (step.require && !Number(lastValue(run(step.require.sql)))) fail(step.require.error);
  console.log(Number(lastValue(run(step.write.join("\n")))) > 0 ? step.done : NO_CHANGE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
