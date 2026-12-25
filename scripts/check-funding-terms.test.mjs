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
  // 分支會動，也可能是舊的：只收提交編號
  for (const [where, which] of [[repo, "HEAD"], [repo, ""], [repo, "0".repeat(40)], ["", same], [join(repo, "nowhere"), same]]) assert.equal(run(where, which).status, 1, `${where} ${which}`);
});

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
