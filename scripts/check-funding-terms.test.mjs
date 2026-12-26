import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("./check-funding-terms.mjs", import.meta.url));
const panel = /FUNDING_TERMS = "([^"]+)"/.exec(readFileSync(new URL("../web/src/lib/room-funding.ts", import.meta.url), "utf8"))[1];

test("版本一樣才過；不一樣、讀不到、沒寫明是哪個提交都失敗", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "funding-terms-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const dir = join(repo, "provider/internal/service/roomfund");
  const run = (HARBOR_SERVER_REPO, HARBOR_SERVER_COMMIT, ...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, HARBOR_SERVER_REPO, HARBOR_SERVER_COMMIT } });
  git("init", "-q");
  mkdirSync(dir, { recursive: true });
  const commit = (version) => { writeFileSync(join(dir, "roomfund.go"), `package roomfund\n\nconst TermsVersion = "${version}"\n`); git("add", "."); git("commit", "-qm", version); return git("rev-parse", "HEAD"); };
  const same = commit(panel), other = commit("2000-01-01");
  const ok = run(repo, same.slice(0, 9));
  assert.equal(ok.status, 0, ok.stderr);
  // 收據要看得出比的是哪兩版
  const site = execFileSync("git", ["-C", fileURLToPath(new URL("..", import.meta.url)), "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  for (const part of [panel, same, site]) assert.ok(ok.stdout.includes(part), ok.stdout);
  assert.deepEqual(JSON.parse(run(repo, same, "--json").stdout), { version: panel, website: site, server: same });
  const differs = run(repo, other, "--json");
  assert.equal(differs.status, 1);
  assert.match(differs.stderr, /2000-01-01/);
  // 說明頁顯示日期，但同一天第二版的同意內容也可能不同。
  const revised = panel.slice(0, 10) === panel ? panel + "-2" : panel.slice(0, 10);
  const changed = run(repo, commit(revised), "--json");
  assert.equal(changed.status, 1);
  for (const version of [panel, revised]) assert.ok(changed.stderr.includes(version), changed.stderr);
  // 分支會動，也可能是舊的：只收提交編號
  for (const [where, which] of [[repo, "HEAD"], [repo, ""], [repo, "0".repeat(40)], ["", same], [join(repo, "nowhere"), same]]) assert.equal(run(where, which).status, 1, `${where} ${which}`);
});

// 公開倉可獨立執行。整合時只要指定了任一項，就必須核對這次選定的計費提交。
if (process.env.HARBOR_SERVER_REPO !== undefined || process.env.HARBOR_SERVER_COMMIT !== undefined) {
  test("網站、關閉演練和指定的計費伺服器提交必須使用同一個完整條款版號", () => {
    const out = spawnSync(process.execPath, [script, "--json"], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    const receipt = JSON.parse(out.stdout);
    assert.equal(receipt.version, panel);
    assert.ok(receipt.server.startsWith(process.env.HARBOR_SERVER_COMMIT));
  });
}

test("給收據用的輸出；網站這一邊不需要 server 倉庫", () => {
  const out = spawnSync(process.execPath, [script, "--panel"], { encoding: "utf8", env: { ...process.env, HARBOR_SERVER_REPO: "", HARBOR_SERVER_COMMIT: "" } });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(Object.keys(JSON.parse(out.stdout)), ["version", "website"]);
  assert.equal(JSON.parse(out.stdout).version, panel);
});

test("自己架站的人沒有 server 倉庫：部署不會被這支擋住", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const name of ["preflight", "predeploy", "deploy"]) assert.doesNotMatch(scripts[name], /check-funding-terms/);
});
