-- Rebuild provider columns and preserve dependent rows.
CREATE TABLE __provider_schema_guard (valid INTEGER NOT NULL CHECK(valid=1));

INSERT INTO __provider_schema_guard SELECT (((EXISTS(SELECT 1 FROM community_settings WHERE key='site_maintenance' AND json_extract(value,'$.enabled')=1) AND EXISTS(SELECT 1 FROM community_settings WHERE key='provider_cutover' AND value='true') OR (NOT EXISTS(SELECT 1 FROM "card_registrations") AND NOT EXISTS(SELECT 1 FROM "cards") AND NOT EXISTS(SELECT 1 FROM "draft_transfer_gate_events") AND NOT EXISTS(SELECT 1 FROM "hosting_replicas") AND NOT EXISTS(SELECT 1 FROM "hosting_versions") AND NOT EXISTS(SELECT 1 FROM "member_conversation_hides") AND NOT EXISTS(SELECT 1 FROM "member_conversations") AND NOT EXISTS(SELECT 1 FROM "workshop_appeals") AND NOT EXISTS(SELECT 1 FROM "workshop_review_submissions") AND NOT EXISTS(SELECT 1 FROM "workshops") AND NOT EXISTS(SELECT 1 FROM "member_identities") AND NOT EXISTS(SELECT 1 FROM "member_connections") AND NOT EXISTS(SELECT 1 FROM "account_credentials") AND NOT EXISTS(SELECT 1 FROM "works")))) AND NOT EXISTS(SELECT 1 FROM draft_transfer_gate_active));

