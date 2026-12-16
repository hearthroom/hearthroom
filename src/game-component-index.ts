import spdxIds from "spdx-license-ids/index.json";
import { parse, satisfies, validRange } from "semver";
import { isComponentManifest, isSourceManifest, projectComponentIndex, type ComponentManifest } from "./game-contract";
import { discardBody, encodeGitPath, githubBlockQuery, githubCommit, githubSource, GITHUB_RAW } from "./game-github";
import { defaultSourceCommit, loadSourceSnapshot, readmeFilename, README_LANGUAGES, README_LIMIT, readSourceReadme,
  recordUnknownComponentKind, type GameRepository } from "./game-source-github";
import { useGameRateLimit } from "./game-rate-limit";
import { HttpError, type Env } from "./types";

const licenses = new Set<string>(spdxIds);
const communityLicenses = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause"]);
export const isPlatformCatalogSource = (alias: string) => `${alias}.member_id IS NULL AND ${alias}.name IN ('official','community')
  AND (${alias}.name='official' OR EXISTS(SELECT 1 FROM game_platform_source_metadata p
    WHERE p.name=${alias}.name AND p.owner=${alias}.owner AND p.repo=${alias}.repo))`;
const MIB = 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const invalid = () => new HttpError(422, "component_manifest_invalid");
const unreachable = () => new HttpError(503, "component_source_unreachable");

class InvalidGitHubFile extends HttpError {
  constructor(readonly reason: "missing" | "too_large") {
    super(422, "component_manifest_invalid");
  }
}

function parseJson(data: Uint8Array): unknown {
  try { return JSON.parse(decoder.decode(data)); } catch { throw invalid(); }
}

async function getBytes(url: string, cap: number): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: "manual", signal: AbortSignal.timeout(10_000),
      headers: { "User-Agent": "Hearthroom component index", "Accept-Encoding": "identity" },
    });
  } catch { throw unreachable(); }
  const tooLarge = Number(response.headers.get("Content-Length")) > cap;
  if (!response.ok || !response.body || tooLarge) {
    await discardBody(response);
    if (response.status === 404) throw new InvalidGitHubFile("missing");
    if (response.ok && tooLarge) throw new InvalidGitHubFile("too_large");
    if (response.ok) throw invalid();
    throw unreachable();
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > cap) {
        await reader.cancel().catch(() => {});
        throw new InvalidGitHubFile("too_large");
      }
      parts.push(item.value);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw unreachable();
  } finally { reader.releaseLock(); }
  const data = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    data.set(part, offset);
    offset += part.byteLength;
  }
  return data;
}

async function sha(data: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))]
    .map(value => value.toString(16).padStart(2, "0")).join("");
}

function versionOrder(version: string): string {
  const parsed = parse(version);
  if (!parsed || parsed.raw !== version || !/^\d/.test(version)) throw invalid();
  const base = [parsed.major, parsed.minor, parsed.patch].map(part => String(part).padStart(16,"0")).join(".");
  if (!parsed.prerelease.length) return base + "z";
  const tail = parsed.prerelease.map(part => {
    const text = String(part);
    return /^\d+$/.test(text) ? "0" + String(text.length).padStart(3,"0") + text : "1" + text;
  });
  return base + "!" + tail.join("!");
}

async function checkDependencies(db: D1Database, manifest: ComponentManifest) {
  for (const [id, range] of Object.entries(manifest.requires.components)) {
    if (id === manifest.id || !validRange(range)) throw invalid();
    const available = await db.prepare(`SELECT v.version FROM game_component_versions v JOIN game_component_sources s ON s.name=v.source_name
      WHERE v.component_id=? AND v.status='approved' AND s.delisted_at IS NULL AND ${isPlatformCatalogSource("s")}
      AND NOT EXISTS(SELECT 1 FROM game_relay_blocks b WHERE b.owner=s.owner AND b.repo=s.repo AND b.commit_sha IN ('',v.commit_sha))`)
      .bind(id).all<{version:string}>();
    if (!available.results.some(row => satisfies(row.version, range))) throw invalid();
  }
}

