import spdxIds from "spdx-license-ids/index.json";
import { isComponentManifest, isSourceManifest, projectComponentIndex, type SourceManifest } from "./game-contract";
import { discardBody, encodeGitPath, githubBlockQuery, githubCommit, githubRepository, GITHUB_RAW, isRepositoryId, rememberRepositoryId } from "./game-github";
import { useGameRateLimit } from "./game-rate-limit";
import { HttpError, type Env } from "./types";

export type GameRepository = NonNullable<ReturnType<typeof githubRepository>>;
const DATA_LIMIT = 512 * 1024;
export const README_LIMIT = 64 * 1024;
const SOURCE_LANGUAGES = ["zh-Hant", "zh-Hans", "en", "ja", "ko"] as const;
export const README_LANGUAGES = ["default", ...SOURCE_LANGUAGES] as const;
type ReadmeLanguage = typeof README_LANGUAGES[number];
export const readmeFilename = (lang: ReadmeLanguage) => lang === "default" ? "README.md" : `README.${lang}.md`;
const CACHE_SECONDS = 600;
const GITHUB_API = "https://api.github.com";
const licenses = new Set<string>(spdxIds);

export type SourceCategory = "official" | "community" | "other";

/**
 * 索引檔裡因 `kind` 不認得而略過的一筆記一次數。分源類別與那個值（形狀已限制為 [a-z0-9-]{2,32}），
 * 不放組件 id 與倉庫。上線後應該是零；不是零表示有源用了站台還不認得的分類值。
 */
export function recordUnknownComponentKind(env: Env, category: SourceCategory, kind: string) {
  if (env.ANALYTICS_ENABLED === "false") return;
  try {
    env.EVENTS?.writeDataPoint({ indexes: ["game_component_kind_skipped"],
      blobs: ["game_component_kind_skipped", category, kind], doubles: [1] });
  } catch { /* Auxiliary telemetry. */ }
}

class GitHubFileError extends Error {
  constructor(readonly kind: "missing" | "too_large" | "invalid") { super(kind); }
}

function readJson(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new GitHubFileError("invalid"); }
}

/** 全站每分鐘向 GitHub 讀檔的上限。平台上架另計，會員讀得再多也不會擋住官方與社群組件上架。 */
export async function useGitFetchBudget(env: Env) {
  if (!await useGameRateLimit(env.DB, "git_fetch", env.gitFetchBudget ?? "site", Math.floor(Date.now() / 60_000), 60)) {
    throw new HttpError(503, "github_rate_limited");
  }
}

