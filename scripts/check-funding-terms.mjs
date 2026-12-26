/**
 * --build 檢查實際建置的檔案。公開倉可獨立建置，有指定計費端時必須驗指定提交。
 * --panel 與 --json 檢查已提交的版本，供發布比對。
 * HARBOR_SERVER_REPO=<server 倉庫> HARBOR_SERVER_COMMIT=<計費提交> node scripts/check-funding-terms.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("..", import.meta.url));
const mode = process.argv[2];
const { HARBOR_SERVER_REPO: repo, HARBOR_SERVER_COMMIT: commit } = process.env;
const fail = (why) => { console.error(`❌ 條款版本比對失敗，${why}`); process.exit(1); };
const git = (where, ...args) => { try { return execFileSync("git", ["-C", where, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch { return fail(`${where} 讀不到 ${args.at(-1)}`); } };
const id = (where, ref) => git(where, "rev-parse", "--verify", `${ref}^{commit}`).trim();
const only = (name, text, re) => {
  const found = [...text.matchAll(re)];
  if (found.length !== 1) fail(`${name}找到 ${found.length} 個版本，應該剛好 1 個`);
  return found[0][1];
};
const page = mode === "--build" ? null : id(site, "HEAD");
const load = file => page ? git(site, "show", `${page}:${file}`) : readFileSync(join(site, file), "utf8");
const source = load("web/src/lib/room-funding.ts");
const panel = only("一般全付", source, /^export const FUNDING_TERMS = "([^"]+)";$/gm);
const split = only("分攤和接手", source, /^export const SPLIT_TERMS = "([^"]+)";$/gm);
const drill = only("關閉演練", load("scripts/drill-room-ai-killswitch.mjs"), /^const TERMS = "([^"]+)";$/gm);
if (drill !== panel) fail(`一般全付是 ${panel}，關閉演練是 ${drill}`);
if (split === panel || [split, panel].some(v => v.endsWith("-tbd"))) fail("請分別填入全付與分攤的正式版號");
if (mode === "--panel") { console.log(JSON.stringify({ version: panel, website: page })); process.exit(0); }
if (mode === "--build" && repo === undefined && commit === undefined) process.exit(0);
if (!repo) fail("要用 HARBOR_SERVER_REPO 給 server 倉庫的位置");
if (!/^[0-9a-f]{7,40}$/.test(commit ?? "")) fail("要用 HARBOR_SERVER_COMMIT 寫明計費伺服器的提交編號，不能用分支名稱");
const server = id(repo, commit);
const file = git(repo, "show", `${server}:provider/internal/service/roomfund/roomfund.go`);
const current = only("計費伺服器", file, /^const TermsVersion = "([^"]+)"$/gm);
const dual = /\bPreviousTermsVersion\b/.test(file);
const host = dual ? only("計費伺服器全付過渡版", file, /^const PreviousTermsVersion = "([^"]+)"$/gm) : current;
if (host !== panel || (dual && current !== split)) {
  fail(`網站全付 ${panel}、分攤 ${split}，計費端全付 ${host}、現行版 ${current}（${server}）`);
}
console.log(mode === "--json" ? JSON.stringify({ version: panel, website: page, server })
  : `✅ 全付與演練 ${panel}${dual ? "，分攤與接手 " + split : "（僅全付）"}，網站 ${page ?? "建置工作樹"}，計費端 ${server}`);
