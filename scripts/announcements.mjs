#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { announcementLocales } from "../shared/announcements.ts";

function check(condition, message) {
  if (!condition) throw new Error(message);
}
function text(value, budget = Infinity, wide = 1) {
  check(typeof value === "string" && value.trim() && !/[<>\0]/u.test(value), "Expected plain text");
  check(
    [...value].reduce(
      (n, ch) => n + (/\p{Script=Han}|\p{Script=Hangul}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(ch) ? wide : 1),
      0,
    ) <= budget,
    "Text too long",
  );
  return value;
}
function href(value) {
  text(value);
  check(
    !/[\s\\]/u.test(value) && (/^\/(?!\/)/.test(value) || /^https:\/\/[^/]/.test(value)),
    "Expected site path or HTTPS",
  );
  const url = new URL(value, "https://example.org");
  check(!url.username && !url.password, "Credentials are not allowed");
  return value;
}
function image(value) {
  const src = href(value.src);
  check(/\.(?:webp|png|jpe?g|avif)$/i.test(new URL(src, "https://example.org").pathname), "Expected raster image");
  return { src, alt: text(value.alt) };
}
function block(b) {
  if (b.type === "image") return { type: b.type, ...image(b) };
  if (b.type === "link") return { type: b.type, text: text(b.text), href: href(b.href) };
  check(["paragraph", "heading", "bullet"].includes(b.type), "Unsupported block");
  return { type: b.type, text: text(b.text) };
}
export function parseAnnouncement(input) {
  const { id, category, audience, targets = null, startsAt, endsAt = null, popup = false } = input;
  check(typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id), "Invalid announcement slug");
  check(
    ["news", "models"].includes(category) && ["everyone", "members", "list"].includes(audience),
    "Invalid category or audience",
  );
  check(
    audience === "list"
      ? Array.isArray(targets) &&
          targets.length &&
          targets.every((h) => typeof h === "string" && /^[a-z]{8}$/.test(h)) &&
          new Set(targets).size === targets.length
      : targets === null,
    "List delivery requires unique public handles",
  );
  check(
    Number.isSafeInteger(startsAt) &&
      startsAt > 0 &&
      (endsAt === null || (Number.isSafeInteger(endsAt) && endsAt > startsAt && endsAt > Date.now())),
    "Invalid delivery window (Unix milliseconds)",
  );
  check(typeof popup === "boolean", "Invalid popup flag");
  const content = {};
  for (const lang of announcementLocales) {
    const copy = input.content?.[lang];
    check(copy && Array.isArray(copy.body) && copy.body.length, "Missing copy for " + lang);
    content[lang] = {
      title: text(copy.title, 40),
      summary: text(copy.summary, 120, 2),
      body: copy.body.map(block),
      ...(copy.cover != null && { cover: image(copy.cover) }),
    };
    check(copy.button == null, "Use a link block in the body instead of a button");
  }
  const imageCounts = Object.values(content).map((c) =>
    [!!c.cover, c.body.filter((b) => b.type === "image").length].join(":"),
  );
  check(
    new Set(imageCounts).size === 1,
    "Provide every cover and inline image with localized alt text in all five languages",
  );
  return { id, category, audience, targets, startsAt, endsAt, popup, content };
}

