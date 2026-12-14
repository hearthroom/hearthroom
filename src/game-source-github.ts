import spdxIds from "spdx-license-ids/index.json";
import { isComponentManifest, isSourceManifest, projectComponentIndex, type SourceManifest } from "./game-contract";
import { discardBody, encodeGitPath, githubBlockQuery, githubCommit, githubRepository, GITHUB_RAW } from "./game-github";
import { useGameRateLimit } from "./game-rate-limit";
import { HttpError, type Env } from "./types";

export type GameRepository = NonNullable<ReturnType<typeof githubRepository>>;
const DATA_LIMIT = 512 * 1024;
const README_LIMIT = 64 * 1024;
const CACHE_SECONDS = 600;
const GITHUB_API = "https://api.github.com";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const licenses = new Set<string>(spdxIds);

class GitHubFileError extends Error {
  constructor(readonly kind: "missing" | "too_large" | "invalid") { super(kind); }
}

function readJson(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new GitHubFileError("invalid"); }
}

async function requestGitHub(env: Env, url: string, limit: number, options: { authorization?: string } = {}) {
  const minute = Math.floor(Date.now() / 60_000);
  if (!await useGameRateLimit(env.DB, "git_fetch", "site", minute, 60)) throw new HttpError(429, "rate_limited");
  let response: Response;
  try {
    response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000), headers: {
      "User-Agent": "Hearthroom component source", "Accept-Encoding": "identity",
      ...(options.authorization ? { Authorization: `Bearer ${options.authorization}` } : {}),
    } });
  } catch { throw new HttpError(503, "source_unreachable"); }
  if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > limit) {
    await discardBody(response);
    if (response.status === 429 || (response.status === 403 && response.headers.get("X-RateLimit-Remaining") === "0")) {
      throw new HttpError(503, "github_rate_limited");
    }
    if (response.status === 404) throw new GitHubFileError("missing");
    if (response.ok) throw new GitHubFileError("too_large");
    throw new HttpError(503, "source_unreachable");
  }
  const reader = response.body.getReader();
  let length = 0;
  let text = "";
  const contentDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return text + contentDecoder.decode();
      length += next.value.byteLength;
      if (length > limit) throw new GitHubFileError("too_large");
      text += contentDecoder.decode(next.value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof TypeError) throw new GitHubFileError("invalid");
    if (error instanceof GitHubFileError) throw error;
    throw new HttpError(503, "source_unreachable");
  } finally { reader.releaseLock(); }
}

export async function assertSourceNotBlocked(db: D1Database, repository: GameRepository, commit = "") {
  if (await githubBlockQuery(db, repository.owner, repository.repo, commit).first()) throw new HttpError(403, "source_blocked");
}

function rawURL(repository: GameRepository, commit: string, path: string) {
  const escaped = encodeGitPath(path.split("/"));
  if (!escaped) throw new GitHubFileError("invalid");
  return `${GITHUB_RAW}/${repository.owner}/${repository.repo}/${commit}/${escaped}`;
}

function gitApi(repository: GameRepository) {
  return `${GITHUB_API}/repos/${repository.owner}/${repository.repo}`;
}

async function fromGit<T>(input: Promise<string>, parse: (raw: string) => T, missing: string, invalid: string): Promise<T> {
  try { return parse(await input); }
  catch (error) {
    if (!(error instanceof GitHubFileError)) throw error;
    if (error.kind === "missing") throw new HttpError(404, missing);
    throw new HttpError(422, invalid);
  }
}

async function defaultSourceCommit(env: Env, repository: GameRepository) {
  const info = await fromGit(requestGitHub(env, gitApi(repository), DATA_LIMIT), readJson, "source_missing", "not_a_source") as
    { private?: unknown; default_branch?: unknown } | null;
  if (info?.private !== false || typeof info.default_branch !== "string" || !info.default_branch.length) throw new HttpError(404, "source_missing");
  return resolveSourceRef(env, repository, `refs/heads/${info.default_branch}`);
}

export async function resolveSourceRef(env: Env, repository: GameRepository, ref: string) {
  const info = await fromGit(requestGitHub(env, `${gitApi(repository)}/commits/${encodeURIComponent(ref)}`, 2 * 1024 * 1024),
    readJson, ref.startsWith("refs/tags/") ? "tag_not_found" : "source_missing", "not_a_source") as { sha?: unknown } | null;
  const commit = typeof info?.sha === "string" ? githubCommit(info.sha) : null;
  if (!commit) throw new HttpError(422, "not_a_source");
  return commit;
}

