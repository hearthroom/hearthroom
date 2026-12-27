/**
 * 合成的供應商 API，只給本機開發建卡編輯器用。
 *
 * 建卡頁在 OAuth 後面，本機沒辦法走真的登入；這支腳本把編輯器會打到的上游端點全部用記憶體
 * 頂起來，前端只要把 VITE_ARKOLINK_API_BASE 指過來、再往 localStorage 塞一組假 token：
 *
 *   node scripts/mock-upstream.mjs                      # :8899
 *   VITE_ARKOLINK_API_BASE=http://127.0.0.1:8899 npm run dev:web
 *   localStorage.setItem("hearthroom.oauth.access", JSON.stringify({ accessToken: "tok", expiresAt: Date.now() + 3600e3 }))
 *
 * 任何 Bearer token 都算登入。資料只在記憶體，重啟就沒。/__log 看收到的請求，/__reset 清空，
 * /fixtures/<檔名> 提供 FIXTURES_DIR 底下的檔案（放幾張酒館卡進去就能在瀏覽器裡測匯入）。
 * 回應形狀照 web/src/lib/api.ts 讀的那樣寫，改了 api.ts 記得同步。
 */
import http from "node:http";
import fs from "node:fs";
import pathMod from "node:path";
import { handleRewards, mockAccountNumId, walletExtras } from "./mock-rewards.mjs";
import { handlePlans, planRecords } from "./mock-plans.mjs";
import { handlePresets } from "./mock-presets.mjs";
import { handleDirectives } from "./mock-directives.mjs";
import { handleWorkshop } from "./mock-workshop.mjs";
import { handleImports } from "./mock-imports.mjs";
const CARDS = process.env.FIXTURES_DIR || new URL("./fixtures/", import.meta.url).pathname;
const PORT = Number(process.env.PORT || 8899);
const images = new Map(); const folders = new Map(); let imgSeq = 1;
const roles = new Map(); const regex = new Map(); const books = new Map(); const bindings = new Map(); const entries = new Map();
let seq = 1; const id = (p) => `${p}-${seq++}`;
let sandboxAll = false;
let badgeExplored = 3, badgeFail = false;
const log = [];
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://x`); const path = url.pathname; const m = req.method; let mm;
  if (m === "OPTIONS") return json(res, 204, {});
  const raw = await readBody(req); let body = {}; try { body = raw.length && !path.includes("/image/upload") && !path.includes("/preset-imports/preview") ? JSON.parse(raw.toString()) : {}; } catch {}
  log.push({ m, path, body }); if (path !== "/__log") console.log(m, path, JSON.stringify(body).slice(0, 160));
  if (path === "/__log") return json(res, 200, log);
  if (path.startsWith("/fixtures/")) { const f = pathMod.join(CARDS, path.slice(10)); if (!fs.existsSync(f)) return json(res, 404, {}); res.writeHead(200, { "content-type": f.endsWith(".png") ? "image/png" : "application/json", "access-control-allow-origin": "*" }); return res.end(fs.readFileSync(f)); }
  // 沙箱卡：/__sandbox?on=1 之後所有卡都當沙箱卡開（on=0 關）；或對某張卡 PUT author-asset 存 pageMode=sandbox
  if (path === "/__sandbox") { sandboxAll = url.searchParams.get("on") === "1"; return json(res, 200, { sandboxAll }); }
  // 遊戲卡：/__game?roleId=…&images=5&tags=19,492 把那張卡的作者資產標成遊戲宣告（宣傳圖用 /img/ 佔位）；第 3 張帶 bad 時存檔回拒收
  if (path === "/__game") { const id = url.searchParams.get("roleId"), n = Number(url.searchParams.get("images") ?? 5), tags = (url.searchParams.get("tags") ?? "").split(",").filter(Boolean).map(Number), cur = regex.get(id) ?? { rules: [], mountTrigger: "", mountLayer: "over", pageMode: "sandbox", status: "passed", version: 1 }; const game = { engine: "phaser", ...(n ? { promoImages: Array.from({ length: n }, (_, i) => `http://127.0.0.1:${PORT}/img/${40 + i}.png${url.searchParams.get("bad") === String(i) ? "?bad" : ""}`) } : {}), ...(tags.length ? { tags } : {}) }; regex.set(id, { ...cur, pageMode: "sandbox", game, ...(tags.length ? { gameContractVersion: 2 } : {}) }); return json(res, 200, regex.get(id)); }
  if (path === "/__reset") { roles.clear(); regex.clear(); books.clear(); bindings.clear(); entries.clear(); log.length = 0; return json(res, 200, { ok: true }); }
  // 圖片本體是公開網址，<img> 不會帶 Bearer：放在鑑權前面
  if (path.startsWith("/img/")) { const n = parseInt(path.slice(5), 10); if (!path.endsWith(".png")) { res.writeHead(200, { "content-type": "application/octet-stream", "access-control-allow-origin": "*" }); return res.end(Buffer.alloc(16)); } res.writeHead(200, { "content-type": "image/svg+xml", "access-control-allow-origin": "*" }); return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="768"><rect width="100%" height="100%" fill="hsl(${(n * 47) % 360} 60% 70%)"/><text x="50%" y="50%" font-size="64" text-anchor="middle" fill="#fff">${n}</text></svg>`); }
  // 角色詳情是公開讀接口：Worker 登記時不帶 token 去讀它，放在鑑權前面
  if (path === "/open/v1/role/detail") { const r = roles.get(url.searchParams.get("roleId")); return r ? json(res, 200, { ...r, talkExample: JSON.stringify(r.talkExample ?? []) }) : json(res, 404, { error: "not_found" }); }
  if (m === "GET" && (mm = path.match(/^\/open\/v1\/hosting\/revisions\/([^/]+)\/review$/))) {
    const rid = decodeURIComponent(mm[1]), r = roles.get(rid);
    if (!r) return json(res, 404, { error: "not_found" });
    const q = encodeURIComponent(rid), bIds = bindings.get(rid) ?? [], a = regex.get(rid);
    const responses = {
      [`/role/detail?roleId=${q}`]: { ...r, roleDetailDesc: r.roleDetailDesc ?? "", talkExample: JSON.stringify(r.talkExample ?? []) },
      [`/worldbook/bindings?roleId=${q}`]: { bindings: bIds.map((b) => books.get(b)).filter(Boolean) },
      ...(a ? { [`/role/author-asset?roleId=${q}`]: a } : {}),
    };
    for (const bid of bIds) {
      const bq = encodeURIComponent(bid), b = books.get(bid);
      if (b) responses[`/worldbook/detail?worldbookId=${bq}`] = b;
      responses[`/worldbook/entry/list?worldbookId=${bq}`] = { list: (entries.get(bid) ?? []).map((e, i) => ({ ...e, keywords: JSON.stringify(e.keywords ?? []), secondaryKeywords: JSON.stringify(e.secondaryKeywords ?? []), activationCount: i * 3 })) };
    }
    return json(res, 200, { responses });
  }
  // 應用獎勵：公開方案免登入，其餘要 token；情境切換見 mock-rewards.mjs 開頭
  if (path === "/__rewards" || /^\/open\/v1\/apps\/[^/]+\/rewards\/plan$/.test(path)) { await handleRewards({ m, path, url, body, json, res }); return; }
  // 月卡：方案清單免登入、情境切換見 mock-plans.mjs 開頭
  if ((path === "/__plans" || path === "/open/v1/plans") && handlePlans({ m, path, url, body, json, res })) return;
  // 卡片工坊：本站那一半由 vite 轉過來（HEARTHROOM_WORKSHOP_MOCK），有的不必登入，自己判斷
  if ((path.startsWith("/__workshop") || path.startsWith("/v1/") || path.startsWith("/open/v1/workshop") || path === "/open/v1/player/role-settings/save") && await handleWorkshop({ m, path, url, body, req, json, res })) return;
  // 徽章統計（成就頁即時刷新走查）：Worker 用機密應用換 token 再讀；/__badges?explored=<數字> 調整探索數，看「進度已更新」；fail=1 讓統計端點回 503，看失敗靜默
  if (path === "/__badges") { if (url.searchParams.has("explored")) badgeExplored = Number(url.searchParams.get("explored")) || 0; if (url.searchParams.has("fail")) badgeFail = url.searchParams.get("fail") === "1"; return json(res, 200, { explored: badgeExplored, fail: badgeFail }); }
  if (m === "POST" && path === "/oauth/token" && raw.toString().includes("grant_type=client_credentials")) return json(res, 200, { access_token: "mock-badges", token_type: "Bearer", expires_in: 3600 });
  if (m === "POST" && path === "/open/v1/community/badges/metrics") return badgeFail ? json(res, 503, { error: "unavailable" }) : json(res, 200, { items: (body.accountNos ?? []).map((accountNo) => ({ accountNo, effectiveInvites: 0, netTopupUsdMicros: 0, consumedCredits: 0, complete: true, paidInvites: 0, paidInvites100At: null, starlightAt: null, exploredRoles: badgeExplored, exploredRoles500At: null })) });
  // 對話匯入的計費狀態：情境與網址見 mock-imports.mjs 開頭
  if ((path.startsWith("/__imports/") || path.startsWith("/open/v1/conversation/imports") || path === "/open/v1/conversation/owned") && handleImports({ m, path, url, body, json, res })) return;
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return json(res, 401, { error: "unauthorized", message: "A valid bearer token is required." });
  // 長期指令與指令組：形狀與情境見 mock-directives.mjs（路徑含 preset，要排在預設之前）
  if ((path === "/__directives" || path.startsWith("/__directives/") || path.startsWith("/open/v1/conversation/directive") || path.startsWith("/open/v1/player/directive-preset") || path === "/open/v1/player/card-directive/save") && await handleDirectives({ m, path, url, body, json, res })) return;
  // 我的預設與畫布的預設綁定：形狀與情境見 mock-presets.mjs
  if ((path === "/__presets" || path.startsWith("/__presets/") || path.includes("preset") || path.startsWith("/open/v1/conversation/response-settings")) && await handlePresets({ m, path, url, body, raw, req, json, res })) return;
  if (path === "/open/v1/me") return json(res, 200, { accountNumId: mockAccountNumId(), nickName: "測試作者", avatar: "" });
  if (path === "/open/v1/tag/canonical") return json(res, 200, { language: url.searchParams.get("language"), dimensions: [
    { dimension: "genre", tags: [{ slug: "romance", name: "戀愛", dimension: "genre", visibility: "public" }, { slug: "mystery", name: "推理", dimension: "genre", visibility: "public" }, { slug: "fantasy", name: "西幻", dimension: "genre", visibility: "public" }] },
    { dimension: "setting", tags: [{ slug: "campus", name: "校園", dimension: "setting", visibility: "public" }, { slug: "frontier", name: "邊境", dimension: "setting", visibility: "public" }] },
  ] });
  // 作者資產（正則規則 + 功能欄）：形狀照 server 的 authorAssetResponse
  if (m === "GET" && path === "/open/v1/role/author-asset") { const a = regex.get(url.searchParams.get("roleId")); return json(res, 200, a ?? { rules: [], mountTrigger: "", mountLayer: "", pageMode: "classic", status: "none", version: 0 }); }
  if (m === "PUT" && (mm = path.match(/^\/open\/v1\/role\/([^/]+)\/author-asset$/))) { const cur = regex.get(mm[1]); const have = cur ? cur.version : 0; if ((body.version ?? 0) !== have) return json(res, 409, { error: "version_conflict" }); if (!["under", "over", "cover", ""].includes(body.mountLayer ?? "")) return json(res, 400, { error: "validate_reject" }); const bad = (body.game?.promoImages ?? []).findIndex((u) => String(u).endsWith("?bad")); if (bad >= 0) return json(res, 400, { error: "validate_reject", detail: { reason: "promoImageFormat", index: bad } }); if (body.gameContractVersion === 2 && !body.game?.tags?.length) return json(res, 400, { error: "validate_reject", detail: { reason: "gameTags", index: -1 } }); const keptPromo = cur?.game?.promoImages ?? cur?.gameDraft?.promoImages; const game = body.game === null ? undefined : body.game ? { ...body.game, promoImages: body.game.promoImages === null ? undefined : body.game.promoImages ?? keptPromo } : cur?.game, gameV = body.game ? body.gameContractVersion ?? cur?.gameContractVersion : body.game === null ? undefined : cur?.gameContractVersion; const gameDraft = game ? undefined : body.game === null ? (cur?.game?.promoImages?.length ? { promoImages: cur.game.promoImages } : cur?.gameDraft) : cur?.gameDraft; const a = { rules: body.rules ?? [], mountTrigger: body.mountTrigger ?? "", mountLayer: body.mountLayer || "over", pageMode: body.pageMode || "classic", ...(body.cardFormat ? { cardFormat: body.cardFormat } : {}), ...(body.openingPage ? { openingPage: body.openingPage } : {}), ...(body.openingMode ? { openingMode: body.openingMode } : {}), ...((body.permissions ?? cur?.permissions)?.length ? { permissions: body.permissions ?? cur.permissions } : {}), ...(game ? { game } : {}), ...(gameV ? { gameContractVersion: gameV } : {}), ...(gameDraft ? { gameDraft } : {}), status: "passed", version: have + 1 }; regex.set(mm[1], a); return json(res, 200, a); }
  // ── 舞台（Moonstage）在本機也能開：模型清單讀 fixtures/models.json（本機合成目錄），其餘給最小形狀 ──
  if (path === "/open/v1/models") { const f = pathMod.join(CARDS, "models.json"); return fs.existsSync(f) ? (res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }), res.end(fs.readFileSync(f))) : json(res, 200, []); }
  if (path === "/open/v1/player/role-settings") return json(res, 200, { roleId: url.searchParams.get("roleId"), context: 1, selectModel: "kiro-claude-sonnet-4-5-ripple", selectModelName: "kiro-claude-sonnet-4-5-ripple", thinkingDepth: "", userName: "", userSex: "", userDefine: "", sandboxLevel: "", autoCompactEnabled: true, permanentMemory: false, multiPassEnabled: false, showAll: false, backgroundUrl: "" });
  if (m === "POST" && path === "/open/v1/player/role-settings/save") return json(res, 200, { ok: true });
  if (path === "/open/v1/player/agent-mode") return json(res, 200, { roleId: url.searchParams.get("roleId"), runtimeEnabled: true, modelSupported: false, multiPassEnabled: false, costWarning: false });
  if (path === "/open/v1/role/author-asset/serve") { const a = regex.get(url.searchParams.get("roleId")); return json(res, 200, { rules: a?.rules ?? [], mountTrigger: a?.mountTrigger ?? "", mountLayer: a?.mountLayer ?? "", pageMode: sandboxAll ? "sandbox" : a?.pageMode ?? "classic", ...(a?.cardFormat ? { cardFormat: a.cardFormat } : {}), ...(a?.openingPage ? { openingPage: a.openingPage } : {}), ...(a?.openingMode ? { openingMode: a.openingMode } : {}), ...(a?.permissions ? { permissions: a.permissions } : {}), status: a ? "passed" : "none", version: a?.version ?? 0, variants: {} }); }
  // 畫布一開就讀的兩支：真上游都有（沒存過就回空的），這裡沒接的話畫布會彈「操作未完成」
  if (m === "GET" && path === "/open/v1/player/preference") return json(res, 200, { prefs: {} });
  if (m === "GET" && path === "/open/v1/player/conversation-persona") return json(res, 200, { userName: "", userSex: "", userDefine: "", exists: false });
  if (m === "POST" && path === "/open/v1/conversation/start") { const r = roles.get(body.roleId) || {}; return json(res, 200, { conversationId: "conv-1", responseSettingsVersion: 1, presetSettingsVersion: 1, defaultRelay: r.roleWelcome ?? "你好，這是本機假上游的開場白。", isNew: true, roleInfo: { roleId: r.roleId, roleName: r.roleName, roleAvatar: r.roleAvatar || "", roleWelcome: r.roleWelcome ?? "" }, historyConversation: null }); }
  if (path === "/open/v1/conversation/messages") return json(res, 200, { list: [], hasMore: false });
  if (path === "/open/v1/conversation/archives") return json(res, 200, { archives: [{ conversationId: "conv-1", title: "", lastMessage: "開場白", messageCount: 1, isCurrent: true, createTime: "2026-09-06T08:49:57Z", lastUpdateTime: "2026-09-06T08:49:57Z" }], count: 1, limit: 20 });
  if (path === "/open/v1/conversation/notepad") return json(res, 200, { content: "", maxLength: 10000 });
  if (path === "/open/v1/notepad/templates") return json(res, 200, { list: [], maxCount: 50, maxLength: 10000, maxTitle: 40 });
  if (path === "/open/v1/conversation/ws-ticket") return json(res, 200, { ticket: "t-1", expiresIn: 60 });
  if (path.startsWith("/open/v1/conversation/memory")) return json(res, 200, { atoms: [] });
  if (path === "/open/v1/role/multiPassPreference" || path === "/open/v1/player/multi-pass") return json(res, 200, {});
  if (path.startsWith("/open/v1/me/rewards") && await handleRewards({ m, path, url, body, json, res })) return;
  if (path.startsWith("/open/v1/me/plans") && handlePlans({ m, path, url, body, json, res })) return;
  // 錢包照契約形狀（docs/openapi.json）：score 永久、tempScore 限時、expiries 限時積分逐筆明細
  if (path === "/open/v1/me/wallet") return json(res, 200, { score: 999596, plans: [{ tier: "member", expiresAt: Date.now() + 86400e3 * 30 }], ...walletExtras() });
  // 對話支出：服務依 language 標頭給選單上的模型名與線路名；目錄對不到的舊列兩個都沒有
  const lane = { "zh-Hant": "白露", "zh-Hans": "白露", en: "Dew", ja: "白露", ko: "이슬" }[req.headers.language] ?? "Dew";
  const chatRows = [
    { id: 5, record: "chat", recordType: "sub", score: 478, createTime: new Date(Date.now() - 60e3).toISOString(), modelName: "Gemini-4-Argon", laneName: lane,
      // 一次消費從三種來源扣（伺服器合併後的形狀，studio 任務 2026-11-14-ledger-group-per-turn）：錢包那一行可以點開
      parts: [{ source: "purchase", amount: 212 }, { source: "plan_daily", amount: 150 }, { source: "checkin", amount: 116 }] },
    { id: 4, record: "chat", recordType: "sub", score: 308, createTime: new Date(Date.now() - 120e3).toISOString(), modelName: "DeepSeek V4.1 Flash", laneName: "DeepInfra", parts: [{ source: "purchase", amount: 308 }] },
    { id: 3, record: "chat", recordType: "sub", score: 349, createTime: new Date(Date.now() - 180e3).toISOString(), modelName: "Claude Opus 5.5", laneName: { "zh-Hant": "凌波", "zh-Hans": "凌波", en: "Ripple", ja: "凌波", ko: "잔물결" }[req.headers.language] ?? "Ripple" },
  ];
  const hourStart = new Date(Math.floor(Date.now() / 3600e3) * 3600e3).toISOString();
  if (path === "/open/v1/me/score/records") return json(res, 200, { total: 4 + chatRows.length + planRecords().length, size: 30, pages: 1, hasNextPage: false, records: [
    { id: 7, record: "rebate", recordType: "add", score: 412, count: 38, hourStart, createTime: new Date(Date.now() - 30e3).toISOString() },
    ...chatRows,
    ...planRecords(),
    { id: 6, record: "campaign", recordType: "add", score: 2500, createTime: new Date(Date.now() - 1800e3).toISOString(), rankHonor: { zone: "all", window: "day", band: 3 } },
    { id: 2, record: "chat", recordType: "sub", score: 1, createTime: new Date().toISOString() },
    { id: 1, record: "grant", recordType: "add", score: 10000, createTime: new Date(Date.now() - 3600e3).toISOString() },
  ] });
  // 建卡：連同「我的卡片」與登記那條路會讀的欄位一起存（characterRoleId／accountNumId／creationMethod），
  // 本機的 /mine 與登記額度才走得通。
  if (m === "POST" && path === "/open/v1/role") { const roleId = id("role"); roles.set(roleId, { roleId, characterRoleId: roleId, roleName: body.roleName, roleDesc: body.roleDesc || "", roleWelcome: body.roleWelcome || "", language: body.language, visibility: "private", roleVisibility: "private", accountNumId: 424242, authorName: "測試作者", creationMethod: "hearthroom", roleTag: [], talkNum: 0, followNum: 0 }); return json(res, 200, { roleId }); }
  // Worker 的「我的卡片」：上游分頁形狀 roleList／total／hasNextPage
  if (path === "/open/v1/role/mine") { const all = [...roles.values()]; const n = Number(url.searchParams.get("pageNum") || 1), sz = Number(url.searchParams.get("pageSize") || 24); const pageRows = all.slice((n - 1) * sz, n * sz); return json(res, 200, { roleList: pageRows, total: all.length, hasNextPage: n * sz < all.length }); }
  if (m === "POST" && (mm = path.match(/^\/open\/v1\/role\/([^/]+)\/document$/))) { Object.assign(roles.get(mm[1]) ?? roles.set(mm[1], {}).get(mm[1]), body.fields ?? body); return json(res, 200, { ok: true }); }
  if (m === "PATCH" && (mm = path.match(/^\/open\/v1\/role\/([^/]+)\/welcome$/))) { const r = roles.get(mm[1]); Object.assign(r, { roleWelcome: body.roleWelcome, roleWelcomeAlternates: body.alternates, rolePrologue: body.prologue }); return json(res, 200, { ok: true }); }
  if (m === "POST" && (mm = path.match(/^\/open\/v1\/role\/([^/]+)\/publish$/))) return json(res, 200, { status: "pending" });
  if (path === "/open/v1/role/detail") { const r = roles.get(url.searchParams.get("roleId")); return r ? json(res, 200, { ...r, talkExample: JSON.stringify(r.talkExample ?? []) }) : json(res, 404, { error: "not_found" }); }
  if (path === "/open/v1/role/validate") return json(res, 200, { status: "ok", blockers: [], warnings: [], tokenBudget: { limits: { roleDescMaxChars: 300, roleDetailDescMaxChars: 6000, roleWelcomeMaxChars: 2000, roleOutputContractMaxChars: 2000, jailbreakMaxChars: 1200 } } });
  if (path === "/open/v1/image/upload") { const imageId = imgSeq++; const text = raw.toString("latin1"); const folderIds = [...text.matchAll(/name="folderIds"\r\n\r\n([^\r]+)/g)].map((x) => x[1]); const fname = (text.match(/filename="([^"]*)"/) || [])[1] || "a.png"; const ext = (fname.match(/\.([a-z0-9]+)$/i) || [, "png"])[1].toLowerCase(); const kind = /^(mp4|webm)$/.test(ext) ? "video" : /^(mp3|wav|ogg)$/.test(ext) ? "audio" : /^(woff2?|ttf|otf)$/.test(ext) ? "font" : "image"; const url = `http://127.0.0.1:${PORT}/img/${imageId}.${ext}`; images.set(imageId, { id: imageId, imageUrl: url, kind, mimeType: "", byteSize: raw.length, moderationState: kind === "image" ? "pending" : "unreviewed", pixelWidth: kind === "image" ? 512 : 0, pixelHeight: kind === "image" ? 768 : 0, createTime: new Date().toISOString(), folders: new Set(folderIds) }); return json(res, 200, { data: { imageId, imageUrl: url, kind, byteSize: raw.length, moderationState: "pending" } }); }
  // ── 素材圖庫：記憶體裡的圖與資料夾，形狀照 server 的 creatorImageOK({code, data}) ──
  if (path === "/open/v1/image/list") { const scope = url.searchParams.get("scope") || "all"; const fid = url.searchParams.get("folderId"); const kind = url.searchParams.get("kind") || "image"; let all = [...images.values()].sort((a, b) => b.id - a.id); if (kind !== "all") all = all.filter((i) => i.kind === kind); const usedBytes = [...images.values()].reduce((n, i) => n + i.byteSize, 0); if (scope === "unfiled") all = all.filter((i) => !i.folders.size); if (scope === "folder") all = all.filter((i) => i.folders.has(fid)); const n = Number(url.searchParams.get("pageNum") || 1), sz = Number(url.searchParams.get("pageSize") || 50); return json(res, 200, { code: 0, data: { total: all.length, quota: 10000, usedBytes, byteQuota: 500 << 20, imageList: all.slice((n - 1) * sz, n * sz).map(({ folders: _f, ...i }) => i) } }); }
  if (path === "/open/v1/image/folder/list") return json(res, 200, { code: 0, data: { folders: [...folders.values()].map((f) => ({ ...f, imageCount: [...images.values()].filter((i) => i.folders.has(f.folderId)).length })) } });
  if (m === "POST" && path === "/open/v1/image/folder/create") { if ([...folders.values()].some((f) => f.name === body.name)) return json(res, 400, { error: "duplicate_name" }); const folderId = id("folder"); folders.set(folderId, { folderId, name: body.name, sortOrder: folders.size }); return json(res, 200, { code: 0, data: { folderId, name: body.name } }); }
  if (m === "POST" && path === "/open/v1/image/folder/rename") { const f = folders.get(body.folderId); if (!f) return json(res, 404, { error: "not_found" }); f.name = body.name; return json(res, 200, { code: 0, data: {} }); }
  if (m === "POST" && path === "/open/v1/image/folder/delete") { folders.delete(body.folderId); for (const i of images.values()) i.folders.delete(body.folderId); return json(res, 200, { code: 0, data: {} }); }
  if (m === "POST" && path === "/open/v1/image/folder/addItems") { for (const iid of body.imageIds ?? []) images.get(iid)?.folders.add(body.folderId); return json(res, 200, { code: 0, data: {} }); }
  if (m === "POST" && path === "/open/v1/image/folder/removeItems") { for (const iid of body.imageIds ?? []) images.get(iid)?.folders.delete(body.folderId); return json(res, 200, { code: 0, data: {} }); }
  if (m === "POST" && path === "/open/v1/image/delete") {
    // 跟伺服器同一套：第 1 張公開中的卡在用（擋）、第 2 張玩過的人用得到、第 3 張只有草稿在用（要確認）、
    // 第 4 張已發布的擴充在用（擋）、第 5 張玩家已加入的擴充在用（要確認），其餘直接刪。
    const ids = (body.imageIds ?? [body.imageId]).map(String), card = (reason, name) => ({ roleId: `role-${reason}`, name, reason });
    const uses = { 1: ["public", card("public", "霧港燈塔")], 2: ["played", card("played", "霧港燈塔"), card("older", "雪夜末班車")], 3: ["draft", card("draft", "未完成的新卡")] };
    const ext = (workshopId, reason, name, cardName) => ({ workshopId, name, reason, ...(cardName ? { roleId: "role-public", cardName } : {}) });
    const extUses = { 4: ["public", ext("ws-1", "public", "雨夜的加班電車", "霧港燈塔"), ext("ws-2", "public", "深海圖書館")], 5: ["played", ext("ws-3", "played", "燈塔守的日記", "霧港燈塔"), ext("ws-4", "older", "舊站台")] };
    const view = (iid) => ({ imageId: iid, reason: (uses[iid] ?? extUses[iid])[0], cards: uses[iid]?.slice(1) ?? [], extensions: extUses[iid]?.slice(1) ?? [] });
    const here = ids.filter((iid) => images.has(Number(iid))), blocked = here.filter((iid) => ["1", "4"].includes(iid)), ask = here.filter((iid) => ["2", "3", "5"].includes(iid)), confirm = ask.length ? `mock-${ask.join("-")}` : "";
    const going = here.filter((iid) => !blocked.includes(iid) && (!ask.includes(iid) || body.confirm === confirm));
    if (!body.dryRun) for (const iid of going) images.delete(Number(iid));
    return json(res, 200, { code: 0, data: { dryRun: !!body.dryRun, deleted: body.dryRun ? [] : going, deletable: here.filter((iid) => !blocked.includes(iid) && !ask.includes(iid)), missing: ids.filter((iid) => !here.includes(iid)), failed: [], blocked: blocked.map(view), needsConfirm: ask.filter((iid) => body.dryRun || !going.includes(iid)).map(view), confirm } });
  }
  if (path === "/open/v1/worldbook/bindings") { const ids = bindings.get(url.searchParams.get("roleId")) ?? []; return json(res, 200, { bindings: ids.map((b) => books.get(b)) }); }
  if (path === "/open/v1/worldbook/mine") return json(res, 200, { worldbooks: [...books.values()] });
  if (m === "POST" && path === "/open/v1/worldbook") { const worldbookId = id("wb"); books.set(worldbookId, { worldbookId, name: body.name, language: body.language }); entries.set(worldbookId, []); return json(res, 200, { worldbookId }); }
  if (m === "POST" && (mm = path.match(/^\/open\/v1\/worldbook\/([^/]+)\/document$/))) {
    const list = entries.get(mm[1]) ?? entries.set(mm[1], []).get(mm[1]);
    for (const op of body.entries ?? []) { if (op.op === "create") list.push({ ...op, entryId: id("e"), op: undefined }); else if (op.op === "update") Object.assign(list.find((e) => e.entryId === op.entryId) ?? {}, op, { op: undefined }); else if (op.op === "delete") { const i = list.findIndex((e) => e.entryId === op.entryId); if (i >= 0) list.splice(i, 1); } }
    if (body.binding?.roleId) bindings.set(body.binding.roleId, [...(bindings.get(body.binding.roleId) ?? []), mm[1]]);
    return json(res, 200, { ok: true });
  }
  if (path === "/open/v1/worldbook/entry/list") return json(res, 200, { list: (entries.get(url.searchParams.get("worldbookId")) ?? []).map((e, i) => ({ ...e, keywords: JSON.stringify(e.keywords ?? []), secondaryKeywords: JSON.stringify(e.secondaryKeywords ?? []), activationCount: i * 3 })) });
  json(res, 404, { error: "not_found", path });
}).listen(PORT, () => console.log("mock upstream on", PORT));
