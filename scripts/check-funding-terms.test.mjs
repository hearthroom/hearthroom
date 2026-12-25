import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("./check-funding-terms.mjs", import.meta.url));
const panel = /FUNDING_TERMS = "([^"]+)"/.exec(readFileSync(new URL("../web/src/lib/room-funding.ts", import.meta.url), "utf8"))[1];

test("版本一樣才過；不一樣、讀不到、沒給位置都失敗", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "funding-terms-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "ignore" });
  const dir = join(repo, "provider/internal/service/roomfund");
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  git("init", "-q");
  mkdirSync(dir, { recursive: true });
  const commit = (version) => { writeFileSync(join(dir, "roomfund.go"), `package roomfund\n\nconst TermsVersion = "${version}"\n`); git("add", "."); git("commit", "-qm", version); };
  commit(panel);
  assert.equal(run(repo, "HEAD").status, 0);
  commit("2000-01-01");
  const other = run(repo, "HEAD");
  assert.equal(other.status, 1);
  assert.match(other.stderr, /2000-01-01/);
  assert.equal(run(repo, "HEAD~1").status, 0);
  assert.equal(run(repo, "no-such-ref").status, 1);
  assert.equal(run().status, 1);
});