export async function loadSourceSnapshot(env: Env, repository: GameRepository, commit: string) {
  await assertSourceNotBlocked(env.DB, repository, commit);
  const [source, indexJson] = await Promise.all(["hearthroom-source.json", "hearthroom-index.json"].map(filename =>
    fromGit(requestGitHub(env, rawURL(repository, commit, filename), DATA_LIMIT), readJson, "not_a_source", "not_a_source")));
  if (!isSourceManifest(source) || !licenses.has(source.license)) throw new HttpError(422, "not_a_source");
  const index = projectComponentIndex(indexJson, source);
  if (!index) throw new HttpError(422, "not_a_source");
  return { source, index, commit };
}

export type SourceSnapshot = Awaited<ReturnType<typeof loadSourceSnapshot>>;
const pendingSources = new Map<string, Promise<SourceSnapshot>>();

function cachedKey(requestURL: string, repository: GameRepository, file: string) {
  return new Request(new URL(`/__game_component_snapshot_v1/${repository.owner}/${repository.repo}/${file}`, requestURL));
}

export async function readDefaultSource(env: Env, repository: GameRepository, requestURL: string) {
  await assertSourceNotBlocked(env.DB, repository);
  const key = cachedKey(requestURL, repository, "index");
  const cached = await caches.default.match(key).catch(() => undefined);
  if (cached) {
    const snapshot = await cached.json<SourceSnapshot>();
    await assertSourceNotBlocked(env.DB, repository, snapshot.commit);
    return { snapshot, hit: true };
  }
  let pending = pendingSources.get(key.url);
  if (!pending) {
    pending = defaultSourceCommit(env, repository)
      .then(commit => loadSourceSnapshot(env, repository, commit))
      .then(async snapshot => {
        await caches.default.put(key, Response.json(snapshot, { headers: { "Cache-Control": `max-age=${CACHE_SECONDS}` } })).catch(() => {});
        return snapshot;
      }).finally(() => pendingSources.delete(key.url));
    pendingSources.set(key.url, pending);
  }
  const snapshot = await pending;
  await assertSourceNotBlocked(env.DB, repository, snapshot.commit);
  return { snapshot, hit: false };
}

async function pinnedFile(env: Env, repository: GameRepository, commit: string, path: string, limit: number, requestURL: string, auth?: string) {
  const pathKey = encodeGitPath(path.split("/"));
  if (!pathKey) throw new GitHubFileError("invalid");
  const key = cachedKey(requestURL, repository, `${commit}/${pathKey}`);
  if (!auth) {
    const cached = await caches.default.match(key).catch(() => undefined);
    if (cached) return cached.text();
  }
  const content = auth
    ? await requestGitHub(env, `${gitApi(repository)}/contents/${pathKey}?ref=${commit}`, limit * 2, { authorization: auth })
    : await requestGitHub(env, rawURL(repository, commit, path), limit);
  if (auth) {
    const data = readJson(content) as { encoding?: string; content?: string; size?: number } | null;
    if (data?.encoding !== "base64" || typeof data.content !== "string" || typeof data.size !== "number") throw new GitHubFileError("invalid");
    if (data.size > limit) throw new GitHubFileError("too_large");
    return decoder.decode(Uint8Array.from(atob(data.content.replace(/\s/g, "")), char => char.charCodeAt(0)));
  }
  await caches.default.put(key, new Response(content, { headers: { "Cache-Control": `max-age=${CACHE_SECONDS}` } })).catch(() => {});
  return content;
}

export async function readSourceReadme(env: Env, repository: GameRepository, commit: string, requestURL: string, lang: string, directory = "", auth?: string) {
  const prefix = directory ? `${directory}/` : "";
  for (const file of [`README.${lang}.md`, "README.md"]) {
    try { return await pinnedFile(env, repository, commit, prefix + file, README_LIMIT, requestURL, auth); }
    catch (error) {
      if (!(error instanceof GitHubFileError)) throw error;
      if (error.kind !== "missing") return null;
    }
  }
  return null;
}

export async function readSourceComponent(env: Env, repository: GameRepository, snapshot: SourceSnapshot, entry: SourceSnapshot["index"][number], requestURL: string) {
  const manifest = await fromGit(pinnedFile(env, repository, snapshot.commit, `${entry.dir}/component.json`, DATA_LIMIT, requestURL),
    readJson, "not_found", "not_found");
  const license = isComponentManifest(manifest) ? manifest.license ?? snapshot.source.license : "";
  if (!isComponentManifest(manifest) || manifest.id !== entry.id || manifest.version !== entry.version ||
      manifest.engine !== entry.engine || manifest.kind !== entry.kind || manifest.rating !== entry.rating ||
      license !== entry.license || !licenses.has(license)) throw new HttpError(404, "not_found");
  return manifest;
}

export function sourceLocale(value: string | undefined) {
  return value === undefined ? "zh-Hant" : ["zh-Hant", "zh-Hans", "en", "ja", "ko"].includes(value) ? value : "en";
}

export function localizeSource(title: SourceManifest["title"], lang: string) { return title[lang] ?? title.en; }
