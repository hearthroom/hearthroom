import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { parse } from "semver";
import { componentReadGate } from "./component-catalog-cache";
import { COMPONENT_ID, isComponentKind, isGameEngine, type SourceManifest } from "./game-contract";
import { githubBlockQuery, githubCommit, githubRepository, githubSource } from "./game-github";
import { readmeMediaBase } from "./game-readme-media";
import { useGameRateLimit } from "./game-rate-limit";
import { assertSourceNotBlocked, loadSourceSnapshot, localizeSource, readDefaultSource, readSourceComponent,
  readComponentReadme, readSourceReadme, resolveSourceRef, sourceLocale, type GameRepository, type SourceSnapshot } from "./game-source-github";
import { requireMember, requireReviewer, viewerAllowsNsfw } from "./members";
import { HttpError, type Env } from "./types";

export const gameSourceRoutes = new Hono<{ Bindings: Env }>();
const ROOT = "/v1/me/component-sources";
const SOURCE = `${ROOT}/:owner/:repo`;
const PRIVATE = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" };
const SOURCE_LIMIT = 20;
const PREVIEW_LIMIT = 30;
const INSTALL_LIMIT = 10;
const REPORT_LIMIT = 10;
const HOUR = 60 * 60_000;
const reserved = new Set(["official", "community", "gh"]);

interface SourceRow extends GameRepository {
  name: string;
  title: string;
  contact: string;
  added_at: number;
  blocked?: number;
}

function sourceRow(row: SourceRow, lang: string) {
  return { owner: row.owner, repo: row.repo, name: row.name,
    title: localizeSource(JSON.parse(row.title) as SourceManifest["title"], lang), contact: row.contact,
    addedAt: row.added_at, status: row.blocked ? "blocked" : "ok" };
}

const storedColumns = "owner,repo,name,title,contact,added_at";
const sourceMembership = (db: D1Database, memberId: string, repository: GameRepository) => db.prepare(`SELECT ${storedColumns}
  FROM member_game_component_sources WHERE member_id=? AND owner=? AND repo=?`)
  .bind(memberId, repository.owner, repository.repo).first<SourceRow>();

