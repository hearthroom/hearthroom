-- Retain only the hashed cookies of explicitly signed-out sibling sessions.
CREATE TABLE account_route_logouts (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX account_route_logouts_expiry ON account_route_logouts(expires_at);
