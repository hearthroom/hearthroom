import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKER_DIRS = ["src", "rooms", "shared"];
const SOURCE_EXT = /\.(?:[cm]?[jt]s)$/;
const REDIRECT_ERROR = /(?:["']redirect["']|\bredirect)\s*:\s*["'`]error["'`]/;
const TOKEN_OR_COMMENT = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

function stripComments(source) {
  return source.replace(TOKEN_OR_COMMENT, (match) => {
    if (match.startsWith("/*")) return match.replace(/[^\n]/g, " ");
    if (match.startsWith("//")) return "";
    return match;
  });
}

function findRedirectErrorLines(source) {
  const lines = stripComments(source).split("\n");
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    if (REDIRECT_ERROR.test(lines[i])) found.push(i + 1);
  }
  return found;
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".wrangler") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE_EXT.test(entry.name)) out.push(full);
  }
  return out;
}

test('guard detects inline URL fetch and quoted redirect:"error" while ignoring comments', () => {
  const sample = [
    '// Workers rejects redirect: "error"',
    '/* also ignore redirect: "error" in block comments */',
    'fetch("https://discord.com/api/webhooks/1/tok", { method: "POST", redirect: "error" });',
    'const opts = { "redirect": "error" };',
    "const ok = { redirect: 'manual' };",
  ].join("\n");
  assert.deepEqual(findRedirectErrorLines(sample), [3, 4]);
});

test('Worker source code never uses redirect: "error" (unsupported by workerd fetch)', () => {
  const hits = [];
  for (const dir of WORKER_DIRS) {
    for (const file of walk(join(ROOT, dir))) {
      for (const line of findRedirectErrorLines(readFileSync(file, "utf8"))) {
        hits.push(`${relative(ROOT, file)}:${line}`);
      }
    }
  }
  assert.deepEqual(
    hits,
    [],
    `Cloudflare Workers fetch rejects redirect:"error"; use redirect:"manual" and treat non-ok/3xx as failure. Found:\n${hits.join("\n")}`,
  );
});
