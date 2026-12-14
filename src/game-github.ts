export const GITHUB_RAW = "https://raw.githubusercontent.com";
export const COMMIT = /^[0-9a-f]{40}$/i;
export const SHA256 = /^[0-9a-f]{64}$/i;
const OWNER = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;
const REPO = /^(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i;

export function githubRepository(owner: string, repo: string) {
  return OWNER.test(owner) && REPO.test(repo) ? {
    owner: owner.toLowerCase(), repo: repo.toLowerCase(),
  } : null;
}

export function githubSource(value: string) {
  const match = /^github:([^/]+)\/([^/]+)$/.exec(value);
  return match ? githubRepository(match[1]!, match[2]!) : null;
}

export function githubCommit(value: string): string | null {
  return COMMIT.test(value) ? value.toLowerCase() : null;
}

export function encodeGitPath(segments: string[]): string | null {
  if (segments.some(part => !part || part === "." || part === ".." || /[\\/\u0000-\u001f\u007f]/.test(part))) return null;
  try {
    return segments.map(part => encodeURIComponent(part)
      .replace(/[!'()*]/g, value => "%" + value.charCodeAt(0).toString(16).toUpperCase())).join("/");
  } catch {
    return null;
  }
}

export function githubBlockQuery(db: D1Database, owner: string, repo: string, commit: string) {
  return db.prepare("SELECT 1 FROM game_relay_blocks WHERE owner=? AND repo=? AND commit_sha IN ('',?) LIMIT 1")
    .bind(owner, repo, commit);
}

export async function discardBody(response: Response) {
  await response.body?.cancel().catch(() => {});
}