PRAGMA defer_foreign_keys = ON;

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='card_registrations' AND replace(sql,'"','') IN ('CREATE TABLE card_registrations (
  author_num_id  INTEGER NOT NULL,'||'   '||'
  source_role_id TEXT    NOT NULL,
  registered_at  INTEGER NOT NULL
, provider TEXT NOT NULL DEFAULT ''lunatalk'', pack_id TEXT REFERENCES registration_packs(id), device_hash TEXT)','CREATE TABLE card_registrations (
  author_num_id  INTEGER NOT NULL,   -- 上游的公開數字 ID，跟 cards 一樣不落內部識別碼
  source_role_id TEXT    NOT NULL,
  registered_at  INTEGER NOT NULL
, provider TEXT NOT NULL DEFAULT ''lunatalk'', pack_id TEXT REFERENCES registration_packs(id), device_hash TEXT)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cards' AND replace(sql,'"','') IN ('CREATE TABLE cards (
  id INTEGER    PRIMARY KEY CHECK(id>100000),
  source_role_id TEXT    NOT NULL,
  author_num_id  INTEGER NOT NULL,
  author_name    TEXT    NOT NULL DEFAULT '''',
  author_avatar  TEXT    NOT NULL DEFAULT '''',
  names          TEXT    NOT NULL DEFAULT ''{}'',
  summaries      TEXT    NOT NULL DEFAULT ''{}'',
  background_url TEXT,
  slug           TEXT,
  tags           TEXT    NOT NULL DEFAULT ''[]'',
  talk_num       INTEGER NOT NULL DEFAULT 0,
  follow_num     INTEGER NOT NULL DEFAULT 0,
  talk_num_prev  INTEGER NOT NULL DEFAULT 0,
  hot_score      INTEGER GENERATED ALWAYS AS (talk_num - talk_num_prev) STORED,
  search_text    TEXT    NOT NULL DEFAULT '''',
  registered_at  INTEGER NOT NULL,
  last_synced_at INTEGER NOT NULL,
  zone           TEXT    NOT NULL DEFAULT ''all'',
  provider       TEXT    NOT NULL DEFAULT ''lunatalk'',
  status         TEXT    NOT NULL DEFAULT ''approved'',
  reviewed_hash  TEXT    NOT NULL DEFAULT '''',
  approved_version_id TEXT, approved_hosted_role_id TEXT, board_hidden INTEGER NOT NULL DEFAULT 0, public_blocked INTEGER NOT NULL DEFAULT 0, comment_revision TEXT NOT NULL DEFAULT '''', featured_at INTEGER, search_name TEXT NOT NULL DEFAULT '''', search_body TEXT NOT NULL DEFAULT '''', fandom TEXT NOT NULL DEFAULT '''', fandom_key TEXT NOT NULL DEFAULT '''', fandom_qid TEXT REFERENCES fandom_entities(qid), approved_content_hash TEXT, share_image_url TEXT, landscape_url TEXT, approved_revision_hash TEXT, rating TEXT, rating_descriptors TEXT, heat INTEGER NOT NULL DEFAULT 0, last_public_version_id TEXT, score_revision TEXT NOT NULL DEFAULT '''')')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='draft_transfer_gate_events' AND replace(sql,'"','') IN ('CREATE TABLE draft_transfer_gate_events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 request_id TEXT NOT NULL UNIQUE, scope TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider=''harbor''), source_role_id TEXT NOT NULL,
 card_num INTEGER NOT NULL, operation TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>0),
 phase TEXT NOT NULL CHECK(phase IN (''held'',''prepared'',''released'')),
 baseline_digest TEXT NOT NULL, receipt_hash TEXT NOT NULL, evidence_hash TEXT NOT NULL,
 payload TEXT NOT NULL, created_at INTEGER NOT NULL
)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hosting_replicas' AND replace(sql,'"','') IN ('CREATE TABLE hosting_replicas (
 version_id TEXT NOT NULL REFERENCES hosting_versions(version_id),
 provider TEXT NOT NULL CHECK(provider IN (''harbor'',''lunatalk'')),
 source_role_id TEXT NOT NULL,
 hosted_revision_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN (''ready'',''failed'')),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(version_id,provider),
 UNIQUE(provider,hosted_revision_id)
)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='hosting_versions' AND replace(sql,'"','') IN ('CREATE TABLE hosting_versions (
 version_id TEXT PRIMARY KEY,
 work_id TEXT NOT NULL,
 member_id TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN (''harbor'',''lunatalk'')),
 hosted_revision_id TEXT,
 card_id INTEGER,
 submission_id TEXT UNIQUE,
 public_role TEXT,
 state TEXT NOT NULL DEFAULT ''preparing'',
 created_at INTEGER NOT NULL, rating TEXT, rating_answers TEXT, visibility_consent TEXT, update_kind TEXT NOT NULL DEFAULT ''minor'' CHECK(update_kind IN (''minor'',''major'')), update_note TEXT NOT NULL DEFAULT '''', published_at INTEGER, cover_alternate_key TEXT,
 UNIQUE(member_id,operation_id)
)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='member_conversation_hides' AND replace(sql,'"','') IN ('CREATE TABLE member_conversation_hides (
 member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 provider TEXT NOT NULL CHECK(provider IN (''lunatalk'',''harbor'')),
 role_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 pointer_updated_at INTEGER NOT NULL,
 PRIMARY KEY(member_id,provider,role_id,conversation_id)
)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='member_conversations' AND replace(sql,'"','') IN ('CREATE TABLE member_conversations (
 member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 provider TEXT NOT NULL CHECK(provider IN (''lunatalk'',''harbor'')),
 role_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(member_id, provider, role_id)
)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workshop_appeals' AND replace(sql,'"','') IN ('CREATE TABLE workshop_appeals (
 id TEXT PRIMARY KEY,
 workshop_id TEXT NOT NULL,
 card_id INTEGER NOT NULL,
 provider TEXT NOT NULL DEFAULT ''harbor'',
 work_id TEXT NOT NULL,
 creator_num_id INTEGER NOT NULL DEFAULT 0,
 creator_member_id TEXT,
 card_owner_num_id INTEGER NOT NULL DEFAULT 0,
 owner_state_snapshot TEXT NOT NULL,
 owner_reason_snapshot TEXT NOT NULL DEFAULT '''',
 owner_acted_at INTEGER,
 owner_action_generation INTEGER NOT NULL DEFAULT 0,
 appeal_reason TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT ''pending'' CHECK(status IN (''pending'',''upheld'',''restored'',''revoked'')),
 decided_by TEXT,
 decision_reason TEXT,
 operation_id TEXT,
 sync_state TEXT NOT NULL DEFAULT ''complete'' CHECK(sync_state IN (''syncing'',''complete'')),
 created_at INTEGER NOT NULL,
 decided_at INTEGER
)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workshop_review_submissions' AND replace(sql,'"','') IN ('CREATE TABLE workshop_review_submissions (
 id TEXT PRIMARY KEY,
 workshop_id TEXT NOT NULL,
 card_id INTEGER NOT NULL,
 provider TEXT NOT NULL DEFAULT ''harbor'',
 work_id TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 author_num_id INTEGER NOT NULL,
 author_member_id TEXT NOT NULL,
 card_owner_num_id INTEGER NOT NULL DEFAULT 0,
 kind TEXT NOT NULL CHECK(kind IN (''first'',''re'')),
 status TEXT NOT NULL DEFAULT ''pending'' CHECK(status IN (''pending'',''approved'',''rejected'',''superseded'',''withdrawn'')),
 publication_state TEXT NOT NULL DEFAULT ''pending'' CHECK(publication_state IN (''pending'',''decided'',''published'')),
 sealed_release_id TEXT NOT NULL,
 operation_id TEXT NOT NULL DEFAULT '''',
 content_hash TEXT NOT NULL DEFAULT '''',
 name TEXT NOT NULL DEFAULT '''',
 summary TEXT NOT NULL DEFAULT '''',
 readme TEXT NOT NULL DEFAULT '''',
 cover_url TEXT NOT NULL DEFAULT '''',
 update_note TEXT NOT NULL DEFAULT '''',
 kinds TEXT NOT NULL DEFAULT ''[]'',
 rating TEXT NOT NULL,
 rating_descriptors TEXT NOT NULL DEFAULT ''[]'',
 rating_answers TEXT NOT NULL DEFAULT ''{}'',
 resident_chars INTEGER NOT NULL DEFAULT 0,
 lore_count INTEGER NOT NULL DEFAULT 0,
 rule_count INTEGER NOT NULL DEFAULT 0,
 opening_count INTEGER NOT NULL DEFAULT 0,
 expected_owner_generation INTEGER NOT NULL DEFAULT 0,
 submitted_at INTEGER NOT NULL,
 claimed_by TEXT,
 claimed_at INTEGER,
 claim_generation TEXT NOT NULL DEFAULT '''',
 decided_at INTEGER,
 note TEXT NOT NULL DEFAULT ''''
)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workshops' AND replace(sql,'"','') IN ('CREATE TABLE workshops (
 id TEXT PRIMARY KEY,
 card_id INTEGER NOT NULL,
 provider TEXT NOT NULL DEFAULT ''harbor'',
 work_id TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 author_num_id INTEGER NOT NULL,
 author_member_id TEXT,
 name TEXT NOT NULL DEFAULT '''',
 summary TEXT NOT NULL DEFAULT '''',
 readme TEXT NOT NULL DEFAULT '''',
 cover_url TEXT NOT NULL DEFAULT '''',
 kinds TEXT NOT NULL DEFAULT ''[]'',
 rating TEXT,
 rating_descriptors TEXT NOT NULL DEFAULT ''[]'',
 version_no INTEGER NOT NULL DEFAULT 0,
 approved_release_id TEXT,
 content_hash TEXT NOT NULL DEFAULT '''',
 resident_chars INTEGER NOT NULL DEFAULT 0,
 lore_count INTEGER NOT NULL DEFAULT 0,
 rule_count INTEGER NOT NULL DEFAULT 0,
 opening_count INTEGER NOT NULL DEFAULT 0,
 install_count INTEGER NOT NULL DEFAULT 0,
 moderation_state TEXT NOT NULL DEFAULT ''pending'' CHECK(moderation_state IN (''draft'',''pending'',''approved'',''rejected'',''revoked'',''deleted'')),
 owner_state TEXT NOT NULL DEFAULT ''visible'' CHECK(owner_state IN (''visible'',''returned'',''hidden_by_owner'')),
 owner_reason TEXT,
 owner_acted_at INTEGER,
 owner_action_generation INTEGER NOT NULL DEFAULT 0,
 protected_join_cutoff_seq INTEGER NOT NULL DEFAULT 0,
 appeal_state TEXT CHECK(appeal_state IN (''pending'',''upheld'',''restored'',''revoked'')),
 first_published_at INTEGER,
 published_at INTEGER,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 comment_revision TEXT NOT NULL DEFAULT ''''
, publication_revision INTEGER NOT NULL DEFAULT 0, default_attach INTEGER NOT NULL DEFAULT 0)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_registrations_author_time' AND sql IN ('CREATE INDEX idx_registrations_author_time ON card_registrations (author_num_id, registered_at)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_registrations_provider_author' AND sql IN ('CREATE INDEX idx_registrations_provider_author ON card_registrations (provider, author_num_id, registered_at)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='member_conversations_recent' AND sql IN ('CREATE INDEX member_conversations_recent ON member_conversations(member_id, updated_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_registered' AND sql IN ('CREATE INDEX idx_cards_registered ON cards (registered_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_talk' AND sql IN ('CREATE INDEX idx_cards_talk       ON cards (talk_num DESC, follow_num DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_hot' AND sql IN ('CREATE INDEX idx_cards_hot        ON cards (hot_score DESC, registered_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_author' AND sql IN ('CREATE INDEX idx_cards_author     ON cards (author_num_id, registered_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_sync_cursor' AND sql IN ('CREATE INDEX idx_cards_sync_cursor ON cards (last_synced_at)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_zone_hot' AND sql IN ('CREATE INDEX idx_cards_zone_hot   ON cards (zone, hot_score DESC, registered_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_zone_new' AND sql IN ('CREATE INDEX idx_cards_zone_new   ON cards (zone, registered_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_zone_talk' AND sql IN ('CREATE INDEX idx_cards_zone_talk  ON cards (zone, talk_num DESC, follow_num DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_status' AND sql IN ('CREATE INDEX idx_cards_status     ON cards (status)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='uniq_cards_provider_role' AND sql IN ('CREATE UNIQUE INDEX uniq_cards_provider_role ON cards (provider, source_role_id)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_provider_zone' AND sql IN ('CREATE INDEX idx_cards_provider_zone ON cards (provider, zone, registered_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='cards_featured' AND sql IN ('CREATE INDEX cards_featured ON cards (featured_at) WHERE featured_at IS NOT NULL')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='card_registrations_pack' AND sql IN ('CREATE INDEX card_registrations_pack ON card_registrations(pack_id)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='cards_fandom_key' AND sql IN ('CREATE INDEX cards_fandom_key ON cards(fandom_key)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='cards_fandom_qid' AND sql IN ('CREATE INDEX cards_fandom_qid ON cards(fandom_qid)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='draft_transfer_gate_latest_idx' AND sql IN ('CREATE INDEX draft_transfer_gate_latest_idx ON draft_transfer_gate_events(provider,source_role_id,seq DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_heat' AND sql IN ('CREATE INDEX idx_cards_heat ON cards (heat DESC, talk_num DESC, registered_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_zone_heat' AND sql IN ('CREATE INDEX idx_cards_zone_heat ON cards (zone, heat DESC, talk_num DESC, registered_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='hosting_one_submission' AND sql IN ('CREATE UNIQUE INDEX hosting_one_submission ON hosting_versions(work_id)
 WHERE state IN (''preparing'',''cancelling'')')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_source_role' AND sql IN ('CREATE INDEX idx_cards_source_role ON cards (source_role_id)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_cards_approved_hosted_role' AND sql IN ('CREATE INDEX idx_cards_approved_hosted_role ON cards (approved_hosted_role_id) WHERE approved_hosted_role_id IS NOT NULL')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_hosting_versions_approved_revision' AND sql IN ('CREATE INDEX idx_hosting_versions_approved_revision ON hosting_versions (hosted_revision_id, card_id) WHERE state = ''approved''')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_hosting_replicas_ready_revision' AND sql IN ('CREATE INDEX idx_hosting_replicas_ready_revision ON hosting_replicas (hosted_revision_id, version_id) WHERE state = ''ready''')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_hosting_versions_card' AND sql IN ('CREATE INDEX idx_hosting_versions_card ON hosting_versions (card_id, hosted_revision_id)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_registrations_source_time' AND sql IN ('CREATE INDEX idx_registrations_source_time ON card_registrations(provider,source_role_id,registered_at)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='hosting_versions_region_adult' AND sql IN ('CREATE INDEX hosting_versions_region_adult
 ON hosting_versions(provider,hosted_revision_id) WHERE rating=''R''')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshops_card_hot' AND sql IN ('CREATE INDEX idx_workshops_card_hot ON workshops(card_id, moderation_state, install_count DESC, first_published_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshops_card_new' AND sql IN ('CREATE INDEX idx_workshops_card_new ON workshops(card_id, moderation_state, first_published_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshops_work' AND sql IN ('CREATE INDEX idx_workshops_work ON workshops(provider, work_id)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshops_author' AND sql IN ('CREATE INDEX idx_workshops_author ON workshops(author_num_id)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshop_submissions_pending' AND sql IN ('CREATE INDEX idx_workshop_submissions_pending ON workshop_review_submissions(status, submitted_at ASC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshop_submissions_workshop' AND sql IN ('CREATE INDEX idx_workshop_submissions_workshop ON workshop_review_submissions(workshop_id, submitted_at DESC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshop_submissions_decided' AND sql IN ('CREATE INDEX idx_workshop_submissions_decided ON workshop_review_submissions(publication_state, decided_at ASC) WHERE publication_state = ''decided''')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshop_appeals_open' AND sql IN ('CREATE UNIQUE INDEX idx_workshop_appeals_open ON workshop_appeals(workshop_id) WHERE status = ''pending''')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_workshop_appeals_status' AND sql IN ('CREATE INDEX idx_workshop_appeals_status ON workshop_appeals(status, created_at ASC)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='card_registrations_device' AND sql IN ('CREATE INDEX card_registrations_device ON card_registrations(device_hash, registered_at) WHERE device_hash IS NOT NULL')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_hosting_versions_member' AND sql IN ('CREATE INDEX idx_hosting_versions_member ON hosting_versions (member_id, work_id)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='review_publication_outcome_window' AND sql IN ('CREATE INDEX review_publication_outcome_window ON hosting_versions(published_at) WHERE published_at IS NOT NULL')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_owner_review_hosting_source' AND sql IN ('CREATE INDEX idx_owner_review_hosting_source
 ON hosting_versions(source_role_id,submission_id) WHERE submission_id IS NOT NULL')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='index' AND name='idx_hosting_versions_alternate_cover_key' AND sql IN ('CREATE INDEX idx_hosting_versions_alternate_cover_key ON hosting_versions(cover_alternate_key) WHERE cover_alternate_key IS NOT NULL')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='community_card_owners' AND sql IN ('CREATE VIEW community_card_owners AS
 SELECT c.id AS card_id, COALESCE(mc.owner_member_id,mi.member_id) AS member_id,
 COALESCE(wc.work_id,w.id,c.provider||'':''||c.source_role_id) AS work_id
 FROM cards c LEFT JOIN member_identities mi ON mi.provider=c.provider AND mi.external_id=CAST(c.author_num_id AS TEXT)
 LEFT JOIN member_connections mc ON mc.provider=c.provider AND mc.external_id=CAST(c.author_num_id AS TEXT)
 LEFT JOIN work_copies wc ON wc.provider=c.provider AND wc.role_id=c.source_role_id
 LEFT JOIN works w ON w.source_provider=c.provider AND w.source_role_id=c.source_role_id')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_latest' AND sql IN ('CREATE VIEW draft_transfer_gate_latest AS SELECT e.* FROM draft_transfer_gate_events e
 WHERE NOT EXISTS(SELECT 1 FROM draft_transfer_gate_events x WHERE x.provider=e.provider AND x.source_role_id=e.source_role_id AND x.seq>e.seq)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_active' AND sql IN ('CREATE VIEW draft_transfer_gate_active AS SELECT * FROM draft_transfer_gate_latest WHERE phase<>''released''')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_forward_0' AND sql IN ('CREATE VIEW draft_transfer_gate_forward_0 AS
SELECT ''r:''||provider||'':''||source_role_id a,''c:''||num b FROM card_numbers
UNION ALL
SELECT ''r:''||provider||'':''||source_role_id a,''c:''||id b FROM cards
UNION ALL
SELECT ''r:''||source_provider||'':''||source_role_id a,''w:''||id b FROM works
UNION ALL
SELECT ''r:''||provider||'':''||role_id a,''w:''||work_id b FROM work_copies')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_forward_1' AND sql IN ('CREATE VIEW draft_transfer_gate_forward_1 AS
SELECT ''r:''||provider||'':''||source_role_id a,''v:''||version_id b FROM hosting_versions
UNION ALL
SELECT ''w:''||work_id a,''v:''||version_id b FROM hosting_versions
UNION ALL
SELECT ''c:''||card_id a,''v:''||version_id b FROM hosting_versions
UNION ALL
SELECT ''s:''||submission_id a,''v:''||version_id b FROM hosting_versions')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_forward_2' AND sql IN ('CREATE VIEW draft_transfer_gate_forward_2 AS
SELECT ''r:''||provider||'':''||source_role_id a,''v:''||version_id b FROM hosting_replicas
UNION ALL
SELECT ''r:''||provider||'':''||hosted_revision_id a,''v:''||version_id b FROM hosting_replicas
UNION ALL
SELECT ''r:''||provider||'':''||draft_role_id a,''v:''||version_id b FROM hosting_transfers
UNION ALL
SELECT ''r:''||provider||'':''||hosted_revision_id a,''v:''||version_id b FROM hosting_transfers')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_forward_3' AND sql IN ('CREATE VIEW draft_transfer_gate_forward_3 AS
SELECT ''r:''||provider||'':''||source_role_id a,''s:''||id b FROM review_submissions
UNION ALL
SELECT ''c:''||card_id a,''s:''||id b FROM review_submissions')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_forward' AND sql IN ('CREATE VIEW draft_transfer_gate_forward AS
SELECT * FROM draft_transfer_gate_forward_0
UNION ALL
SELECT * FROM draft_transfer_gate_forward_1
UNION ALL
SELECT * FROM draft_transfer_gate_forward_2
UNION ALL
SELECT * FROM draft_transfer_gate_forward_3')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_edges' AND sql IN ('CREATE VIEW draft_transfer_gate_edges AS
 SELECT CASE direction.n WHEN 0 THEN f.a ELSE f.b END a, CASE direction.n WHEN 0 THEN f.b ELSE f.a END b
 FROM draft_transfer_gate_forward f CROSS JOIN (SELECT 0 n UNION ALL SELECT 1) direction')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='draft_transfer_gate_nodes' AND sql IN ('CREATE VIEW draft_transfer_gate_nodes AS
WITH RECURSIVE nodes(gate_seq,node) AS (
 SELECT seq,''r:''||provider||'':''||source_role_id FROM draft_transfer_gate_active
 UNION SELECT seq,''c:''||card_num FROM draft_transfer_gate_active
 UNION SELECT n.gate_seq,e.b FROM nodes n JOIN draft_transfer_gate_edges e ON e.a=n.node WHERE e.b IS NOT NULL
) SELECT * FROM nodes')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='community_registration_usage' AND sql IN ('CREATE VIEW community_registration_usage AS
SELECT COALESCE(mc.owner_member_id, mi.member_id) AS member_id,
       COALESCE(w.source_provider, r.provider)||'':''||COALESCE(w.source_role_id, r.source_role_id) AS work_key,
       r.registered_at,
       r.pack_id,
       r.device_hash
FROM card_registrations r
LEFT JOIN member_identities mi ON mi.provider=r.provider AND mi.external_id=CAST(r.author_num_id AS TEXT)
LEFT JOIN member_connections mc ON mc.provider=r.provider AND mc.external_id=CAST(r.author_num_id AS TEXT)
LEFT JOIN work_copies cp ON cp.provider=r.provider AND cp.role_id=r.source_role_id
LEFT JOIN works w ON w.id=cp.work_id')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='review_author_withdrawals' AND sql IN ('CREATE VIEW review_author_withdrawals AS
SELECT v.submission_id,''pending'' AS state
FROM hosting_versions v
JOIN work_publication_permits p ON p.version_id=v.version_id AND p.state=''prepared''
JOIN managed_work_access w ON w.work_id=v.work_id AND w.sync_state=''changing''
JOIN author_visibility_operations a ON a.work_id=w.work_id AND a.provider_operation_id=w.sync_operation_id
WHERE v.state=''pending'' AND a.state=''pending''
  AND json_extract(a.intent,''$.action'')=''cancel_review''
  AND json_extract(a.command,''$.permitId'')=p.operation_id
UNION ALL
SELECT v.submission_id,''complete'' AS state
FROM hosting_versions v
JOIN work_publication_permits p ON p.version_id=v.version_id AND p.state=''cancelled''
JOIN author_visibility_operations a ON a.work_id=v.work_id AND a.state=''complete''
WHERE v.state=''superseded''
  AND json_extract(a.intent,''$.action'')=''cancel_review''
  AND json_extract(a.command,''$.permitId'')=p.operation_id')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='review_publication_outcomes_weekly' AND sql IN ('CREATE VIEW review_publication_outcomes_weekly AS
WITH clock AS (
  SELECT CAST(unixepoch(''now'') * 1000 AS INTEGER) AS now_ms,
    86400000 AS day_ms, 604800000 AS week_ms, 4 * 86400000 AS first_monday
), bounds AS (
  SELECT now_ms, week_ms, first_monday, ((now_ms - 8 * day_ms - first_monday) / week_ms) * week_ms + first_monday AS week_end
  FROM clock
), outcomes AS (
  SELECT v.card_id, ((v.published_at - b.first_monday) / b.week_ms) * b.week_ms + b.first_monday AS week_start, s.kind,
    CASE
      WHEN EXISTS(SELECT 1 FROM review_events a WHERE a.submission_id=s.id AND a.action=''approve''
        AND a.final_source=''ai_fast_track'') THEN ''ai''
      WHEN EXISTS(SELECT 1 FROM review_events a WHERE a.submission_id=s.id AND a.action=''approve''
        AND a.actor_kind=''reviewer'') THEN ''human''
      ELSE ''unattributed''
    END AS approval_source,
    q.observed_at, q.rate_percent,
    (SELECT MIN(at) FROM (
      SELECT CASE WHEN m.action=''suspend'' THEN m.created_at ELSE m.decided_at END AS at
      FROM moderation_cases m WHERE m.provider=v.provider AND m.source_role_id=v.source_role_id AND m.version_id=v.version_id
        AND (m.action=''suspend'' OR (m.action=''delist'' AND m.status=''confirmed''))
      UNION ALL
      SELECT x.completed_at FROM review_corrections x WHERE x.submission_id=s.id AND x.state=''complete''
        AND x.public_state IN (''previous_version'',''unpublished'')
    ) WHERE at>=v.published_at AND at<=b.now_ms) - v.published_at AS time_to_removal
  FROM bounds b CROSS JOIN hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
  JOIN review_events e ON e.event_key=''first:''||s.id AND e.action=''first_decision'' AND e.to_state=''approved''
  LEFT JOIN review_publication_day7 q ON q.version_id=v.version_id
  WHERE v.provider=''harbor'' AND v.published_at>=b.week_end-12*b.week_ms AND v.published_at<b.week_end
)
SELECT week_start, kind, approval_source, COUNT(*) AS publications, COUNT(DISTINCT card_id) AS cards,
  COUNT(DISTINCT CASE WHEN time_to_removal<604800000 THEN card_id END) AS removed_within_7d,
  COUNT(DISTINCT CASE WHEN time_to_removal IS NOT NULL THEN card_id END) AS removed_as_of,
  COUNT(observed_at) AS observed,
  COUNT(CASE WHEN observed_at IS NOT NULL AND rate_percent IS NULL THEN 1 END) AS underpowered,
  COUNT(CASE WHEN observed_at IS NULL THEN 1 END) AS missing,
  COUNT(CASE WHEN rate_percent BETWEEN 0 AND 19 THEN 1 END) AS rate_00_19,
  COUNT(CASE WHEN rate_percent BETWEEN 20 AND 39 THEN 1 END) AS rate_20_39,
  COUNT(CASE WHEN rate_percent BETWEEN 40 AND 59 THEN 1 END) AS rate_40_59,
  COUNT(CASE WHEN rate_percent BETWEEN 60 AND 79 THEN 1 END) AS rate_60_79,
  COUNT(CASE WHEN rate_percent BETWEEN 80 AND 100 THEN 1 END) AS rate_80_100
FROM outcomes
GROUP BY week_start, kind, approval_source')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='view' AND name='cover_tag_rule_affected' AND sql IN ('CREATE VIEW cover_tag_rule_affected AS
SELECT c.id AS card_id, COALESCE(
  (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
  (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))
) AS member_id
FROM card_numbers n CROSS JOIN cards c ON c.id=n.num
WHERE n.cover_author_sensitive=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(c.tags) t WHERE lower(trim(t.value)) IN (''r18g'',''重口味'',''hardcore'',''ハード'',''하드코어'')
)')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='moderation_vote_guard' AND sql IN ('CREATE TRIGGER moderation_vote_guard BEFORE INSERT ON moderation_votes
WHEN NOT EXISTS(SELECT 1 FROM moderation_cases k WHERE k.id=NEW.case_id AND k.status=''pending'' AND k.author_member_id<>NEW.member_id)
 OR EXISTS(SELECT 1 FROM moderation_cases k WHERE k.id=NEW.case_id AND k.action=''restore_public'' AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.provider=k.provider AND c.source_role_id=k.source_role_id AND COALESCE(c.approved_version_id,c.reviewed_hash)=k.version_id))
 OR NOT EXISTS(SELECT 1 FROM reviewers WHERE member_id=NEW.member_id AND revoked_at IS NULL)
BEGIN SELECT RAISE(ABORT,''moderation_conflict''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='moderation_projection' AND sql IN ('CREATE TRIGGER moderation_projection AFTER UPDATE ON moderation_state
BEGIN
 UPDATE cards SET board_hidden=NEW.board_hidden,public_blocked=NEW.public_blocked,tags=COALESCE(NEW.tags_override,tags)
 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id;
 UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='moderation_registration' AND sql IN ('CREATE TRIGGER moderation_registration AFTER INSERT ON cards
BEGIN
 UPDATE cards SET board_hidden=COALESCE((SELECT board_hidden FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id),0),
 public_blocked=COALESCE((SELECT public_blocked FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id),0),
 tags=COALESCE((SELECT tags_override FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id),tags)
 WHERE id=NEW.id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='moderation_tag_projection' AND sql IN ('CREATE TRIGGER moderation_tag_projection AFTER UPDATE OF tags ON cards
WHEN EXISTS(SELECT 1 FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND tags_override IS NOT NULL AND tags_override<>NEW.tags)
BEGIN
 UPDATE cards SET tags=(SELECT tags_override FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id) WHERE id=NEW.id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='moderation_restore_superseded' AND sql IN ('CREATE TRIGGER moderation_restore_superseded AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
 UPDATE moderation_cases SET status=''dismissed'',decided_at=CAST(strftime(''%s'',''now'') AS INTEGER)*1000,resolution=''moderation.resolution.versionChanged''
 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND action=''restore_public'' AND status IN (''pending'',''disputed'');
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='moderation_restore_version_guard' AND sql IN ('CREATE TRIGGER moderation_restore_version_guard BEFORE UPDATE OF status ON moderation_cases
WHEN NEW.action=''restore_public'' AND NEW.status=''confirmed'' AND NOT EXISTS(
 SELECT 1 FROM cards c WHERE c.provider=NEW.provider AND c.source_role_id=NEW.source_role_id AND COALESCE(c.approved_version_id,c.reviewed_hash)=NEW.version_id)
BEGIN SELECT RAISE(ABORT,''moderation_conflict''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='board_cache_delete' AND sql IN ('CREATE TRIGGER board_cache_delete AFTER DELETE ON cards
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='snapshot_comments_insert' AND sql IN ('CREATE TRIGGER snapshot_comments_insert AFTER INSERT ON comments BEGIN
 UPDATE cards SET comment_revision=lower(hex(randomblob(16))) WHERE id=NEW.card_id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='snapshot_comments_update' AND sql IN ('CREATE TRIGGER snapshot_comments_update AFTER UPDATE ON comments BEGIN
 UPDATE cards SET comment_revision=lower(hex(randomblob(16))) WHERE id=NEW.card_id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='snapshot_comments_delete' AND sql IN ('CREATE TRIGGER snapshot_comments_delete AFTER DELETE ON comments BEGIN
 UPDATE cards SET comment_revision=lower(hex(randomblob(16))) WHERE id=OLD.card_id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='review_delivery_card_delete' AND sql IN ('CREATE TRIGGER review_delivery_card_delete AFTER DELETE ON cards BEGIN
 UPDATE review_deliveries SET revision=revision+1,due_at=0,updated_at=CAST(unixepoch(''subsec'')*1000 AS INTEGER) WHERE submission_id IN(SELECT id FROM review_submissions WHERE card_id=OLD.id);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='hosting_review_superseded' AND sql IN ('CREATE TRIGGER hosting_review_superseded AFTER UPDATE OF status ON review_submissions
WHEN NEW.status=''superseded'' AND EXISTS(SELECT 1 FROM hosting_versions WHERE submission_id=NEW.id)
BEGIN
 UPDATE hosting_versions SET state=''superseded'' WHERE submission_id=NEW.id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='hosting_snapshot_immutable' AND sql IN ('CREATE TRIGGER hosting_snapshot_immutable BEFORE UPDATE ON review_snapshots
WHEN EXISTS(SELECT 1 FROM hosting_versions WHERE submission_id=OLD.submission_id)
BEGIN SELECT RAISE(ABORT,''hosted_revision_immutable''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='hosting_submission_guard' AND sql IN ('CREATE TRIGGER hosting_submission_guard BEFORE UPDATE OF submission_id ON hosting_versions
WHEN NEW.submission_id IS NOT NULL AND OLD.submission_id IS NULL AND (
 OLD.state<>''preparing'' OR EXISTS(
  SELECT 1 FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
  WHERE v.work_id=NEW.work_id AND s.status=''pending''
 )
)

BEGIN
 SELECT RAISE(ABORT,''submission_pending'');
END','CREATE TRIGGER hosting_submission_guard BEFORE UPDATE OF submission_id ON hosting_versions
WHEN NEW.submission_id IS NOT NULL AND OLD.submission_id IS NULL AND (
 OLD.state<>''preparing'' OR EXISTS(
  SELECT 1 FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
  WHERE v.work_id=NEW.work_id AND s.status=''pending''
 )
)
-- Remote D1 splits CASE ... END inside triggers; keep the predicate in WHEN.
BEGIN
 SELECT RAISE(ABORT,''submission_pending'');
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='moderation_decision' AND sql IN ('CREATE TRIGGER moderation_decision AFTER UPDATE OF status ON moderation_cases WHEN NEW.status=''confirmed''
BEGIN
 INSERT OR IGNORE INTO moderation_blocked_versions SELECT v.version_id,NEW.id FROM hosting_versions v JOIN cards c ON c.id=v.card_id WHERE NEW.action=''restore_public'' AND c.provider=NEW.provider AND c.source_role_id=NEW.source_role_id AND v.state=''approved'' AND v.version_id<>NEW.version_id;
 DELETE FROM moderation_blocked_versions WHERE version_id=NEW.version_id AND NEW.action=''restore_public'';
 UPDATE moderation_state SET board_hidden=1 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND NEW.action=''delist'';
 UPDATE moderation_state SET board_hidden=0 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND NEW.action=''restore_listing'';
 UPDATE moderation_state SET public_blocked=0 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND NEW.action=''restore_public'';
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='moderation_suspend' AND sql IN ('CREATE TRIGGER moderation_suspend AFTER INSERT ON moderation_cases WHEN NEW.action=''suspend''
BEGIN
 INSERT OR IGNORE INTO moderation_blocked_versions SELECT v.version_id,NEW.id FROM hosting_versions v JOIN cards c ON c.id=v.card_id WHERE c.provider=NEW.provider AND c.source_role_id=NEW.source_role_id AND v.state=''approved'';
 UPDATE moderation_state SET public_blocked=1 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='community_pack_guard' AND sql IN ('CREATE TRIGGER community_pack_guard BEFORE INSERT ON card_registrations
WHEN NEW.pack_id IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM registration_packs p WHERE p.id=NEW.pack_id
 AND p.member_id=COALESCE(
   (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
   (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
 AND p.granted > (SELECT COUNT(*) FROM card_registrations r WHERE r.pack_id=p.id)
)
BEGIN
 SELECT RAISE(ABORT,''registration_pack_unavailable'');
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cards_fts_ai' AND sql IN ('CREATE TRIGGER cards_fts_ai AFTER INSERT ON cards BEGIN
  INSERT INTO cards_fts(rowid, search_name, search_text, search_body) VALUES (new.rowid, new.search_name, new.search_text, new.search_body);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cards_fts_ad' AND sql IN ('CREATE TRIGGER cards_fts_ad AFTER DELETE ON cards BEGIN
  INSERT INTO cards_fts(cards_fts, rowid, search_name, search_text, search_body) VALUES (''delete'', old.rowid, old.search_name, old.search_text, old.search_body);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cards_fts_au' AND sql IN ('CREATE TRIGGER cards_fts_au AFTER UPDATE OF search_name, search_text, search_body ON cards BEGIN
  INSERT INTO cards_fts(cards_fts, rowid, search_name, search_text, search_body) VALUES (''delete'', old.rowid, old.search_name, old.search_text, old.search_body);
  INSERT INTO cards_fts(rowid, search_name, search_text, search_body) VALUES (new.rowid, new.search_name, new.search_text, new.search_body);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='hosting_review_search' AND sql IN ('CREATE TRIGGER hosting_review_search AFTER UPDATE OF status ON review_submissions
WHEN NEW.status=''approved'' AND EXISTS(SELECT 1 FROM hosting_versions WHERE submission_id=NEW.id)
BEGIN
 UPDATE cards SET
  search_name=COALESCE(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.searchName''),search_name),
  search_text=COALESCE(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.searchText''),search_text),
  search_body=COALESCE(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.searchBody''),search_body),
  fandom=COALESCE((SELECT json_extract(fandom_override,''$.fandom'') FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id),json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.fandom''),fandom),
  fandom_key=COALESCE((SELECT json_extract(fandom_override,''$.key'') FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id),json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.fandomKey''),fandom_key),
  fandom_qid=CASE WHEN (SELECT fandom_override FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id) IS NOT NULL
    THEN (SELECT json_extract(fandom_override,''$.qid'') FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id)
    WHEN json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.fandomKey'') IS NOT NULL
    THEN json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.fandomQid'')
    ELSE fandom_qid END,
  slug=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.slug'')
 WHERE id=NEW.card_id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='community_publication_insert' AND sql IN ('CREATE TRIGGER community_publication_insert AFTER INSERT ON cards WHEN NEW.status=''approved'' AND NEW.public_blocked=0 AND NEW.board_hidden=0 BEGIN
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,author_id,actor_id,card_id,extra)
 SELECT ''work:''||o.work_id||'':''||COALESCE(NEW.approved_version_id,NULLIF(NEW.reviewed_hash,''''),CAST(NEW.last_synced_at AS TEXT))||'':''||f.member_id,
 f.member_id,''followed_work'',''/cards/''||NEW.id,CAST(unixepoch(''subsec'')*1000 AS INTEGER),o.member_id,o.member_id,NEW.id,json_object(''event'',''new'')
 FROM community_card_owners o JOIN member_follows f ON f.author_id=o.member_id WHERE o.card_id=NEW.id
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=f.member_id AND p.notifications=0)
 AND NOT EXISTS (SELECT 1 FROM moderation_state s WHERE s.provider=NEW.provider AND s.source_role_id=NEW.source_role_id AND (s.public_blocked=1 OR s.board_hidden=1));
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cards_approved_content_hash' AND sql IN ('CREATE TRIGGER cards_approved_content_hash AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
 UPDATE cards SET approved_content_hash=(
  SELECT json_extract(public_role,''$.contentHash'') FROM hosting_versions WHERE version_id=NEW.approved_version_id
 ) WHERE id=NEW.id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='review_delivery_card' AND sql IN ('CREATE TRIGGER review_delivery_card AFTER UPDATE OF status,public_blocked,names ON cards
WHEN NEW.status IS NOT OLD.status OR NEW.public_blocked IS NOT OLD.public_blocked OR NEW.names IS NOT OLD.names
BEGIN
 UPDATE review_deliveries SET revision=revision+1,due_at=0,updated_at=CAST(unixepoch(''subsec'')*1000 AS INTEGER) WHERE submission_id IN(SELECT id FROM review_submissions WHERE card_id=NEW.id);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cards_approved_revision_hash' AND sql IN ('CREATE TRIGGER cards_approved_revision_hash AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
 UPDATE cards SET approved_revision_hash=(
  SELECT json_extract(public_role,''$.revisionHash'') FROM hosting_versions WHERE version_id=NEW.approved_version_id
 ) WHERE id=NEW.id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='board_cache_visibility' AND sql IN ('CREATE TRIGGER board_cache_visibility AFTER UPDATE OF status, rating, approved_version_id ON cards
WHEN NEW.status IS NOT OLD.status OR NEW.rating IS NOT OLD.rating
  OR NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_gate_no_update' AND sql IN ('CREATE TRIGGER draft_transfer_gate_no_update BEFORE UPDATE ON draft_transfer_gate_events BEGIN SELECT RAISE(ABORT,''draft_transfer_gate_immutable''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_gate_no_delete' AND sql IN ('CREATE TRIGGER draft_transfer_gate_no_delete BEFORE DELETE ON draft_transfer_gate_events BEGIN SELECT RAISE(ABORT,''draft_transfer_gate_immutable''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_gate_transition' AND sql IN ('CREATE TRIGGER draft_transfer_gate_transition BEFORE INSERT ON draft_transfer_gate_events
WHEN NEW.seq<>-1 OR EXISTS(SELECT 1 FROM draft_transfer_gate_events WHERE request_id=NEW.request_id)
 OR NOT EXISTS(SELECT 1 FROM card_numbers WHERE num=NEW.card_num AND provider=NEW.provider AND source_role_id=NEW.source_role_id)
 OR EXISTS(SELECT 1 FROM draft_transfer_gate_events WHERE (card_num=NEW.card_num OR (provider=NEW.provider AND source_role_id=NEW.source_role_id)) AND (scope<>NEW.scope OR card_num<>NEW.card_num OR provider<>NEW.provider OR source_role_id<>NEW.source_role_id))
 OR NOT (
  (NEW.phase=''held'' AND NEW.baseline_digest='''' AND NEW.receipt_hash='''' AND NEW.evidence_hash='''' AND NEW.generation=COALESCE((SELECT generation+1 FROM draft_transfer_gate_latest WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND phase=''released''),1)
   AND NOT EXISTS(SELECT 1 FROM draft_transfer_gate_active WHERE card_num=NEW.card_num OR (provider=NEW.provider AND source_role_id=NEW.source_role_id)))
  OR (NEW.phase=''prepared'' AND length(NEW.baseline_digest)=64 AND NEW.receipt_hash='''' AND NEW.evidence_hash='''' AND EXISTS(SELECT 1 FROM draft_transfer_gate_latest e WHERE e.provider=NEW.provider AND e.source_role_id=NEW.source_role_id AND e.operation=NEW.operation AND e.generation=NEW.generation AND e.phase=''held''))
  OR (NEW.phase=''released'' AND length(NEW.receipt_hash)=64 AND length(NEW.evidence_hash)=64 AND EXISTS(SELECT 1 FROM draft_transfer_gate_latest e WHERE e.provider=NEW.provider AND e.source_role_id=NEW.source_role_id AND e.operation=NEW.operation AND e.generation=NEW.generation AND e.phase=''prepared'' AND e.baseline_digest=NEW.baseline_digest))
 ) BEGIN SELECT RAISE(ABORT,''draft_transfer_gate_conflict''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_gate_metric' AND sql IN ('CREATE TRIGGER draft_transfer_gate_metric AFTER INSERT ON draft_transfer_gate_events BEGIN
 INSERT INTO ops_metrics(metric,operation,outcome,value) VALUES(''draft_transfer_gate'',''transition'',''success'',1)
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_numbers_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_numbers_insert BEFORE INSERT ON card_numbers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''c:''||NEW.num)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_numbers_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_numbers_update BEFORE UPDATE ON card_numbers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''c:''||OLD.num)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''c:''||NEW.num)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_numbers_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_numbers_delete BEFORE DELETE ON card_numbers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''c:''||OLD.num)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_cards_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_cards_insert BEFORE INSERT ON cards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''c:''||NEW.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_cards_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_cards_update BEFORE UPDATE ON cards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''c:''||OLD.id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''c:''||NEW.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_cards_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_cards_delete BEFORE DELETE ON cards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''c:''||OLD.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_works_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_works_insert BEFORE INSERT ON works WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.source_provider||'':''||NEW.source_role_id,''w:''||NEW.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_works_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_works_update BEFORE UPDATE ON works WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.source_provider||'':''||OLD.source_role_id,''w:''||OLD.id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.source_provider||'':''||NEW.source_role_id,''w:''||NEW.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_works_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_works_delete BEFORE DELETE ON works WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.source_provider||'':''||OLD.source_role_id,''w:''||OLD.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_work_copies_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_work_copies_insert BEFORE INSERT ON work_copies WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.role_id,''w:''||NEW.work_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_work_copies_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_work_copies_update BEFORE UPDATE ON work_copies WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.role_id,''w:''||OLD.work_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.role_id,''w:''||NEW.work_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_work_copies_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_work_copies_delete BEFORE DELETE ON work_copies WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.role_id,''w:''||OLD.work_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_versions_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_versions_insert BEFORE INSERT ON hosting_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''w:''||NEW.work_id,''v:''||NEW.version_id,''c:''||NEW.card_id,''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_versions_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_versions_update BEFORE UPDATE ON hosting_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''w:''||OLD.work_id,''v:''||OLD.version_id,''c:''||OLD.card_id,''s:''||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''w:''||NEW.work_id,''v:''||NEW.version_id,''c:''||NEW.card_id,''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_versions_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_versions_delete BEFORE DELETE ON hosting_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''w:''||OLD.work_id,''v:''||OLD.version_id,''c:''||OLD.card_id,''s:''||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_replicas_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_replicas_insert BEFORE INSERT ON hosting_replicas WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''r:''||NEW.provider||'':''||NEW.hosted_revision_id,''v:''||NEW.version_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_replicas_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_replicas_update BEFORE UPDATE ON hosting_replicas WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''r:''||OLD.provider||'':''||OLD.hosted_revision_id,''v:''||OLD.version_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''r:''||NEW.provider||'':''||NEW.hosted_revision_id,''v:''||NEW.version_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_replicas_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_replicas_delete BEFORE DELETE ON hosting_replicas WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''r:''||OLD.provider||'':''||OLD.hosted_revision_id,''v:''||OLD.version_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_transfers_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_transfers_insert BEFORE INSERT ON hosting_transfers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.draft_role_id,''r:''||NEW.provider||'':''||NEW.hosted_revision_id,''v:''||NEW.version_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_transfers_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_transfers_update BEFORE UPDATE ON hosting_transfers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.draft_role_id,''r:''||OLD.provider||'':''||OLD.hosted_revision_id,''v:''||OLD.version_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.draft_role_id,''r:''||NEW.provider||'':''||NEW.hosted_revision_id,''v:''||NEW.version_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_hosting_transfers_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_hosting_transfers_delete BEFORE DELETE ON hosting_transfers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.draft_role_id,''r:''||OLD.provider||'':''||OLD.hosted_revision_id,''v:''||OLD.version_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_submissions_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_submissions_insert BEFORE INSERT ON review_submissions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''c:''||NEW.card_id,''s:''||NEW.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_submissions_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_submissions_update BEFORE UPDATE ON review_submissions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''c:''||OLD.card_id,''s:''||OLD.id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''c:''||NEW.card_id,''s:''||NEW.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_submissions_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_submissions_delete BEFORE DELETE ON review_submissions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''c:''||OLD.card_id,''s:''||OLD.id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_snapshots_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_snapshots_insert BEFORE INSERT ON review_snapshots WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_snapshots_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_snapshots_update BEFORE UPDATE ON review_snapshots WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_snapshots_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_snapshots_delete BEFORE DELETE ON review_snapshots WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_stamps_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_stamps_insert BEFORE INSERT ON review_stamps WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_stamps_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_stamps_update BEFORE UPDATE ON review_stamps WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_stamps_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_stamps_delete BEFORE DELETE ON review_stamps WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_deliveries_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_deliveries_insert BEFORE INSERT ON review_deliveries WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_deliveries_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_deliveries_update BEFORE UPDATE ON review_deliveries WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_review_deliveries_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_review_deliveries_delete BEFORE DELETE ON review_deliveries WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''s:''||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_registrations_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_registrations_insert BEFORE INSERT ON card_registrations WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_registrations_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_registrations_update BEFORE UPDATE ON card_registrations WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_registrations_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_registrations_delete BEFORE DELETE ON card_registrations WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_originality_texts_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_originality_texts_insert BEFORE INSERT ON originality_texts WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''c:''||NEW.card_id,''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_originality_texts_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_originality_texts_update BEFORE UPDATE ON originality_texts WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''c:''||OLD.card_id,''s:''||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''c:''||NEW.card_id,''s:''||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_originality_texts_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_originality_texts_delete BEFORE DELETE ON originality_texts WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''c:''||OLD.card_id,''s:''||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_originality_prints_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_originality_prints_insert BEFORE INSERT ON originality_prints WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT ''s:''||submission_id FROM originality_texts WHERE id=NEW.text_id),(SELECT ''c:''||card_id FROM originality_texts WHERE id=NEW.text_id))) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_originality_prints_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_originality_prints_update BEFORE UPDATE ON originality_prints WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT ''s:''||submission_id FROM originality_texts WHERE id=OLD.text_id),(SELECT ''c:''||card_id FROM originality_texts WHERE id=OLD.text_id))) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT ''s:''||submission_id FROM originality_texts WHERE id=NEW.text_id),(SELECT ''c:''||card_id FROM originality_texts WHERE id=NEW.text_id))) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_rewards_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_rewards_insert BEFORE INSERT ON card_rewards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''c:''||NEW.card_id,''r:''||NEW.work_key)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_rewards_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_rewards_update BEFORE UPDATE ON card_rewards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''c:''||OLD.card_id,''r:''||OLD.work_key)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''c:''||NEW.card_id,''r:''||NEW.work_key)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_rewards_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_rewards_delete BEFORE DELETE ON card_rewards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''c:''||OLD.card_id,''r:''||OLD.work_key)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_state_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_state_insert BEFORE INSERT ON moderation_state WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_state_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_state_update BEFORE UPDATE ON moderation_state WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_state_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_state_delete BEFORE DELETE ON moderation_state WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_cases_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_cases_insert BEFORE INSERT ON moderation_cases WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''v:''||NEW.version_id,''c:''||NEW.card_number)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_cases_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_cases_update BEFORE UPDATE ON moderation_cases WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''v:''||OLD.version_id,''c:''||OLD.card_number)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id,''v:''||NEW.version_id,''c:''||NEW.card_number)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_cases_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_cases_delete BEFORE DELETE ON moderation_cases WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id,''v:''||OLD.version_id,''c:''||OLD.card_number)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_events_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_events_insert BEFORE INSERT ON moderation_events WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_events_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_events_update BEFORE UPDATE ON moderation_events WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_events_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_events_delete BEFORE DELETE ON moderation_events WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_compensation_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_compensation_insert BEFORE INSERT ON moderation_compensation WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_compensation_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_compensation_update BEFORE UPDATE ON moderation_compensation WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||NEW.provider||'':''||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_compensation_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_compensation_delete BEFORE DELETE ON moderation_compensation WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''r:''||OLD.provider||'':''||OLD.source_role_id)) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_votes_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_votes_insert BEFORE INSERT ON moderation_votes WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT ''r:''||provider||'':''||source_role_id FROM moderation_cases WHERE id=NEW.case_id))) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_votes_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_votes_update BEFORE UPDATE ON moderation_votes WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT ''r:''||provider||'':''||source_role_id FROM moderation_cases WHERE id=OLD.case_id))) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT ''r:''||provider||'':''||source_role_id FROM moderation_cases WHERE id=NEW.case_id))) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_votes_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_votes_delete BEFORE DELETE ON moderation_votes WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT ''r:''||provider||'':''||source_role_id FROM moderation_cases WHERE id=OLD.case_id))) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_blocked_versions_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_blocked_versions_insert BEFORE INSERT ON moderation_blocked_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''v:''||NEW.version_id,(SELECT ''r:''||provider||'':''||source_role_id FROM moderation_cases WHERE id=NEW.case_id))) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_blocked_versions_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_blocked_versions_update BEFORE UPDATE ON moderation_blocked_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''v:''||OLD.version_id,(SELECT ''r:''||provider||'':''||source_role_id FROM moderation_cases WHERE id=OLD.case_id))) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''v:''||NEW.version_id,(SELECT ''r:''||provider||'':''||source_role_id FROM moderation_cases WHERE id=NEW.case_id))) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_moderation_blocked_versions_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_moderation_blocked_versions_delete BEFORE DELETE ON moderation_blocked_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN (''v:''||OLD.version_id,(SELECT ''r:''||provider||'':''||source_role_id FROM moderation_cases WHERE id=OLD.case_id))) BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_reward_topups_insert' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_reward_topups_insert BEFORE INSERT ON card_reward_topups
WHEN EXISTS(SELECT 1 FROM card_rewards r JOIN draft_transfer_gate_nodes g
 ON g.node IN (''c:''||r.card_id,''r:''||r.work_key) WHERE r.id=NEW.reward_id)
BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_reward_topups_update' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_reward_topups_update BEFORE UPDATE ON card_reward_topups
WHEN EXISTS(SELECT 1 FROM card_rewards r JOIN draft_transfer_gate_nodes g
 ON g.node IN (''c:''||r.card_id,''r:''||r.work_key) WHERE r.id=OLD.reward_id)
BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_card_reward_topups_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_card_reward_topups_delete BEFORE DELETE ON card_reward_topups
WHEN EXISTS(SELECT 1 FROM card_rewards r JOIN draft_transfer_gate_nodes g
 ON g.node IN (''c:''||r.card_id,''r:''||r.work_key) WHERE r.id=OLD.reward_id)
BEGIN SELECT RAISE(ABORT,''draft_transfer_held''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='managed_review_publication' AND sql IN ('CREATE TRIGGER managed_review_publication BEFORE UPDATE OF status ON review_submissions
WHEN NEW.status=''approved'' AND EXISTS(
 SELECT 1 FROM hosting_versions v JOIN managed_work_access p ON p.work_id=v.work_id WHERE v.submission_id=NEW.id)
 AND NOT EXISTS(
 SELECT 1 FROM hosting_versions v JOIN work_publication_permits g ON g.version_id=v.version_id
 JOIN managed_work_access p ON p.work_id=v.work_id
 WHERE v.submission_id=NEW.id AND g.state=''published'' AND p.sync_state=''complete''
 AND p.epoch=g.published_epoch AND p.access=''public'' AND p.approved_role_id=v.hosted_revision_id)
BEGIN SELECT RAISE(ABORT,''publication_not_committed''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='managed_card_publication' AND sql IN ('CREATE TRIGGER managed_card_publication BEFORE UPDATE OF status,approved_hosted_role_id ON cards
WHEN NEW.status=''approved'' AND (OLD.status IS NOT NEW.status OR OLD.approved_hosted_role_id IS NOT NEW.approved_hosted_role_id)
 AND EXISTS(SELECT 1 FROM managed_work_access p WHERE p.provider=NEW.provider AND p.source_role_id=NEW.source_role_id)
 AND NOT EXISTS(SELECT 1 FROM managed_work_access p WHERE p.provider=NEW.provider AND p.source_role_id=NEW.source_role_id
 AND p.sync_state=''complete'' AND p.access=''public'' AND p.approved_role_id=NEW.approved_hosted_role_id)
BEGIN SELECT RAISE(ABORT,''publication_not_committed''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='qa_member_favorites_insert' AND sql IN ('CREATE TRIGGER qa_member_favorites_insert BEFORE INSERT ON member_favorites
 WHEN EXISTS(SELECT 1 FROM members WHERE account_class=''test'' AND id IN (NEW.member_id))
 BEGIN SELECT RAISE(ABORT,''test_account_operation_not_allowed''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='qa_member_favorites_update' AND sql IN ('CREATE TRIGGER qa_member_favorites_update BEFORE UPDATE ON member_favorites
 WHEN EXISTS(SELECT 1 FROM members WHERE account_class=''test'' AND id IN (NEW.member_id))
 BEGIN SELECT RAISE(ABORT,''test_account_operation_not_allowed''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='qa_notification_insert' AND sql IN ('CREATE TRIGGER qa_notification_insert BEFORE INSERT ON community_notifications
 WHEN EXISTS(SELECT 1 FROM members WHERE account_class=''test'' AND id IN(NEW.member_id,NEW.actor_id,NEW.author_id))
 OR EXISTS(SELECT 1 FROM community_card_owners o JOIN members m ON m.id=o.member_id WHERE o.card_id=NEW.card_id AND m.account_class=''test'')
 BEGIN SELECT RAISE(IGNORE); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='qa_notification_update' AND sql IN ('CREATE TRIGGER qa_notification_update BEFORE UPDATE ON community_notifications
 WHEN EXISTS(SELECT 1 FROM members WHERE account_class=''test'' AND id IN(NEW.member_id,NEW.actor_id,NEW.author_id))
 OR EXISTS(SELECT 1 FROM community_card_owners o JOIN members m ON m.id=o.member_id WHERE o.card_id=NEW.card_id AND m.account_class=''test'')
 BEGIN SELECT RAISE(IGNORE); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='qa_card_scores_insert' AND sql IN ('CREATE TRIGGER qa_card_scores_insert BEFORE INSERT ON card_scores WHEN EXISTS(SELECT 1 FROM members WHERE id=NEW.member_id AND account_class=''test'') OR EXISTS(SELECT 1 FROM community_card_owners o JOIN members m ON m.id=o.member_id WHERE o.card_id=NEW.card_id AND m.account_class=''test'') BEGIN SELECT RAISE(ABORT,''test_account_operation_not_allowed''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='qa_card_scores_update' AND sql IN ('CREATE TRIGGER qa_card_scores_update BEFORE UPDATE ON card_scores WHEN EXISTS(SELECT 1 FROM members WHERE id=NEW.member_id AND account_class=''test'') OR EXISTS(SELECT 1 FROM community_card_owners o JOIN members m ON m.id=o.member_id WHERE o.card_id=NEW.card_id AND m.account_class=''test'') BEGIN SELECT RAISE(ABORT,''test_account_operation_not_allowed''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_session_fence' AND sql IN ('CREATE TRIGGER legacy_session_fence BEFORE INSERT ON account_sessions
 WHEN (NEW.provider=''harbor'' AND NEW.external_id=''279'' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279))
 OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id)
 BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_member_conversations_insert' AND sql IN ('CREATE TRIGGER legacy_member_conversations_insert BEFORE INSERT ON member_conversations WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_member_conversations_update' AND sql IN ('CREATE TRIGGER legacy_member_conversations_update BEFORE UPDATE ON member_conversations WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_member_favorites_insert' AND sql IN ('CREATE TRIGGER legacy_member_favorites_insert BEFORE INSERT ON member_favorites WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_member_favorites_update' AND sql IN ('CREATE TRIGGER legacy_member_favorites_update BEFORE UPDATE ON member_favorites WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_account_credentials_insert' AND sql IN ('CREATE TRIGGER legacy_account_credentials_insert BEFORE INSERT ON account_credentials WHEN NEW.provider=''harbor'' AND NEW.external_id=''279'' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_account_credentials_update' AND sql IN ('CREATE TRIGGER legacy_account_credentials_update BEFORE UPDATE ON account_credentials WHEN NEW.provider=''harbor'' AND NEW.external_id=''279'' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_member_identities_insert' AND sql IN ('CREATE TRIGGER legacy_member_identities_insert BEFORE INSERT ON member_identities WHEN NEW.provider=''harbor'' AND NEW.external_id=''279'' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_member_identities_update' AND sql IN ('CREATE TRIGGER legacy_member_identities_update BEFORE UPDATE ON member_identities WHEN NEW.provider=''harbor'' AND NEW.external_id=''279'' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_member_connections_insert' AND sql IN ('CREATE TRIGGER legacy_member_connections_insert BEFORE INSERT ON member_connections WHEN NEW.provider=''harbor'' AND NEW.external_id=''279'' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='legacy_member_connections_update' AND sql IN ('CREATE TRIGGER legacy_member_connections_update BEFORE UPDATE ON member_connections WHEN NEW.provider=''harbor'' AND NEW.external_id=''279'' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,''legacy_account_retired''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='card_update_intent_immutable' AND sql IN ('CREATE TRIGGER card_update_intent_immutable BEFORE UPDATE OF update_kind,update_note ON hosting_versions
WHEN OLD.update_kind<>NEW.update_kind OR OLD.update_note<>NEW.update_note
BEGIN SELECT RAISE(ABORT,''hosting_operation_conflict''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='card_update_cancel' AND sql IN ('CREATE TRIGGER card_update_cancel AFTER UPDATE OF status ON review_submissions
WHEN NEW.status IN (''rejected'',''superseded'')
BEGIN
 DELETE FROM card_update_events WHERE state=''reserved'' AND version_id IN(SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='hosting_retired_submission_guard' AND sql IN ('CREATE TRIGGER hosting_retired_submission_guard BEFORE UPDATE ON hosting_versions
WHEN OLD.submission_id IS NULL AND OLD.state IN (''cancelling'',''superseded'')
 AND (NEW.submission_id IS NOT NULL OR NEW.state NOT IN (''cancelling'',''superseded''))
BEGIN SELECT RAISE(ABORT,''hosting_operation_conflict''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='hosting_retired_permit_guard' AND sql IN ('CREATE TRIGGER hosting_retired_permit_guard BEFORE INSERT ON work_publication_permits
WHEN EXISTS(SELECT 1 FROM hosting_versions v WHERE v.version_id=NEW.version_id
 AND v.submission_id IS NULL AND v.state IN (''cancelling'',''superseded''))
BEGIN SELECT RAISE(ABORT,''hosting_operation_conflict''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='reward_correction_insert_guard' AND sql IN ('CREATE TRIGGER reward_correction_insert_guard BEFORE INSERT ON card_rewards
WHEN EXISTS(SELECT 1 FROM review_corrections x JOIN review_submissions s ON s.id=x.submission_id
 WHERE s.card_id=NEW.card_id AND x.state IN (''pending'',''applying''))
 OR (EXISTS(SELECT 1 FROM review_corrections x JOIN review_submissions s ON s.id=x.submission_id
 WHERE s.card_id=NEW.card_id AND x.state=''complete'') AND NOT EXISTS(
 SELECT 1 FROM cards c WHERE c.id=NEW.card_id AND (c.status=''approved'' OR c.approved_version_id IS NOT NULL) AND c.public_blocked=0))
BEGIN SELECT RAISE(ABORT,''review correction in progress''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='reward_correction_retry_guard' AND sql IN ('CREATE TRIGGER reward_correction_retry_guard BEFORE UPDATE OF status ON card_rewards
WHEN NEW.status=''pending'' AND OLD.status<>''pending'' AND EXISTS(
 SELECT 1 FROM review_corrections x JOIN review_submissions s ON s.id=x.submission_id
 WHERE s.card_id=NEW.card_id AND x.state IN (''pending'',''applying''))
 OR (NEW.status=''pending'' AND OLD.status<>''pending'' AND EXISTS(
 SELECT 1 FROM review_corrections x JOIN review_submissions s ON s.id=x.submission_id WHERE s.card_id=NEW.card_id AND x.state=''complete'')
 AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.id=NEW.card_id AND (c.status=''approved'' OR c.approved_version_id IS NOT NULL) AND c.public_blocked=0))
BEGIN SELECT RAISE(ABORT,''review correction in progress''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='hosting_decision' AND sql IN ('CREATE TRIGGER hosting_decision AFTER UPDATE OF status ON review_submissions
WHEN OLD.status=''pending'' AND NEW.status IN (''approved'',''rejected'') AND EXISTS(SELECT 1 FROM hosting_versions WHERE submission_id=NEW.id)
BEGIN
 UPDATE hosting_versions SET state=NEW.status WHERE submission_id=NEW.id;
 UPDATE cards SET
  approved_version_id=(SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id),
  approved_hosted_role_id=(SELECT hosted_revision_id FROM hosting_versions WHERE submission_id=NEW.id),
  rating=NEW.rating,
  rating_descriptors=NEW.rating_descriptors,
  zone=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.zone''),
  names=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.names''),
  summaries=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.summaries''),
  background_url=COALESCE(NULLIF(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.backgroundUrl''),''''),json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.avatarUrl'')),
  share_image_url=NULLIF(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.shareImageUrl''),''''),
  landscape_url=NULLIF(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.backgroundLandscapeUrl''),''''),
  tags=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),''$.tags'')
 WHERE id=NEW.card_id AND NEW.status=''approved'';
 UPDATE cards SET status=''approved'' WHERE id=NEW.card_id AND approved_version_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM managed_work_access p WHERE p.provider=cards.provider AND p.source_role_id=cards.source_role_id AND (p.access<>''public'' OR p.sync_state<>''complete''));
 UPDATE cards SET status=''unshared'' WHERE id=NEW.card_id AND approved_version_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM managed_work_access p WHERE p.provider=cards.provider AND p.source_role_id=cards.source_role_id AND (p.access<>''public'' OR p.sync_state<>''complete''));
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='community_publication_update' AND sql IN ('CREATE TRIGGER community_publication_update AFTER UPDATE OF status ON cards
WHEN NOT EXISTS(SELECT 1 FROM review_corrections x WHERE x.submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.id) AND x.state=''applying'') AND NEW.status=''approved'' AND NEW.public_blocked=0 AND NEW.board_hidden=0
 AND (OLD.status=''pending'' OR (OLD.status=''unshared'' AND NEW.approved_version_id IS OLD.last_public_version_id))
BEGIN
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,author_id,actor_id,card_id,extra)
 SELECT ''work:''||o.work_id||'':''||COALESCE(NEW.approved_version_id,NULLIF(NEW.reviewed_hash,''''),CAST(NEW.last_synced_at AS TEXT))||'':''||f.member_id,
 f.member_id,''followed_work'',''/cards/''||NEW.id,CAST(unixepoch(''subsec'')*1000 AS INTEGER),o.member_id,o.member_id,NEW.id,json_object(''event'',''new'')
 FROM community_card_owners o JOIN member_follows f ON f.author_id=o.member_id WHERE o.card_id=NEW.id
 AND NOT EXISTS(SELECT 1 FROM community_preferences p WHERE p.member_id=f.member_id AND p.notifications=0)
 AND NOT EXISTS(SELECT 1 FROM moderation_state s WHERE s.provider=NEW.provider AND s.source_role_id=NEW.source_role_id AND (s.public_blocked=1 OR s.board_hidden=1));
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='card_update_publication_guard' AND sql IN ('CREATE TRIGGER card_update_publication_guard BEFORE UPDATE OF status,approved_version_id ON cards
WHEN NOT EXISTS(SELECT 1 FROM review_corrections x WHERE x.submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.id) AND x.state=''applying'') AND NEW.status=''approved'' AND NEW.approved_version_id IS NOT OLD.last_public_version_id
 AND EXISTS(SELECT 1 FROM hosting_versions WHERE version_id=NEW.approved_version_id AND update_kind=''major'')
 AND NOT EXISTS(SELECT 1 FROM card_update_events WHERE version_id=NEW.approved_version_id)
BEGIN SELECT RAISE(ABORT,''update_notification_not_reserved''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='card_update_publication' AND sql IN ('CREATE TRIGGER card_update_publication AFTER UPDATE OF status,approved_version_id ON cards
WHEN NOT EXISTS(SELECT 1 FROM review_corrections x WHERE x.submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.id) AND x.state=''applying'') AND NEW.status=''approved'' AND NEW.approved_version_id IS NOT OLD.last_public_version_id
BEGIN
 UPDATE card_update_events SET state=''published'',published_at=CAST(unixepoch(''subsec'')*1000 AS INTEGER)
 WHERE version_id=NEW.approved_version_id AND state=''reserved'';
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,author_id,actor_id,card_id,extra)
 SELECT ''update:''||v.version_id||'':''||m.id,m.id,''followed_work'',''/cards/''||NEW.id||''?version=''||v.version_id,e.published_at,o.member_id,o.member_id,NEW.id,
 json_object(''event'',''update'',''note'',v.update_note,''version'',v.version_id)
 FROM hosting_versions v JOIN card_update_events e ON e.version_id=v.version_id
 JOIN community_card_owners o ON o.card_id=NEW.id JOIN members m ON m.id<>o.member_id AND m.id IN(
   SELECT member_id FROM member_follows WHERE author_id=o.member_id
   UNION SELECT member_id FROM member_favorites WHERE card_id=NEW.id)
 WHERE v.version_id=NEW.approved_version_id AND e.state=''published''
 AND NOT EXISTS(SELECT 1 FROM community_preferences p WHERE p.member_id=m.id AND p.notifications=0)
 AND NEW.public_blocked=0 AND NEW.board_hidden=0
 AND NOT EXISTS(SELECT 1 FROM moderation_state s WHERE s.provider=NEW.provider AND s.source_role_id=NEW.source_role_id AND (s.public_blocked=1 OR s.board_hidden=1));
 INSERT INTO ops_metrics(metric,operation,outcome,value)
 SELECT ''card_update'',''publish'',CASE WHEN v.update_kind=''major'' THEN ''queued'' ELSE ''minor'' END,1
 FROM hosting_versions v WHERE v.version_id=NEW.approved_version_id
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
 UPDATE hosting_versions SET published_at=COALESCE(published_at,CAST(unixepoch(''subsec'')*1000 AS INTEGER)) WHERE version_id=NEW.approved_version_id;
 UPDATE cards SET last_public_version_id=NEW.approved_version_id WHERE id=NEW.id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='card_update_reservation_guard' AND sql IN ('CREATE TRIGGER card_update_reservation_guard BEFORE INSERT ON card_update_events
WHEN NOT EXISTS(SELECT 1 FROM card_update_cooldown_exempt WHERE work_id=NEW.work_id)
 AND EXISTS(SELECT 1 FROM card_update_events WHERE work_id=NEW.work_id AND state=''published'' AND published_at+259200000>NEW.reserved_at)
BEGIN SELECT RAISE(ABORT,''update_notification_cooldown''); END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='review_reopen_stale' AND sql IN ('CREATE TRIGGER review_reopen_stale AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
 UPDATE review_submissions SET status=''superseded'',claimed_by=NULL,claimed_at=NULL,claim_generation='''',decided_at=CAST(unixepoch(''subsec'')*1000 AS INTEGER)
 WHERE card_id=NEW.id AND status=''pending'' AND reopen_of IS NOT NULL
 AND EXISTS (SELECT 1 FROM review_submissions o WHERE o.id=review_submissions.reopen_of AND o.status=''approved'');
 DELETE FROM review_snapshots WHERE submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.id AND status=''superseded'' AND reopen_of IS NOT NULL);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='community_card_comments' AND sql IN ('CREATE TRIGGER community_card_comments AFTER INSERT ON comments
WHEN NEW.post_id IS NULL AND NEW.card_id > 0 AND NEW.status = ''visible'' AND NEW.deleted_at IS NULL
BEGIN
 INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,extra,delivered,push_at)
 SELECT ''card_comments:''||NEW.card_id,o.member_id,''card_comments'',''/cards/''||NEW.card_id||''#comments'',NEW.created_at,NEW.member_id,NEW.card_id,
  json_object(''count'',1),1,NEW.created_at
 FROM (SELECT DISTINCT card_id,member_id FROM community_card_owners WHERE card_id=NEW.card_id AND member_id IS NOT NULL) o
 WHERE o.member_id<>NEW.member_id
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=o.member_id AND p.notifications=0)
 ON CONFLICT(event_key) DO UPDATE SET
  member_id=excluded.member_id,
  path=excluded.path,
  created_at=excluded.created_at,
  actor_id=excluded.actor_id,
  card_id=excluded.card_id,
  delivered=1,
  push_at=excluded.push_at,
  extra=IIF(community_notifications.read_at IS NULL AND community_notifications.member_id=excluded.member_id,
   json_set(community_notifications.extra,''$.count'',COALESCE(json_extract(community_notifications.extra,''$.count''),0)+1),
   excluded.extra),
  read_at=NULL;
'||' '||'
 INSERT INTO card_comment_digest_entries(comment_id,event_key)
 SELECT NEW.id,''card_comments:''||NEW.card_id WHERE changes()>0;
END','CREATE TRIGGER community_card_comments AFTER INSERT ON comments
WHEN NEW.post_id IS NULL AND NEW.card_id > 0 AND NEW.status = ''visible'' AND NEW.deleted_at IS NULL
BEGIN
 INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,extra,delivered,push_at)
 SELECT ''card_comments:''||NEW.card_id,o.member_id,''card_comments'',''/cards/''||NEW.card_id||''#comments'',NEW.created_at,NEW.member_id,NEW.card_id,
  json_object(''count'',1),1,NEW.created_at
 FROM (SELECT DISTINCT card_id,member_id FROM community_card_owners WHERE card_id=NEW.card_id AND member_id IS NOT NULL) o
 WHERE o.member_id<>NEW.member_id
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=o.member_id AND p.notifications=0)
 ON CONFLICT(event_key) DO UPDATE SET
  member_id=excluded.member_id,
  path=excluded.path,
  created_at=excluded.created_at,
  actor_id=excluded.actor_id,
  card_id=excluded.card_id,
  delivered=1,
  push_at=excluded.push_at,
  extra=IIF(community_notifications.read_at IS NULL AND community_notifications.member_id=excluded.member_id,
   json_set(community_notifications.extra,''$.count'',COALESCE(json_extract(community_notifications.extra,''$.count''),0)+1),
   excluded.extra),
  read_at=NULL;
 -- changes() 只在上面的 UPSERT 確實寫入彙總時大於零。
 INSERT INTO card_comment_digest_entries(comment_id,event_key)
 SELECT NEW.id,''card_comments:''||NEW.card_id WHERE changes()>0;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='community_comment_reply' AND sql IN ('CREATE TRIGGER community_comment_reply AFTER INSERT ON comments WHEN NEW.parent_id IS NOT NULL AND NEW.status=''visible'' BEGIN
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,workshop_id,extra)
 SELECT ''comment:''||NEW.id,c.member_id,''comment_reply'',
  IIF(NEW.post_id IS NOT NULL,''/blog/p/''||NEW.post_id,IIF(NEW.workshop_id IS NOT NULL,''/workshops/''||NEW.workshop_id,''/cards/''||NEW.card_id)),
  NEW.created_at,NEW.member_id,NULLIF(NEW.card_id,0),NEW.workshop_id,json_object(''comment'',NEW.id)
 FROM comments c WHERE c.id=NEW.parent_id AND c.member_id<>NEW.member_id
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=c.member_id AND p.notifications=0);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='community_comment_like' AND sql IN ('CREATE TRIGGER community_comment_like AFTER INSERT ON comment_likes BEGIN
 INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,workshop_id,extra,delivered)
 SELECT ''like:''||NEW.comment_id,c.member_id,''comment_like'',
  IIF(c.post_id IS NOT NULL,''/blog/p/''||c.post_id,IIF(c.workshop_id IS NOT NULL,''/workshops/''||c.workshop_id,''/cards/''||c.card_id)),
  NEW.created_at,NEW.member_id,NULLIF(c.card_id,0),c.workshop_id,
  json_object(''comment'',NEW.comment_id,''count'',(SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id=NEW.comment_id AND l.member_id<>c.member_id)),1
 FROM comments c WHERE c.id=NEW.comment_id AND c.member_id<>NEW.member_id AND c.deleted_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=c.member_id AND (p.notifications=0 OR p.like_notifications=0))
 ON CONFLICT(event_key) DO UPDATE SET
  actor_id=excluded.actor_id,
  extra=json_set(extra,''$.count'',json_extract(excluded.extra,''$.count'')),
  created_at=IIF(json_extract(excluded.extra,''$.count'')>json_extract(extra,''$.count'') AND (json_extract(excluded.extra,''$.count'') IN (2,3,5,10,25,50,100,250,500,1000,2500,5000) OR (json_extract(excluded.extra,''$.count'')>=10000 AND json_extract(excluded.extra,''$.count'')%10000=0)),excluded.created_at,created_at),
  read_at=IIF(json_extract(excluded.extra,''$.count'')>json_extract(extra,''$.count'') AND (json_extract(excluded.extra,''$.count'') IN (2,3,5,10,25,50,100,250,500,1000,2500,5000) OR (json_extract(excluded.extra,''$.count'')>=10000 AND json_extract(excluded.extra,''$.count'')%10000=0)),NULL,read_at),
  push_at=IIF(json_extract(excluded.extra,''$.count'')>json_extract(extra,''$.count'') AND (json_extract(excluded.extra,''$.count'') IN (2,3,5,10,25,50,100,250,500,1000,2500,5000) OR (json_extract(excluded.extra,''$.count'')>=10000 AND json_extract(excluded.extra,''$.count'')%10000=0)),NULL,push_at);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cards_rating_floor' AND sql IN ('CREATE TRIGGER cards_rating_floor AFTER UPDATE OF rating ON cards