function imageType(bytes: Uint8Array): string | undefined {
  const starts = (values: number[], offset = 0) => values.every((value,index) => bytes[index + offset] === value);
  if (starts([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])) return "image/png";
  if (starts([0xff,0xd8,0xff])) return "image/jpeg";
  if (starts([0x47,0x49,0x46,0x38])) return "image/gif";
  if (starts([0x52,0x49,0x46,0x46]) && starts([0x57,0x45,0x42,0x50],8)) return "image/webp";
  return undefined;
}

export type IndexInput = { source: string; component: string; version: string; commit: string; expectedReadmes?: string[] };
type IndexedVersion = { reviewId: string; id: string; version: string; status: string; generation: string };
type PlatformSource = "official" | "community";

async function componentReadmes(env: Env, kind: PlatformSource, path: string,
  raw: (path: string, limit: number) => Promise<Uint8Array>) {
  const excluded = (lang: typeof README_LANGUAGES[number], reason: "too_large" | "invalid_utf8") => {
    try {
      if (env.ANALYTICS_ENABLED !== "false") env.EVENTS?.writeDataPoint({
        indexes: ["game_component_readme_excluded"],
        blobs: ["game_component_readme_excluded", reason, kind, lang],
        doubles: [1],
      });
    } catch { /* Metrics are independent of index registration. */ }
    return [];
  };
  const files = await Promise.allSettled(README_LANGUAGES.map(async lang => {
    let bytes: Uint8Array;
    try {
      bytes = await raw(`${path}/${readmeFilename(lang)}`, README_LIMIT);
    } catch (error) {
      if (!(error instanceof InvalidGitHubFile)) throw error;
      return error.reason === "missing" ? [] : excluded(lang, "too_large");
    }
    try { return [{ lang, markdown: decoder.decode(bytes) }]; }
    catch { return excluded(lang, "invalid_utf8"); }
  }));
  return files.flatMap(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

function platformRepository(env: Env, raw: string, kind: PlatformSource) {
  const repository = githubSource(raw);
  if (!repository) throw invalid();
  const configured = kind === "official" ? env.GAME_OFFICIAL_SOURCE : env.GAME_COMMUNITY_SOURCE;
  if (`github:${repository.owner}/${repository.repo}` !== configured) throw new HttpError(403, "component_source_forbidden");
  return repository;
}

function platformLicense(kind: PlatformSource, license: string) {
  return kind === "official" ? license === "MIT" : communityLicenses.has(license);
}

async function platformReadmes(env: Env, repository: GameRepository, commit: string, requestURL: string) {
  const languages = ["default", "zh-Hant", "zh-Hans", "en", "ja", "ko"];
  const files = await Promise.all(languages.map(async lang =>
    [lang, await readSourceReadme(env, repository, commit, requestURL, lang)] as const));
  return Object.fromEntries(files);
}

// A public Git advertisement remains available when the anonymous REST
// request fails. Only use the configured official repository, never an
// alternate host, unverified caller SHA or a different ref.
async function officialGitRef(env: Env, repository: GameRepository, tag?: string): Promise<string> {
  const { owner, repo } = repository;
  if (!tag && !await useGameRateLimit(env.DB, "git_fetch", "site", Math.floor(Date.now() / 60_000), 60)) {
    throw new HttpError(503, "github_rate_limited");
  }
  const bytes = await getBytes(`https://github.com/${owner}/${repo}.git/info/refs?service=git-upload-pack`, 2 * MIB);
  const header = "001e# service=git-upload-pack\n0000";
  // Git v0 pkt-line lengths are byte counts, including the four hex digits.
  const text = new TextDecoder();
  if (text.decode(bytes.subarray(0, header.length)) !== header) throw unreachable();
  const refs = new Map<string, string>();
  for (let offset = header.length; offset < bytes.length;) {
    const prefix = text.decode(bytes.subarray(offset, offset + 4));
    if (!/^[a-f0-9]{4}$/.test(prefix)) throw unreachable();
    const length = parseInt(prefix, 16);
    if (length === 0 && offset + 4 === bytes.length) {
      const ref = tag ? `refs/tags/${tag}` : "HEAD";
      const sha = refs.get(ref);
      if (!sha) throw unreachable();
      return refs.get(ref + "^{}") ?? sha;
    }
    if (length < 5 || offset + length > bytes.length) throw unreachable();
    const line = text.decode(bytes.subarray(offset + 4, offset + length)).split("\0", 1)[0];
    const match = /^([a-f0-9]{40}) ([^\s]+)\n?$/.exec(line);
    if (!match || refs.has(match[2])) throw unreachable();
    refs.set(match[2], match[1]);
    offset += length;
  }
  throw unreachable();
}

export async function indexPlatformSource(env: Env, raw: { source: string; commit: string }, kind: PlatformSource, requestURL: string) {
  const repository = platformRepository(env, raw.source, kind);
  const commit = githubCommit(raw.commit);
  if (!commit) throw invalid();
  const head = () => defaultSourceCommit(env, repository).catch(error => {
    if (kind !== "official" || !(error instanceof HttpError) || error.status !== 503) throw error;
    return officialGitRef(env, repository);
  });
  if (await head() !== commit) throw new HttpError(409, "source_commit_changed");
  const { source, index } = await loadSourceSnapshot(env, repository, commit, kind);
  if (source.name !== kind || !platformLicense(kind, source.license) || index.some(entry => !platformLicense(kind, entry.license))) throw invalid();
  const readmes = await platformReadmes(env, repository, commit, requestURL);
  const previous = await env.DB.prepare("SELECT commit_sha FROM game_platform_source_metadata WHERE name=?").bind(kind).first<string>("commit_sha");
  if (await head() !== commit) throw new HttpError(409, "source_commit_changed");
  const write = await env.DB.prepare(`INSERT INTO game_platform_source_metadata(name,owner,repo,commit_sha,title,contact,readmes)
    SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE NOT EXISTS(SELECT 1 FROM game_relay_blocks WHERE owner=?2 AND repo=?3 AND commit_sha IN ('',?4))
    ON CONFLICT(name) DO UPDATE SET commit_sha=excluded.commit_sha,title=excluded.title,contact=excluded.contact,readmes=excluded.readmes
    WHERE game_platform_source_metadata.owner=excluded.owner AND game_platform_source_metadata.repo=excluded.repo
      AND game_platform_source_metadata.commit_sha IN (?4,?8)`)
    .bind(kind, repository.owner, repository.repo, commit, JSON.stringify(source.title), source.contact, JSON.stringify(readmes), previous).run();
  if (!write.meta.changes) throw new HttpError(409, "component_source_conflict");
  return { name: kind, commit };
}

export async function indexComponent(env: Env, input: IndexInput, kind: PlatformSource, requestURL: string):
  Promise<{ item: IndexedVersion; inserted: boolean }> {
  let outcome = "invalid";
  try {
    const repository = platformRepository(env, input.source, kind);
    const commit = githubCommit(input.commit);
    const order = versionOrder(input.version);
    if (!commit || !/^[a-z0-9-]{2,48}$/.test(input.component)) throw invalid();
    const { owner, repo } = repository;
    const db = env.DB;
    if (await githubBlockQuery(db, owner, repo, commit).first()) throw new HttpError(409, "blocked");
    const baseApi = `https://api.github.com/repos/${owner}/${repo}`;
    const raw = (path: string, cap: number) => getBytes(`${GITHUB_RAW}/${owner}/${repo}/${commit}/${path}`, cap);
    const resolveUrl = `${baseApi}/commits/${encodeURIComponent(`refs/tags/${input.component}@${input.version}`)}`;
    const resolved = await getBytes(resolveUrl, 2 * MIB).then(bytes =>
      (parseJson(bytes) as { sha?: unknown } | null)?.sha
    ).catch(error => {
      if (kind !== "official" || !(error instanceof HttpError) || error.status !== 503) throw error;
      return officialGitRef(env, repository, `${input.component}@${input.version}`);
    });
    if (resolved !== commit) throw invalid();
    const source = parseJson(await raw("hearthroom-source.json", 128 * 1024));
    const acceptsLicense = (license: string) => platformLicense(kind, license);
    if (!isSourceManifest(source) || !acceptsLicense(source.license) || source.name !== kind) throw invalid();
    const index = projectComponentIndex(parseJson(await raw("hearthroom-index.json", 512 * 1024)), source,
      unknownKind => recordUnknownComponentKind(env, kind, unknownKind));
    const entry = index?.find(item => item.id === `${kind}/${input.component}` && item.version === input.version);
    if (!entry) throw invalid();
    const path = encodeGitPath(entry.dir.split("/"));
    if (!path) throw invalid();
    const bytes = await raw(`${path}/component.json`, 256 * 1024);
    const manifest = parseJson(bytes);
    if (!isComponentManifest(manifest) || manifest.id !== entry.id || manifest.version !== entry.version ||
        manifest.kind !== entry.kind || manifest.engine !== entry.engine || manifest.rating !== entry.rating ||
        (manifest.license ?? source.license) !== entry.license || !acceptsLicense(entry.license)) throw invalid();
    const manifestSha = await sha(bytes);
    const current = () => db.prepare(`SELECT v.review_id AS reviewId,v.component_id AS id,v.version,v.status,v.generation,
      v.commit_sha,v.manifest_sha,s.owner,s.repo,s.member_id,s.delisted_at FROM game_component_versions v
      JOIN game_component_sources s ON s.name=v.source_name WHERE v.component_id=? AND v.version=?`)
      .bind(manifest.id, manifest.version).first<IndexedVersion & { commit_sha: string; manifest_sha: string; owner: string;
        repo: string; member_id: string | null; delisted_at: number | null }>();
    const sameVersion = (existing: NonNullable<Awaited<ReturnType<typeof current>>>): IndexedVersion => {
      if (existing.owner !== owner || existing.repo !== repo || existing.member_id !== null ||
          existing.commit_sha !== commit || existing.manifest_sha !== manifestSha || existing.delisted_at !== null) {
        throw new HttpError(409, "component_version_conflict");
      }
      return { reviewId: existing.reviewId, id: existing.id, version: existing.version, status: existing.status, generation: existing.generation };
    };
    const previous = await current();
    if (previous) {
      const item = sameVersion(previous);
      outcome = "ok";
      return { item, inserted: false };
    }
    const files = new Map(manifest.files.map(file => [file.path, file]));
    if (files.size !== manifest.files.length ||
        manifest.files.reduce((sum, file) => sum + file.bytes, 0) > 20 * MIB ||
        [manifest.entry, ...manifest.provides.contexts, ...manifest.provides.tools, manifest.provides.variables]
          .some(entry => entry && !files.has(entry)) ||
        manifest.files.some(file => file.license !== undefined && !(kind === "official" ? licenses.has(file.license) : acceptsLicense(file.license)))) {
      throw invalid();
    }
    await checkDependencies(db, manifest);
    for (const file of manifest.files) {
      const encoded = encodeGitPath(file.path.split("/"));
      if (!encoded) throw invalid();
      const data = await raw(`${path}/${encoded}`, file.bytes);
      if (data.byteLength !== file.bytes || await sha(data) !== file.sha256) throw invalid();
      if (/\.[cm]?js$/i.test(file.path)) {
        const script = new TextDecoder().decode(data);
        if (/\b(?:from\s*|import\s*\(?\s*|importScripts\s*\(\s*|fetch\s*\(\s*)["'`](?:https?:)?\/\//i.test(script)) {
          throw invalid();
        }
      }
    }
    if (!files.has(manifest.agentGuide)) {
      const guide = encodeGitPath(manifest.agentGuide.split("/"));
      if (!guide) throw invalid();
      await raw(`${path}/${guide}`, 128 * 1024);
    }
    const versionReadmes = await componentReadmes(env, kind, path, raw);
    // A newly pushed tag can be visible before all raw files are served.
    // Do not make a transient missing guide permanent on an immutable release.
    if (kind === "official" && input.expectedReadmes?.some(lang => !versionReadmes.some(file => file.lang === lang))) {
      throw unreachable();
    }
    const media: { key: string; type: string }[] = [];
    for (const location of [manifest.cover, ...manifest.screenshots ?? []]) {
      const encoded = encodeGitPath(location.split("/"));
      if (!encoded) throw invalid();
      const data = await raw(`${path}/${encoded}`, 512 * 1024);
      const type = imageType(data);
      if (!type) throw invalid();
      const key = "game-component-previews/" + await sha(data);
      await env.ASSET_ARCHIVE.put(key, data);
      media.push({ key, type });
    }

    const reviewId = crypto.randomUUID();
    const generation = crypto.randomUUID();
    const status = "approved";
    const storedSource = await db.prepare("SELECT 1 FROM game_platform_source_metadata WHERE name=? AND owner=? AND repo=?").bind(kind, owner, repo).first();
    const readmes = storedSource ? {} : await platformReadmes(env, repository, commit, requestURL);
    const [, inserted] = await db.batch([
      db.prepare(`INSERT OR IGNORE INTO game_component_sources(name,owner,repo,member_id,generation)
        VALUES(?,?,?,NULL,?)`).bind(source.name, owner, repo, crypto.randomUUID()),
      db.prepare(`INSERT OR IGNORE INTO game_component_versions(review_id,source_name,component_id,version,version_order,commit_sha,manifest_sha,
          directory,kind,engine,rating,manifest,media,status,generation,created_at)
        SELECT ?,name,?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM game_component_sources s
        WHERE s.name=? AND s.owner=? AND s.repo=? AND s.member_id IS NULL AND s.delisted_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM game_relay_blocks b WHERE b.owner=s.owner AND b.repo=s.repo AND b.commit_sha IN ('',?))`)
        .bind(reviewId, manifest.id, manifest.version, order, commit, manifestSha, entry.dir, manifest.kind, manifest.engine, manifest.rating,
          JSON.stringify({ ...manifest, license: manifest.license ?? source.license }), JSON.stringify(media), status, generation, Date.now(),
          source.name, owner, repo, commit),
      db.prepare(`INSERT INTO game_platform_source_metadata(name,owner,repo,commit_sha,title,contact,readmes)
        SELECT ?,?,?,?,?,?,? WHERE changes()>0
        ON CONFLICT(name) DO NOTHING`)
        .bind(source.name, owner, repo, commit, JSON.stringify(source.title), source.contact, JSON.stringify(readmes)),
      ...versionReadmes.map(({ lang, markdown }) => db.prepare(`INSERT INTO game_component_readmes(review_id,lang,markdown)
        SELECT review_id,?,? FROM game_component_versions WHERE review_id=?`).bind(lang, markdown, reviewId)),
    ]);
    if (!inserted?.meta.changes) {
      if (await githubBlockQuery(db, owner, repo, commit).first()) throw new HttpError(409, "blocked");
      const concurrent = await current();
      if (!concurrent) throw new HttpError(409, "component_source_conflict");
      const item = sameVersion(concurrent);
      outcome = "ok";
      return { item, inserted: false };
    }
    outcome = "ok";
    return { item: { reviewId, id: manifest.id, version: manifest.version, status, generation }, inserted: true };
  } catch (error) {
    if (!(error instanceof HttpError) || error.status >= 500) outcome = "unreachable";
    if (error instanceof HttpError) throw error;
    throw unreachable();
  } finally {
    try {
      if (env.ANALYTICS_ENABLED !== "false") env.EVENTS?.writeDataPoint({
        indexes: ["game_component_index"], blobs: ["game_component_index", outcome, kind], doubles: [1],
      });
    } catch { /* Metrics are independent of index registration. */ }
  }
}