function parseSourceInput(raw: unknown, requestURL: string, communityURL?: string) {
  if (typeof raw !== "string" || raw.length > 500 || raw !== raw.trim()) return null;
  const direct = githubSource(raw);
  if (direct) return direct;
  const path = /^https:\/\/[^/?#]+(\/[^?#]*)$/i.exec(raw)?.[1];
  if (!path) return null;
  let input: URL;
  try { input = new URL(raw); } catch { return null; }
  if (input.protocol !== "https:" || input.username || input.password || input.search || input.hash) return null;
  const communityOrigin = communityURL ? URL.parse(communityURL)?.origin : undefined;
  const match = input.origin === "https://github.com" ? /^\/([^/]+)\/([^/]+)\/?$/.exec(path)
    : [new URL(requestURL).origin, communityOrigin].includes(input.origin) ? /^(?:\/games)?\/components\/sources\/gh\/([^/]+)\/([^/]+)\/?$/.exec(path) : null;
  return match ? githubRepository(match[1]!, match[2]!) : null;
}

function pathRepository(owner: string, repo: string) {
  const repository = githubRepository(owner, repo);
  if (!repository) throw new HttpError(400, "invalid_source");
  return repository;
}

function sourceMetric(env: Env, name: string, operation: string, result: string) {
  if (env.ANALYTICS_ENABLED === "false") return;
  try { env.EVENTS?.writeDataPoint({ indexes: [name], blobs: [name, operation, result], doubles: [1] }); } catch { /* Auxiliary telemetry. */ }
}

gameSourceRoutes.use(ROOT, async (c, next) => { for (const [name, value] of Object.entries(PRIVATE)) c.header(name, value); await next(); });
gameSourceRoutes.use(`${ROOT}/*`, async (c, next) => { for (const [name, value] of Object.entries(PRIVATE)) c.header(name, value); await next(); });
gameSourceRoutes.get(ROOT, async c => {
  const member = await requireMember(c);
  const lang = sourceLocale(c.req.query("lang"));
  const rows = await c.env.DB.prepare(`SELECT ${storedColumns},EXISTS(SELECT 1 FROM game_relay_blocks b
    WHERE b.owner=s.owner AND b.repo=s.repo AND b.commit_sha='') AS blocked
    FROM member_game_component_sources s WHERE s.member_id=? ORDER BY added_at,owner,repo LIMIT ?`)
    .bind(member.id, SOURCE_LIMIT).all<SourceRow>();
  return c.json({ items: rows.results.map(row => sourceRow(row, lang)), max: SOURCE_LIMIT });
});

gameSourceRoutes.post(ROOT, bodyLimit({ maxSize: 2048 }), async c => {
  const member = await requireMember(c);
  const { DB: db } = c.env;
  const now = Date.now();
  const lang = sourceLocale(c.req.query("lang"));
  try {
    const body = await c.req.json<{ repo?: unknown }>().catch(() => null);
    const repository = parseSourceInput(body?.repo, c.req.url, c.env.COMMUNITY_SITE_URL);
    if (!repository) throw new HttpError(400, "invalid_source");
    await assertSourceNotBlocked(db, repository);
    const existing = await sourceMembership(db, member.id, repository);
    if (existing) return c.json({ item: sourceRow(existing, lang) }, 200);
    if (!await useGameRateLimit(db, "source_add", member.id, Math.floor(now / HOUR), 10)) throw new HttpError(429, "rate_limited");
    const { snapshot } = await readDefaultSource(c.env, repository, c.req.url, c.executionCtx).catch(error => {
      if (error instanceof HttpError) {
        if (error.message === "not_a_source") throw new HttpError(422, "not_a_source");
        if (error.message === "source_missing" || error.message === "source_unreachable") throw new HttpError(422, "source_unreachable");
      }
      throw error;
    });
    const { source } = snapshot;
    if (reserved.has(source.name)) throw new HttpError(409, "source_reserved");
    const write = await db.prepare(`INSERT OR IGNORE INTO member_game_component_sources(${storedColumns},member_id)
      SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE (SELECT COUNT(*) FROM member_game_component_sources WHERE member_id=?7)<?8
      AND NOT EXISTS(SELECT 1 FROM game_relay_blocks WHERE owner=?1 AND repo=?2 AND commit_sha IN ('',?9))`)
      .bind(repository.owner, repository.repo, source.name, JSON.stringify(source.title), source.contact, now, member.id, SOURCE_LIMIT, snapshot.commit).run();
    const item = await sourceMembership(db, member.id, repository);
    if (item) {
      sourceMetric(c.env, "game_source_membership", "add", "ok");
      return c.json({ item: sourceRow(item, lang) }, write.meta.changes ? 201 : 200);
    }
    await assertSourceNotBlocked(db, repository, snapshot.commit);
    if (await db.prepare("SELECT 1 FROM member_game_component_sources WHERE member_id=? AND name=?").bind(member.id, source.name).first()) {
      throw new HttpError(409, "source_duplicate");
    }
    throw new HttpError(409, "source_limit");
  } catch (error) {
    const outcome = error instanceof HttpError ? ({ invalid_source: "invalid", not_a_source: "invalid", source_blocked: "blocked",
      source_limit: "limit", source_duplicate: "duplicate", source_reserved: "reserved", rate_limited: "rate_limited" } as Record<string, string>)[error.message] : undefined;
    sourceMetric(c.env, "game_source_membership", "add", outcome ?? "unreachable");
    throw error;
  }
});

gameSourceRoutes.delete(SOURCE, async c => {
  const member = await requireMember(c);
  const repository = pathRepository(c.req.param("owner"), c.req.param("repo"));
  await c.env.DB.prepare("DELETE FROM member_game_component_sources WHERE member_id=? AND owner=? AND repo=?")
    .bind(member.id, repository.owner, repository.repo).run();
  sourceMetric(c.env, "game_source_membership", "remove", "ok");
  return c.body(null, 204);
});

async function usePreview(db: D1Database, memberId: string, repository: GameRepository, now: number) {
  const hour = Math.floor(now / HOUR);
  // A retry or another component in the same repository uses the same hourly slot.
  const result = await db.prepare(`INSERT OR IGNORE INTO game_source_previews(member_id,hour,owner,repo)
    SELECT ?1,?2,?3,?4 WHERE (SELECT COUNT(*) FROM game_source_previews WHERE member_id=?1 AND hour=?2)<?5`)
    .bind(memberId, hour, repository.owner, repository.repo, PREVIEW_LIMIT).run();
  if (!result.meta.changes && !await db.prepare("SELECT 1 FROM game_source_previews WHERE member_id=? AND hour=? AND owner=? AND repo=?")
    .bind(memberId, hour, repository.owner, repository.repo).first()) throw new HttpError(429, "preview_limit");
}

async function previewSource(env: Env, repository: GameRepository, requestURL: string, memberId: string, membership: SourceRow | null, ctx: Pick<ExecutionContext,"waitUntil">) {
  try {
    await assertSourceNotBlocked(env.DB, repository);
    if (!membership) await usePreview(env.DB, memberId, repository, Date.now());
    const { snapshot, hit } = await readDefaultSource(env, repository, requestURL, ctx);
    sourceMetric(env, "game_source_fetch", "snapshot", hit ? "hit" : "ok");
    if (!membership) sourceMetric(env, "game_source_preview", "read", hit ? "hit" : "ok");
    if (reserved.has(snapshot.source.name)) throw new HttpError(404, "source_missing");
    if (membership && snapshot.source.name !== membership.name) throw new HttpError(409, "source_changed");
    return snapshot;
  } catch (error) {
    const outcome = error instanceof HttpError ? ({ preview_limit: "account_limit", source_blocked: "blocked", not_a_source: "invalid",
      rate_limited: "rate_limited", github_rate_limited: "rate_limited" } as Record<string, string>)[error.message] : undefined;
    sourceMetric(env, "game_source_fetch", "snapshot", outcome ?? "unreachable");
    if (!membership) sourceMetric(env, "game_source_preview", "read", outcome ?? "unreachable");
    throw error;
  }
}

function translatedEntry(item: SourceSnapshot["index"][number], lang: string) {
  return { ...item, title: localizeSource(item.title, lang), summary: localizeSource(item.summary, lang) };
}

function visibleReadme(readme: string | null, adult: boolean) {
  // Markdown-It recognizes images (including references) only with a literal `!`.
  // HTML is disabled by the card README renderer.
  return adult ? readme : readme?.replaceAll("![", "&#33;[") ?? null;
}

gameSourceRoutes.get(SOURCE, async c => {
  const member = await requireMember(c);
  const repository = pathRepository(c.req.param("owner"), c.req.param("repo"));
  const membership = await sourceMembership(c.env.DB, member.id, repository);
  const snapshot = await previewSource(c.env, repository, c.req.url, member.id, membership, c.executionCtx);
  const lang = sourceLocale(c.req.query("lang"));
  const adult = await viewerAllowsNsfw(c, { card: true });
  const readme = await readSourceReadme(c.env, repository, snapshot.commit, c.req.url, lang);
  await assertSourceNotBlocked(c.env.DB, repository, snapshot.commit);
  return c.json({ ...repository, name: snapshot.source.name, title: localizeSource(snapshot.source.title, lang),
    contact: snapshot.source.contact, commit: snapshot.commit, added: !!membership, readme: visibleReadme(readme, adult),
    components: snapshot.index.filter(item => adult || item.rating !== "R").map(item => translatedEntry(item, lang)) });
});

/**
 * 安裝前的詢問。標籤、檔案、雜湊與授權由 CLI 直接向 GitHub 核對，站台只當索引，
 * 這裡只回答資料庫知道的三件事，不碰 GitHub。CLI 問不到就不裝。
 */
gameSourceRoutes.get(`${SOURCE}/install-check`, async c => {
  const member = await requireMember(c);
  const repository = pathRepository(c.req.param("owner"), c.req.param("repo"));
  const commit = githubCommit(c.req.query("commit") ?? "");
  if (!commit) throw new HttpError(400, "invalid_arguments");
  const [membership, blocked, allowAdult] = await Promise.all([sourceMembership(c.env.DB, member.id, repository),
    githubBlockQuery(c.env.DB, repository.owner, repository.repo, commit).first(), viewerAllowsNsfw(c, { card: true })]);
  return c.json({ added: !!membership, blocked: !!blocked, allowAdult });
});

gameSourceRoutes.get(`${SOURCE}/components`, async c => {
  const member = await requireMember(c);
  const repository = pathRepository(c.req.param("owner"), c.req.param("repo"));
  const membership = await sourceMembership(c.env.DB, member.id, repository);
  if (!membership) throw new HttpError(403, "source_not_added");
  const { kind, engine } = c.req.query();
  if ((kind && !isComponentKind(kind)) || (engine && !isGameEngine(engine))) throw new HttpError(400, "invalid_arguments");
  const snapshot = await previewSource(c.env, repository, c.req.url, member.id, membership, c.executionCtx);
  const lang = sourceLocale(c.req.query("lang"));
  const adult = await viewerAllowsNsfw(c, { card: true });
  return c.json({ items: snapshot.index.filter(item => (adult || item.rating !== "R") && (!kind || kind === item.kind) && (!engine || engine === item.engine))
    .map(item => translatedEntry(item, lang)) });
});

function installRequest(url: string) {
  const query = new URL(url).searchParams;
  if (!["install", "version", "commit"].some(key => query.has(key))) return null;
  const version = query.get("version");
  const commit = githubCommit(query.get("commit") ?? "");
  if (["install", "version", "commit"].some(key => query.getAll(key).length !== 1) ||
      query.get("install") !== "1" || !version || parse(version)?.raw !== version || !/^\d/.test(version) || !commit) {
    throw new HttpError(400, "invalid_arguments");
  }
  return { version, commit };
}

function normalizeInstallError(error: unknown): never {
  if (error instanceof HttpError) {
    if (error.message === "not_a_source" || error.message === "not_found") throw new HttpError(404, "not_found");
    if (error.message === "source_unreachable") throw new HttpError(503, "source_unavailable");
  }
  throw error;
}

gameSourceRoutes.get(`${SOURCE}/components/:name`, async c => {
  const member = await requireMember(c);
  const repository = pathRepository(c.req.param("owner"), c.req.param("repo"));
  const { name } = c.req.param();
  if (!/^[a-z0-9-]{2,48}$/.test(name)) throw new HttpError(404, "not_found");
  const install = installRequest(c.req.url);
  const membership = await sourceMembership(c.env.DB, member.id, repository);
  let snapshot: SourceSnapshot;
  try {
    if (install) {
      if (!membership) throw new HttpError(403, "source_not_added");
      // 只給 0.13.41 以前的 CLI；新版自己向 GitHub 核對，不走這裡。
      // 安裝每次都重新向 GitHub 查標籤與源檔；一張卡連相依一次裝不到十個組件
      if (!await useGameRateLimit(c.env.DB, "source_install", member.id, Math.floor(Date.now() / 60_000), INSTALL_LIMIT)) {
        c.header("Retry-After", "60");
        throw new HttpError(429, "rate_limited");
      }
      await assertSourceNotBlocked(c.env.DB, repository, install.commit);
      const resolved = await resolveSourceRef(c.env, repository, `refs/tags/${name}@${install.version}`);
      if (resolved !== install.commit) throw new HttpError(409, "tag_commit_mismatch");
      snapshot = await loadSourceSnapshot(c.env, repository, resolved);
      if (snapshot.source.name !== membership.name) throw new HttpError(404, "not_found");
    } else snapshot = await previewSource(c.env, repository, c.req.url, member.id, membership, c.executionCtx);
  } catch (error) {
    if (install) normalizeInstallError(error);
    throw error;
  }
  const lang = sourceLocale(c.req.query("lang"));
  const adult = await viewerAllowsNsfw(c, { card: true });
  const entry = snapshot.index.find(item => item.id === `${snapshot.source.name}/${name}`);
  if (!entry || (!adult && entry.rating === "R") || (install && entry.version !== install.version)) throw new HttpError(404, "not_found");
  const [manifest, readme] = await Promise.all([readSourceComponent(c.env, repository, snapshot, entry, c.req.url),
    readComponentReadme(c.env, repository, snapshot.commit, c.req.url, lang, entry.dir)]).catch(error => {
    if (install) normalizeInstallError(error);
    throw error;
  });
  await assertSourceNotBlocked(c.env.DB, repository, snapshot.commit);
  if (install && !await sourceMembership(c.env.DB, member.id, repository)) throw new HttpError(403, "source_not_added");
  return c.json({ ...translatedEntry(entry, lang), sourceName: localizeSource(snapshot.source.title, lang),
    commit: snapshot.commit, added: !!membership, manifest,
    readme: visibleReadme(readme.readme, adult), readmeLang: readme.readmeLang,
    readmeBase: { ...repository, commit: snapshot.commit, dir: entry.dir },
  });
});

gameSourceRoutes.get("/v1/component-sources/:kind", async c => {
  const kind = c.req.param("kind");
  if (kind !== "official" && kind !== "community") throw new HttpError(404, "not_found");
  await componentReadGate(c, "source");
  const row = await c.env.DB.prepare(`SELECT src.owner,src.repo,src.commit_sha,src.title,src.contact,src.readmes
    FROM game_platform_source_metadata src WHERE src.name=? AND NOT EXISTS(SELECT 1 FROM game_relay_blocks b
      WHERE b.owner=src.owner AND b.repo=src.repo AND b.commit_sha IN ('',src.commit_sha))`).bind(kind)
    .first<{ owner: string; repo: string; title: string; contact: string; commit_sha: string; readmes: string }>();
  if (!row) throw new HttpError(404, "not_found");
  const lang = sourceLocale(c.req.query("lang"));
  const readmes = JSON.parse(row.readmes) as Record<string, string | null>;
  const repository = `${row.owner}/${row.repo}`;
  return c.json({ name: kind, repo: `github:${repository}`, title: localizeSource(JSON.parse(row.title), lang), contact: row.contact,
    commit: row.commit_sha, readme: Object.hasOwn(readmes, lang) ? readmes[lang] : readmes.default ?? null,
    readmeMedia: await readmeMediaBase(c.env, row.owner, row.repo, row.commit_sha),
    submitUrl: `https://github.com/${repository}/blob/${row.commit_sha}/CONTRIBUTING.md` });
});

gameSourceRoutes.post("/v1/component-reports", bodyLimit({ maxSize: 4096 }), async c => {
  c.header("Cache-Control", PRIVATE["Cache-Control"]);
  const member = await requireMember(c);
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  const { component, source, version, reason, note } = body ?? {};
  const repository = typeof source === "string" ? githubSource(source) : null;
  if (!repository || typeof component !== "string" || !COMPONENT_ID.test(component) ||
      typeof version !== "string" || parse(version)?.raw !== version || typeof reason !== "string" ||
      !["rating", "malicious", "copyright", "other"].includes(reason) ||
      (note !== undefined && (typeof note !== "string" || [...note].length > 500))) throw new HttpError(400, "invalid_arguments");
  if (!await useGameRateLimit(c.env.DB, "component_report", member.id, Math.floor(Date.now() / HOUR), REPORT_LIMIT)) throw new HttpError(429, "rate_limited");
  const normalized = `github:${repository.owner}/${repository.repo}`;
  const kind = component.split("/", 1)[0];
  if (kind === "official" || normalized === c.env.GAME_OFFICIAL_SOURCE) throw new HttpError(403, "component_report_forbidden");
  const adult = await viewerAllowsNsfw(c, { card: true });
  if (kind === "community") {
    const visible = await c.env.DB.prepare(`SELECT 1 FROM game_component_versions v JOIN game_component_sources s ON s.name=v.source_name
      WHERE v.component_id=? AND v.version=? AND v.status='approved' AND (? OR v.rating<>'R')
      AND s.owner=? AND s.repo=? AND s.member_id IS NULL AND s.delisted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM game_relay_blocks b WHERE b.owner=s.owner AND b.repo=s.repo AND b.commit_sha IN ('',v.commit_sha))`)
      .bind(component, version, adult ? 1 : 0, repository.owner, repository.repo).first();
    if (!visible) throw new HttpError(404, "not_found");
  } else {
    const membership = await sourceMembership(c.env.DB, member.id, repository);
    const snapshot = await previewSource(c.env, repository, c.req.url, member.id, membership, c.executionCtx);
    const entry = snapshot.index.find(item => item.id === component && item.version === version && (adult || item.rating !== "R"));
    if (!entry) throw new HttpError(404, "not_found");
    await readSourceComponent(c.env, repository, snapshot, entry, c.req.url);
  }
  const saved = await c.env.DB.prepare(`INSERT OR IGNORE INTO game_component_reports(member_id,source,component_id,component_version,reason,note,created_at)
    VALUES(?,?,?,?,?,?,?)`).bind(member.id, normalized, component, version, reason, typeof note === "string" ? note.trim() : "", Date.now()).run();
  return c.json({ ok: true }, saved.meta.changes ? 201 : 200);
});

gameSourceRoutes.get("/v1/review/component-reports", async c => {
  c.header("Cache-Control", PRIVATE["Cache-Control"]);
  await requireReviewer(c);
  const requested = Number(c.req.query("limit") ?? "30");
  if (!Number.isInteger(requested) || requested < 1 || requested > 100) throw new HttpError(400, "invalid_arguments");
  const rows = await c.env.DB.prepare(`SELECT source,component_id AS component,component_version AS version,reason,note,created_at AS createdAt
    FROM game_component_reports ORDER BY created_at DESC,source,component_id,member_id LIMIT ?`).bind(requested).all();
  return c.json({ items: rows.results });
});