WHEN EXISTS (SELECT 1 FROM review_rating_floors f WHERE f.card_id = NEW.id AND
  (CASE f.rating WHEN ''G'' THEN 0 WHEN ''P'' THEN 1 WHEN ''PG12'' THEN 2 WHEN ''PG15'' THEN 3 WHEN ''R'' THEN 4 ELSE -1 END) >
  (CASE NEW.rating WHEN ''G'' THEN 0 WHEN ''P'' THEN 1 WHEN ''PG12'' THEN 2 WHEN ''PG15'' THEN 3 WHEN ''R'' THEN 4 ELSE -1 END))
BEGIN
  UPDATE cards SET rating = (SELECT rating FROM review_rating_floors WHERE card_id = NEW.id) WHERE id = NEW.id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='review_flip_closed' AND sql IN ('CREATE TRIGGER review_flip_closed AFTER UPDATE OF status ON review_submissions
WHEN OLD.status=''pending'' AND NEW.status IN (''rejected'',''superseded'') AND NEW.flip_of IS NOT NULL
BEGIN
 DELETE FROM card_update_events WHERE state=''reserved'' AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id);
 UPDATE hosting_versions SET submission_id=NEW.flip_of, state=''rejected'' WHERE submission_id=NEW.id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='community_review_result' AND sql IN ('CREATE TRIGGER community_review_result AFTER UPDATE OF status ON review_submissions
 WHEN OLD.status=''pending'' AND NEW.status IN (''approved'',''rejected'') AND NEW.reopen_of IS NULL
  AND NOT (NEW.flip_of IS NOT NULL AND NEW.status=''rejected'') BEGIN
 INSERT OR IGNORE INTO community_awards(member_id,badge,source,created_at)
 SELECT o.member_id,''first_work'',o.work_id,NEW.decided_at FROM community_card_owners o
 WHERE o.card_id=NEW.card_id AND o.member_id IS NOT NULL AND NEW.status=''approved'';
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,card_id,extra)
 SELECT ''review:''||NEW.id,o.member_id,''review_result'',
  CASE WHEN EXISTS(SELECT 1 FROM hosting_versions v WHERE v.submission_id=NEW.id)
        AND (NEW.status=''rejected'' OR (NEW.status=''approved'' AND NEW.approve_suggestions IS NOT NULL))
       THEN ''/mine/reviews/''||NEW.id ELSE ''/mine'' END,
  NEW.decided_at,NEW.card_id,
  CASE WHEN NEW.status=''rejected'' AND NEW.reject_reasons IS NOT NULL
   THEN json_object(''status'',NEW.status,''kind'',NEW.kind,''reasons'',json(NEW.reject_reasons))
   WHEN NEW.status=''approved'' AND NEW.approve_suggestions IS NOT NULL
   THEN json_object(''status'',NEW.status,''kind'',NEW.kind,''suggestions'',json(NEW.approve_suggestions))
   ELSE json_object(''status'',NEW.status,''kind'',NEW.kind,''note'',NULLIF(substr(trim(NEW.note),1,500),'''')) END
 FROM community_card_owners o WHERE o.card_id=NEW.card_id AND o.member_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=o.member_id AND p.notifications=0);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cover_sensitive_board_revision' AND sql IN ('CREATE TRIGGER cover_sensitive_board_revision
AFTER UPDATE OF cover_author_sensitive, cover_review_sensitive ON card_numbers
WHEN (OLD.cover_author_sensitive OR OLD.cover_review_sensitive) <> (NEW.cover_author_sensitive OR NEW.cover_review_sensitive)
 AND EXISTS (SELECT 1 FROM cards WHERE id=NEW.num AND status=''approved'')
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='card_quality_score_insert' AND sql IN ('CREATE TRIGGER card_quality_score_insert AFTER INSERT ON card_scores BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16))) WHERE id=NEW.card_id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='card_quality_score_update' AND sql IN ('CREATE TRIGGER card_quality_score_update AFTER UPDATE OF score ON card_scores
WHEN OLD.score<>NEW.score BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16))) WHERE id=NEW.card_id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='card_quality_score_delete' AND sql IN ('CREATE TRIGGER card_quality_score_delete AFTER DELETE ON card_scores BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16))) WHERE id=OLD.card_id;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='review_stamp_author_withdrawal_guard' AND sql IN ('CREATE TRIGGER review_stamp_author_withdrawal_guard
BEFORE INSERT ON review_stamps
WHEN EXISTS (SELECT 1 FROM review_author_withdrawals WHERE submission_id=NEW.submission_id)
BEGIN
  SELECT RAISE(ABORT,''review_withdrawal_blocked'');
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='community_weekly_limit' AND sql IN ('CREATE TRIGGER community_weekly_limit BEFORE INSERT ON card_registrations
WHEN NEW.pack_id IS NULL AND
 (SELECT COUNT(DISTINCT u.work_key) FROM community_registration_usage u
  WHERE u.pack_id IS NULL
   AND u.registered_at >= ((NEW.registered_at-345600000)/604800000)*604800000+345600000
   AND u.registered_at < ((NEW.registered_at-345600000)/604800000)*604800000+950400000
   AND (
    u.member_id=COALESCE(
     (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
     (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
    OR (
     EXISTS (
      SELECT 1 FROM quota_device_policy p
      WHERE p.id=1 AND p.effective_at IS NOT NULL AND NEW.registered_at >= p.effective_at
       AND (p.scope=''all'' OR EXISTS (
        SELECT 1 FROM card_reward_campaigns k
        WHERE k.status=''active'' AND k.starts_at<=NEW.registered_at AND k.ends_at>NEW.registered_at))
     )
     AND NOT EXISTS (
      SELECT 1 FROM quota_device_exemptions ex
      WHERE ex.member_id=COALESCE(
       (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
       (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
       AND ex.revoked_at IS NULL
     )
     AND NOT EXISTS (
      SELECT 1 FROM quota_device_exemptions ex2
      WHERE ex2.member_id=u.member_id AND ex2.revoked_at IS NULL
     )
     AND (
      (NEW.device_hash IS NOT NULL AND (
       u.device_hash=NEW.device_hash
       OR EXISTS (SELECT 1 FROM reward_devices rd WHERE rd.device_hash=NEW.device_hash AND rd.member_id=u.member_id)
      ))
      OR (u.device_hash IS NOT NULL AND EXISTS (
       SELECT 1 FROM reward_devices myd
       WHERE myd.member_id=COALESCE(
        (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
        (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
        AND myd.device_hash=u.device_hash
      ))
      OR EXISTS (
       SELECT 1 FROM reward_devices myd
       JOIN reward_devices otd ON otd.device_hash=myd.device_hash
       WHERE myd.member_id=COALESCE(
        (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
        (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
        AND otd.member_id=u.member_id
      )
     )
    )
   )
 ) >= COALESCE((SELECT MAX(CASE WHEN NEW.registered_at >= tier_starts_at THEN tier_weekly_limit ELSE weekly_limit END) FROM card_reward_campaigns WHERE status=''active'' AND starts_at<=NEW.registered_at AND ends_at>NEW.registered_at), 3)
 AND NOT EXISTS (
  SELECT 1 FROM community_registration_usage u2
  WHERE u2.member_id=COALESCE(
    (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
    (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
  AND u2.work_key=COALESCE((SELECT w.source_provider||'':''||w.source_role_id FROM work_copies cp JOIN works w ON w.id=cp.work_id WHERE cp.provider=NEW.provider AND cp.role_id=NEW.source_role_id),NEW.provider||'':''||NEW.source_role_id)
  AND u2.registered_at >= ((NEW.registered_at-345600000)/604800000)*604800000+345600000
  AND u2.registered_at < ((NEW.registered_at-345600000)/604800000)*604800000+950400000
 )
BEGIN
 SELECT RAISE(ABORT,''weekly_quota_exceeded'');
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_card_create' AND sql IN ('CREATE TRIGGER catalog_count_card_create AFTER INSERT ON cards
WHEN NEW.provider = ''harbor'' AND NEW.status = ''approved''
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (NEW.id);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_card_change' AND sql IN ('CREATE TRIGGER catalog_count_card_change
AFTER UPDATE OF provider, source_role_id, author_num_id, status, board_hidden, public_blocked, approved_hosted_role_id, zone, rating, tags ON cards
WHEN ((OLD.provider = ''harbor'' AND OLD.status = ''approved'') OR
      (NEW.provider = ''harbor'' AND NEW.status = ''approved''))
 AND (OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id
   OR OLD.author_num_id IS NOT NEW.author_num_id OR OLD.status IS NOT NEW.status
   OR OLD.board_hidden IS NOT NEW.board_hidden OR OLD.public_blocked IS NOT NEW.public_blocked
   OR OLD.approved_hosted_role_id IS NOT NEW.approved_hosted_role_id
   OR OLD.zone IS NOT NEW.zone OR OLD.rating IS NOT NEW.rating OR OLD.tags IS NOT NEW.tags)
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (NEW.id);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_card_remove' AND sql IN ('CREATE TRIGGER catalog_count_card_remove AFTER DELETE ON cards
WHEN OLD.provider = ''harbor'' AND OLD.status = ''approved''
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (OLD.id);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_policy_create' AND sql IN ('CREATE TRIGGER catalog_count_policy_create AFTER INSERT ON managed_work_access
WHEN NEW.provider = ''harbor''
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = NEW.provider AND source_role_id = NEW.source_role_id AND status = ''approved'';
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_policy_change' AND sql IN ('CREATE TRIGGER catalog_count_policy_change
AFTER UPDATE OF provider, source_role_id, access, epoch, restriction, approved_role_id, sync_state, moderation_revision, confirmed_moderation_revision ON managed_work_access
WHEN OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id
  OR OLD.access IS NOT NEW.access OR OLD.epoch IS NOT NEW.epoch OR OLD.restriction IS NOT NEW.restriction
  OR OLD.approved_role_id IS NOT NEW.approved_role_id OR OLD.sync_state IS NOT NEW.sync_state
  OR OLD.moderation_revision IS NOT NEW.moderation_revision
  OR OLD.confirmed_moderation_revision IS NOT NEW.confirmed_moderation_revision
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE NEW.provider = ''harbor'' AND provider = NEW.provider
    AND source_role_id = NEW.source_role_id AND status = ''approved'';
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE OLD.provider = ''harbor'' AND provider = OLD.provider
    AND source_role_id = OLD.source_role_id AND status = ''approved''
    AND (OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_policy_remove' AND sql IN ('CREATE TRIGGER catalog_count_policy_remove AFTER DELETE ON managed_work_access
WHEN OLD.provider = ''harbor''
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = OLD.provider AND source_role_id = OLD.source_role_id AND status = ''approved'';
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_copy_create' AND sql IN ('CREATE TRIGGER catalog_count_copy_create AFTER INSERT ON work_copies
WHEN NEW.provider = ''harbor'' AND NEW.role_id IS NOT NULL
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = NEW.provider AND source_role_id = NEW.role_id AND status = ''approved'';
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_copy_change' AND sql IN ('CREATE TRIGGER catalog_count_copy_change AFTER UPDATE OF provider, role_id ON work_copies
WHEN OLD.provider IS NOT NEW.provider OR OLD.role_id IS NOT NEW.role_id
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE OLD.provider = ''harbor'' AND provider = OLD.provider
    AND source_role_id = OLD.role_id AND status = ''approved'';
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE NEW.provider = ''harbor'' AND provider = NEW.provider
    AND source_role_id = NEW.role_id AND status = ''approved'';
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='catalog_count_copy_remove' AND sql IN ('CREATE TRIGGER catalog_count_copy_remove AFTER DELETE ON work_copies
WHEN OLD.provider = ''harbor'' AND OLD.role_id IS NOT NULL
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = OLD.provider AND source_role_id = OLD.role_id AND status = ''approved'';
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='review_public_reopen_stale' AND sql IN ('CREATE TRIGGER review_public_reopen_stale AFTER UPDATE OF approved_version_id, reviewed_hash ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id OR NEW.reviewed_hash IS NOT OLD.reviewed_hash
BEGIN
 UPDATE review_submissions SET status=''superseded'',claimed_by=NULL,claimed_at=NULL,claim_generation='''',decided_at=CAST(unixepoch(''subsec'')*1000 AS INTEGER)
 WHERE card_id=NEW.id AND status=''pending'' AND reopen_of=''public-card'';
 DELETE FROM review_snapshots WHERE submission_id IN (
  SELECT id FROM review_submissions WHERE card_id=NEW.id AND status=''superseded'' AND reopen_of=''public-card''
 );
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cover_alternate_draft_ref' AND sql IN ('CREATE TRIGGER cover_alternate_draft_ref
AFTER UPDATE OF cover_alternate_key ON card_numbers
WHEN OLD.cover_alternate_key IS NOT NEW.cover_alternate_key
BEGIN
  DELETE FROM avatar_cleanup WHERE key=''alternate-covers/''||NEW.cover_alternate_key;
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT ''alternate-covers/''||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE OLD.cover_alternate_key IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cover_alternate_version_ref' AND sql IN ('CREATE TRIGGER cover_alternate_version_ref
AFTER UPDATE OF cover_alternate_key ON hosting_versions
WHEN OLD.cover_alternate_key IS NOT NEW.cover_alternate_key
BEGIN
  DELETE FROM avatar_cleanup WHERE key=''alternate-covers/''||NEW.cover_alternate_key;
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT ''alternate-covers/''||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE OLD.cover_alternate_key IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM card_numbers WHERE cover_alternate_key=OLD.cover_alternate_key)
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cover_alternate_version_removed' AND sql IN ('CREATE TRIGGER cover_alternate_version_removed
AFTER DELETE ON hosting_versions
WHEN OLD.cover_alternate_key IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT ''alternate-covers/''||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE NOT EXISTS (SELECT 1 FROM card_numbers WHERE cover_alternate_key=OLD.cover_alternate_key)
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='cover_alternate_board_revision' AND sql IN ('CREATE TRIGGER cover_alternate_board_revision
AFTER UPDATE OF cover_alternate_enabled, cover_alternate_key ON card_numbers
WHEN (OLD.cover_alternate_enabled<>NEW.cover_alternate_enabled
   OR (NEW.cover_alternate_enabled=1 AND OLD.cover_alternate_key IS NOT NEW.cover_alternate_key))
 AND (OLD.cover_author_sensitive OR OLD.cover_review_sensitive) = (NEW.cover_author_sensitive OR NEW.cover_review_sensitive)
 AND EXISTS (SELECT 1 FROM cards WHERE id=NEW.num AND status=''approved'')
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='apply_cover_tag_rule' AND sql IN ('CREATE TRIGGER apply_cover_tag_rule
AFTER INSERT ON cover_tag_rule_rollout
BEGIN
  SELECT CASE WHEN COUNT(*)<>NEW.expected_cards OR COUNT(DISTINCT a.member_id)<>NEW.expected_authors
    OR COUNT(m.id)<>COUNT(*) THEN RAISE(ABORT, ''cover_tag_rule_count_changed'') END
  FROM cover_tag_rule_affected a LEFT JOIN members m ON m.id=a.member_id AND m.account_class=''normal'';

  INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,extra,delivered,push_at,card_id)
  SELECT ''cover-tag-rule-v1:''||member_id,member_id,''cover_tag_rule'',
    CASE WHEN COUNT(*)=1 THEN ''/cards/''||MIN(card_id)||''/edit'' ELSE ''/mine'' END,
    NEW.applied_at,
    json_object(''count'',COUNT(*)),
    1,NEW.applied_at,CASE WHEN COUNT(*)=1 THEN MIN(card_id) END
  FROM cover_tag_rule_affected GROUP BY member_id;

  UPDATE card_numbers SET cover_author_sensitive=0 WHERE num IN (SELECT card_id FROM cover_tag_rule_affected);
  INSERT INTO ops_metrics(metric,operation,outcome,value)
  VALUES (''cover_alternate'',''migration'',''clear'',NEW.expected_cards)
  ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+excluded.value;
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='draft_transfer_hold_originality_prints_delete' AND sql IN ('CREATE TRIGGER draft_transfer_hold_originality_prints_delete BEFORE DELETE ON originality_prints
WHEN EXISTS (
  SELECT 1 FROM originality_texts t
  WHERE t.id=OLD.text_id AND EXISTS (
    SELECT 1 FROM draft_transfer_gate_nodes
    WHERE node IN (''s:''||t.submission_id,''c:''||t.card_id)
  )
)
BEGIN
  SELECT RAISE(ABORT,''draft_transfer_held'');
END')));

INSERT INTO __provider_schema_guard SELECT (EXISTS(SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='work_publication_queue_retry' AND sql IN ('CREATE TRIGGER work_publication_queue_retry AFTER INSERT ON work_review_decisions
BEGIN
  UPDATE work_publication_permits SET recovery_activity_at=NEW.decided_at
  WHERE state=''prepared'' AND recovery_activity_at IS NULL AND version_id IN (
    SELECT version_id FROM hosting_versions WHERE submission_id=NEW.submission_id AND state=''pending''
  );
END')));

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM sqlite_schema WHERE type='trigger')=313);

CREATE TABLE __provider_schema_sequence AS SELECT * FROM sqlite_sequence;

DROP TRIGGER "work_publication_queue_retry";

DROP TRIGGER "moderation_vote_guard";

DROP TRIGGER "moderation_projection";

DROP TRIGGER "moderation_registration";

DROP TRIGGER "moderation_tag_projection";

DROP TRIGGER "moderation_restore_superseded";

DROP TRIGGER "moderation_restore_version_guard";

DROP TRIGGER "board_cache_delete";

DROP TRIGGER "snapshot_comments_insert";

DROP TRIGGER "snapshot_comments_update";

DROP TRIGGER "snapshot_comments_delete";

DROP TRIGGER "review_delivery_card_delete";

DROP TRIGGER "hosting_review_superseded";

DROP TRIGGER "hosting_snapshot_immutable";

DROP TRIGGER "hosting_submission_guard";

DROP TRIGGER "moderation_decision";

DROP TRIGGER "moderation_suspend";

DROP TRIGGER "community_pack_guard";

DROP TRIGGER "cards_fts_ai";

DROP TRIGGER "cards_fts_ad";

DROP TRIGGER "cards_fts_au";

DROP TRIGGER "hosting_review_search";

DROP TRIGGER "community_publication_insert";

DROP TRIGGER "cards_approved_content_hash";

DROP TRIGGER "review_delivery_card";

DROP TRIGGER "cards_approved_revision_hash";

DROP TRIGGER "board_cache_visibility";

DROP TRIGGER "draft_transfer_gate_no_update";

DROP TRIGGER "draft_transfer_gate_no_delete";

DROP TRIGGER "draft_transfer_gate_transition";

DROP TRIGGER "draft_transfer_gate_metric";

DROP TRIGGER "draft_transfer_hold_card_numbers_insert";

DROP TRIGGER "draft_transfer_hold_card_numbers_update";

DROP TRIGGER "draft_transfer_hold_card_numbers_delete";

DROP TRIGGER "draft_transfer_hold_cards_insert";

DROP TRIGGER "draft_transfer_hold_cards_update";

DROP TRIGGER "draft_transfer_hold_cards_delete";

DROP TRIGGER "draft_transfer_hold_works_insert";

DROP TRIGGER "draft_transfer_hold_works_update";

DROP TRIGGER "draft_transfer_hold_works_delete";

DROP TRIGGER "draft_transfer_hold_work_copies_insert";

DROP TRIGGER "draft_transfer_hold_work_copies_update";

DROP TRIGGER "draft_transfer_hold_work_copies_delete";

DROP TRIGGER "draft_transfer_hold_hosting_versions_insert";

DROP TRIGGER "draft_transfer_hold_hosting_versions_update";

DROP TRIGGER "draft_transfer_hold_hosting_versions_delete";

DROP TRIGGER "draft_transfer_hold_hosting_replicas_insert";

DROP TRIGGER "draft_transfer_hold_hosting_replicas_update";

DROP TRIGGER "draft_transfer_hold_hosting_replicas_delete";

DROP TRIGGER "draft_transfer_hold_hosting_transfers_insert";

DROP TRIGGER "draft_transfer_hold_hosting_transfers_update";

DROP TRIGGER "draft_transfer_hold_hosting_transfers_delete";

DROP TRIGGER "draft_transfer_hold_review_submissions_insert";

DROP TRIGGER "draft_transfer_hold_review_submissions_update";

DROP TRIGGER "draft_transfer_hold_review_submissions_delete";

DROP TRIGGER "draft_transfer_hold_review_snapshots_insert";

DROP TRIGGER "draft_transfer_hold_review_snapshots_update";

DROP TRIGGER "draft_transfer_hold_review_snapshots_delete";

DROP TRIGGER "draft_transfer_hold_review_stamps_insert";

DROP TRIGGER "draft_transfer_hold_review_stamps_update";

DROP TRIGGER "draft_transfer_hold_review_stamps_delete";

DROP TRIGGER "draft_transfer_hold_review_deliveries_insert";

DROP TRIGGER "draft_transfer_hold_review_deliveries_update";

DROP TRIGGER "draft_transfer_hold_review_deliveries_delete";

DROP TRIGGER "draft_transfer_hold_card_registrations_insert";

DROP TRIGGER "draft_transfer_hold_card_registrations_update";

DROP TRIGGER "draft_transfer_hold_card_registrations_delete";

DROP TRIGGER "draft_transfer_hold_originality_texts_insert";

DROP TRIGGER "draft_transfer_hold_originality_texts_update";

DROP TRIGGER "draft_transfer_hold_originality_texts_delete";

DROP TRIGGER "draft_transfer_hold_originality_prints_insert";

DROP TRIGGER "draft_transfer_hold_originality_prints_update";

DROP TRIGGER "draft_transfer_hold_card_rewards_insert";

DROP TRIGGER "draft_transfer_hold_card_rewards_update";

DROP TRIGGER "draft_transfer_hold_card_rewards_delete";

DROP TRIGGER "draft_transfer_hold_moderation_state_insert";

DROP TRIGGER "draft_transfer_hold_moderation_state_update";

DROP TRIGGER "draft_transfer_hold_moderation_state_delete";

DROP TRIGGER "draft_transfer_hold_moderation_cases_insert";

DROP TRIGGER "draft_transfer_hold_moderation_cases_update";

DROP TRIGGER "draft_transfer_hold_moderation_cases_delete";

DROP TRIGGER "draft_transfer_hold_moderation_events_insert";

DROP TRIGGER "draft_transfer_hold_moderation_events_update";

DROP TRIGGER "draft_transfer_hold_moderation_events_delete";

DROP TRIGGER "draft_transfer_hold_moderation_compensation_insert";

DROP TRIGGER "draft_transfer_hold_moderation_compensation_update";

DROP TRIGGER "draft_transfer_hold_moderation_compensation_delete";

DROP TRIGGER "draft_transfer_hold_moderation_votes_insert";

DROP TRIGGER "draft_transfer_hold_moderation_votes_update";

DROP TRIGGER "draft_transfer_hold_moderation_votes_delete";

DROP TRIGGER "draft_transfer_hold_moderation_blocked_versions_insert";

DROP TRIGGER "draft_transfer_hold_moderation_blocked_versions_update";

DROP TRIGGER "draft_transfer_hold_moderation_blocked_versions_delete";

DROP TRIGGER "draft_transfer_hold_card_reward_topups_insert";

DROP TRIGGER "draft_transfer_hold_card_reward_topups_update";

DROP TRIGGER "draft_transfer_hold_card_reward_topups_delete";

DROP TRIGGER "managed_review_publication";

DROP TRIGGER "managed_card_publication";

DROP TRIGGER "qa_member_favorites_insert";

DROP TRIGGER "qa_member_favorites_update";

DROP TRIGGER "qa_notification_insert";

DROP TRIGGER "qa_notification_update";

DROP TRIGGER "qa_card_scores_insert";

DROP TRIGGER "qa_card_scores_update";

DROP TRIGGER "legacy_session_fence";

DROP TRIGGER "legacy_member_conversations_insert";

DROP TRIGGER "legacy_member_conversations_update";

DROP TRIGGER "legacy_member_favorites_insert";

DROP TRIGGER "legacy_member_favorites_update";

DROP TRIGGER "legacy_account_credentials_insert";

DROP TRIGGER "legacy_account_credentials_update";

DROP TRIGGER "legacy_member_identities_insert";

DROP TRIGGER "legacy_member_identities_update";

DROP TRIGGER "legacy_member_connections_insert";

DROP TRIGGER "legacy_member_connections_update";

DROP TRIGGER "card_update_intent_immutable";

DROP TRIGGER "card_update_cancel";

DROP TRIGGER "hosting_retired_submission_guard";

DROP TRIGGER "hosting_retired_permit_guard";

DROP TRIGGER "reward_correction_insert_guard";

DROP TRIGGER "reward_correction_retry_guard";

DROP TRIGGER "hosting_decision";

DROP TRIGGER "community_publication_update";

DROP TRIGGER "card_update_publication_guard";

DROP TRIGGER "card_update_publication";

DROP TRIGGER "card_update_reservation_guard";

DROP TRIGGER "review_reopen_stale";

DROP TRIGGER "community_card_comments";

DROP TRIGGER "community_comment_reply";

DROP TRIGGER "community_comment_like";

DROP TRIGGER "cards_rating_floor";

DROP TRIGGER "review_flip_closed";

DROP TRIGGER "community_review_result";

DROP TRIGGER "cover_sensitive_board_revision";

DROP TRIGGER "card_quality_score_insert";

DROP TRIGGER "card_quality_score_update";

DROP TRIGGER "card_quality_score_delete";

DROP TRIGGER "review_stamp_author_withdrawal_guard";

DROP TRIGGER "community_weekly_limit";

DROP TRIGGER "catalog_count_card_create";

DROP TRIGGER "catalog_count_card_change";

DROP TRIGGER "catalog_count_card_remove";

DROP TRIGGER "catalog_count_policy_create";

DROP TRIGGER "catalog_count_policy_change";

DROP TRIGGER "catalog_count_policy_remove";

DROP TRIGGER "catalog_count_copy_create";

DROP TRIGGER "catalog_count_copy_change";

DROP TRIGGER "catalog_count_copy_remove";

DROP TRIGGER "review_public_reopen_stale";

DROP TRIGGER "cover_alternate_draft_ref";

DROP TRIGGER "cover_alternate_version_ref";

DROP TRIGGER "cover_alternate_version_removed";

DROP TRIGGER "cover_alternate_board_revision";

DROP TRIGGER "apply_cover_tag_rule";

DROP TRIGGER "draft_transfer_hold_originality_prints_delete";

DROP VIEW "cover_tag_rule_affected";

DROP VIEW "review_publication_outcomes_weekly";

DROP VIEW "review_author_withdrawals";

DROP VIEW "community_registration_usage";

DROP VIEW "draft_transfer_gate_nodes";

DROP VIEW "draft_transfer_gate_edges";

DROP VIEW "draft_transfer_gate_forward";

DROP VIEW "draft_transfer_gate_forward_3";

DROP VIEW "draft_transfer_gate_forward_2";

DROP VIEW "draft_transfer_gate_forward_1";

DROP VIEW "draft_transfer_gate_forward_0";

DROP VIEW "draft_transfer_gate_active";

DROP VIEW "draft_transfer_gate_latest";

DROP VIEW "community_card_owners";

CREATE TABLE "__provider_backup_card_quality_lengths" AS SELECT * FROM "card_quality_lengths";

CREATE TABLE "__provider_backup_card_quality_play" AS SELECT * FROM "card_quality_play";

CREATE TABLE "__provider_backup_card_share_tokens" AS SELECT * FROM "card_share_tokens";

CREATE TABLE "__provider_backup_card_state_eligibility" AS SELECT * FROM "card_state_eligibility";

CREATE TABLE "__provider_backup_card_update_events" AS SELECT * FROM "card_update_events";

CREATE TABLE "__provider_backup_member_favorites" AS SELECT * FROM "member_favorites";

CREATE TABLE "__provider_backup_review_publication_day7" AS SELECT * FROM "review_publication_day7";

CREATE TABLE "__provider_backup_card_share_snapshots" AS SELECT * FROM "card_share_snapshots";

CREATE TABLE "__provider_next_card_registrations" (
  author_num_id  INTEGER NOT NULL,
  source_role_id TEXT    NOT NULL,
  registered_at  INTEGER NOT NULL
, provider TEXT NOT NULL, pack_id TEXT REFERENCES registration_packs(id), device_hash TEXT);

INSERT INTO "__provider_next_card_registrations" ("author_num_id", "source_role_id", "registered_at", "provider", "pack_id", "device_hash") SELECT "author_num_id", "source_role_id", "registered_at", "provider", "pack_id", "device_hash" FROM "card_registrations";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_card_registrations")=(SELECT count(*) FROM "card_registrations"));

CREATE TABLE "__provider_next_cards" (
  id INTEGER    PRIMARY KEY CHECK(id>100000),
  source_role_id TEXT    NOT NULL,
  author_num_id  INTEGER NOT NULL,
  author_name    TEXT    NOT NULL DEFAULT '',
  author_avatar  TEXT    NOT NULL DEFAULT '',
  names          TEXT    NOT NULL DEFAULT '{}',
  summaries      TEXT    NOT NULL DEFAULT '{}',
  background_url TEXT,
  slug           TEXT,
  tags           TEXT    NOT NULL DEFAULT '[]',
  talk_num       INTEGER NOT NULL DEFAULT 0,
  follow_num     INTEGER NOT NULL DEFAULT 0,
  talk_num_prev  INTEGER NOT NULL DEFAULT 0,
  hot_score      INTEGER GENERATED ALWAYS AS (talk_num - talk_num_prev) STORED,
  search_text    TEXT    NOT NULL DEFAULT '',
  registered_at  INTEGER NOT NULL,
  last_synced_at INTEGER NOT NULL,
  zone           TEXT    NOT NULL DEFAULT 'all',
  provider       TEXT    NOT NULL,
  status         TEXT    NOT NULL DEFAULT 'approved',
  reviewed_hash  TEXT    NOT NULL DEFAULT '',
  approved_version_id TEXT, approved_hosted_role_id TEXT, board_hidden INTEGER NOT NULL DEFAULT 0, public_blocked INTEGER NOT NULL DEFAULT 0, comment_revision TEXT NOT NULL DEFAULT '', featured_at INTEGER, search_name TEXT NOT NULL DEFAULT '', search_body TEXT NOT NULL DEFAULT '', fandom TEXT NOT NULL DEFAULT '', fandom_key TEXT NOT NULL DEFAULT '', fandom_qid TEXT REFERENCES fandom_entities(qid), approved_content_hash TEXT, share_image_url TEXT, landscape_url TEXT, approved_revision_hash TEXT, rating TEXT, rating_descriptors TEXT, heat INTEGER NOT NULL DEFAULT 0, last_public_version_id TEXT, score_revision TEXT NOT NULL DEFAULT '');

INSERT INTO "__provider_next_cards" ("id", "source_role_id", "author_num_id", "author_name", "author_avatar", "names", "summaries", "background_url", "slug", "tags", "talk_num", "follow_num", "talk_num_prev", "search_text", "registered_at", "last_synced_at", "zone", "provider", "status", "reviewed_hash", "approved_version_id", "approved_hosted_role_id", "board_hidden", "public_blocked", "comment_revision", "featured_at", "search_name", "search_body", "fandom", "fandom_key", "fandom_qid", "approved_content_hash", "share_image_url", "landscape_url", "approved_revision_hash", "rating", "rating_descriptors", "heat", "last_public_version_id", "score_revision") SELECT "id", "source_role_id", "author_num_id", "author_name", "author_avatar", "names", "summaries", "background_url", "slug", "tags", "talk_num", "follow_num", "talk_num_prev", "search_text", "registered_at", "last_synced_at", "zone", "provider", "status", "reviewed_hash", "approved_version_id", "approved_hosted_role_id", "board_hidden", "public_blocked", "comment_revision", "featured_at", "search_name", "search_body", "fandom", "fandom_key", "fandom_qid", "approved_content_hash", "share_image_url", "landscape_url", "approved_revision_hash", "rating", "rating_descriptors", "heat", "last_public_version_id", "score_revision" FROM "cards";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_cards")=(SELECT count(*) FROM "cards"));

CREATE TABLE "__provider_next_draft_transfer_gate_events" (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 request_id TEXT NOT NULL UNIQUE, scope TEXT NOT NULL,
 provider TEXT NOT NULL, source_role_id TEXT NOT NULL,
 card_num INTEGER NOT NULL, operation TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>0),
 phase TEXT NOT NULL CHECK(phase IN ('held','prepared','released')),
 baseline_digest TEXT NOT NULL, receipt_hash TEXT NOT NULL, evidence_hash TEXT NOT NULL,
 payload TEXT NOT NULL, created_at INTEGER NOT NULL
);

INSERT INTO "__provider_next_draft_transfer_gate_events" ("seq", "request_id", "scope", "provider", "source_role_id", "card_num", "operation", "generation", "phase", "baseline_digest", "receipt_hash", "evidence_hash", "payload", "created_at") SELECT "seq", "request_id", "scope", "provider", "source_role_id", "card_num", "operation", "generation", "phase", "baseline_digest", "receipt_hash", "evidence_hash", "payload", "created_at" FROM "draft_transfer_gate_events";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_draft_transfer_gate_events")=(SELECT count(*) FROM "draft_transfer_gate_events"));

CREATE TABLE "__provider_next_hosting_replicas" (
 version_id TEXT NOT NULL REFERENCES hosting_versions(version_id),
 provider TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 hosted_revision_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('ready','failed')),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(version_id,provider),
 UNIQUE(provider,hosted_revision_id)
);

INSERT INTO "__provider_next_hosting_replicas" ("version_id", "provider", "source_role_id", "hosted_revision_id", "state", "created_at") SELECT "version_id", "provider", "source_role_id", "hosted_revision_id", "state", "created_at" FROM "hosting_replicas";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_hosting_replicas")=(SELECT count(*) FROM "hosting_replicas"));

CREATE TABLE "__provider_next_hosting_versions" (
 version_id TEXT PRIMARY KEY,
 work_id TEXT NOT NULL,
 member_id TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 provider TEXT NOT NULL,
 hosted_revision_id TEXT,
 card_id INTEGER,
 submission_id TEXT UNIQUE,
 public_role TEXT,
 state TEXT NOT NULL DEFAULT 'preparing',
 created_at INTEGER NOT NULL, rating TEXT, rating_answers TEXT, visibility_consent TEXT, update_kind TEXT NOT NULL DEFAULT 'minor' CHECK(update_kind IN ('minor','major')), update_note TEXT NOT NULL DEFAULT '', published_at INTEGER, cover_alternate_key TEXT,
 UNIQUE(member_id,operation_id)
);

INSERT INTO "__provider_next_hosting_versions" ("version_id", "work_id", "member_id", "operation_id", "source_role_id", "provider", "hosted_revision_id", "card_id", "submission_id", "public_role", "state", "created_at", "rating", "rating_answers", "visibility_consent", "update_kind", "update_note", "published_at", "cover_alternate_key") SELECT "version_id", "work_id", "member_id", "operation_id", "source_role_id", "provider", "hosted_revision_id", "card_id", "submission_id", "public_role", "state", "created_at", "rating", "rating_answers", "visibility_consent", "update_kind", "update_note", "published_at", "cover_alternate_key" FROM "hosting_versions";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_hosting_versions")=(SELECT count(*) FROM "hosting_versions"));

CREATE TABLE "__provider_next_member_conversation_hides" (
 member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 provider TEXT NOT NULL,
 role_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 pointer_updated_at INTEGER NOT NULL,
 PRIMARY KEY(member_id,provider,role_id,conversation_id)
);

INSERT INTO "__provider_next_member_conversation_hides" ("member_id", "provider", "role_id", "conversation_id", "pointer_updated_at") SELECT "member_id", "provider", "role_id", "conversation_id", "pointer_updated_at" FROM "member_conversation_hides";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_member_conversation_hides")=(SELECT count(*) FROM "member_conversation_hides"));

CREATE TABLE "__provider_next_member_conversations" (
 member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 provider TEXT NOT NULL,
 role_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(member_id, provider, role_id)
);

INSERT INTO "__provider_next_member_conversations" ("member_id", "provider", "role_id", "conversation_id", "created_at", "updated_at") SELECT "member_id", "provider", "role_id", "conversation_id", "created_at", "updated_at" FROM "member_conversations";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_member_conversations")=(SELECT count(*) FROM "member_conversations"));

CREATE TABLE "__provider_next_workshop_appeals" (
 id TEXT PRIMARY KEY,
 workshop_id TEXT NOT NULL,
 card_id INTEGER NOT NULL,
 provider TEXT NOT NULL,
 work_id TEXT NOT NULL,
 creator_num_id INTEGER NOT NULL DEFAULT 0,
 creator_member_id TEXT,
 card_owner_num_id INTEGER NOT NULL DEFAULT 0,
 owner_state_snapshot TEXT NOT NULL,
 owner_reason_snapshot TEXT NOT NULL DEFAULT '',
 owner_acted_at INTEGER,
 owner_action_generation INTEGER NOT NULL DEFAULT 0,
 appeal_reason TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','upheld','restored','revoked')),
 decided_by TEXT,
 decision_reason TEXT,
 operation_id TEXT,
 sync_state TEXT NOT NULL DEFAULT 'complete' CHECK(sync_state IN ('syncing','complete')),
 created_at INTEGER NOT NULL,
 decided_at INTEGER
);

INSERT INTO "__provider_next_workshop_appeals" ("id", "workshop_id", "card_id", "provider", "work_id", "creator_num_id", "creator_member_id", "card_owner_num_id", "owner_state_snapshot", "owner_reason_snapshot", "owner_acted_at", "owner_action_generation", "appeal_reason", "status", "decided_by", "decision_reason", "operation_id", "sync_state", "created_at", "decided_at") SELECT "id", "workshop_id", "card_id", "provider", "work_id", "creator_num_id", "creator_member_id", "card_owner_num_id", "owner_state_snapshot", "owner_reason_snapshot", "owner_acted_at", "owner_action_generation", "appeal_reason", "status", "decided_by", "decision_reason", "operation_id", "sync_state", "created_at", "decided_at" FROM "workshop_appeals";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_workshop_appeals")=(SELECT count(*) FROM "workshop_appeals"));

CREATE TABLE "__provider_next_workshop_review_submissions" (
 id TEXT PRIMARY KEY,
 workshop_id TEXT NOT NULL,
 card_id INTEGER NOT NULL,
 provider TEXT NOT NULL,
 work_id TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 author_num_id INTEGER NOT NULL,
 author_member_id TEXT NOT NULL,
 card_owner_num_id INTEGER NOT NULL DEFAULT 0,
 kind TEXT NOT NULL CHECK(kind IN ('first','re')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','superseded','withdrawn')),
 publication_state TEXT NOT NULL DEFAULT 'pending' CHECK(publication_state IN ('pending','decided','published')),
 sealed_release_id TEXT NOT NULL,
 operation_id TEXT NOT NULL DEFAULT '',
 content_hash TEXT NOT NULL DEFAULT '',
 name TEXT NOT NULL DEFAULT '',
 summary TEXT NOT NULL DEFAULT '',
 readme TEXT NOT NULL DEFAULT '',
 cover_url TEXT NOT NULL DEFAULT '',
 update_note TEXT NOT NULL DEFAULT '',
 kinds TEXT NOT NULL DEFAULT '[]',
 rating TEXT NOT NULL,
 rating_descriptors TEXT NOT NULL DEFAULT '[]',
 rating_answers TEXT NOT NULL DEFAULT '{}',
 resident_chars INTEGER NOT NULL DEFAULT 0,
 lore_count INTEGER NOT NULL DEFAULT 0,
 rule_count INTEGER NOT NULL DEFAULT 0,
 opening_count INTEGER NOT NULL DEFAULT 0,
 expected_owner_generation INTEGER NOT NULL DEFAULT 0,
 submitted_at INTEGER NOT NULL,
 claimed_by TEXT,
 claimed_at INTEGER,
 claim_generation TEXT NOT NULL DEFAULT '',
 decided_at INTEGER,
 note TEXT NOT NULL DEFAULT ''
);

INSERT INTO "__provider_next_workshop_review_submissions" ("id", "workshop_id", "card_id", "provider", "work_id", "source_role_id", "author_num_id", "author_member_id", "card_owner_num_id", "kind", "status", "publication_state", "sealed_release_id", "operation_id", "content_hash", "name", "summary", "readme", "cover_url", "update_note", "kinds", "rating", "rating_descriptors", "rating_answers", "resident_chars", "lore_count", "rule_count", "opening_count", "expected_owner_generation", "submitted_at", "claimed_by", "claimed_at", "claim_generation", "decided_at", "note") SELECT "id", "workshop_id", "card_id", "provider", "work_id", "source_role_id", "author_num_id", "author_member_id", "card_owner_num_id", "kind", "status", "publication_state", "sealed_release_id", "operation_id", "content_hash", "name", "summary", "readme", "cover_url", "update_note", "kinds", "rating", "rating_descriptors", "rating_answers", "resident_chars", "lore_count", "rule_count", "opening_count", "expected_owner_generation", "submitted_at", "claimed_by", "claimed_at", "claim_generation", "decided_at", "note" FROM "workshop_review_submissions";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_workshop_review_submissions")=(SELECT count(*) FROM "workshop_review_submissions"));

CREATE TABLE "__provider_next_workshops" (
 id TEXT PRIMARY KEY,
 card_id INTEGER NOT NULL,
 provider TEXT NOT NULL,
 work_id TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 author_num_id INTEGER NOT NULL,
 author_member_id TEXT,
 name TEXT NOT NULL DEFAULT '',
 summary TEXT NOT NULL DEFAULT '',
 readme TEXT NOT NULL DEFAULT '',
 cover_url TEXT NOT NULL DEFAULT '',
 kinds TEXT NOT NULL DEFAULT '[]',
 rating TEXT,
 rating_descriptors TEXT NOT NULL DEFAULT '[]',
 version_no INTEGER NOT NULL DEFAULT 0,
 approved_release_id TEXT,
 content_hash TEXT NOT NULL DEFAULT '',
 resident_chars INTEGER NOT NULL DEFAULT 0,
 lore_count INTEGER NOT NULL DEFAULT 0,
 rule_count INTEGER NOT NULL DEFAULT 0,
 opening_count INTEGER NOT NULL DEFAULT 0,
 install_count INTEGER NOT NULL DEFAULT 0,
 moderation_state TEXT NOT NULL DEFAULT 'pending' CHECK(moderation_state IN ('draft','pending','approved','rejected','revoked','deleted')),
 owner_state TEXT NOT NULL DEFAULT 'visible' CHECK(owner_state IN ('visible','returned','hidden_by_owner')),
 owner_reason TEXT,
 owner_acted_at INTEGER,
 owner_action_generation INTEGER NOT NULL DEFAULT 0,
 protected_join_cutoff_seq INTEGER NOT NULL DEFAULT 0,
 appeal_state TEXT CHECK(appeal_state IN ('pending','upheld','restored','revoked')),
 first_published_at INTEGER,
 published_at INTEGER,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 comment_revision TEXT NOT NULL DEFAULT ''
, publication_revision INTEGER NOT NULL DEFAULT 0, default_attach INTEGER NOT NULL DEFAULT 0);

INSERT INTO "__provider_next_workshops" ("id", "card_id", "provider", "work_id", "source_role_id", "author_num_id", "author_member_id", "name", "summary", "readme", "cover_url", "kinds", "rating", "rating_descriptors", "version_no", "approved_release_id", "content_hash", "resident_chars", "lore_count", "rule_count", "opening_count", "install_count", "moderation_state", "owner_state", "owner_reason", "owner_acted_at", "owner_action_generation", "protected_join_cutoff_seq", "appeal_state", "first_published_at", "published_at", "created_at", "updated_at", "comment_revision", "publication_revision", "default_attach") SELECT "id", "card_id", "provider", "work_id", "source_role_id", "author_num_id", "author_member_id", "name", "summary", "readme", "cover_url", "kinds", "rating", "rating_descriptors", "version_no", "approved_release_id", "content_hash", "resident_chars", "lore_count", "rule_count", "opening_count", "install_count", "moderation_state", "owner_state", "owner_reason", "owner_acted_at", "owner_action_generation", "protected_join_cutoff_seq", "appeal_state", "first_published_at", "published_at", "created_at", "updated_at", "comment_revision", "publication_revision", "default_attach" FROM "workshops";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_next_workshops")=(SELECT count(*) FROM "workshops"));

DROP TABLE "card_registrations";

DROP TABLE "cards";

DROP TABLE "draft_transfer_gate_events";

DROP TABLE "hosting_replicas";

DROP TABLE "member_conversation_hides";

DROP TABLE "member_conversations";

DROP TABLE "workshop_appeals";

DROP TABLE "workshop_review_submissions";

DROP TABLE "workshops";

DROP TABLE "hosting_versions";

ALTER TABLE "__provider_next_hosting_versions" RENAME TO "hosting_versions";

ALTER TABLE "__provider_next_workshops" RENAME TO "workshops";

ALTER TABLE "__provider_next_workshop_review_submissions" RENAME TO "workshop_review_submissions";

ALTER TABLE "__provider_next_workshop_appeals" RENAME TO "workshop_appeals";

ALTER TABLE "__provider_next_member_conversations" RENAME TO "member_conversations";

ALTER TABLE "__provider_next_member_conversation_hides" RENAME TO "member_conversation_hides";

ALTER TABLE "__provider_next_hosting_replicas" RENAME TO "hosting_replicas";

ALTER TABLE "__provider_next_draft_transfer_gate_events" RENAME TO "draft_transfer_gate_events";

ALTER TABLE "__provider_next_cards" RENAME TO "cards";

ALTER TABLE "__provider_next_card_registrations" RENAME TO "card_registrations";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "card_quality_lengths")=0);

INSERT INTO "card_quality_lengths" ("version_id", "total_chars", "setting_chars", "worldbook_entries", "worldbook_chars", "opening_count", "opening_chars", "opening_page", "display_rules", "panel") SELECT "version_id", "total_chars", "setting_chars", "worldbook_entries", "worldbook_chars", "opening_count", "opening_chars", "opening_page", "display_rules", "panel" FROM "__provider_backup_card_quality_lengths";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_backup_card_quality_lengths")=(SELECT count(*) FROM "card_quality_lengths"));

DROP TABLE "__provider_backup_card_quality_lengths";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "card_quality_play")=0);

