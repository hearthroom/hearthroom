-- Multiplayer report & block tables (2026-12-25-mp-report-block).
-- Reserved migration number: 0242 (assigned by release duty; 0240/0241 reserved by sibling branches).

-- Player-to-player blocks. Two-way indexes support both personal block list (capped, default 500)
-- and future stranger matchmaking exclusion without scanning unbounded reverse lists.
CREATE TABLE member_blocks (
 blocker_member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 blocked_member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL,
 block_id TEXT NOT NULL DEFAULT '',
 source TEXT NOT NULL DEFAULT 'profile' CHECK(source IN ('profile','room')),
 room_nickname TEXT NOT NULL DEFAULT '',
 room_avatar TEXT NOT NULL DEFAULT '',
 room_card_name TEXT NOT NULL DEFAULT '',
 PRIMARY KEY(blocker_member_id, blocked_member_id, source),
 CHECK(blocker_member_id <> blocked_member_id)
);
-- Covering index for both `listBlockedIds` and `listBlocks` pagination without TEMP B-TREE.
CREATE INDEX member_blocks_recent ON member_blocks(blocker_member_id, created_at DESC, blocked_member_id ASC, source ASC);
CREATE INDEX member_blocks_blocked ON member_blocks(blocked_member_id, blocker_member_id);
CREATE UNIQUE INDEX member_blocks_by_id ON member_blocks(blocker_member_id, block_id) WHERE block_id <> '';

-- Monotonic per-member revision for race-safe live `setMutes(accountKey, mutes, revision)` pushes to Room DO.
CREATE TABLE member_block_revisions (
 member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
 rev INTEGER NOT NULL DEFAULT 0
);

-- Allow test accounts to block other test accounts (for QA verification), while strictly forbidding
-- cross-class blocks (test <-> normal).
CREATE TRIGGER qa_member_blocks_insert BEFORE INSERT ON member_blocks
 WHEN (SELECT account_class FROM members WHERE id = NEW.blocker_member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.blocked_member_id)
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

CREATE TRIGGER qa_member_blocks_update BEFORE UPDATE ON member_blocks
 WHEN (SELECT account_class FROM members WHERE id = NEW.blocker_member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.blocked_member_id)
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

CREATE TRIGGER legacy_member_blocks_insert BEFORE INSERT ON member_blocks
 WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id IN (NEW.blocker_member_id, NEW.blocked_member_id))
 BEGIN SELECT RAISE(ABORT, 'legacy_account_retired'); END;

CREATE TRIGGER legacy_member_blocks_update BEFORE UPDATE ON member_blocks
 WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id IN (NEW.blocker_member_id, NEW.blocked_member_id))
 BEGIN SELECT RAISE(ABORT, 'legacy_account_retired'); END;

-- Room report groups: merges open reports targeting the same member in the same room.
CREATE TABLE room_report_groups (
 id TEXT PRIMARY KEY,
 room_code TEXT NOT NULL,
 target_member_id TEXT NOT NULL,
 target_account_class TEXT NOT NULL DEFAULT 'normal' CHECK(target_account_class IN ('normal','test')),
 card_id INTEGER,
 card_name TEXT NOT NULL DEFAULT '',
 card_version TEXT NOT NULL DEFAULT '',
 restricted INTEGER NOT NULL DEFAULT 0 CHECK(restricted IN (0,1)),
 room_ended_at INTEGER,
 created_at INTEGER NOT NULL,
 due_at INTEGER NOT NULL,
 count INTEGER NOT NULL DEFAULT 0,
 revision INTEGER NOT NULL DEFAULT 0,
 assigned_to TEXT,
 claimed_at INTEGER,
 closed_at INTEGER,
 result TEXT CHECK(result IN ('upheld','dismissed')),
 disposition TEXT CHECK(disposition IN ('none','room_mute_1h','room_mute_6h','room_mute_1d','room_mute_3d','room_mute_7d')),
 internal_note TEXT,
 operation_id TEXT,
 evidence_purged_at INTEGER
);
CREATE UNIQUE INDEX room_report_groups_open_target ON room_report_groups(room_code, target_member_id) WHERE closed_at IS NULL;
CREATE INDEX room_report_groups_open_due ON room_report_groups(due_at ASC, created_at ASC) WHERE closed_at IS NULL;
CREATE INDEX room_report_groups_closed ON room_report_groups(closed_at DESC, id) WHERE closed_at IS NOT NULL;
CREATE INDEX room_report_groups_closed_unpurged ON room_report_groups(closed_at ASC) WHERE closed_at IS NOT NULL AND evidence_purged_at IS NULL;
CREATE INDEX room_report_groups_target ON room_report_groups(target_member_id, created_at DESC);

