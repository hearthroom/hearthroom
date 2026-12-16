/**
 * 遊戲專區的假端點，給本機開發與 QA 走查用（任務 2026-12-14-game-zone-frontend）。
 * 形狀照 docs studio/tasks/2026-12-14-game-zone-frontend/api-contract.md；那份改了這裡跟著改。
 * 站台 Worker 第一、二輪上線後就不用它。
 *
 * 它是一層代理：遊戲專區用得到的端點自己回，其餘原樣轉給 Worker（HEARTHROOM_WORKER，預設 :8787）。
 * 一般榜單的回應經過它時，每第三張卡標成遊戲卡（看「遊戲」標記用）。
 *
 *   node scripts/mock-games.mjs                                   # :8898
 *   HEARTHROOM_GAMES_MOCK=http://127.0.0.1:8898 npm run dev:web
 *
 * 帶 Bearer 就算登入（同 mock-upstream）。/__games?scenario=<名稱> 切情境，/__games/reset 清空：
 *   (空)         遊戲榜有卡、組件齊、玩過卡片 701（可以投票）
 *   empty        還沒有任何遊戲卡、組件目錄全空
 *   error        遊戲榜與組件目錄回 500
 *   notplayed    卡片頁的人沒玩過（不能投）
 *   lowvotes     卡片的類型票都不到門檻（只顯示作者選的）
 *   preview      其他源預覽次數用完（源頁與組件頁回 preview_limit）
 * 加入其他源時，倉庫名決定結果：github:x/down（讀不到）、x/notsource、x/reserved、x/blocked、x/limit、x/rate；
 * 其他任何 github:擁有者/倉庫 都會成功。預先加好三個：alice/pixel-kit（正常）、x/gone（倉庫不見）、x/banned（已封鎖）。
 */
import http from "node:http";
import fs from "node:fs";

const PORT = Number(process.env.PORT || 8898);
const WORKER = process.env.HEARTHROOM_WORKER || "http://127.0.0.1:8787";
const IMG = process.env.MOCK_IMG_BASE || "http://127.0.0.1:8899";
const SELF = `http://127.0.0.1:${PORT}`;
const TAGS = JSON.parse(fs.readFileSync(new URL("../shared/game-tags.json", import.meta.url), "utf8"));
const now = Date.now();
const DAY = 86400e3;

let scenario = "";
let sources = [];
let votes = new Map(); // cardId → Map(tagId → { votes, author, mine })
let reports = [];

const NAMES = [
  ["霧港棋局", "回合制港口爭奪，每一步都會改變潮汐。"], ["星糖社的夜班", "經營一家深夜甜點店，客人各有故事。"],
  ["迷宮與她", "Roguelike 地城，每層都會遇到同一個人。"], ["龍之卡牌", "牌組構築對戰，AI 會記住你的打法。"],
  ["列車偵探", "在跨洋列車上找出兇手，結局取決於你的推理。"], ["雪國生存記", "資源管理與抉擇，活過這個冬天。"],
  ["放課後偶像計畫", "養成模擬，三年後的舞台由你決定。"], ["賽博當鋪", "討價還價、鑑定贓物，小心警察。"],
  ["魔女的藥草園", "種植、調配、販售的悠閒經營。"], ["深海通訊", "文字解謎，對面的人真的存在嗎？"],
  ["戰國軍師", "策略模擬，一句話就能改變戰局。"], ["貓咪咖啡館大亨", "放置經營，越多貓越多客。"],
];
const GENRES = [[21, 4214, 19], [122, 1662], [597, 3964], [1702, 9], [1742, 4182], [1664, 599, 4166], [4136, 3871], [492, 21, 1643]];
const gameCards = NAMES.map(([name, summary], i) => ({
  id: String(701 + i), num: 701 + i, roleId: `game-role-${i}`, zone: "all", rating: i === 7 ? "PG15" : "G",
  name, summary, names: { zh: name, en: name, ja: name, ko: name }, summaries: { zh: summary, en: summary, ja: summary, ko: summary },
  avatarUrl: `${IMG}/img/${30 + i}.png`, backgroundUrl: null, slug: null,
  tags: i % 2 ? ["奇幻", "冒險"] : ["推理"], author: { handle: `author${i % 4}`, accountNumId: 9000 + i, name: ["霧港", "星糖", "Kai", "海鹽汽水"][i % 4], avatar: "" },
  talkNum: 3000 - i * 170, followNum: 120 - i * 7, trending: 0, heat: 9000 - i * 600,
  registeredAt: now - i * DAY, syncedAt: now, updatedAt: now - i * DAY / 2, isGame: true,
  gameTags: GENRES[i % GENRES.length],
}));
const byId = new Map(gameCards.map((c) => [c.id, c]));

