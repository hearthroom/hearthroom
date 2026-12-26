/**
 * 付款面板顯示的條款版本，要跟計費伺服器收的那一版一樣；不一樣時沒有人付得了房間的 AI。
 * HARBOR_SERVER_REPO=<server 倉庫> HARBOR_SERVER_COMMIT=<正式站計費伺服器正在跑的提交> node scripts/check-funding-terms.mjs
 * 我們自己發版時由全量收據呼叫（stage 的 scripts/release-test-receipt.mjs），沒有比對結果就不部署；自己架站的人用不到。
 * 兩個倉庫分開放，讀不到對方就算失敗，不跳過。--json 給收據用；--panel 只回網站這一邊，不需要 server 倉庫。
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("..", import.meta.url));
const mode = process.argv[2];
const { HARBOR_SERVER_REPO: repo, HARBOR_SERVER_COMMIT: commit = "" } = process.env;
const fail = (why) => { console.error(`❌ 條款版本比對失敗：${why}`); process.exit(1); };
const git = (where, ...args) => { try { return execFileSync("git", ["-C", where, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch { return fail(`${where} 讀不到 ${args.at(-1)}`); } };
const id = (where, ref) => git(where, "rev-parse", "--verify", `${ref}^{commit}`).trim();
const only = (name, where, at, file, re) => {
  const found = [...git(where, "show", `${at}:${file}`).matchAll(re)].map((m) => m[1]);
  if (found.length !== 1) fail(`${name}找到 ${found.length} 個版本，應該剛好 1 個`);
  return found[0];
};
const page = id(site, "HEAD");
const panel = only("付款面板", site, page, "web/src/lib/room-funding.ts", /^export const FUNDING_TERMS = "([^"]+)";$/gm);
const drill = only("關閉演練", site, page, "scripts/drill-room-ai-killswitch.mjs", /^const TERMS = "([^"]+)";$/gm);
if (drill !== panel) fail(`付款面板是 ${panel}，關閉演練是 ${drill}`);
if (mode === "--panel") { console.log(JSON.stringify({ version: panel, website: page })); process.exit(0); }

if (!repo) fail("要用 HARBOR_SERVER_REPO 給 server 倉庫的位置");
// 分支會動，本機的也可能是舊的
if (!/^[0-9a-f]{7,40}$/.test(commit)) fail("要用 HARBOR_SERVER_COMMIT 寫明正式站計費伺服器正在跑的提交編號，不能用分支名稱");
const server = id(repo, commit);
const billing = only("計費伺服器", repo, server, "provider/internal/service/roomfund/roomfund.go", /^const TermsVersion = "([^"]+)"$/gm);
if (billing !== panel) fail(`付款面板是 ${panel}（網站 ${page}），計費伺服器是 ${billing}（${server}）`);
console.log(mode === "--json" ? JSON.stringify({ version: panel, website: page, server }) : `✅ 條款版本一致：${panel}\n   網站 ${page}\n   計費伺服器 ${server}`);