INSERT INTO "card_quality_play" ("card_id", "players", "reached", "median_turns", "verified_at") SELECT "card_id", "players", "reached", "median_turns", "verified_at" FROM "__provider_backup_card_quality_play";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_backup_card_quality_play")=(SELECT count(*) FROM "card_quality_play"));

DROP TABLE "__provider_backup_card_quality_play";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "card_share_tokens")=0);

INSERT INTO "card_share_tokens" ("token", "card_id", "ns", "owner_member_id", "context", "poll_key", "created_at", "expires_at") SELECT "token", "card_id", "ns", "owner_member_id", "context", "poll_key", "created_at", "expires_at" FROM "__provider_backup_card_share_tokens";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_backup_card_share_tokens")=(SELECT count(*) FROM "card_share_tokens"));

DROP TABLE "__provider_backup_card_share_tokens";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "card_state_eligibility")=0);

INSERT INTO "card_state_eligibility" ("card_id", "member_id", "checked_at") SELECT "card_id", "member_id", "checked_at" FROM "__provider_backup_card_state_eligibility";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_backup_card_state_eligibility")=(SELECT count(*) FROM "card_state_eligibility"));

DROP TABLE "__provider_backup_card_state_eligibility";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "card_update_events")=0);

INSERT INTO "card_update_events" ("version_id", "work_id", "state", "reserved_at", "published_at") SELECT "version_id", "work_id", "state", "reserved_at", "published_at" FROM "__provider_backup_card_update_events";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_backup_card_update_events")=(SELECT count(*) FROM "card_update_events"));