function voteState(cardId) {
  if (!votes.has(cardId)) {
    const card = byId.get(cardId);
    const m = new Map();
    (card?.gameTags ?? []).forEach((id, i) => m.set(id, { votes: scenario === "lowvotes" ? 1 : 12 - i * 3, author: true, mine: false }));
    if (scenario !== "lowvotes") { m.set(1662, { votes: 3, author: false, mine: false }); m.set(4182, { votes: 7, author: false, mine: false }); }
    votes.set(cardId, m);
  }
  return votes.get(cardId);
}
function gameTagVotes(cardId) {
  return [...voteState(cardId).entries()].map(([id, v]) => ({ id, ...v }))
    .filter((v) => v.author || v.mine || v.votes >= 3)
    .sort((a, b) => b.votes - a.votes || Number(b.author) - Number(a.author));
}
const voteFor = (signedIn) => signedIn
  ? (scenario === "notplayed" ? { canVote: false, reason: "played", limit: 5 } : { canVote: true, limit: 5 })
  : { canVote: false, reason: "login", limit: 5 };

const promo = (n, i) => `${SELF}/__img/promo/${n}-${i}.svg`;
function detail(card, signedIn) {
  const i = Number(card.id) - 701;
  const promoImages = i === 2 ? [] : i === 1 ? [promo(card.id, 1)] : Array.from({ length: i === 0 ? 8 : 5 }, (_, k) => promo(card.id, k + 1));
  return {
    ...card, status: "approved",
    promoImages, gameTagVotes: gameTagVotes(card.id), gameVote: voteFor(signedIn),
    usedComponents: [
      { id: "official/game-core", version: "1.2.0", title: "遊戲核心", cover: `${SELF}/__img/comp/core.svg` },
      { id: "official/engine-phaser", version: "1.0.3", title: "Phaser 4 適配", cover: `${SELF}/__img/comp/phaser.svg` },
    ],
  };
}

