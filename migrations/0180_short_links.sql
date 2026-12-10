CREATE TABLE short_links (
  code TEXT PRIMARY KEY CHECK (length(code) = 8 AND code NOT GLOB '*[^a-zA-Z0-9]*'),
  owner_member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('invite', 'card')),
  card_id TEXT NOT NULL DEFAULT '',
  referral_code TEXT NOT NULL DEFAULT '',
  campaign_code TEXT NOT NULL DEFAULT '',
  CHECK (
    (kind = 'invite' AND owner_member_id IS NOT NULL AND referral_code <> '' AND card_id = '' AND campaign_code = '') OR
    (kind = 'card' AND card_id <> '' AND (owner_member_id IS NOT NULL OR (referral_code = '' AND campaign_code = '')))
  )
);

CREATE UNIQUE INDEX short_links_owner_target
  ON short_links (IFNULL(owner_member_id, ''), kind, card_id, campaign_code);

CREATE INDEX short_links_owner ON short_links (owner_member_id) WHERE owner_member_id IS NOT NULL;