DROP TABLE "__provider_backup_card_update_events";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "member_favorites")=0);

INSERT INTO "member_favorites" ("member_id", "card_id", "created_at") SELECT "member_id", "card_id", "created_at" FROM "__provider_backup_member_favorites";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_backup_member_favorites")=(SELECT count(*) FROM "member_favorites"));

DROP TABLE "__provider_backup_member_favorites";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "review_publication_day7")=0);

INSERT INTO "review_publication_day7" ("version_id", "observed_at", "rate_percent") SELECT "version_id", "observed_at", "rate_percent" FROM "__provider_backup_review_publication_day7";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_backup_review_publication_day7")=(SELECT count(*) FROM "review_publication_day7"));

DROP TABLE "__provider_backup_review_publication_day7";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "card_share_snapshots")=0);

INSERT INTO "card_share_snapshots" ("token", "day", "counts", "total") SELECT "token", "day", "counts", "total" FROM "__provider_backup_card_share_snapshots";

INSERT INTO __provider_schema_guard SELECT ((SELECT count(*) FROM "__provider_backup_card_share_snapshots")=(SELECT count(*) FROM "card_share_snapshots"));

DROP TABLE "__provider_backup_card_share_snapshots";

DELETE FROM sqlite_sequence WHERE name IN ('card_registrations', 'cards', 'draft_transfer_gate_events', 'hosting_replicas', 'hosting_versions', 'member_conversation_hides', 'member_conversations', 'workshop_appeals', 'workshop_review_submissions', 'workshops');

