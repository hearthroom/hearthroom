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

/**
 * 這個來源或提交是否被封鎖（SQL 條件）。整個來源按名字與倉庫固定編號比對；
 * 單一提交只比提交編號：編號相同就是同一份內容，放在哪個倉庫都一樣。commit 給 '' 表示只問整個來源。
 */
export const sourceBlockedSql = (owner: string, repo: string, commit: string) => `(
  EXISTS(SELECT 1 FROM game_relay_blocks b WHERE b.owner=${owner} AND b.repo=${repo} AND b.commit_sha='')
  OR EXISTS(SELECT 1 FROM game_source_identities i JOIN game_relay_blocks b ON b.repo_id=i.repo_id AND b.commit_sha=''
    WHERE i.owner=${owner} AND i.repo=${repo})
  OR EXISTS(SELECT 1 FROM game_relay_blocks b WHERE b.commit_sha<>'' AND b.commit_sha=${commit}))`;

export function githubBlockQuery(db: D1Database, owner: string, repo: string, commit: string) {
  return db.prepare(`SELECT 1 WHERE ${sourceBlockedSql("?1", "?2", "?3")}`).bind(owner, repo, commit);
}

export const isRepositoryId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;

/** 記下名字對應的編號；這個名字若已被封、當時沒查到編號，一併補上。 */
export function rememberRepositoryId(db: D1Database, owner: string, repo: string, id: number) {
  return [
    db.prepare("INSERT OR IGNORE INTO game_source_identities(owner,repo,repo_id) VALUES(?,?,?)").bind(owner, repo, id),
    db.prepare("UPDATE game_relay_blocks SET repo_id=?3 WHERE owner=?1 AND repo=?2 AND commit_sha='' AND repo_id IS NULL").bind(owner, repo, id),
  ];
}

export async function discardBody(response: Response) {
  await response.body?.cancel().catch(() => {});
}