const L = (zh, en) => ({ "zh-Hant": zh, "zh-Hans": zh, en, ja: en, ko: en });
const COMPONENTS = [
  ["official/game-core", "core", "none", "遊戲核心", "Game core", "回合、存檔、AI 呼叫與權威狀態，所有遊戲卡的底座。", "G"],
  ["official/engine-phaser", "engine-adapter", "phaser", "Phaser 4 適配", "Phaser 4 adapter", "把遊戲核心接上 Phaser 4，含輸入、場景與素材載入。", "G"],
  ["official/engine-three", "engine-adapter", "three", "Three.js 適配", "Three.js adapter", "給 3D 小品用的 Three.js 適配，含相機與點選。", "G"],
  ["official/ui-dialog", "ui", "dom", "對話框介面", "Dialog UI", "可換膚的對話框、選項與立繪位置。", "G"],
  ["official/template-card-battle", "template", "phaser", "卡牌對戰範本", "Card battle template", "可直接改的牌組構築範本，含 AI 對手。", "G"],
  ["official/assets-pixel-town", "asset-pack", "none", "像素小鎮素材包", "Pixel town assets", "64 張像素地圖塊與 12 個角色。", "G"],
  ["community/ui-retro-hud", "ui", "dom", "復古 HUD", "Retro HUD", "像素風血條、金錢與小地圖。", "G"],
  ["community/template-visual-novel", "template", "dom", "視覺小說範本", "Visual novel template", "選項分支、存讀檔與回想模式。", "PG12"],
  ["community/engine-pixi-bridge", "engine-adapter", "dom", "Pixi 橋接", "Pixi bridge", "非官方的 Pixi 渲染橋接。", "G"],
  ["community/dating-sim-kit", "template", "dom", "戀愛模擬工具組", "Dating sim kit", "好感度、約會事件與多結局。", "R"],
  ["official/collection", "library", "none", "收藏清單", "Collection", "有上限的已解鎖清單，給卡片程式呼叫，沒有自己的畫面。", "G"],
].map(([id, kind, engine, zh, en, summary, rating], i) => ({
  id, version: `1.${i % 3}.${i}`, kind, engine, rating, title: zh, titleEn: en, summary,
  source: id.startsWith("official/") ? "github:hearthroom/components" : "github:hearthroom/community-components",
  license: id.startsWith("official/") ? "MIT" : "Apache-2.0", authors: [id.startsWith("official/") ? "hearthroom" : "kai"],
  cover: `${SELF}/__img/comp/${i}.svg`, screenshots: i % 2 ? [] : [`${SELF}/__img/shot/${i}-1.svg`, `${SELF}/__img/shot/${i}-2.svg`, `${SELF}/__img/shot/${i}-3.svg`],
  demoCard: i === 1 ? "701" : undefined, declaredUses: 3,
}));
function manifest(c) {
  return {
    id: c.id, version: c.version, kind: c.kind, engine: c.engine, license: c.license, authors: c.authors, rating: c.rating,
    title: L(c.title, c.titleEn), summary: L(c.summary, c.summary), cover: "cover.webp",
    requires: { protocol: 2, capabilities: c.kind === "core" ? ["contexts", "cardTools", "saves"] : ["saves"], components: c.id === "official/game-core" ? {} : { "official/game-core": "^1.2.0" } },
    files: [{ path: "index.js", bytes: 48211 }, { path: "style.css", bytes: 3020 }, { path: "assets/atlas.webp", bytes: 812345 }],
    provides: { commands: ["move", "attack", "rest"], events: ["turn:start", "turn:end"], contexts: ["forecast"], tools: ["resolve_turn"], variables: null },
    saveVersion: 1, agentGuide: "",
  };
}
const publicComponent = (c, adult) => adult || c.rating !== "R";

const README_IMG = "https://placehold.co/840x360/png";
const OTHER = {
  "alice/pixel-kit": { name: "pixel-kit", title: "Alice 的像素工具箱", contact: "https://github.com/alice/pixel-kit/issues",
    readme: `# Alice 的像素工具箱\n\n收錄我自己做遊戲卡時用的小組件，**歡迎提 issue**。\n\n![預覽](${README_IMG})\n\n## 收錄規則\n\n- 只收 MIT 授權\n- 每個組件附一張截圖\n\n<script>alert(1)</script> 內嵌 HTML 會當成文字。`,
    components: [
      { id: "pixel-kit/shake", version: "0.3.1", kind: "ui", engine: "dom", rating: "G", title: "畫面震動", summary: "受擊時讓畫面抖一下，可調強度。", license: "MIT", dir: "components/shake" },
      { id: "pixel-kit/day-night", version: "1.0.0", kind: "core", engine: "none", rating: "G", title: "日夜循環", summary: "依回合推進時間，提供早晚事件。", license: "MIT", dir: "components/day-night" },
      { id: "pixel-kit/dice", version: "0.2.0", kind: "library", engine: "none", rating: "G", title: "骰子與亂數", summary: "可重播的骰子與亂數種子。", license: "MIT", dir: "components/dice" },
      { id: "pixel-kit/adult-pack", version: "0.1.0", kind: "asset-pack", engine: "none", rating: "R", title: "成人素材包", summary: "限制級素材。", license: "MIT", dir: "components/adult" },
    ] },
};
function otherSource(key) {
  const source = OTHER[key];
  if (key !== "alice/pixel-kit" || scenario !== "changed") return source;
  const name = "pixel-kit-next";
  return { ...source, name, components: source.components.map(component => ({
    ...component, id: component.id.replace(/^pixel-kit\//, name + "/"),
  })) };
}

function seedSources() {
  sources = [
    { owner: "alice", repo: "pixel-kit", name: "pixel-kit", title: "Alice 的像素工具箱", contact: "https://github.com/alice/pixel-kit/issues", addedAt: now - DAY, status: "ok" },
    { owner: "x", repo: "gone", name: "gone", title: "x/gone", addedAt: now - DAY * 2, status: "ok" },
    { owner: "x", repo: "banned", name: "banned", title: "x/banned", addedAt: now - DAY * 3, status: "blocked" },
  ];
}
seedSources();

const send = (res, code, body, headers = {}) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store", ...headers });
  res.end(code === 204 ? "" : JSON.stringify(body));
};
const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
const svg = (w, h, hue, label) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="hsl(${hue} 55% 55%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 55% 35%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><text x="50%" y="54%" font-family="sans-serif" font-size="${Math.round(h / 8)}" text-anchor="middle" fill="#fff">${label}</text></svg>`;