-- Durable participant snapshot per report group so bystander reviewer recusal survives
-- member_recent_rooms retention expiry (24-48h) across 72h SLA and Option 2 appeal hold.
CREATE TABLE room_report_group_participants (
 group_id TEXT NOT NULL REFERENCES room_report_groups(id) ON DELETE CASCADE,
 member_id TEXT NOT NULL,
 PRIMARY KEY(group_id, member_id)
);
CREATE INDEX room_report_group_participants_member ON room_report_group_participants(member_id, group_id);

-- Individual room reports. A reporter may append follow-up evidence (up to 3 snippets per room+target).
CREATE TABLE room_reports (
 id TEXT PRIMARY KEY,
 group_id TEXT NOT NULL REFERENCES room_report_groups(id),
 room_code TEXT NOT NULL,
 reporter_member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
 reporter_code TEXT NOT NULL,
 target_member_id TEXT NOT NULL,
 target_room_member_id TEXT NOT NULL,
 anchor_seq INTEGER,
 evidence_hash TEXT,
 reason TEXT NOT NULL CHECK(reason IN ('abuse','spam','other')),
 note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 300),
 operation_id TEXT NOT NULL,
 abusive_flag INTEGER NOT NULL DEFAULT 0 CHECK(abusive_flag IN (0,1)),
 created_at INTEGER NOT NULL,
 due_at INTEGER NOT NULL,
 closed_at INTEGER,
 UNIQUE(reporter_member_id, operation_id)
);
CREATE INDEX room_reports_group ON room_reports(group_id, created_at ASC, id ASC);
CREATE INDEX room_reports_mine ON room_reports(reporter_member_id, created_at DESC, id) WHERE reporter_member_id IS NOT NULL;
CREATE INDEX room_reports_room_target_reporter ON room_reports(room_code, target_member_id, reporter_member_id);
CREATE INDEX room_reports_room_reporter ON room_reports(room_code, reporter_member_id) WHERE reporter_member_id IS NOT NULL;
CREATE INDEX room_reports_closed_hash ON room_reports(room_code, target_member_id, reporter_member_id, evidence_hash) WHERE closed_at IS NOT NULL AND evidence_hash IS NOT NULL AND reporter_member_id IS NOT NULL;

CREATE TRIGGER qa_room_reports_insert BEFORE INSERT ON room_reports
 WHEN NEW.reporter_member_id IS NOT NULL
  AND (SELECT account_class FROM members WHERE id = NEW.reporter_member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.target_member_id)
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

CREATE TRIGGER qa_room_reports_update BEFORE UPDATE OF reporter_member_id, target_member_id ON room_reports
 WHEN NEW.reporter_member_id IS NOT NULL
  AND (SELECT account_class FROM members WHERE id = NEW.reporter_member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.target_member_id)
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

-- Isolated evidence snapshots so closure / expiry can purge verbatim messages while keeping case audit metadata.
CREATE TABLE room_report_evidence (
 report_id TEXT PRIMARY KEY REFERENCES room_reports(id) ON DELETE CASCADE,
 group_id TEXT NOT NULL REFERENCES room_report_groups(id),
 messages_json TEXT,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 purged_at INTEGER
);
CREATE INDEX room_report_evidence_group ON room_report_evidence(group_id, created_at ASC, report_id ASC);
CREATE INDEX room_report_evidence_expire ON room_report_evidence(expires_at) WHERE purged_at IS NULL;
CREATE INDEX room_report_evidence_created ON room_report_evidence(created_at) WHERE purged_at IS NULL;

-- Room-only sanctions (1h / 6h / 1d / 3d / 7d, owner 2026-12-25). Restricts multiplayer rooms only, never single-player card play.
CREATE TABLE room_mutes (
 member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
 duration TEXT NOT NULL CHECK(duration IN ('1h','6h','1d','3d','7d')),
 until INTEGER NOT NULL,
 reason TEXT NOT NULL,
 by_member_id TEXT NOT NULL,
 created_at INTEGER NOT NULL
);

-- Durable room-mute history so human reviewers see prior sanction count and last duration
-- (sanctions reversed/cleared via unmute set `cleared_at` and are excluded from active history).
CREATE TABLE room_mute_history (
 id TEXT PRIMARY KEY,
 member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 duration TEXT NOT NULL CHECK(duration IN ('1h','6h','1d','3d','7d')),
 until INTEGER NOT NULL,
 reason TEXT NOT NULL,
 by_member_id TEXT NOT NULL,
 group_id TEXT,
 created_at INTEGER NOT NULL,
 cleared_at INTEGER
);
CREATE INDEX room_mute_history_member ON room_mute_history(member_id, created_at DESC, id DESC) WHERE cleared_at IS NULL;