const esc = (value) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function preview(draft) {
  const picture = (p) =>
    p
      ? '<img referrerpolicy="no-referrer" src="' +
        esc(new URL(p.src, "https://sukisuki.ai").href) +
        '" alt="' +
        esc(p.alt) +
        '">'
      : "";
  const render = (b) =>
    b.type === "image"
      ? picture(b)
      : b.type === "link"
        ? "<p><u>" + esc(b.text) + "</u> · " + esc(b.href) + "</p>"
        : b.type === "heading"
          ? "<h3>" + esc(b.text) + "</h3>"
          : "<p>" + (b.type === "bullet" ? "• " : "") + esc(b.text) + "</p>";
  const detail = (copy, short = false) =>
    "<article><small>" +
    draft.category +
    " · " +
    new Date(draft.startsAt).toISOString() +
    "</small><h2>" +
    esc(copy.title) +
    "</h2>" +
    picture(copy.cover) +
    (short ? copy.body.slice(0, 3) : copy.body).map(render).join("") +
    "</article>";
  return (
    `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Announcement preview</title>
  <style>body{font:15px/1.8 system-ui;background:#eee;color:#242424}section,aside{background:white;border-radius:16px;margin:24px auto;overflow-wrap:anywhere}section{display:grid;grid-template-columns:300px 1fr;max-width:920px;height:640px}nav{border-right:1px solid #ddd;padding:24px}article{overflow:auto;padding:32px}aside{max-width:440px;max-height:78vh;overflow:auto}img{width:100%;border-radius:12px}</style>
  <h1>${draft.audience} · ${draft.targets?.length ?? ""} · popup ${draft.popup} · ends ${draft.endsAt ? new Date(draft.endsAt).toISOString() : "—"}</h1>` +
    Object.entries(draft.content)
      .map(
        ([lang, c]) =>
          `<section lang="${lang}"><nav>${lang}<h3>${esc(c.title)}</h3>${esc(c.summary)}</nav>${detail(c)}</section>${draft.popup ? "<aside>" + detail(c, true) + "</aside>" : ""}`,
      )
      .join("")
  );
}
export function publication(draft, confirmation, confirmPopup = false) {
  const digest = createHash("sha256").update(JSON.stringify(draft)).digest("hex");
  if (confirmation === undefined) return { digest, html: preview(draft) };
  check(
    confirmation === digest && (!draft.popup || confirmPopup),
    "Preview this exact draft and confirm the popup separately",
  );
  const { id, category, audience, startsAt, endsAt, popup, content, targets } = draft;
  const sql = `INSERT INTO announcements(id,category,audience,starts_at,ends_at,popup,content,targets)
    VALUES(?,?,?,?,?,?,?,?)`;
  const params = [
    id,
    category,
    audience,
    startsAt,
    endsAt,
    +popup,
    JSON.stringify(content),
    targets && JSON.stringify(targets),
  ];
  check(Buffer.byteLength(JSON.stringify(params)) < 1_000_000, "Announcement exceeds the publishing payload budget");
  return { sql, params };
}

export async function publishVerified(draft, confirmation, confirmPopup, query) {
  const { sql, params } = publication(draft, confirmation, confirmPopup);
  const write = await query(sql, params);
  check(write.success && write.meta?.changes > 0, "Write not confirmed; verify before retrying");
  const read = await query(
    `SELECT category,audience,starts_at,ends_at,popup,popup_until,
    category=?2 AND audience=?3 AND starts_at=?4 AND ends_at IS ?5 AND popup=?6 AND content=?7
    AND (SELECT count(*) FROM announcement_targets WHERE announcement_id=?1)=json_array_length(coalesce(?8,'[]'))
    AND NOT EXISTS (SELECT 1 FROM json_each(?8) h WHERE NOT EXISTS
      (SELECT 1 FROM announcement_targets t WHERE t.announcement_id=?1 AND t.member_id=(SELECT id FROM members WHERE handle=h.value))) AS matched
    FROM announcements WHERE id=?1`,
    params,
  );
  check(
    read.success && read.results?.length === 1 && read.results[0].matched === 1,
    "Missing or inconsistent durable readback",
  );
  return read.results[0];
}

async function run([action, file, target, confirmation, popup, ...extra]) {
  const draft = parseAnnouncement(JSON.parse(readFileSync(file, "utf8")));
  if (action === "preview" && target && !confirmation) {
    const { digest, html } = publication(draft);
    writeFileSync(target, html, { flag: "wx", mode: 0o600 });
    console.log("Review all languages and delivery settings. Confirmation digest:", digest);
    return;
  }
  check(
    action === "publish" &&
      ["--local", "--remote"].includes(target) &&
      confirmation &&
      !extra.length &&
      (!popup || popup === "--confirm-popup"),
    "Use preview input.json output.html or publish input.json --local|--remote DIGEST [--confirm-popup]",
  );
  const { getPlatformProxy, unstable_readConfig } = await import("wrangler");
  const configPath = join(fileURLToPath(new URL("..", import.meta.url)), "wrangler.toml");
  const publish = (query) => publishVerified(draft, confirmation, popup === "--confirm-popup", query);
  if (target === "--local") {
    const proxy = await getPlatformProxy({ configPath, remoteBindings: false });
    try {
      console.log(
        await publish((sql, params) =>
          proxy.env.DB.prepare(sql)
            .bind(...params)
            .all(),
        ),
      );
    } finally {
      await proxy.dispose();
    }
    return;
  }
  console.log(await publish(remoteQuery(unstable_readConfig({ config: configPath }))));
}