INSERT INTO sqlite_sequence SELECT * FROM __provider_schema_sequence WHERE name IN ('card_registrations', 'cards', 'draft_transfer_gate_events', 'hosting_replicas', 'hosting_versions', 'member_conversation_hides', 'member_conversations', 'workshop_appeals', 'workshop_review_submissions', 'workshops');

DROP TABLE __provider_schema_sequence;

CREATE INDEX idx_registrations_author_time ON card_registrations (author_num_id, registered_at);

CREATE INDEX idx_registrations_provider_author ON card_registrations (provider, author_num_id, registered_at);

CREATE INDEX member_conversations_recent ON member_conversations(member_id, updated_at DESC);

CREATE INDEX idx_cards_registered ON cards (registered_at DESC);

CREATE INDEX idx_cards_talk       ON cards (talk_num DESC, follow_num DESC);

CREATE INDEX idx_cards_hot        ON cards (hot_score DESC, registered_at DESC);

CREATE INDEX idx_cards_author     ON cards (author_num_id, registered_at DESC);

CREATE INDEX idx_cards_sync_cursor ON cards (last_synced_at);

CREATE INDEX idx_cards_zone_hot   ON cards (zone, hot_score DESC, registered_at DESC);

CREATE INDEX idx_cards_zone_new   ON cards (zone, registered_at DESC);

CREATE INDEX idx_cards_zone_talk  ON cards (zone, talk_num DESC, follow_num DESC);

CREATE INDEX idx_cards_status     ON cards (status);

CREATE UNIQUE INDEX uniq_cards_provider_role ON cards (provider, source_role_id);

CREATE INDEX idx_cards_provider_zone ON cards (provider, zone, registered_at DESC);

CREATE INDEX cards_featured ON cards (featured_at) WHERE featured_at IS NOT NULL;

CREATE INDEX card_registrations_pack ON card_registrations(pack_id);

CREATE INDEX cards_fandom_key ON cards(fandom_key);

CREATE INDEX cards_fandom_qid ON cards(fandom_qid);

CREATE INDEX draft_transfer_gate_latest_idx ON draft_transfer_gate_events(provider,source_role_id,seq DESC);

CREATE INDEX idx_cards_heat ON cards (heat DESC, talk_num DESC, registered_at DESC);

CREATE INDEX idx_cards_zone_heat ON cards (zone, heat DESC, talk_num DESC, registered_at DESC);

CREATE UNIQUE INDEX hosting_one_submission ON hosting_versions(work_id)
 WHERE state IN ('preparing','cancelling');

CREATE INDEX idx_cards_source_role ON cards (source_role_id);

CREATE INDEX idx_cards_approved_hosted_role ON cards (approved_hosted_role_id) WHERE approved_hosted_role_id IS NOT NULL;

CREATE INDEX idx_hosting_versions_approved_revision ON hosting_versions (hosted_revision_id, card_id) WHERE state = 'approved';

CREATE INDEX idx_hosting_replicas_ready_revision ON hosting_replicas (hosted_revision_id, version_id) WHERE state = 'ready';

CREATE INDEX idx_hosting_versions_card ON hosting_versions (card_id, hosted_revision_id);

CREATE INDEX idx_registrations_source_time ON card_registrations(provider,source_role_id,registered_at);

CREATE INDEX hosting_versions_region_adult
 ON hosting_versions(provider,hosted_revision_id) WHERE rating='R';

CREATE INDEX idx_workshops_card_hot ON workshops(card_id, moderation_state, install_count DESC, first_published_at DESC);

CREATE INDEX idx_workshops_card_new ON workshops(card_id, moderation_state, first_published_at DESC);

CREATE INDEX idx_workshops_work ON workshops(provider, work_id);

CREATE INDEX idx_workshops_author ON workshops(author_num_id);

CREATE INDEX idx_workshop_submissions_pending ON workshop_review_submissions(status, submitted_at ASC);

CREATE INDEX idx_workshop_submissions_workshop ON workshop_review_submissions(workshop_id, submitted_at DESC);

CREATE INDEX idx_workshop_submissions_decided ON workshop_review_submissions(publication_state, decided_at ASC) WHERE publication_state = 'decided';

CREATE UNIQUE INDEX idx_workshop_appeals_open ON workshop_appeals(workshop_id) WHERE status = 'pending';

CREATE INDEX idx_workshop_appeals_status ON workshop_appeals(status, created_at ASC);

CREATE INDEX card_registrations_device ON card_registrations(device_hash, registered_at) WHERE device_hash IS NOT NULL;

CREATE INDEX idx_hosting_versions_member ON hosting_versions (member_id, work_id);

CREATE INDEX review_publication_outcome_window ON hosting_versions(published_at) WHERE published_at IS NOT NULL;

CREATE INDEX idx_owner_review_hosting_source
 ON hosting_versions(source_role_id,submission_id) WHERE submission_id IS NOT NULL;

CREATE INDEX idx_hosting_versions_alternate_cover_key ON hosting_versions(cover_alternate_key) WHERE cover_alternate_key IS NOT NULL;

CREATE VIEW community_card_owners AS
 SELECT c.id AS card_id, COALESCE(mc.owner_member_id,mi.member_id) AS member_id,
 COALESCE(wc.work_id,w.id,c.provider||':'||c.source_role_id) AS work_id
 FROM cards c LEFT JOIN member_identities mi ON mi.provider=c.provider AND mi.external_id=CAST(c.author_num_id AS TEXT)
 LEFT JOIN member_connections mc ON mc.provider=c.provider AND mc.external_id=CAST(c.author_num_id AS TEXT)
 LEFT JOIN work_copies wc ON wc.provider=c.provider AND wc.role_id=c.source_role_id
 LEFT JOIN works w ON w.source_provider=c.provider AND w.source_role_id=c.source_role_id;

CREATE VIEW draft_transfer_gate_latest AS SELECT e.* FROM draft_transfer_gate_events e
 WHERE NOT EXISTS(SELECT 1 FROM draft_transfer_gate_events x WHERE x.provider=e.provider AND x.source_role_id=e.source_role_id AND x.seq>e.seq);

CREATE VIEW draft_transfer_gate_active AS SELECT * FROM draft_transfer_gate_latest WHERE phase<>'released';

CREATE VIEW draft_transfer_gate_forward_0 AS
SELECT 'r:'||provider||':'||source_role_id a,'c:'||num b FROM card_numbers
UNION ALL
SELECT 'r:'||provider||':'||source_role_id a,'c:'||id b FROM cards
UNION ALL
SELECT 'r:'||source_provider||':'||source_role_id a,'w:'||id b FROM works
UNION ALL
SELECT 'r:'||provider||':'||role_id a,'w:'||work_id b FROM work_copies;

CREATE VIEW draft_transfer_gate_forward_1 AS
SELECT 'r:'||provider||':'||source_role_id a,'v:'||version_id b FROM hosting_versions
UNION ALL
SELECT 'w:'||work_id a,'v:'||version_id b FROM hosting_versions
UNION ALL
SELECT 'c:'||card_id a,'v:'||version_id b FROM hosting_versions
UNION ALL
SELECT 's:'||submission_id a,'v:'||version_id b FROM hosting_versions;

CREATE VIEW draft_transfer_gate_forward_2 AS
SELECT 'r:'||provider||':'||source_role_id a,'v:'||version_id b FROM hosting_replicas
UNION ALL
SELECT 'r:'||provider||':'||hosted_revision_id a,'v:'||version_id b FROM hosting_replicas
UNION ALL
SELECT 'r:'||provider||':'||draft_role_id a,'v:'||version_id b FROM hosting_transfers
UNION ALL
SELECT 'r:'||provider||':'||hosted_revision_id a,'v:'||version_id b FROM hosting_transfers;

CREATE VIEW draft_transfer_gate_forward_3 AS
SELECT 'r:'||provider||':'||source_role_id a,'s:'||id b FROM review_submissions
UNION ALL
SELECT 'c:'||card_id a,'s:'||id b FROM review_submissions;

CREATE VIEW draft_transfer_gate_forward AS
SELECT * FROM draft_transfer_gate_forward_0
UNION ALL
SELECT * FROM draft_transfer_gate_forward_1
UNION ALL
SELECT * FROM draft_transfer_gate_forward_2
UNION ALL
SELECT * FROM draft_transfer_gate_forward_3;

CREATE VIEW draft_transfer_gate_edges AS
 SELECT CASE direction.n WHEN 0 THEN f.a ELSE f.b END a, CASE direction.n WHEN 0 THEN f.b ELSE f.a END b
 FROM draft_transfer_gate_forward f CROSS JOIN (SELECT 0 n UNION ALL SELECT 1) direction;

CREATE VIEW draft_transfer_gate_nodes AS
WITH RECURSIVE nodes(gate_seq,node) AS (
 SELECT seq,'r:'||provider||':'||source_role_id FROM draft_transfer_gate_active
 UNION SELECT seq,'c:'||card_num FROM draft_transfer_gate_active
 UNION SELECT n.gate_seq,e.b FROM nodes n JOIN draft_transfer_gate_edges e ON e.a=n.node WHERE e.b IS NOT NULL
) SELECT * FROM nodes;

CREATE VIEW community_registration_usage AS
SELECT COALESCE(mc.owner_member_id, mi.member_id) AS member_id,
       COALESCE(w.source_provider, r.provider)||':'||COALESCE(w.source_role_id, r.source_role_id) AS work_key,
       r.registered_at,
       r.pack_id,
       r.device_hash
FROM card_registrations r
LEFT JOIN member_identities mi ON mi.provider=r.provider AND mi.external_id=CAST(r.author_num_id AS TEXT)
LEFT JOIN member_connections mc ON mc.provider=r.provider AND mc.external_id=CAST(r.author_num_id AS TEXT)
LEFT JOIN work_copies cp ON cp.provider=r.provider AND cp.role_id=r.source_role_id
LEFT JOIN works w ON w.id=cp.work_id;

CREATE VIEW review_author_withdrawals AS
SELECT v.submission_id,'pending' AS state
FROM hosting_versions v
JOIN work_publication_permits p ON p.version_id=v.version_id AND p.state='prepared'
JOIN managed_work_access w ON w.work_id=v.work_id AND w.sync_state='changing'
JOIN author_visibility_operations a ON a.work_id=w.work_id AND a.provider_operation_id=w.sync_operation_id
WHERE v.state='pending' AND a.state='pending'
  AND json_extract(a.intent,'$.action')='cancel_review'
  AND json_extract(a.command,'$.permitId')=p.operation_id
UNION ALL
SELECT v.submission_id,'complete' AS state
FROM hosting_versions v
JOIN work_publication_permits p ON p.version_id=v.version_id AND p.state='cancelled'
JOIN author_visibility_operations a ON a.work_id=v.work_id AND a.state='complete'
WHERE v.state='superseded'
  AND json_extract(a.intent,'$.action')='cancel_review'
  AND json_extract(a.command,'$.permitId')=p.operation_id;

CREATE VIEW review_publication_outcomes_weekly AS
WITH clock AS (
  SELECT CAST(unixepoch('now') * 1000 AS INTEGER) AS now_ms,
    86400000 AS day_ms, 604800000 AS week_ms, 4 * 86400000 AS first_monday
), bounds AS (
  SELECT now_ms, week_ms, first_monday, ((now_ms - 8 * day_ms - first_monday) / week_ms) * week_ms + first_monday AS week_end
  FROM clock
), outcomes AS (
  SELECT v.card_id, ((v.published_at - b.first_monday) / b.week_ms) * b.week_ms + b.first_monday AS week_start, s.kind,
    CASE
      WHEN EXISTS(SELECT 1 FROM review_events a WHERE a.submission_id=s.id AND a.action='approve'
        AND a.final_source='ai_fast_track') THEN 'ai'
      WHEN EXISTS(SELECT 1 FROM review_events a WHERE a.submission_id=s.id AND a.action='approve'
        AND a.actor_kind='reviewer') THEN 'human'
      ELSE 'unattributed'
    END AS approval_source,
    q.observed_at, q.rate_percent,
    (SELECT MIN(at) FROM (
      SELECT CASE WHEN m.action='suspend' THEN m.created_at ELSE m.decided_at END AS at
      FROM moderation_cases m WHERE m.provider=v.provider AND m.source_role_id=v.source_role_id AND m.version_id=v.version_id
        AND (m.action='suspend' OR (m.action='delist' AND m.status='confirmed'))
      UNION ALL
      SELECT x.completed_at FROM review_corrections x WHERE x.submission_id=s.id AND x.state='complete'
        AND x.public_state IN ('previous_version','unpublished')
    ) WHERE at>=v.published_at AND at<=b.now_ms) - v.published_at AS time_to_removal
  FROM bounds b CROSS JOIN hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
  JOIN review_events e ON e.event_key='first:'||s.id AND e.action='first_decision' AND e.to_state='approved'
  LEFT JOIN review_publication_day7 q ON q.version_id=v.version_id
  WHERE v.provider IN ('harbor','arkolink') AND v.published_at>=b.week_end-12*b.week_ms AND v.published_at<b.week_end
)
SELECT week_start, kind, approval_source, COUNT(*) AS publications, COUNT(DISTINCT card_id) AS cards,
  COUNT(DISTINCT CASE WHEN time_to_removal<604800000 THEN card_id END) AS removed_within_7d,
  COUNT(DISTINCT CASE WHEN time_to_removal IS NOT NULL THEN card_id END) AS removed_as_of,
  COUNT(observed_at) AS observed,
  COUNT(CASE WHEN observed_at IS NOT NULL AND rate_percent IS NULL THEN 1 END) AS underpowered,
  COUNT(CASE WHEN observed_at IS NULL THEN 1 END) AS missing,
  COUNT(CASE WHEN rate_percent BETWEEN 0 AND 19 THEN 1 END) AS rate_00_19,
  COUNT(CASE WHEN rate_percent BETWEEN 20 AND 39 THEN 1 END) AS rate_20_39,
  COUNT(CASE WHEN rate_percent BETWEEN 40 AND 59 THEN 1 END) AS rate_40_59,
  COUNT(CASE WHEN rate_percent BETWEEN 60 AND 79 THEN 1 END) AS rate_60_79,
  COUNT(CASE WHEN rate_percent BETWEEN 80 AND 100 THEN 1 END) AS rate_80_100
FROM outcomes
GROUP BY week_start, kind, approval_source;

CREATE VIEW cover_tag_rule_affected AS
SELECT c.id AS card_id, COALESCE(
  (SELECT owner_member_id FROM member_connections WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT)),
  (SELECT member_id FROM member_identities WHERE provider=c.provider AND external_id=CAST(c.author_num_id AS TEXT))
) AS member_id
FROM card_numbers n CROSS JOIN cards c ON c.id=n.num
WHERE n.cover_author_sensitive=1 AND NOT EXISTS (
  SELECT 1 FROM json_each(c.tags) t WHERE lower(trim(t.value)) IN ('r18g','重口味','hardcore','ハード','하드코어')
);

CREATE TRIGGER moderation_vote_guard BEFORE INSERT ON moderation_votes
WHEN NOT EXISTS(SELECT 1 FROM moderation_cases k WHERE k.id=NEW.case_id AND k.status='pending' AND k.author_member_id<>NEW.member_id)
 OR EXISTS(SELECT 1 FROM moderation_cases k WHERE k.id=NEW.case_id AND k.action='restore_public' AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.provider=k.provider AND c.source_role_id=k.source_role_id AND COALESCE(c.approved_version_id,c.reviewed_hash)=k.version_id))
 OR NOT EXISTS(SELECT 1 FROM reviewers WHERE member_id=NEW.member_id AND revoked_at IS NULL)
BEGIN SELECT RAISE(ABORT,'moderation_conflict'); END;

CREATE TRIGGER moderation_projection AFTER UPDATE ON moderation_state
BEGIN
 UPDATE cards SET board_hidden=NEW.board_hidden,public_blocked=NEW.public_blocked,tags=COALESCE(NEW.tags_override,tags)
 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id;
 UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER moderation_registration AFTER INSERT ON cards
BEGIN
 UPDATE cards SET board_hidden=COALESCE((SELECT board_hidden FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id),0),
 public_blocked=COALESCE((SELECT public_blocked FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id),0),
 tags=COALESCE((SELECT tags_override FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id),tags)
 WHERE id=NEW.id;
END;

CREATE TRIGGER moderation_tag_projection AFTER UPDATE OF tags ON cards
WHEN EXISTS(SELECT 1 FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND tags_override IS NOT NULL AND tags_override<>NEW.tags)
BEGIN
 UPDATE cards SET tags=(SELECT tags_override FROM moderation_state WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id) WHERE id=NEW.id;
END;

CREATE TRIGGER moderation_restore_superseded AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
 UPDATE moderation_cases SET status='dismissed',decided_at=CAST(strftime('%s','now') AS INTEGER)*1000,resolution='moderation.resolution.versionChanged'
 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND action='restore_public' AND status IN ('pending','disputed');
END;

CREATE TRIGGER moderation_restore_version_guard BEFORE UPDATE OF status ON moderation_cases
WHEN NEW.action='restore_public' AND NEW.status='confirmed' AND NOT EXISTS(
 SELECT 1 FROM cards c WHERE c.provider=NEW.provider AND c.source_role_id=NEW.source_role_id AND COALESCE(c.approved_version_id,c.reviewed_hash)=NEW.version_id)
BEGIN SELECT RAISE(ABORT,'moderation_conflict'); END;

CREATE TRIGGER board_cache_delete AFTER DELETE ON cards
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER snapshot_comments_insert AFTER INSERT ON comments BEGIN
 UPDATE cards SET comment_revision=lower(hex(randomblob(16))) WHERE id=NEW.card_id;
END;

CREATE TRIGGER snapshot_comments_update AFTER UPDATE ON comments BEGIN
 UPDATE cards SET comment_revision=lower(hex(randomblob(16))) WHERE id=NEW.card_id;
END;

CREATE TRIGGER snapshot_comments_delete AFTER DELETE ON comments BEGIN
 UPDATE cards SET comment_revision=lower(hex(randomblob(16))) WHERE id=OLD.card_id;
END;

CREATE TRIGGER review_delivery_card_delete AFTER DELETE ON cards BEGIN
 UPDATE review_deliveries SET revision=revision+1,due_at=0,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE submission_id IN(SELECT id FROM review_submissions WHERE card_id=OLD.id);
END;

CREATE TRIGGER hosting_review_superseded AFTER UPDATE OF status ON review_submissions
WHEN NEW.status='superseded' AND EXISTS(SELECT 1 FROM hosting_versions WHERE submission_id=NEW.id)
BEGIN
 UPDATE hosting_versions SET state='superseded' WHERE submission_id=NEW.id;
END;

CREATE TRIGGER hosting_snapshot_immutable BEFORE UPDATE ON review_snapshots
WHEN EXISTS(SELECT 1 FROM hosting_versions WHERE submission_id=OLD.submission_id)
BEGIN SELECT RAISE(ABORT,'hosted_revision_immutable'); END;

CREATE TRIGGER hosting_submission_guard BEFORE UPDATE OF submission_id ON hosting_versions
WHEN NEW.submission_id IS NOT NULL AND OLD.submission_id IS NULL AND (
 OLD.state<>'preparing' OR EXISTS(
  SELECT 1 FROM hosting_versions v JOIN review_submissions s ON s.id=v.submission_id
  WHERE v.work_id=NEW.work_id AND s.status='pending'
 )
)

BEGIN
 SELECT RAISE(ABORT,'submission_pending');
END;

CREATE TRIGGER moderation_decision AFTER UPDATE OF status ON moderation_cases WHEN NEW.status='confirmed'
BEGIN
 INSERT OR IGNORE INTO moderation_blocked_versions SELECT v.version_id,NEW.id FROM hosting_versions v JOIN cards c ON c.id=v.card_id WHERE NEW.action='restore_public' AND c.provider=NEW.provider AND c.source_role_id=NEW.source_role_id AND v.state='approved' AND v.version_id<>NEW.version_id;
 DELETE FROM moderation_blocked_versions WHERE version_id=NEW.version_id AND NEW.action='restore_public';
 UPDATE moderation_state SET board_hidden=1 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND NEW.action='delist';
 UPDATE moderation_state SET board_hidden=0 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND NEW.action='restore_listing';
 UPDATE moderation_state SET public_blocked=0 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND NEW.action='restore_public';
END;

CREATE TRIGGER moderation_suspend AFTER INSERT ON moderation_cases WHEN NEW.action='suspend'
BEGIN
 INSERT OR IGNORE INTO moderation_blocked_versions SELECT v.version_id,NEW.id FROM hosting_versions v JOIN cards c ON c.id=v.card_id WHERE c.provider=NEW.provider AND c.source_role_id=NEW.source_role_id AND v.state='approved';
 UPDATE moderation_state SET public_blocked=1 WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id;
END;