async function forward(req, res, raw, decorate) {
  const upstream = await fetch(WORKER + req.url, {
    method: req.method, headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "content-length", "connection"].includes(k))),
    body: ["GET", "HEAD"].includes(req.method) ? undefined : raw, redirect: "manual",
  }).catch(() => null);
  if (!upstream) return send(res, 502, { error: "worker_unreachable" });
  const headers = Object.fromEntries([...upstream.headers].filter(([k]) => !["content-encoding", "content-length", "transfer-encoding"].includes(k)));
  let body = Buffer.from(await upstream.arrayBuffer());
  if (decorate && upstream.ok && (headers["content-type"] ?? "").includes("json")) {
    try { const page = JSON.parse(body.toString()); decorate(page); body = Buffer.from(JSON.stringify(page)); } catch { /* 原樣轉 */ }
  }
  res.writeHead(upstream.status, headers);
  res.end(body);
}
const markGames = (page) => { for (const card of page.items ?? []) if (Number(card.num ?? card.id) % 3 === 0) card.isGame = true; };

http.createServer(async (req, res) => {
  const url = new URL(req.url, SELF);
  const path = url.pathname;
  const m = req.method;
  const raw = await readBody(req);
  let body = {};
  try { body = raw.length ? JSON.parse(raw.toString()) : {}; } catch { /* 不是 JSON */ }
  const signedIn = /^Bearer\s+\S+/.test(req.headers.authorization ?? "");
  const adult = url.searchParams.get("nsfw") === "1" && signedIn;
  let mm;

  if (path === "/__games") { if (url.searchParams.has("scenario")) { scenario = url.searchParams.get("scenario") ?? ""; votes = new Map(); } return send(res, 200, { scenario, sources, reports }); }
  if (path === "/__games/reset") { scenario = ""; votes = new Map(); reports = []; seedSources(); return send(res, 200, { ok: true }); }
  if ((mm = path.match(/^\/__img\/(promo|comp|shot)\/([^/]+)\.svg$/))) {
    const [w, h] = mm[1] === "comp" ? [640, 360] : [1280, 720];
    const n = [...mm[2]].reduce((a, ch) => a + ch.charCodeAt(0), 0);
    res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "max-age=3600" });
    return res.end(svg(w, h, (n * 37) % 360, mm[2]));
  }

  // ---- 遊戲榜 ----
  if (m === "GET" && path === "/v1/cards" && url.searchParams.get("game") === "1") {
    if (scenario === "error") return send(res, 500, { error: "internal" });
    const gtags = url.searchParams.getAll("gtag").map(Number);
    const sort = url.searchParams.get("sort") ?? "day";
    let items = scenario === "empty" ? [] : gameCards.filter((c) => gtags.every((t) => c.gameTags.includes(t)));
    if (sort === "new") items = [...items].sort((a, b) => b.registeredAt - a.registeredAt);
    const offset = Number(url.searchParams.get("offset") ?? 0), limit = Number(url.searchParams.get("limit") ?? 24);
    const slice = items.slice(offset, offset + limit);
    return send(res, 200, { items: slice, total: items.length, hasNext: offset + limit < items.length, limit, offset, sort }, { "X-Adult-Content": adult ? "1" : "0" });
  }
  if (m === "GET" && path === "/v1/game-tags/counts") {
    const counts = {};
    if (scenario !== "empty") for (const c of gameCards) for (const t of c.gameTags) counts[t] = (counts[t] ?? 0) + 1;
    return send(res, 200, { counts }, { "cache-control": "public, max-age=600" });
  }
  if (m === "GET" && (mm = path.match(/^\/v1\/cards\/(\d+)$/)) && byId.has(mm[1])) return send(res, 200, detail(byId.get(mm[1]), signedIn));
  if ((mm = path.match(/^\/v1\/cards\/(\d+)\/game-tags\/(\d+)$/)) && (m === "PUT" || m === "DELETE")) {
    if (!signedIn) return send(res, 401, { error: "unauthorized" });
    if (scenario === "notplayed") return send(res, 403, { error: "game_vote_not_played" });
    const tag = TAGS.tags.find((t) => t.id === Number(mm[2]));
    if (!tag || (tag.adult && url.searchParams.get("nsfw") !== "1")) return send(res, 400, { error: "invalid_game_tag" });
    const state = voteState(mm[1]);
    const mine = [...state.values()].filter((v) => v.mine).length;
    const cur = state.get(tag.id) ?? { votes: 0, author: false, mine: false };
    if (m === "PUT" && !cur.mine) {
      if (mine >= 5) return send(res, 409, { error: "game_vote_limit" });
      state.set(tag.id, { ...cur, votes: cur.votes + 1, mine: true });
    } else if (m === "DELETE" && cur.mine) state.set(tag.id, { ...cur, votes: cur.votes - 1, mine: false });
    return send(res, 200, { gameTagVotes: gameTagVotes(mm[1]), gameVote: voteFor(true) });
  }

  // ---- 組件（官方源、社群源）----
  if (m === "GET" && path === "/v1/components") {
    if (scenario === "error") return send(res, 500, { error: "internal" });
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const items = scenario === "empty" ? [] : COMPONENTS.filter((c) => publicComponent(c, adult)
      && (!url.searchParams.get("source") || c.id.startsWith(url.searchParams.get("source") + "/"))
      && (!url.searchParams.get("kind") || c.kind === url.searchParams.get("kind"))
      && (!url.searchParams.get("engine") || c.engine === url.searchParams.get("engine"))
      && (!q || c.id.includes(q) || c.title.toLowerCase().includes(q)));
    const offset = Number(url.searchParams.get("offset") ?? 0), limit = Number(url.searchParams.get("limit") ?? 24);
    return send(res, 200, { items: items.slice(offset, offset + limit), limit, offset, hasNext: offset + limit < items.length });
  }
  if (m === "GET" && (mm = path.match(/^\/v1\/components\/(official|community)\/([^/]+)$/))) {
    const c = COMPONENTS.find((x) => x.id === `${mm[1]}/${mm[2]}`);
    if (!c || !publicComponent(c, adult) || scenario === "empty") return send(res, 404, { error: "not_found" });
    return send(res, 200, { ...c, manifest: manifest(c), versions: [{ version: c.version }, { version: "1.0.0" }],
      usingCards: c.id.startsWith("official/") ? gameCards.slice(0, 4) : [] });
  }
  if (m === "POST" && path === "/v1/component-reports") {
    if (!signedIn) return send(res, 401, { error: "unauthorized" });
    reports.push(body);
    return send(res, 201, { ok: true });
  }

  // ---- 源 ----
  if (m === "GET" && (mm = path.match(/^\/v1\/component-sources\/(official|community)$/))) {
    const official = mm[1] === "official";
    return send(res, 200, {
      name: mm[1], repo: official ? "github:hearthroom/components" : "github:hearthroom/community-components",
      title: official ? "官方組件" : "社群組件", contact: `https://github.com/hearthroom/${official ? "components" : "community-components"}/issues`,
      commit: "a1b2c3d", submitUrl: `https://github.com/hearthroom/${official ? "components" : "community-components"}/blob/main/CONTRIBUTING.md`,
      readme: `# ${official ? "官方組件" : "社群組件"}\n\n${official ? "由官方團隊維護。" : "社群作者維護的組件。"}\n\n![banner](${README_IMG})\n\n## 投稿\n\n1. 照 CONTRIBUTING.md 準備資料夾\n2. 執行 \`hearthroom component submit --to ${mm[1]}\`\n3. 開 Pull Request`,
    });
  }
  if (path.startsWith("/v1/me/component-sources") && !signedIn) return send(res, 401, { error: "unauthorized" });
  if (m === "GET" && path === "/v1/me/component-sources") return send(res, 200, { items: sources, max: 20 });
  if (m === "POST" && path === "/v1/me/component-sources") {
    const text = String(body.repo ?? "").trim();
    const hit = /^(?:github:|https:\/\/github\.com\/|.*\/sources\/gh\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)\/?$/.exec(text);
    if (!hit) return send(res, 400, { error: "invalid_source" });
    const [owner, repo] = [hit[1], hit[2]];
    const fail = { down: [422, "source_unreachable"], notsource: [422, "not_a_source"], reserved: [422, "source_reserved"], blocked: [403, "source_blocked"], limit: [409, "source_limit"], rate: [429, "rate_limited"] }[repo];
    if (fail) return send(res, fail[0], { error: fail[1] });
    const existing = sources.find((s) => s.owner === owner && s.repo === repo);
    if (existing) return send(res, 200, { item: existing });
    if (sources.length >= 20) return send(res, 409, { error: "source_limit" });
    const known = otherSource(`${owner}/${repo}`);
    const name = known?.name ?? repo.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 32);
    if (sources.some((s) => s.name === name)) return send(res, 409, { error: "source_duplicate" });
    const item = { owner, repo, name, title: known?.title ?? `${owner}/${repo}`, contact: known?.contact, addedAt: Date.now(), status: "ok" };
    sources.push(item);
    return send(res, 201, { item });
  }
  if (m === "DELETE" && (mm = path.match(/^\/v1\/me\/component-sources\/([^/]+)\/([^/]+)$/))) {
    sources = sources.filter((s) => !(s.owner === mm[1] && s.repo === mm[2]));
    return send(res, 204, null);
  }
  if (m === "GET" && (mm = path.match(/^\/v1\/me\/component-sources\/([^/]+)\/([^/]+)(\/components(?:\/([^/]+))?)?$/))) {
    const [owner, repo, list, name] = [mm[1], mm[2], mm[3], mm[4]];
    const key = `${owner}/${repo}`;
    const selected = sources.find((source) => source.owner === owner && source.repo === repo);
    const added = Boolean(selected);
    if (scenario === "changed" && key === "alice/pixel-kit" && selected?.name === "pixel-kit") {
      return send(res, 409, { error: "source_changed" });
    }
    if (key === "x/banned" || repo === "blocked") return send(res, 403, { error: "source_blocked" });
    if (repo === "rate") return send(res, 503, { error: "github_rate_limited" });
    if (!added && scenario === "preview") return send(res, 429, { error: "preview_limit" });
    const known = otherSource(key) ?? (key === "bob/fx-lab" ? { name: "fx-lab", title: "FX Lab", readme: null, components: [OTHER["alice/pixel-kit"].components[0]] } : null);
    if (!known) return send(res, 404, { error: "source_missing" });
    const comps = known.components.filter((c) => adult || c.rating !== "R");
    if (list && name) {
      const c = comps.find((x) => x.id.split("/")[1] === name);
      if (!c) return send(res, 404, { error: "not_found" });
      return send(res, 200, { ...c, sourceName: known.name, commit: "f00dbabe", added, readme: `## ${c.title}\n\n${c.summary}\n\n![示意](${README_IMG})`,
        manifest: { ...manifest({ ...c, authors: [owner], titleEn: c.title }), id: c.id, version: c.version } });
    }
    if (list) {
      if (!added) return send(res, 403, { error: "source_not_added" });
      const kind = url.searchParams.get("kind"), engine = url.searchParams.get("engine");
      return send(res, 200, { items: comps.filter((c) => (!kind || c.kind === kind) && (!engine || c.engine === engine)) });
    }
    return send(res, 200, { owner, repo, name: known.name, title: known.title, contact: known.contact, commit: "f00dbabe", added, readme: known.readme, components: comps });
  }

  // 其餘交給 Worker；一般榜單與作者頁的清單把每第三張標成遊戲卡
  return forward(req, res, raw, m === "GET" && path === "/v1/cards" ? markGames : undefined);
}).listen(PORT, () => console.log("mock games on", PORT, "→", WORKER));