async function loadWranglerAuth() {
  // workers-utils 0.36 bundles CommonJS dependencies in its ESM entry.
  // Supply require only while importing the SDK in this standalone CLI.
  const shim = !Object.hasOwn(globalThis, "require");
  if (shim) globalThis.require = createRequire(import.meta.url);
  try {
    return [await import("@cloudflare/workers-auth"), await import("@cloudflare/workers-auth/wrangler")];
  } finally {
    if (shim) delete globalThis.require;
  }
}

async function existingWranglerAuth(config) {
  const [{ getAuthFromEnv }, { createWranglerAuth, createWranglerProfileStore }] = await loadWranglerAuth();
  // Account discovery must use the same login as the D1 requests.
  check(!getAuthFromEnv(), "Conflicting Cloudflare credentials");
  const logger = { debug() {}, log() {}, info() {}, warn() {}, error() {} };
  const noPrompt = () => {
    throw new Error("Specify CLOUDFLARE_ACCOUNT_ID for non-interactive publishing");
  };
  const auth = createWranglerAuth({
    logger,
    userAgent: "hearthroom-announcements",
    prompt: noPrompt,
    select: noPrompt,
    isNoDefaultValueProvidedError: () => false,
  });
  auth.setProfile(createWranglerProfileStore({ logger }).resolve({ cwd: dirname(config.configPath) }));
  return auth;
}

// Wrangler can redirect both account discovery and OAuth refresh via the environment.
// This publisher only talks to Cloudflare's public production endpoints.
function checkWranglerEndpoints(env, config) {
  const overrides = [
    "CLOUDFLARE_API_BASE_URL",
    "CF_API_BASE_URL",
    "WRANGLER_AUTH_DOMAIN",
    "WRANGLER_AUTH_URL",
    "WRANGLER_TOKEN_URL",
    "WRANGLER_REVOKE_URL",
  ];
  check(
    overrides.every((key) => env[key] === undefined) &&
      (env.WRANGLER_API_ENVIRONMENT ?? "production") === "production" &&
      (env.CLOUDFLARE_COMPLIANCE_REGION ?? "public") === "public" &&
      (config.compliance_region ?? "public") === "public",
    "Expected default Wrangler endpoints",
  );
}

// Use D1's bound query endpoint. A file import can interrupt unrelated readers.
export function remoteQuery(config, { env = process.env, wranglerAuth = existingWranglerAuth, request = fetch } = {}) {
  const database = config.d1_databases.find((d) => d.binding === "DB")?.database_id;
  let { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = env;
  return async (sql, params) => {
    check(database, "Missing DB binding");
    if (!token) {
      checkWranglerEndpoints(env, config);
      const auth = await wranglerAuth(config);
      const session = await auth.getOAuthTokenFromLocalState();
      check(session, "Missing Wrangler login");
      account = account || (await auth.getOrSelectAccountId(config));
      token = session;
    }
    check(account, "Missing D1 deployment configuration");
    const endpoint =
      "https://api.cloudflare.com/client/v4/accounts/" +
      encodeURIComponent(account) +
      "/d1/database/" +
      encodeURIComponent(database) +
      "/query";
    const response = await request(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ sql, params }),
    });
    check(response.ok, "D1 request failed; verify before retrying");
    const data = await response.json();
    check(data.success && data.result?.length === 1, "D1 result unknown; verify before retrying");
    return data.result[0];
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await run(process.argv.slice(2));
  } catch (error) {
    console.error(
      process.argv[2] === "publish"
        ? "Publication not verified. Check configuration and existing delivery before retrying."
        : error instanceof SyntaxError
          ? "Invalid JSON"
          : error.message,
    );
    process.exitCode = 1;
  }
}