CREATE TRIGGER community_pack_guard BEFORE INSERT ON card_registrations
WHEN NEW.pack_id IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM registration_packs p WHERE p.id=NEW.pack_id
 AND p.member_id=COALESCE(
   (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
   (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
 AND p.granted > (SELECT COUNT(*) FROM card_registrations r WHERE r.pack_id=p.id)
)
BEGIN
 SELECT RAISE(ABORT,'registration_pack_unavailable');
END;

CREATE TRIGGER cards_fts_ai AFTER INSERT ON cards BEGIN
  INSERT INTO cards_fts(rowid, search_name, search_text, search_body) VALUES (new.rowid, new.search_name, new.search_text, new.search_body);
END;

CREATE TRIGGER cards_fts_ad AFTER DELETE ON cards BEGIN
  INSERT INTO cards_fts(cards_fts, rowid, search_name, search_text, search_body) VALUES ('delete', old.rowid, old.search_name, old.search_text, old.search_body);
END;

CREATE TRIGGER cards_fts_au AFTER UPDATE OF search_name, search_text, search_body ON cards BEGIN
  INSERT INTO cards_fts(cards_fts, rowid, search_name, search_text, search_body) VALUES ('delete', old.rowid, old.search_name, old.search_text, old.search_body);
  INSERT INTO cards_fts(rowid, search_name, search_text, search_body) VALUES (new.rowid, new.search_name, new.search_text, new.search_body);
END;

CREATE TRIGGER hosting_review_search AFTER UPDATE OF status ON review_submissions
WHEN NEW.status='approved' AND EXISTS(SELECT 1 FROM hosting_versions WHERE submission_id=NEW.id)
BEGIN
 UPDATE cards SET
  search_name=COALESCE(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.searchName'),search_name),
  search_text=COALESCE(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.searchText'),search_text),
  search_body=COALESCE(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.searchBody'),search_body),
  fandom=COALESCE((SELECT json_extract(fandom_override,'$.fandom') FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id),json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.fandom'),fandom),
  fandom_key=COALESCE((SELECT json_extract(fandom_override,'$.key') FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id),json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.fandomKey'),fandom_key),
  fandom_qid=CASE WHEN (SELECT fandom_override FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id) IS NOT NULL
    THEN (SELECT json_extract(fandom_override,'$.qid') FROM moderation_state m WHERE m.provider=cards.provider AND m.source_role_id=cards.source_role_id)
    WHEN json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.fandomKey') IS NOT NULL
    THEN json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.fandomQid')
    ELSE fandom_qid END,
  slug=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.slug')
 WHERE id=NEW.card_id;
END;

CREATE TRIGGER community_publication_insert AFTER INSERT ON cards WHEN NEW.status='approved' AND NEW.public_blocked=0 AND NEW.board_hidden=0 BEGIN
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,author_id,actor_id,card_id,extra)
 SELECT 'work:'||o.work_id||':'||COALESCE(NEW.approved_version_id,NULLIF(NEW.reviewed_hash,''),CAST(NEW.last_synced_at AS TEXT))||':'||f.member_id,
 f.member_id,'followed_work','/cards/'||NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER),o.member_id,o.member_id,NEW.id,json_object('event','new')
 FROM community_card_owners o JOIN member_follows f ON f.author_id=o.member_id WHERE o.card_id=NEW.id
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=f.member_id AND p.notifications=0)
 AND NOT EXISTS (SELECT 1 FROM moderation_state s WHERE s.provider=NEW.provider AND s.source_role_id=NEW.source_role_id AND (s.public_blocked=1 OR s.board_hidden=1));
END;

CREATE TRIGGER cards_approved_content_hash AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
 UPDATE cards SET approved_content_hash=(
  SELECT json_extract(public_role,'$.contentHash') FROM hosting_versions WHERE version_id=NEW.approved_version_id
 ) WHERE id=NEW.id;
END;

CREATE TRIGGER review_delivery_card AFTER UPDATE OF status,public_blocked,names ON cards
WHEN NEW.status IS NOT OLD.status OR NEW.public_blocked IS NOT OLD.public_blocked OR NEW.names IS NOT OLD.names
BEGIN
 UPDATE review_deliveries SET revision=revision+1,due_at=0,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE submission_id IN(SELECT id FROM review_submissions WHERE card_id=NEW.id);
END;

CREATE TRIGGER cards_approved_revision_hash AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
 UPDATE cards SET approved_revision_hash=(
  SELECT json_extract(public_role,'$.revisionHash') FROM hosting_versions WHERE version_id=NEW.approved_version_id
 ) WHERE id=NEW.id;
END;

CREATE TRIGGER board_cache_visibility AFTER UPDATE OF status, rating, approved_version_id ON cards
WHEN NEW.status IS NOT OLD.status OR NEW.rating IS NOT OLD.rating
  OR NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER draft_transfer_gate_no_update BEFORE UPDATE ON draft_transfer_gate_events BEGIN SELECT RAISE(ABORT,'draft_transfer_gate_immutable'); END;

CREATE TRIGGER draft_transfer_gate_no_delete BEFORE DELETE ON draft_transfer_gate_events BEGIN SELECT RAISE(ABORT,'draft_transfer_gate_immutable'); END;

CREATE TRIGGER draft_transfer_gate_transition BEFORE INSERT ON draft_transfer_gate_events
WHEN NEW.seq<>-1 OR EXISTS(SELECT 1 FROM draft_transfer_gate_events WHERE request_id=NEW.request_id)
 OR NOT EXISTS(SELECT 1 FROM card_numbers WHERE num=NEW.card_num AND provider=NEW.provider AND source_role_id=NEW.source_role_id)
 OR EXISTS(SELECT 1 FROM draft_transfer_gate_events WHERE (card_num=NEW.card_num OR (provider=NEW.provider AND source_role_id=NEW.source_role_id)) AND (scope<>NEW.scope OR card_num<>NEW.card_num OR provider<>NEW.provider OR source_role_id<>NEW.source_role_id))
 OR NOT (
  (NEW.phase='held' AND NEW.baseline_digest='' AND NEW.receipt_hash='' AND NEW.evidence_hash='' AND NEW.generation=COALESCE((SELECT generation+1 FROM draft_transfer_gate_latest WHERE provider=NEW.provider AND source_role_id=NEW.source_role_id AND phase='released'),1)
   AND NOT EXISTS(SELECT 1 FROM draft_transfer_gate_active WHERE card_num=NEW.card_num OR (provider=NEW.provider AND source_role_id=NEW.source_role_id)))
  OR (NEW.phase='prepared' AND length(NEW.baseline_digest)=64 AND NEW.receipt_hash='' AND NEW.evidence_hash='' AND EXISTS(SELECT 1 FROM draft_transfer_gate_latest e WHERE e.provider=NEW.provider AND e.source_role_id=NEW.source_role_id AND e.operation=NEW.operation AND e.generation=NEW.generation AND e.phase='held'))
  OR (NEW.phase='released' AND length(NEW.receipt_hash)=64 AND length(NEW.evidence_hash)=64 AND EXISTS(SELECT 1 FROM draft_transfer_gate_latest e WHERE e.provider=NEW.provider AND e.source_role_id=NEW.source_role_id AND e.operation=NEW.operation AND e.generation=NEW.generation AND e.phase='prepared' AND e.baseline_digest=NEW.baseline_digest))
 ) BEGIN SELECT RAISE(ABORT,'draft_transfer_gate_conflict'); END;

CREATE TRIGGER draft_transfer_gate_metric AFTER INSERT ON draft_transfer_gate_events BEGIN
 INSERT INTO ops_metrics(metric,operation,outcome,value) VALUES('draft_transfer_gate','transition','success',1)
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
END;

CREATE TRIGGER draft_transfer_hold_card_numbers_insert BEFORE INSERT ON card_numbers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'c:'||NEW.num)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_numbers_update BEFORE UPDATE ON card_numbers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'c:'||OLD.num)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'c:'||NEW.num)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_numbers_delete BEFORE DELETE ON card_numbers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'c:'||OLD.num)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_cards_insert BEFORE INSERT ON cards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'c:'||NEW.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_cards_update BEFORE UPDATE ON cards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'c:'||OLD.id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'c:'||NEW.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_cards_delete BEFORE DELETE ON cards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'c:'||OLD.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_works_insert BEFORE INSERT ON works WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.source_provider||':'||NEW.source_role_id,'w:'||NEW.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_works_update BEFORE UPDATE ON works WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.source_provider||':'||OLD.source_role_id,'w:'||OLD.id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.source_provider||':'||NEW.source_role_id,'w:'||NEW.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_works_delete BEFORE DELETE ON works WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.source_provider||':'||OLD.source_role_id,'w:'||OLD.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_work_copies_insert BEFORE INSERT ON work_copies WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.role_id,'w:'||NEW.work_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_work_copies_update BEFORE UPDATE ON work_copies WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.role_id,'w:'||OLD.work_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.role_id,'w:'||NEW.work_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_work_copies_delete BEFORE DELETE ON work_copies WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.role_id,'w:'||OLD.work_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_versions_insert BEFORE INSERT ON hosting_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'w:'||NEW.work_id,'v:'||NEW.version_id,'c:'||NEW.card_id,'s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_versions_update BEFORE UPDATE ON hosting_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'w:'||OLD.work_id,'v:'||OLD.version_id,'c:'||OLD.card_id,'s:'||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'w:'||NEW.work_id,'v:'||NEW.version_id,'c:'||NEW.card_id,'s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_versions_delete BEFORE DELETE ON hosting_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'w:'||OLD.work_id,'v:'||OLD.version_id,'c:'||OLD.card_id,'s:'||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_replicas_insert BEFORE INSERT ON hosting_replicas WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'r:'||NEW.provider||':'||NEW.hosted_revision_id,'v:'||NEW.version_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_replicas_update BEFORE UPDATE ON hosting_replicas WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'r:'||OLD.provider||':'||OLD.hosted_revision_id,'v:'||OLD.version_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'r:'||NEW.provider||':'||NEW.hosted_revision_id,'v:'||NEW.version_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_replicas_delete BEFORE DELETE ON hosting_replicas WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'r:'||OLD.provider||':'||OLD.hosted_revision_id,'v:'||OLD.version_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_transfers_insert BEFORE INSERT ON hosting_transfers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.draft_role_id,'r:'||NEW.provider||':'||NEW.hosted_revision_id,'v:'||NEW.version_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_transfers_update BEFORE UPDATE ON hosting_transfers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.draft_role_id,'r:'||OLD.provider||':'||OLD.hosted_revision_id,'v:'||OLD.version_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.draft_role_id,'r:'||NEW.provider||':'||NEW.hosted_revision_id,'v:'||NEW.version_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_hosting_transfers_delete BEFORE DELETE ON hosting_transfers WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.draft_role_id,'r:'||OLD.provider||':'||OLD.hosted_revision_id,'v:'||OLD.version_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_submissions_insert BEFORE INSERT ON review_submissions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'c:'||NEW.card_id,'s:'||NEW.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_submissions_update BEFORE UPDATE ON review_submissions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'c:'||OLD.card_id,'s:'||OLD.id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'c:'||NEW.card_id,'s:'||NEW.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_submissions_delete BEFORE DELETE ON review_submissions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'c:'||OLD.card_id,'s:'||OLD.id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_snapshots_insert BEFORE INSERT ON review_snapshots WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_snapshots_update BEFORE UPDATE ON review_snapshots WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_snapshots_delete BEFORE DELETE ON review_snapshots WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_stamps_insert BEFORE INSERT ON review_stamps WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_stamps_update BEFORE UPDATE ON review_stamps WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_stamps_delete BEFORE DELETE ON review_stamps WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_deliveries_insert BEFORE INSERT ON review_deliveries WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_deliveries_update BEFORE UPDATE ON review_deliveries WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_review_deliveries_delete BEFORE DELETE ON review_deliveries WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('s:'||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_registrations_insert BEFORE INSERT ON card_registrations WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_registrations_update BEFORE UPDATE ON card_registrations WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_registrations_delete BEFORE DELETE ON card_registrations WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_originality_texts_insert BEFORE INSERT ON originality_texts WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('c:'||NEW.card_id,'s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_originality_texts_update BEFORE UPDATE ON originality_texts WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('c:'||OLD.card_id,'s:'||OLD.submission_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('c:'||NEW.card_id,'s:'||NEW.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_originality_texts_delete BEFORE DELETE ON originality_texts WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('c:'||OLD.card_id,'s:'||OLD.submission_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_originality_prints_insert BEFORE INSERT ON originality_prints WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT 's:'||submission_id FROM originality_texts WHERE id=NEW.text_id),(SELECT 'c:'||card_id FROM originality_texts WHERE id=NEW.text_id))) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_originality_prints_update BEFORE UPDATE ON originality_prints WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT 's:'||submission_id FROM originality_texts WHERE id=OLD.text_id),(SELECT 'c:'||card_id FROM originality_texts WHERE id=OLD.text_id))) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT 's:'||submission_id FROM originality_texts WHERE id=NEW.text_id),(SELECT 'c:'||card_id FROM originality_texts WHERE id=NEW.text_id))) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_rewards_insert BEFORE INSERT ON card_rewards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('c:'||NEW.card_id,'r:'||NEW.work_key)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_rewards_update BEFORE UPDATE ON card_rewards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('c:'||OLD.card_id,'r:'||OLD.work_key)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('c:'||NEW.card_id,'r:'||NEW.work_key)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_rewards_delete BEFORE DELETE ON card_rewards WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('c:'||OLD.card_id,'r:'||OLD.work_key)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_state_insert BEFORE INSERT ON moderation_state WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_state_update BEFORE UPDATE ON moderation_state WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_state_delete BEFORE DELETE ON moderation_state WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_cases_insert BEFORE INSERT ON moderation_cases WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'v:'||NEW.version_id,'c:'||NEW.card_number)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_cases_update BEFORE UPDATE ON moderation_cases WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'v:'||OLD.version_id,'c:'||OLD.card_number)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id,'v:'||NEW.version_id,'c:'||NEW.card_number)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_cases_delete BEFORE DELETE ON moderation_cases WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id,'v:'||OLD.version_id,'c:'||OLD.card_number)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_events_insert BEFORE INSERT ON moderation_events WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_events_update BEFORE UPDATE ON moderation_events WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_events_delete BEFORE DELETE ON moderation_events WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_compensation_insert BEFORE INSERT ON moderation_compensation WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_compensation_update BEFORE UPDATE ON moderation_compensation WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id)) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||NEW.provider||':'||NEW.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_compensation_delete BEFORE DELETE ON moderation_compensation WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('r:'||OLD.provider||':'||OLD.source_role_id)) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_votes_insert BEFORE INSERT ON moderation_votes WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT 'r:'||provider||':'||source_role_id FROM moderation_cases WHERE id=NEW.case_id))) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_votes_update BEFORE UPDATE ON moderation_votes WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT 'r:'||provider||':'||source_role_id FROM moderation_cases WHERE id=OLD.case_id))) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT 'r:'||provider||':'||source_role_id FROM moderation_cases WHERE id=NEW.case_id))) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_votes_delete BEFORE DELETE ON moderation_votes WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ((SELECT 'r:'||provider||':'||source_role_id FROM moderation_cases WHERE id=OLD.case_id))) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_blocked_versions_insert BEFORE INSERT ON moderation_blocked_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('v:'||NEW.version_id,(SELECT 'r:'||provider||':'||source_role_id FROM moderation_cases WHERE id=NEW.case_id))) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_blocked_versions_update BEFORE UPDATE ON moderation_blocked_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('v:'||OLD.version_id,(SELECT 'r:'||provider||':'||source_role_id FROM moderation_cases WHERE id=OLD.case_id))) OR EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('v:'||NEW.version_id,(SELECT 'r:'||provider||':'||source_role_id FROM moderation_cases WHERE id=NEW.case_id))) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_moderation_blocked_versions_delete BEFORE DELETE ON moderation_blocked_versions WHEN EXISTS(SELECT 1 FROM draft_transfer_gate_nodes WHERE node IN ('v:'||OLD.version_id,(SELECT 'r:'||provider||':'||source_role_id FROM moderation_cases WHERE id=OLD.case_id))) BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_reward_topups_insert BEFORE INSERT ON card_reward_topups
WHEN EXISTS(SELECT 1 FROM card_rewards r JOIN draft_transfer_gate_nodes g
 ON g.node IN ('c:'||r.card_id,'r:'||r.work_key) WHERE r.id=NEW.reward_id)
BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_reward_topups_update BEFORE UPDATE ON card_reward_topups
WHEN EXISTS(SELECT 1 FROM card_rewards r JOIN draft_transfer_gate_nodes g
 ON g.node IN ('c:'||r.card_id,'r:'||r.work_key) WHERE r.id=OLD.reward_id)
BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER draft_transfer_hold_card_reward_topups_delete BEFORE DELETE ON card_reward_topups
WHEN EXISTS(SELECT 1 FROM card_rewards r JOIN draft_transfer_gate_nodes g
 ON g.node IN ('c:'||r.card_id,'r:'||r.work_key) WHERE r.id=OLD.reward_id)
BEGIN SELECT RAISE(ABORT,'draft_transfer_held'); END;

CREATE TRIGGER managed_review_publication BEFORE UPDATE OF status ON review_submissions
WHEN NEW.status='approved' AND EXISTS(
 SELECT 1 FROM hosting_versions v JOIN managed_work_access p ON p.work_id=v.work_id WHERE v.submission_id=NEW.id)
 AND NOT EXISTS(
 SELECT 1 FROM hosting_versions v JOIN work_publication_permits g ON g.version_id=v.version_id
 JOIN managed_work_access p ON p.work_id=v.work_id
 WHERE v.submission_id=NEW.id AND g.state='published' AND p.sync_state='complete'
 AND p.epoch=g.published_epoch AND p.access='public' AND p.approved_role_id=v.hosted_revision_id)
BEGIN SELECT RAISE(ABORT,'publication_not_committed'); END;

CREATE TRIGGER managed_card_publication BEFORE UPDATE OF status,approved_hosted_role_id ON cards
WHEN NEW.status='approved' AND (OLD.status IS NOT NEW.status OR OLD.approved_hosted_role_id IS NOT NEW.approved_hosted_role_id)
 AND EXISTS(SELECT 1 FROM managed_work_access p WHERE p.provider=NEW.provider AND p.source_role_id=NEW.source_role_id)
 AND NOT EXISTS(SELECT 1 FROM managed_work_access p WHERE p.provider=NEW.provider AND p.source_role_id=NEW.source_role_id
 AND p.sync_state='complete' AND p.access='public' AND p.approved_role_id=NEW.approved_hosted_role_id)
BEGIN SELECT RAISE(ABORT,'publication_not_committed'); END;

CREATE TRIGGER qa_member_favorites_insert BEFORE INSERT ON member_favorites
 WHEN EXISTS(SELECT 1 FROM members WHERE account_class='test' AND id IN (NEW.member_id))
 BEGIN SELECT RAISE(ABORT,'test_account_operation_not_allowed'); END;

CREATE TRIGGER qa_member_favorites_update BEFORE UPDATE ON member_favorites
 WHEN EXISTS(SELECT 1 FROM members WHERE account_class='test' AND id IN (NEW.member_id))
 BEGIN SELECT RAISE(ABORT,'test_account_operation_not_allowed'); END;

CREATE TRIGGER qa_notification_insert BEFORE INSERT ON community_notifications
 WHEN EXISTS(SELECT 1 FROM members WHERE account_class='test' AND id IN(NEW.member_id,NEW.actor_id,NEW.author_id))
 OR EXISTS(SELECT 1 FROM community_card_owners o JOIN members m ON m.id=o.member_id WHERE o.card_id=NEW.card_id AND m.account_class='test')
 BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER qa_notification_update BEFORE UPDATE ON community_notifications
 WHEN EXISTS(SELECT 1 FROM members WHERE account_class='test' AND id IN(NEW.member_id,NEW.actor_id,NEW.author_id))
 OR EXISTS(SELECT 1 FROM community_card_owners o JOIN members m ON m.id=o.member_id WHERE o.card_id=NEW.card_id AND m.account_class='test')
 BEGIN SELECT RAISE(IGNORE); END;

CREATE TRIGGER qa_card_scores_insert BEFORE INSERT ON card_scores WHEN EXISTS(SELECT 1 FROM members WHERE id=NEW.member_id AND account_class='test') OR EXISTS(SELECT 1 FROM community_card_owners o JOIN members m ON m.id=o.member_id WHERE o.card_id=NEW.card_id AND m.account_class='test') BEGIN SELECT RAISE(ABORT,'test_account_operation_not_allowed'); END;

CREATE TRIGGER qa_card_scores_update BEFORE UPDATE ON card_scores WHEN EXISTS(SELECT 1 FROM members WHERE id=NEW.member_id AND account_class='test') OR EXISTS(SELECT 1 FROM community_card_owners o JOIN members m ON m.id=o.member_id WHERE o.card_id=NEW.card_id AND m.account_class='test') BEGIN SELECT RAISE(ABORT,'test_account_operation_not_allowed'); END;

CREATE TRIGGER legacy_session_fence BEFORE INSERT ON account_sessions
 WHEN (NEW.provider IN ('harbor','arkolink') AND NEW.external_id='279' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279))
 OR EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id)
 BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_conversations_insert BEFORE INSERT ON member_conversations WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_conversations_update BEFORE UPDATE ON member_conversations WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_favorites_insert BEFORE INSERT ON member_favorites WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_favorites_update BEFORE UPDATE ON member_favorites WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id=NEW.member_id) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_account_credentials_insert BEFORE INSERT ON account_credentials WHEN NEW.provider IN ('harbor','arkolink') AND NEW.external_id='279' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_account_credentials_update BEFORE UPDATE ON account_credentials WHEN NEW.provider IN ('harbor','arkolink') AND NEW.external_id='279' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_identities_insert BEFORE INSERT ON member_identities WHEN NEW.provider IN ('harbor','arkolink') AND NEW.external_id='279' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_identities_update BEFORE UPDATE ON member_identities WHEN NEW.provider IN ('harbor','arkolink') AND NEW.external_id='279' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_connections_insert BEFORE INSERT ON member_connections WHEN NEW.provider IN ('harbor','arkolink') AND NEW.external_id='279' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_connections_update BEFORE UPDATE ON member_connections WHEN NEW.provider IN ('harbor','arkolink') AND NEW.external_id='279' AND EXISTS(SELECT 1 FROM legacy_account_fence WHERE public_no=279) BEGIN SELECT RAISE(ABORT,'legacy_account_retired'); END;

CREATE TRIGGER card_update_intent_immutable BEFORE UPDATE OF update_kind,update_note ON hosting_versions
WHEN OLD.update_kind<>NEW.update_kind OR OLD.update_note<>NEW.update_note
BEGIN SELECT RAISE(ABORT,'hosting_operation_conflict'); END;

CREATE TRIGGER card_update_cancel AFTER UPDATE OF status ON review_submissions
WHEN NEW.status IN ('rejected','superseded')
BEGIN
 DELETE FROM card_update_events WHERE state='reserved' AND version_id IN(SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id);
END;

CREATE TRIGGER hosting_retired_submission_guard BEFORE UPDATE ON hosting_versions
WHEN OLD.submission_id IS NULL AND OLD.state IN ('cancelling','superseded')
 AND (NEW.submission_id IS NOT NULL OR NEW.state NOT IN ('cancelling','superseded'))
BEGIN SELECT RAISE(ABORT,'hosting_operation_conflict'); END;

CREATE TRIGGER hosting_retired_permit_guard BEFORE INSERT ON work_publication_permits
WHEN EXISTS(SELECT 1 FROM hosting_versions v WHERE v.version_id=NEW.version_id
 AND v.submission_id IS NULL AND v.state IN ('cancelling','superseded'))
BEGIN SELECT RAISE(ABORT,'hosting_operation_conflict'); END;

CREATE TRIGGER reward_correction_insert_guard BEFORE INSERT ON card_rewards
WHEN EXISTS(SELECT 1 FROM review_corrections x JOIN review_submissions s ON s.id=x.submission_id
 WHERE s.card_id=NEW.card_id AND x.state IN ('pending','applying'))
 OR (EXISTS(SELECT 1 FROM review_corrections x JOIN review_submissions s ON s.id=x.submission_id
 WHERE s.card_id=NEW.card_id AND x.state='complete') AND NOT EXISTS(
 SELECT 1 FROM cards c WHERE c.id=NEW.card_id AND (c.status='approved' OR c.approved_version_id IS NOT NULL) AND c.public_blocked=0))
BEGIN SELECT RAISE(ABORT,'review correction in progress'); END;

CREATE TRIGGER reward_correction_retry_guard BEFORE UPDATE OF status ON card_rewards
WHEN NEW.status='pending' AND OLD.status<>'pending' AND EXISTS(
 SELECT 1 FROM review_corrections x JOIN review_submissions s ON s.id=x.submission_id
 WHERE s.card_id=NEW.card_id AND x.state IN ('pending','applying'))
 OR (NEW.status='pending' AND OLD.status<>'pending' AND EXISTS(
 SELECT 1 FROM review_corrections x JOIN review_submissions s ON s.id=x.submission_id WHERE s.card_id=NEW.card_id AND x.state='complete')
 AND NOT EXISTS(SELECT 1 FROM cards c WHERE c.id=NEW.card_id AND (c.status='approved' OR c.approved_version_id IS NOT NULL) AND c.public_blocked=0))
BEGIN SELECT RAISE(ABORT,'review correction in progress'); END;

CREATE TRIGGER hosting_decision AFTER UPDATE OF status ON review_submissions
WHEN OLD.status='pending' AND NEW.status IN ('approved','rejected') AND EXISTS(SELECT 1 FROM hosting_versions WHERE submission_id=NEW.id)
BEGIN
 UPDATE hosting_versions SET state=NEW.status WHERE submission_id=NEW.id;
 UPDATE cards SET
  approved_version_id=(SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id),
  approved_hosted_role_id=(SELECT hosted_revision_id FROM hosting_versions WHERE submission_id=NEW.id),
  rating=NEW.rating,
  rating_descriptors=NEW.rating_descriptors,
  zone=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.zone'),
  names=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.names'),
  summaries=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.summaries'),
  background_url=COALESCE(NULLIF(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.backgroundUrl'),''),json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.avatarUrl')),
  share_image_url=NULLIF(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.shareImageUrl'),''),
  landscape_url=NULLIF(json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.backgroundLandscapeUrl'),''),
  tags=json_extract((SELECT public_role FROM hosting_versions WHERE submission_id=NEW.id),'$.tags')
 WHERE id=NEW.card_id AND NEW.status='approved';
 UPDATE cards SET status='approved' WHERE id=NEW.card_id AND approved_version_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM managed_work_access p WHERE p.provider=cards.provider AND p.source_role_id=cards.source_role_id AND (p.access<>'public' OR p.sync_state<>'complete'));
 UPDATE cards SET status='unshared' WHERE id=NEW.card_id AND approved_version_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM managed_work_access p WHERE p.provider=cards.provider AND p.source_role_id=cards.source_role_id AND (p.access<>'public' OR p.sync_state<>'complete'));
END;

CREATE TRIGGER community_publication_update AFTER UPDATE OF status ON cards
WHEN NOT EXISTS(SELECT 1 FROM review_corrections x WHERE x.submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.id) AND x.state='applying') AND NEW.status='approved' AND NEW.public_blocked=0 AND NEW.board_hidden=0
 AND (OLD.status='pending' OR (OLD.status='unshared' AND NEW.approved_version_id IS OLD.last_public_version_id))
BEGIN
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,author_id,actor_id,card_id,extra)
 SELECT 'work:'||o.work_id||':'||COALESCE(NEW.approved_version_id,NULLIF(NEW.reviewed_hash,''),CAST(NEW.last_synced_at AS TEXT))||':'||f.member_id,
 f.member_id,'followed_work','/cards/'||NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER),o.member_id,o.member_id,NEW.id,json_object('event','new')
 FROM community_card_owners o JOIN member_follows f ON f.author_id=o.member_id WHERE o.card_id=NEW.id
 AND NOT EXISTS(SELECT 1 FROM community_preferences p WHERE p.member_id=f.member_id AND p.notifications=0)
 AND NOT EXISTS(SELECT 1 FROM moderation_state s WHERE s.provider=NEW.provider AND s.source_role_id=NEW.source_role_id AND (s.public_blocked=1 OR s.board_hidden=1));