async function requestGitHub(env: Env, url: string, limit: number) {
  await useGitFetchBudget(env);
  let response: Response;
  try {
    response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000), headers: {
      "User-Agent": "Hearthroom component source", "Accept-Encoding": "identity",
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

export async function defaultSourceCommit(env: Env, repository: GameRepository) {
  const info = await fromGit(requestGitHub(env, gitApi(repository), DATA_LIMIT), readJson, "source_missing", "not_a_source") as
    { id?: unknown; private?: unknown; default_branch?: unknown } | null;
  if (info?.private !== false || typeof info.default_branch !== "string" || !info.default_branch.length) throw new HttpError(404, "source_missing");
  if (isRepositoryId(info.id)) await env.DB.batch(rememberRepositoryId(env.DB, repository.owner, repository.repo, info.id));
  return resolveSourceRef(env, repository, `refs/heads/${info.default_branch}`);
}

/**
 * 封鎖整個來源時查它的固定編號；審核員已附上就直接用。改過名的倉庫會回轉址，編號就在轉址網址裡。
 * GitHub 讀不到時用先前記過的（只有一個才算數），再沒有就回 null，封鎖照樣按名字生效。
 */
export async function findRepositoryId(env: Env, repository: GameRepository, given?: number): Promise<number | null> {
  let id: unknown = given;
  if (given === undefined) try {
    const response = await fetch(gitApi(repository), { redirect: "manual", signal: AbortSignal.timeout(8000), headers: {
      "User-Agent": "Hearthroom component source",
    } });
    const moved = /^https:\/\/api\.github\.com\/repositories\/(\d+)$/.exec(response.headers.get("Location") ?? "");
    if (response.status >= 300 && response.status < 400 && moved) {
      await discardBody(response);
      id = Number(moved[1]);
    } else if (response.ok) id = (await response.json<{ id?: unknown } | null>())?.id;
    else await discardBody(response);
  } catch { /* 封鎖不等 GitHub。 */ }
  if (isRepositoryId(id)) {
    await env.DB.batch(rememberRepositoryId(env.DB, repository.owner, repository.repo, id));
    return id;
  }
  const known = await env.DB.prepare("SELECT repo_id FROM game_source_identities WHERE owner=? AND repo=? LIMIT 2")
    .bind(repository.owner, repository.repo).all<{ repo_id: number }>();
  return known.results.length === 1 ? known.results[0]!.repo_id : null;
}

async function resolveSourceRef(env: Env, repository: GameRepository, ref: string) {
  const info = await fromGit(requestGitHub(env, `${gitApi(repository)}/commits/${encodeURIComponent(ref)}`, 2 * 1024 * 1024),
    readJson, "source_missing", "not_a_source") as { sha?: unknown } | null;
  const commit = typeof info?.sha === "string" ? githubCommit(info.sha) : null;
  if (!commit) throw new HttpError(422, "not_a_source");
  return commit;
}

export async function loadSourceSnapshot(env: Env, repository: GameRepository, commit: string, category: SourceCategory = "other") {
  await assertSourceNotBlocked(env.DB, repository, commit);
  const [source, indexJson] = await Promise.all(["hearthroom-source.json", "hearthroom-index.json"].map(filename =>
    fromGit(requestGitHub(env, rawURL(repository, commit, filename), DATA_LIMIT), readJson, "not_a_source", "not_a_source")));
  if (!isSourceManifest(source) || !licenses.has(source.license)) throw new HttpError(422, "not_a_source");
  const index = projectComponentIndex(indexJson, source, kind => recordUnknownComponentKind(env, category, kind));
  if (!index) throw new HttpError(422, "not_a_source");
  return { source, index, commit };
}

export type SourceSnapshot = Awaited<ReturnType<typeof loadSourceSnapshot>>;
const pendingSources = new Map<string, Promise<SourceSnapshot>>();

function cachedKey(requestURL: string, repository: GameRepository, file: string) {
  return new Request(new URL(`/__game_component_snapshot_v1/${repository.owner}/${repository.repo}/${file}`, requestURL));
}

export async function readDefaultSource(env: Env, repository: GameRepository, requestURL: string, ctx: Pick<ExecutionContext,"waitUntil">) {
  await assertSourceNotBlocked(env.DB, repository);
  const key = cachedKey(requestURL, repository, "index");
  const cached = await caches.default.match(key).catch(() => undefined);
  if (cached) {
    const snapshot = await cached.json<SourceSnapshot>();
    await assertSourceNotBlocked(env.DB, repository, snapshot.commit);
    return { snapshot, hit: true };
  }
  let pending = pendingSources.get(key.url);
  const shared = !!pending;
  if (!pending) {
    // The producer keeps its Worker I/O context. Other requests wait on a native settlement gate.
    const gate = Promise.withResolvers<SourceSnapshot>();
    pending = gate.promise;
    pendingSources.set(key.url, pending);
    ctx.waitUntil((async () => {
      try {
        const snapshot = await loadSourceSnapshot(env, repository, await defaultSourceCommit(env, repository));
        await caches.default.put(key, Response.json(snapshot, { headers: { "Cache-Control": `max-age=${CACHE_SECONDS}` } })).catch(() => {});
        gate.resolve(snapshot);
      } catch (error) { gate.reject(error); }
      finally { pendingSources.delete(key.url); }
    })());
  }
  const snapshot = await pending;
  await assertSourceNotBlocked(env.DB, repository, snapshot.commit);
  return { snapshot, hit: shared };
}

async function pinnedFile(env: Env, repository: GameRepository, commit: string, path: string, limit: number, requestURL: string) {
  const pathKey = encodeGitPath(path.split("/"));
  if (!pathKey) throw new GitHubFileError("invalid");
  const key = cachedKey(requestURL, repository, `${commit}/${pathKey}`);
  const cached = await caches.default.match(key).catch(() => undefined);
  if (cached) {
    const absent = cached.headers.get("X-Game-File-State");
    if (absent === "missing" || absent === "too_large" || absent === "invalid") throw new GitHubFileError(absent);
    return cached.text();
  }
  const headers = new Headers({ "Cache-Control": `max-age=${CACHE_SECONDS}` });
  try {
    const content = await requestGitHub(env, rawURL(repository, commit, path), limit);
    await caches.default.put(key, new Response(content, { headers })).catch(() => {});
    return content;
  } catch (error) {
    if (error instanceof GitHubFileError) {
      headers.set("X-Game-File-State", error.kind);
      await caches.default.put(key, new Response(null, { headers })).catch(() => {});
    }
    throw error;
  }
}

export async function readSourceReadme(env: Env, repository: GameRepository, commit: string, requestURL: string, lang: string, directory = "") {
  const prefix = directory ? `${directory}/` : "";
  for (const file of lang === "default" ? ["README.md"] : [`README.${lang}.md`, "README.md"]) {
    try { return await pinnedFile(env, repository, commit, prefix + file, README_LIMIT, requestURL); }
    catch (error) {
      if (!(error instanceof GitHubFileError)) throw error;
      if (error.kind !== "missing") return null;
    }
  }
  return null;
}

export async function readComponentReadme(env: Env, repository: GameRepository, commit: string, requestURL: string,
  lang: Exclude<ReadmeLanguage, "default">, dir: string) {
  for (const readmeLang of [lang, "default"] as const) {
    try {
      const readme = await pinnedFile(env, repository, commit, `${dir}/${readmeFilename(readmeLang)}`, README_LIMIT, requestURL);
      return { readme, readmeLang };
    } catch (error) {
      if (!(error instanceof GitHubFileError)) throw error;
    }
  }
  return { readme: null, readmeLang: null };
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
  return value === undefined ? "zh-Hant" : SOURCE_LANGUAGES.find(lang => lang === value) ?? "en";
}

export function localizeSource(title: SourceManifest["title"], lang: string) { return title[lang] ?? title.en; }
