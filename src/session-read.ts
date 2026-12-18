import type { ProviderId } from './providers';

export const SITE_SESSION_COOKIE = '__Host-hr-session';
export function siteSessionCookie(header: string | undefined): string | undefined {
  return header?.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(SITE_SESSION_COOKIE+'='))?.slice(SITE_SESSION_COOKIE.length+1);
}
export async function hashSession(raw: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw)));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

export type Session = {
  token_hash: string; member_id: string; provider: ProviderId; external_id: string;
  origin: string; created_at: number; expires_at: number;
};
type SessionDetails = Session & {
  owner_id: string | null; account_class: string | null; test_generation: number | null;
};
type SiteSessionDetails = (SessionDetails & {
  country_region: string | null; show_nsfw: number | null; age_verified_at: number | null; adult_consent_version: number | null; unlocked_tags: string | null;
} | { token_hash: null }) & { qa_receipt?: number; qa_member?: number | null };

export type SiteSessionRead = {db?: D1Database; raw?: string; includesQa?: boolean; pending?: Promise<SiteSessionDetails | null>};

const owner = `COALESCE(
  (SELECT owner_member_id FROM member_connections WHERE provider=s.provider AND external_id=s.external_id),
  (SELECT member_id FROM member_identities WHERE provider=s.provider AND external_id=s.external_id)) AS owner_id`;

export async function currentSession(db: D1Database, raw: string, origin: string, maxAge: number): Promise<SessionDetails | null> {
  const tokenHash = await hashSession(raw);
  const now = Date.now();
  return db.prepare(`SELECT s.*, ${owner}, m.account_class, m.test_generation
    FROM account_sessions s LEFT JOIN members m ON m.id=s.member_id
    WHERE s.token_hash=? AND s.origin=? AND s.expires_at>? AND s.created_at>?`)
    .bind(tokenHash, origin, now, now-maxAge).first<SessionDetails>();
}

async function loadSiteSession(db: D1Database, raw: string, includeQa: boolean): Promise<SiteSessionDetails | null> {
  const tokenHash = await hashSession(raw);
  const columns = `s.token_hash, s.member_id, s.provider, s.external_id, s.origin, s.created_at, s.expires_at,
    ${owner}, m.account_class, m.test_generation,
    m.country_region, m.show_nsfw, m.age_verified_at, m.adult_consent_version, m.unlocked_tags`;
  const source = `FROM account_sessions s LEFT JOIN members m ON m.id=s.member_id WHERE s.token_hash=?1`;
  if (!includeQa) return db.prepare(`SELECT ${columns} ${source}`).bind(tokenHash).first<SiteSessionDetails>();
  // An excluded session can outlive its auth row. Only look up a stand-alone
  // exclusion receipt when the receipt exists and its session row is gone.
  return db.prepare(`SELECT ${columns},
    EXISTS(SELECT 1 FROM qa_session_exclusion WHERE token_hash=?1 AND expires_at>?2) AS qa_receipt,
    (m.account_class='test' OR EXISTS(SELECT 1 FROM legacy_account_fence f WHERE f.member_id=m.id)) AS qa_member
    ${source}
    UNION ALL
    SELECT NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,0
    FROM qa_session_exclusion WHERE token_hash=?1 AND expires_at>?2
    AND NOT EXISTS(SELECT 1 FROM account_sessions WHERE token_hash=?1)`)
    .bind(tokenHash,Date.now()).first<SiteSessionDetails>();
}

export function requestSiteSession(db: D1Database, raw: string, scope?: SiteSessionRead, includeQa=false): Promise<SiteSessionDetails | null> {
  if (!scope) return loadSiteSession(db, raw, includeQa);
  if (scope.db === db && scope.raw === raw && scope.pending && (!includeQa || scope.includesQa)) return scope.pending;
  scope.db = db;
  scope.raw = raw;
  scope.includesQa = includeQa;
  scope.pending = loadSiteSession(db, raw, includeQa);
  return scope.pending;
}
