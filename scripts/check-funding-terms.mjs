/**
 * 付款面板顯示的條款版本，要跟計費伺服器收的那一版一樣；不一樣時玩家按下同意會被退回。
 * node scripts/check-funding-terms.mjs <server 倉庫> [提交或分支，預設 origin/main]
 * 兩個倉庫分開放，網頁的測試讀不到另一邊，所以交件與上線前各跑一次；讀不到就算失敗，不跳過。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [repo, ref = "origin/main"] = process.argv.slice(2);
const fail = (why) => { console.error(`條款版本比對失敗：${why}`); process.exit(1); };
if (!repo) fail("沒有給 server 倉庫的位置");
const only = (where, text, re) => {
  const found = [...text.matchAll(re)].map((m) => m[1]);
  if (found.length !== 1) fail(`${where} 找到 ${found.length} 個版本，應該剛好 1 個`);
  return found[0];
};
const panel = only("付款面板", readFileSync(fileURLToPath(new URL("../web/src/lib/room-funding.ts", import.meta.url)), "utf8"), /^export const FUNDING_TERMS = "([^"]+)";$/gm);
let source = "";
try { source = execFileSync("git", ["-C", repo, "show", `${ref}:provider/internal/service/roomfund/roomfund.go`], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch { fail(`${ref} 讀不到計費伺服器的付款程式`); }
const server = only("計費伺服器", source, /^const TermsVersion = "([^"]+)"$/gm);
const drill = only("關閉演練", readFileSync(fileURLToPath(new URL("./drill-room-ai-killswitch.mjs", import.meta.url)), "utf8"), /^const TERMS = "([^"]+)";$/gm);
if (drill !== panel) fail(`付款面板是 ${panel}，關閉演練是 ${drill}`);
if (panel !== server) fail(`付款面板是 ${panel}，計費伺服器是 ${server}`);
console.log(`條款版本一致：${panel}`);
