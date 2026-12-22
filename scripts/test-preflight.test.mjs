import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("./test-preflight.mjs", import.meta.url));

function makeWorktree({ withDist = true, withNodeModules = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hr-test-preflight-"));
  const main = join(dir, "main");
  const wt = join(dir, "wt");
  mkdirSync(join(main, "node_modules"), { recursive: true });
  mkdirSync(join(wt, "web"), { recursive: true });
  mkdirSync(join(wt, "stage"), { recursive: true });
  if (withNodeModules) {
    mkdirSync(join(wt, "node_modules"), { recursive: true });
  }
  if (withDist) {
    mkdirSync(join(wt, "web/dist"), { recursive: true });
    writeFileSync(join(wt, "web/dist/index.html"), "<!doctype html>\n");
  }
  return { dir, main, wt, clean: () => rmSync(dir, { recursive: true, force: true }) };
}

test("preflight passes on an isolated worktree with real node_modules and web/dist/index.html", () => {
  const f = makeWorktree();
  try {
    const r = spawnSync(process.execPath, [CLI, "--root", f.wt], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  } finally { f.clean(); }
});

test("preflight fails fast with exit 69 when web/dist/index.html is missing", () => {
  const f = makeWorktree({ withDist: false });
  try {
    const r = spawnSync(process.execPath, [CLI, "--root", f.wt], { encoding: "utf8" });
    assert.equal(r.status, 69);
    assert.match(r.stderr, /\[preflight\].*web\/dist\/index\.html/);
    assert.match(r.stderr, /npm run build/);
  } finally { f.clean(); }
});

test("preflight passes when web/dist is a local symlink to dist-public inside the same checkout (CI public-site)", () => {
  const f = makeWorktree({ withDist: false });
  try {
    mkdirSync(join(f.wt, "web/dist-public"), { recursive: true });
    writeFileSync(join(f.wt, "web/dist-public/index.html"), "<!doctype html>\n");
    symlinkSync("dist-public", join(f.wt, "web/dist"));
    const r = spawnSync(process.execPath, [CLI, "--root", f.wt], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  } finally { f.clean(); }
});

test("preflight fails fast with exit 69 when node_modules, web/node_modules, or stage/node_modules is a symlink to another checkout", () => {
  for (const rel of ["node_modules", "web/node_modules", "stage/node_modules"]) {
    const f = makeWorktree({ withNodeModules: rel !== "node_modules" });
    try {
      symlinkSync(join(f.main, "node_modules"), join(f.wt, rel));
      const r = spawnSync(process.execPath, [CLI, "--root", f.wt], { encoding: "utf8" });
      assert.equal(r.status, 69, `${rel} symlink must exit 69`);
      assert.match(r.stderr, /\[preflight\].*node_modules.*symlink/i);
      assert.match(r.stderr, /npm ci/);
    } finally { f.clean(); }
  }
});
