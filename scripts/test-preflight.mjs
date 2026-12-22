#!/usr/bin/env node
// Hearthroom 全量／Worker 測試前置檢查：
//   1. node_modules（含 web/、stage/）不得是指向其他工作樹或主 checkout 的 symlink；
//   2. web/dist/index.html 必須存在（wrangler.toml [assets] directory = "./web/dist"）。
// 不符即以退出碼 69（[preflight]）快敗並印出修法，讓 hub 分類器歸為 env 而非 test 紅。
import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function checkHearthroomTestPreflight(rootDir = DEFAULT_ROOT) {
  const root = realpathSync(rootDir);
  const problems = [];
  for (const rel of ["node_modules", "web/node_modules", "stage/node_modules"]) {
    const candidate = join(root, rel);
    const stat = lstatSync(candidate, { throwIfNoEntry: false });
    if (!stat?.isSymbolicLink()) continue;
    let target = null;
    try { target = realpathSync(candidate); } catch { target = null; }
    if (!target || (target !== root && !target.startsWith(`${root}/`))) {
      problems.push(`[preflight] ${rel} is a symlink pointing outside this checkout (${target ?? "dangling"}); do not borrow node_modules from another checkout. Fix: rm ${rel} && npm ci`);
    }
  }
  const webEntry = join(root, "web", "dist", "index.html");
  if (statSync(webEntry, { throwIfNoEntry: false })?.isFile() !== true) {
    problems.push("[preflight] web/dist/index.html missing (Worker tests require built web assets). Fix: npm run build:web (or npm run build)");
  }
  return problems;
}

function parseRoot(args) {
  const i = args.indexOf("--root");
  if (i >= 0 && args[i + 1]) return args[i + 1];
  return DEFAULT_ROOT;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const problems = checkHearthroomTestPreflight(parseRoot(process.argv.slice(2)));
  if (problems.length) {
    for (const msg of problems) console.error(msg);
    process.exitCode = 69;
  }
}