CREATE TRIGGER qa_room_mute_history_insert BEFORE INSERT ON room_mute_history
 WHEN (SELECT account_class FROM members WHERE id = NEW.member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.by_member_id)
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

CREATE TRIGGER qa_room_mutes_insert BEFORE INSERT ON room_mutes
 WHEN (SELECT account_class FROM members WHERE id = NEW.member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.by_member_id)
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

CREATE TRIGGER qa_room_mutes_update BEFORE UPDATE ON room_mutes
 WHEN (SELECT account_class FROM members WHERE id = NEW.member_id)
   <> (SELECT account_class FROM members WHERE id = NEW.by_member_id)
 BEGIN SELECT RAISE(ABORT, 'test_account_operation_not_allowed'); END;

CREATE TRIGGER legacy_room_mutes_insert BEFORE INSERT ON room_mutes
 WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id = NEW.member_id)
 BEGIN SELECT RAISE(ABORT, 'legacy_account_retired'); END;

CREATE TRIGGER legacy_room_mutes_update BEFORE UPDATE ON room_mutes
 WHEN EXISTS(SELECT 1 FROM legacy_account_fence WHERE member_id = NEW.member_id)
 BEGIN SELECT RAISE(ABORT, 'legacy_account_retired'); END;

-- Off-room reporting history (D-20261225-17 Rule 2): lets left/removed/post-end members find
-- reportable rooms within each room's frozen retention window without needing an active WS or ticket.
CREATE TABLE member_recent_rooms (
 member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
 room_code TEXT NOT NULL,
 card_id INTEGER,
 card_name TEXT NOT NULL DEFAULT '',
 room_member_id TEXT NOT NULL DEFAULT '',
 report_token TEXT NOT NULL DEFAULT '',
 room_nickname TEXT NOT NULL DEFAULT '',
 room_avatar TEXT NOT NULL DEFAULT '',
 joined_at INTEGER NOT NULL,
 ended_at INTEGER,
 report_until INTEGER,
 PRIMARY KEY(member_id, room_code)
);
CREATE INDEX member_recent_rooms_recent ON member_recent_rooms(member_id, joined_at DESC, room_code);
CREATE INDEX member_recent_rooms_room ON member_recent_rooms(room_code, member_id);
CREATE UNIQUE INDEX member_recent_rooms_report_token ON member_recent_rooms(room_code, report_token) WHERE report_token <> '';
CREATE INDEX member_recent_rooms_expire ON member_recent_rooms(report_until) WHERE report_until IS NOT NULL;

-- Multiplayer master feature gate (default OFF until full room-service wiring & launch signoff).
-- Follows 0228_card_events.sql pattern to extend feature_gates CHECK constraint cleanly;
-- drops & recreates 0239's trigger around the swap so SQLite trigger validation succeeds.
DROP TRIGGER IF EXISTS drop_ungated_game_before_approval;
CREATE TABLE feature_gates_next_rooms (
 feature TEXT PRIMARY KEY CHECK(feature IN ('games','events','rooms')),
 mode TEXT NOT NULL CHECK(mode IN ('off','group','on')),
 group_id TEXT REFERENCES test_groups(id),
 updated_at INTEGER NOT NULL,
 CHECK((mode = 'group') = (group_id IS NOT NULL))
) WITHOUT ROWID;
INSERT INTO feature_gates_next_rooms(feature, mode, group_id, updated_at) SELECT feature, mode, group_id, updated_at FROM feature_gates;
DROP TABLE feature_gates;
ALTER TABLE feature_gates_next_rooms RENAME TO feature_gates;
CREATE TRIGGER drop_ungated_game_before_approval BEFORE UPDATE OF status ON review_submissions
WHEN NEW.status='approved' AND OLD.status IS NOT 'approved' BEGIN
  UPDATE card_game_reviews SET status='none', generation=lower(hex(randomblob(16)))
  WHERE status='pending'
    AND version_id IN (SELECT version_id FROM hosting_versions WHERE submission_id=NEW.id)
    AND NOT EXISTS(SELECT 1 FROM hosting_versions v WHERE v.submission_id=NEW.id AND (
      EXISTS(SELECT 1 FROM feature_gates f WHERE f.feature='games' AND (f.mode='on' OR (f.mode='group' AND EXISTS(
        SELECT 1 FROM test_group_members t WHERE t.group_id=f.group_id AND t.member_id=v.member_id))))
      OR EXISTS(SELECT 1 FROM cards c WHERE c.id=v.card_id AND c.is_game=1)));
END;
INSERT OR IGNORE INTO test_groups (id, title, created_at) VALUES ('rooms-preview', '聯機房間預覽', 1798156800000);
INSERT OR IGNORE INTO feature_gates (feature, mode, group_id, updated_at) VALUES ('rooms', 'off', NULL, 1798156800000);