END;

CREATE TRIGGER card_update_publication_guard BEFORE UPDATE OF status,approved_version_id ON cards
WHEN NOT EXISTS(SELECT 1 FROM review_corrections x WHERE x.submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.id) AND x.state='applying') AND NEW.status='approved' AND NEW.approved_version_id IS NOT OLD.last_public_version_id
 AND EXISTS(SELECT 1 FROM hosting_versions WHERE version_id=NEW.approved_version_id AND update_kind='major')
 AND NOT EXISTS(SELECT 1 FROM card_update_events WHERE version_id=NEW.approved_version_id)
BEGIN SELECT RAISE(ABORT,'update_notification_not_reserved'); END;

CREATE TRIGGER card_update_publication AFTER UPDATE OF status,approved_version_id ON cards
WHEN NOT EXISTS(SELECT 1 FROM review_corrections x WHERE x.submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.id) AND x.state='applying') AND NEW.status='approved' AND NEW.approved_version_id IS NOT OLD.last_public_version_id
BEGIN
 UPDATE card_update_events SET state='published',published_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE version_id=NEW.approved_version_id AND state='reserved';
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,author_id,actor_id,card_id,extra)
 SELECT 'update:'||v.version_id||':'||m.id,m.id,'followed_work','/cards/'||NEW.id||'?version='||v.version_id,e.published_at,o.member_id,o.member_id,NEW.id,
 json_object('event','update','note',v.update_note,'version',v.version_id)
 FROM hosting_versions v JOIN card_update_events e ON e.version_id=v.version_id
 JOIN community_card_owners o ON o.card_id=NEW.id JOIN members m ON m.id<>o.member_id AND m.id IN(
   SELECT member_id FROM member_follows WHERE author_id=o.member_id
   UNION SELECT member_id FROM member_favorites WHERE card_id=NEW.id)
 WHERE v.version_id=NEW.approved_version_id AND e.state='published'
 AND NOT EXISTS(SELECT 1 FROM community_preferences p WHERE p.member_id=m.id AND p.notifications=0)
 AND NEW.public_blocked=0 AND NEW.board_hidden=0
 AND NOT EXISTS(SELECT 1 FROM moderation_state s WHERE s.provider=NEW.provider AND s.source_role_id=NEW.source_role_id AND (s.public_blocked=1 OR s.board_hidden=1));
 INSERT INTO ops_metrics(metric,operation,outcome,value)
 SELECT 'card_update','publish',CASE WHEN v.update_kind='major' THEN 'queued' ELSE 'minor' END,1
 FROM hosting_versions v WHERE v.version_id=NEW.approved_version_id
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
 UPDATE hosting_versions SET published_at=COALESCE(published_at,CAST(unixepoch('subsec')*1000 AS INTEGER)) WHERE version_id=NEW.approved_version_id;
 UPDATE cards SET last_public_version_id=NEW.approved_version_id WHERE id=NEW.id;
END;

CREATE TRIGGER card_update_reservation_guard BEFORE INSERT ON card_update_events
WHEN NOT EXISTS(SELECT 1 FROM card_update_cooldown_exempt WHERE work_id=NEW.work_id)
 AND EXISTS(SELECT 1 FROM card_update_events WHERE work_id=NEW.work_id AND state='published' AND published_at+259200000>NEW.reserved_at)
BEGIN SELECT RAISE(ABORT,'update_notification_cooldown'); END;

CREATE TRIGGER review_reopen_stale AFTER UPDATE OF approved_version_id ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id
BEGIN
 UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL,claim_generation='',decided_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE card_id=NEW.id AND status='pending' AND reopen_of IS NOT NULL
 AND EXISTS (SELECT 1 FROM review_submissions o WHERE o.id=review_submissions.reopen_of AND o.status='approved');
 DELETE FROM review_snapshots WHERE submission_id IN (SELECT id FROM review_submissions WHERE card_id=NEW.id AND status='superseded' AND reopen_of IS NOT NULL);
END;

CREATE TRIGGER community_card_comments AFTER INSERT ON comments
WHEN NEW.post_id IS NULL AND NEW.card_id > 0 AND NEW.status = 'visible' AND NEW.deleted_at IS NULL
BEGIN
 INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,extra,delivered,push_at)
 SELECT 'card_comments:'||NEW.card_id,o.member_id,'card_comments','/cards/'||NEW.card_id||'#comments',NEW.created_at,NEW.member_id,NEW.card_id,
  json_object('count',1),1,NEW.created_at
 FROM (SELECT DISTINCT card_id,member_id FROM community_card_owners WHERE card_id=NEW.card_id AND member_id IS NOT NULL) o
 WHERE o.member_id<>NEW.member_id
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=o.member_id AND p.notifications=0)
 ON CONFLICT(event_key) DO UPDATE SET
  member_id=excluded.member_id,
  path=excluded.path,
  created_at=excluded.created_at,
  actor_id=excluded.actor_id,
  card_id=excluded.card_id,
  delivered=1,
  push_at=excluded.push_at,
  extra=IIF(community_notifications.read_at IS NULL AND community_notifications.member_id=excluded.member_id,
   json_set(community_notifications.extra,'$.count',COALESCE(json_extract(community_notifications.extra,'$.count'),0)+1),
   excluded.extra),
  read_at=NULL;

 INSERT INTO card_comment_digest_entries(comment_id,event_key)
 SELECT NEW.id,'card_comments:'||NEW.card_id WHERE changes()>0;
END;

CREATE TRIGGER community_comment_reply AFTER INSERT ON comments WHEN NEW.parent_id IS NOT NULL AND NEW.status='visible' BEGIN
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,workshop_id,extra)
 SELECT 'comment:'||NEW.id,c.member_id,'comment_reply',
  IIF(NEW.post_id IS NOT NULL,'/blog/p/'||NEW.post_id,IIF(NEW.workshop_id IS NOT NULL,'/workshops/'||NEW.workshop_id,'/cards/'||NEW.card_id)),
  NEW.created_at,NEW.member_id,NULLIF(NEW.card_id,0),NEW.workshop_id,json_object('comment',NEW.id)
 FROM comments c WHERE c.id=NEW.parent_id AND c.member_id<>NEW.member_id
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=c.member_id AND p.notifications=0);
END;

CREATE TRIGGER community_comment_like AFTER INSERT ON comment_likes BEGIN
 INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,actor_id,card_id,workshop_id,extra,delivered)
 SELECT 'like:'||NEW.comment_id,c.member_id,'comment_like',
  IIF(c.post_id IS NOT NULL,'/blog/p/'||c.post_id,IIF(c.workshop_id IS NOT NULL,'/workshops/'||c.workshop_id,'/cards/'||c.card_id)),
  NEW.created_at,NEW.member_id,NULLIF(c.card_id,0),c.workshop_id,
  json_object('comment',NEW.comment_id,'count',(SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id=NEW.comment_id AND l.member_id<>c.member_id)),1
 FROM comments c WHERE c.id=NEW.comment_id AND c.member_id<>NEW.member_id AND c.deleted_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=c.member_id AND (p.notifications=0 OR p.like_notifications=0))
 ON CONFLICT(event_key) DO UPDATE SET
  actor_id=excluded.actor_id,
  extra=json_set(extra,'$.count',json_extract(excluded.extra,'$.count')),
  created_at=IIF(json_extract(excluded.extra,'$.count')>json_extract(extra,'$.count') AND (json_extract(excluded.extra,'$.count') IN (2,3,5,10,25,50,100,250,500,1000,2500,5000) OR (json_extract(excluded.extra,'$.count')>=10000 AND json_extract(excluded.extra,'$.count')%10000=0)),excluded.created_at,created_at),
  read_at=IIF(json_extract(excluded.extra,'$.count')>json_extract(extra,'$.count') AND (json_extract(excluded.extra,'$.count') IN (2,3,5,10,25,50,100,250,500,1000,2500,5000) OR (json_extract(excluded.extra,'$.count')>=10000 AND json_extract(excluded.extra,'$.count')%10000=0)),NULL,read_at),
  push_at=IIF(json_extract(excluded.extra,'$.count')>json_extract(extra,'$.count') AND (json_extract(excluded.extra,'$.count') IN (2,3,5,10,25,50,100,250,500,1000,2500,5000) OR (json_extract(excluded.extra,'$.count')>=10000 AND json_extract(excluded.extra,'$.count')%10000=0)),NULL,push_at);
END;

CREATE TRIGGER cards_rating_floor AFTER UPDATE OF rating ON cards
WHEN EXISTS (SELECT 1 FROM review_rating_floors f WHERE f.card_id = NEW.id AND
  (CASE f.rating WHEN 'G' THEN 0 WHEN 'P' THEN 1 WHEN 'PG12' THEN 2 WHEN 'PG15' THEN 3 WHEN 'R' THEN 4 ELSE -1 END) >
  (CASE NEW.rating WHEN 'G' THEN 0 WHEN 'P' THEN 1 WHEN 'PG12' THEN 2 WHEN 'PG15' THEN 3 WHEN 'R' THEN 4 ELSE -1 END))
BEGIN
  UPDATE cards SET rating = (SELECT rating FROM review_rating_floors WHERE card_id = NEW.id) WHERE id = NEW.id;
END;

CREATE TRIGGER review_flip_closed AFTER UPDATE OF status ON review_submissions
WHEN OLD.status='pending' AND NEW.status IN ('rejected','superseded') AND NEW.flip_of IS NOT NULL
BEGIN
 DELETE FROM card_update_events WHERE state='reserved' AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id);
 UPDATE hosting_versions SET submission_id=NEW.flip_of, state='rejected' WHERE submission_id=NEW.id;
END;

CREATE TRIGGER community_review_result AFTER UPDATE OF status ON review_submissions
 WHEN OLD.status='pending' AND NEW.status IN ('approved','rejected') AND NEW.reopen_of IS NULL
  AND NOT (NEW.flip_of IS NOT NULL AND NEW.status='rejected') BEGIN
 INSERT OR IGNORE INTO community_awards(member_id,badge,source,created_at)
 SELECT o.member_id,'first_work',o.work_id,NEW.decided_at FROM community_card_owners o
 WHERE o.card_id=NEW.card_id AND o.member_id IS NOT NULL AND NEW.status='approved';
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,card_id,extra)
 SELECT 'review:'||NEW.id,o.member_id,'review_result',
  CASE WHEN EXISTS(SELECT 1 FROM hosting_versions v WHERE v.submission_id=NEW.id)
        AND (NEW.status='rejected' OR (NEW.status='approved' AND NEW.approve_suggestions IS NOT NULL))
       THEN '/mine/reviews/'||NEW.id ELSE '/mine' END,
  NEW.decided_at,NEW.card_id,
  CASE WHEN NEW.status='rejected' AND NEW.reject_reasons IS NOT NULL
   THEN json_object('status',NEW.status,'kind',NEW.kind,'reasons',json(NEW.reject_reasons))
   WHEN NEW.status='approved' AND NEW.approve_suggestions IS NOT NULL
   THEN json_object('status',NEW.status,'kind',NEW.kind,'suggestions',json(NEW.approve_suggestions))
   ELSE json_object('status',NEW.status,'kind',NEW.kind,'note',NULLIF(substr(trim(NEW.note),1,500),'')) END
 FROM community_card_owners o WHERE o.card_id=NEW.card_id AND o.member_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM community_preferences p WHERE p.member_id=o.member_id AND p.notifications=0);
END;

CREATE TRIGGER cover_sensitive_board_revision
AFTER UPDATE OF cover_author_sensitive, cover_review_sensitive ON card_numbers
WHEN (OLD.cover_author_sensitive OR OLD.cover_review_sensitive) <> (NEW.cover_author_sensitive OR NEW.cover_review_sensitive)
 AND EXISTS (SELECT 1 FROM cards WHERE id=NEW.num AND status='approved')
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER card_quality_score_insert AFTER INSERT ON card_scores BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16))) WHERE id=NEW.card_id;
END;

CREATE TRIGGER card_quality_score_update AFTER UPDATE OF score ON card_scores
WHEN OLD.score<>NEW.score BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16))) WHERE id=NEW.card_id;
END;

CREATE TRIGGER card_quality_score_delete AFTER DELETE ON card_scores BEGIN
  UPDATE cards SET score_revision=lower(hex(randomblob(16))) WHERE id=OLD.card_id;
END;

CREATE TRIGGER review_stamp_author_withdrawal_guard
BEFORE INSERT ON review_stamps
WHEN EXISTS (SELECT 1 FROM review_author_withdrawals WHERE submission_id=NEW.submission_id)
BEGIN
  SELECT RAISE(ABORT,'review_withdrawal_blocked');
END;

CREATE TRIGGER community_weekly_limit BEFORE INSERT ON card_registrations
WHEN NEW.pack_id IS NULL AND
 (SELECT COUNT(DISTINCT u.work_key) FROM community_registration_usage u
  WHERE u.pack_id IS NULL
   AND u.registered_at >= ((NEW.registered_at-345600000)/604800000)*604800000+345600000
   AND u.registered_at < ((NEW.registered_at-345600000)/604800000)*604800000+950400000
   AND (
    u.member_id=COALESCE(
     (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
     (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
    OR (
     EXISTS (
      SELECT 1 FROM quota_device_policy p
      WHERE p.id=1 AND p.effective_at IS NOT NULL AND NEW.registered_at >= p.effective_at
       AND (p.scope='all' OR EXISTS (
        SELECT 1 FROM card_reward_campaigns k
        WHERE k.status='active' AND k.starts_at<=NEW.registered_at AND k.ends_at>NEW.registered_at))
     )
     AND NOT EXISTS (
      SELECT 1 FROM quota_device_exemptions ex
      WHERE ex.member_id=COALESCE(
       (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
       (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
       AND ex.revoked_at IS NULL
     )
     AND NOT EXISTS (
      SELECT 1 FROM quota_device_exemptions ex2
      WHERE ex2.member_id=u.member_id AND ex2.revoked_at IS NULL
     )
     AND (
      (NEW.device_hash IS NOT NULL AND (
       u.device_hash=NEW.device_hash
       OR EXISTS (SELECT 1 FROM reward_devices rd WHERE rd.device_hash=NEW.device_hash AND rd.member_id=u.member_id)
      ))
      OR (u.device_hash IS NOT NULL AND EXISTS (
       SELECT 1 FROM reward_devices myd
       WHERE myd.member_id=COALESCE(
        (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
        (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
        AND myd.device_hash=u.device_hash
      ))
      OR EXISTS (
       SELECT 1 FROM reward_devices myd
       JOIN reward_devices otd ON otd.device_hash=myd.device_hash
       WHERE myd.member_id=COALESCE(
        (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
        (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
        AND otd.member_id=u.member_id
      )
     )
    )
   )
 ) >= COALESCE((SELECT MAX(CASE WHEN NEW.registered_at >= tier_starts_at THEN tier_weekly_limit ELSE weekly_limit END) FROM card_reward_campaigns WHERE status='active' AND starts_at<=NEW.registered_at AND ends_at>NEW.registered_at), 3)
 AND NOT EXISTS (
  SELECT 1 FROM community_registration_usage u2
  WHERE u2.member_id=COALESCE(
    (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
    (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
  AND u2.work_key=COALESCE((SELECT w.source_provider||':'||w.source_role_id FROM work_copies cp JOIN works w ON w.id=cp.work_id WHERE cp.provider=NEW.provider AND cp.role_id=NEW.source_role_id),NEW.provider||':'||NEW.source_role_id)
  AND u2.registered_at >= ((NEW.registered_at-345600000)/604800000)*604800000+345600000
  AND u2.registered_at < ((NEW.registered_at-345600000)/604800000)*604800000+950400000
 )
BEGIN
 SELECT RAISE(ABORT,'weekly_quota_exceeded');
END;

CREATE TRIGGER catalog_count_card_create AFTER INSERT ON cards
WHEN NEW.provider IN ('harbor','arkolink') AND NEW.status = 'approved'
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (NEW.id);
END;

CREATE TRIGGER catalog_count_card_change
AFTER UPDATE OF provider, source_role_id, author_num_id, status, board_hidden, public_blocked, approved_hosted_role_id, zone, rating, tags ON cards
WHEN ((OLD.provider IN ('harbor','arkolink') AND OLD.status = 'approved') OR
      (NEW.provider IN ('harbor','arkolink') AND NEW.status = 'approved'))
 AND (OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id
   OR OLD.author_num_id IS NOT NEW.author_num_id OR OLD.status IS NOT NEW.status
   OR OLD.board_hidden IS NOT NEW.board_hidden OR OLD.public_blocked IS NOT NEW.public_blocked
   OR OLD.approved_hosted_role_id IS NOT NEW.approved_hosted_role_id
   OR OLD.zone IS NOT NEW.zone OR OLD.rating IS NOT NEW.rating OR OLD.tags IS NOT NEW.tags)
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (NEW.id);
END;

CREATE TRIGGER catalog_count_card_remove AFTER DELETE ON cards
WHEN OLD.provider IN ('harbor','arkolink') AND OLD.status = 'approved'
BEGIN
  INSERT INTO catalog_count_outbox(card_id) VALUES (OLD.id);
END;

CREATE TRIGGER catalog_count_policy_create AFTER INSERT ON managed_work_access
WHEN NEW.provider IN ('harbor','arkolink')
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = NEW.provider AND source_role_id = NEW.source_role_id AND status = 'approved';
END;

CREATE TRIGGER catalog_count_policy_change
AFTER UPDATE OF provider, source_role_id, access, epoch, restriction, approved_role_id, sync_state, moderation_revision, confirmed_moderation_revision ON managed_work_access
WHEN OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id
  OR OLD.access IS NOT NEW.access OR OLD.epoch IS NOT NEW.epoch OR OLD.restriction IS NOT NEW.restriction
  OR OLD.approved_role_id IS NOT NEW.approved_role_id OR OLD.sync_state IS NOT NEW.sync_state
  OR OLD.moderation_revision IS NOT NEW.moderation_revision
  OR OLD.confirmed_moderation_revision IS NOT NEW.confirmed_moderation_revision
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE NEW.provider IN ('harbor','arkolink') AND provider = NEW.provider
    AND source_role_id = NEW.source_role_id AND status = 'approved';
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE OLD.provider IN ('harbor','arkolink') AND provider = OLD.provider
    AND source_role_id = OLD.source_role_id AND status = 'approved'
    AND (OLD.provider IS NOT NEW.provider OR OLD.source_role_id IS NOT NEW.source_role_id);
END;

CREATE TRIGGER catalog_count_policy_remove AFTER DELETE ON managed_work_access
WHEN OLD.provider IN ('harbor','arkolink')
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = OLD.provider AND source_role_id = OLD.source_role_id AND status = 'approved';
END;

CREATE TRIGGER catalog_count_copy_create AFTER INSERT ON work_copies
WHEN NEW.provider IN ('harbor','arkolink') AND NEW.role_id IS NOT NULL
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = NEW.provider AND source_role_id = NEW.role_id AND status = 'approved';
END;

CREATE TRIGGER catalog_count_copy_change AFTER UPDATE OF provider, role_id ON work_copies
WHEN OLD.provider IS NOT NEW.provider OR OLD.role_id IS NOT NEW.role_id
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE OLD.provider IN ('harbor','arkolink') AND provider = OLD.provider
    AND source_role_id = OLD.role_id AND status = 'approved';
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE NEW.provider IN ('harbor','arkolink') AND provider = NEW.provider
    AND source_role_id = NEW.role_id AND status = 'approved';
END;

CREATE TRIGGER catalog_count_copy_remove AFTER DELETE ON work_copies
WHEN OLD.provider IN ('harbor','arkolink') AND OLD.role_id IS NOT NULL
BEGIN
  INSERT INTO catalog_count_outbox(card_id)
  SELECT id FROM cards WHERE provider = OLD.provider AND source_role_id = OLD.role_id AND status = 'approved';
END;

CREATE TRIGGER review_public_reopen_stale AFTER UPDATE OF approved_version_id, reviewed_hash ON cards
WHEN NEW.approved_version_id IS NOT OLD.approved_version_id OR NEW.reviewed_hash IS NOT OLD.reviewed_hash
BEGIN
 UPDATE review_submissions SET status='superseded',claimed_by=NULL,claimed_at=NULL,claim_generation='',decided_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
 WHERE card_id=NEW.id AND status='pending' AND reopen_of='public-card';
 DELETE FROM review_snapshots WHERE submission_id IN (
  SELECT id FROM review_submissions WHERE card_id=NEW.id AND status='superseded' AND reopen_of='public-card'
 );
END;

CREATE TRIGGER cover_alternate_draft_ref
AFTER UPDATE OF cover_alternate_key ON card_numbers
WHEN OLD.cover_alternate_key IS NOT NEW.cover_alternate_key
BEGIN
  DELETE FROM avatar_cleanup WHERE key='alternate-covers/'||NEW.cover_alternate_key;
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT 'alternate-covers/'||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE OLD.cover_alternate_key IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END;

CREATE TRIGGER cover_alternate_version_ref
AFTER UPDATE OF cover_alternate_key ON hosting_versions
WHEN OLD.cover_alternate_key IS NOT NEW.cover_alternate_key
BEGIN
  DELETE FROM avatar_cleanup WHERE key='alternate-covers/'||NEW.cover_alternate_key;
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT 'alternate-covers/'||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE OLD.cover_alternate_key IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM card_numbers WHERE cover_alternate_key=OLD.cover_alternate_key)
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END;

CREATE TRIGGER cover_alternate_version_removed
AFTER DELETE ON hosting_versions
WHEN OLD.cover_alternate_key IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO avatar_cleanup(key,delete_after)
  SELECT 'alternate-covers/'||OLD.cover_alternate_key, unixepoch()*1000+3600000
  WHERE NOT EXISTS (SELECT 1 FROM card_numbers WHERE cover_alternate_key=OLD.cover_alternate_key)
   AND NOT EXISTS (SELECT 1 FROM hosting_versions WHERE cover_alternate_key=OLD.cover_alternate_key);
END;

CREATE TRIGGER cover_alternate_board_revision
AFTER UPDATE OF cover_alternate_enabled, cover_alternate_key ON card_numbers
WHEN (OLD.cover_alternate_enabled<>NEW.cover_alternate_enabled
   OR (NEW.cover_alternate_enabled=1 AND OLD.cover_alternate_key IS NOT NEW.cover_alternate_key))
 AND (OLD.cover_author_sensitive OR OLD.cover_review_sensitive) = (NEW.cover_author_sensitive OR NEW.cover_review_sensitive)
 AND EXISTS (SELECT 1 FROM cards WHERE id=NEW.num AND status='approved')
BEGIN
  UPDATE moderation_clock SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER apply_cover_tag_rule
AFTER INSERT ON cover_tag_rule_rollout
BEGIN
  SELECT CASE WHEN COUNT(*)<>NEW.expected_cards OR COUNT(DISTINCT a.member_id)<>NEW.expected_authors
    OR COUNT(m.id)<>COUNT(*) THEN RAISE(ABORT, 'cover_tag_rule_count_changed') END
  FROM cover_tag_rule_affected a LEFT JOIN members m ON m.id=a.member_id AND m.account_class='normal';

  INSERT INTO community_notifications(event_key,member_id,kind,path,created_at,extra,delivered,push_at,card_id)
  SELECT 'cover-tag-rule-v1:'||member_id,member_id,'cover_tag_rule',
    CASE WHEN COUNT(*)=1 THEN '/cards/'||MIN(card_id)||'/edit' ELSE '/mine' END,
    NEW.applied_at,
    json_object('count',COUNT(*)),
    1,NEW.applied_at,CASE WHEN COUNT(*)=1 THEN MIN(card_id) END
  FROM cover_tag_rule_affected GROUP BY member_id;

  UPDATE card_numbers SET cover_author_sensitive=0 WHERE num IN (SELECT card_id FROM cover_tag_rule_affected);
  INSERT INTO ops_metrics(metric,operation,outcome,value)
  VALUES ('cover_alternate','migration','clear',NEW.expected_cards)
  ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+excluded.value;
END;

CREATE TRIGGER draft_transfer_hold_originality_prints_delete BEFORE DELETE ON originality_prints
WHEN EXISTS (
  SELECT 1 FROM originality_texts t
  WHERE t.id=OLD.text_id AND EXISTS (
    SELECT 1 FROM draft_transfer_gate_nodes
    WHERE node IN ('s:'||t.submission_id,'c:'||t.card_id)
  )
)
BEGIN
  SELECT RAISE(ABORT,'draft_transfer_held');
END;

CREATE TRIGGER work_publication_queue_retry AFTER INSERT ON work_review_decisions
BEGIN
  UPDATE work_publication_permits SET recovery_activity_at=NEW.decided_at
  WHERE state='prepared' AND recovery_activity_at IS NULL AND version_id IN (
    SELECT version_id FROM hosting_versions WHERE submission_id=NEW.submission_id AND state='pending'
  );
END;

INSERT INTO __provider_schema_guard SELECT (NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check));

DROP TABLE __provider_schema_guard;

PRAGMA defer_foreign_keys = OFF;
