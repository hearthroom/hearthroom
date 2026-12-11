-- Card report groups are independent of the card's lifetime.
CREATE TABLE card_report_groups (
 id TEXT PRIMARY KEY,
 card_id INTEGER NOT NULL,
 provider TEXT NOT NULL,
 source_role_id TEXT NOT NULL,
 author_num_id INTEGER NOT NULL,
 names TEXT NOT NULL,
 restricted INTEGER NOT NULL DEFAULT 0 CHECK(restricted IN (0,1)),
 created_at INTEGER NOT NULL,
 due_at INTEGER NOT NULL,
 priority INTEGER NOT NULL DEFAULT 0,
 count INTEGER NOT NULL DEFAULT 0,
 revision INTEGER NOT NULL DEFAULT 0,
 assigned_to TEXT,
 claimed_at INTEGER,
 closed_at INTEGER,
 result TEXT CHECK(result IN ('upheld','dismissed')),
 disposition TEXT,
 internal_note TEXT,
 public_message TEXT,
 operation_id TEXT
);
CREATE UNIQUE INDEX card_report_groups_open_card ON card_report_groups(card_id) WHERE closed_at IS NULL;
CREATE INDEX card_report_groups_open_due ON card_report_groups(due_at) WHERE closed_at IS NULL;
CREATE INDEX card_report_groups_open_assignee ON card_report_groups(assigned_to, created_at) WHERE closed_at IS NULL;
CREATE INDEX card_report_groups_closed ON card_report_groups(closed_at DESC, id) WHERE closed_at IS NOT NULL;
CREATE INDEX card_report_groups_card_history ON card_report_groups(card_id, created_at DESC);
CREATE INDEX card_report_disposition ON moderation_cases(card_number,created_by,created_at);

CREATE TABLE card_reports (
 id TEXT PRIMARY KEY,
 group_id TEXT NOT NULL REFERENCES card_report_groups(id),
 card_id INTEGER NOT NULL,
 reporter TEXT NOT NULL,
 operation_id TEXT NOT NULL,
 reporter_code TEXT NOT NULL,
 version TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('tags','copying','rating','cover','politics','other','minor')),
 note TEXT NOT NULL,
 source TEXT NOT NULL DEFAULT 'player' CHECK(source IN ('player')),
 created_at INTEGER NOT NULL,
 due_at INTEGER NOT NULL,
 closed_at INTEGER,
 overdue_at INTEGER,
 UNIQUE(reporter, operation_id),
 UNIQUE(reporter, card_id, version, reason)
);
CREATE INDEX card_reports_mine ON card_reports(reporter, created_at DESC, id);
CREATE INDEX card_reports_group ON card_reports(group_id, reason, reporter, created_at);
CREATE INDEX card_reports_overdue ON card_reports(due_at) WHERE closed_at IS NULL AND overdue_at IS NULL;
CREATE TABLE card_report_sla (reason TEXT PRIMARY KEY, hours INTEGER NOT NULL CHECK(hours BETWEEN 1 AND 720));
INSERT INTO card_report_sla VALUES ('minor',12),('other',72);

CREATE TABLE card_report_alerts (
 group_id TEXT PRIMARY KEY REFERENCES card_report_groups(id),
 next_at INTEGER NOT NULL,
 sent_at INTEGER
);
CREATE INDEX card_report_alerts_ready ON card_report_alerts(next_at) WHERE sent_at IS NULL;

CREATE TRIGGER card_report_receipt AFTER INSERT ON card_reports BEGIN
 UPDATE card_report_groups SET revision=revision+1, count=count+1, due_at=MIN(due_at,NEW.due_at),
   priority=MAX(priority,NEW.reason='minor') WHERE id=NEW.group_id;
 INSERT INTO audit_log(id,subject_kind,subject_id,actor_member_id,actor_kind,action,operation_id,created_at)
 VALUES(lower(hex(randomblob(16))),'card_report',NEW.group_id,NEW.reporter,'human','received',NEW.id,NEW.created_at);
 INSERT INTO ops_metrics(metric,operation,outcome,value) VALUES('card_reports',NEW.reason,'created',1)
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
 INSERT OR IGNORE INTO card_report_alerts(group_id,next_at)
 SELECT NEW.group_id,NEW.created_at WHERE NEW.reason='minor';
END;

CREATE TRIGGER card_report_late AFTER UPDATE OF overdue_at ON card_reports
WHEN NEW.overdue_at IS NOT NULL AND OLD.overdue_at IS NULL BEGIN
 INSERT INTO ops_metrics(metric,operation,outcome,value) VALUES('card_reports',NEW.reason,'overdue',1)
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
END;

CREATE TRIGGER card_report_group_closed AFTER UPDATE OF closed_at ON card_report_groups
WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL BEGIN
 INSERT INTO audit_log(id,subject_kind,subject_id,actor_member_id,actor_kind,action,operation_id,created_at,after_json)
 VALUES(lower(hex(randomblob(16))),'card_report',NEW.id,NEW.assigned_to,'human','closed',NEW.operation_id,NEW.closed_at,
        json_object('result',NEW.result,'disposition',NEW.disposition));
 INSERT INTO ops_metrics(metric,operation,outcome,value)
 SELECT 'card_reports',reason,'closed',COUNT(*) FROM card_reports WHERE group_id=NEW.id GROUP BY reason
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+excluded.value;
 UPDATE card_reports SET closed_at=NEW.closed_at, overdue_at=IIF(due_at<=NEW.closed_at,COALESCE(overdue_at,NEW.closed_at),NULL)
 WHERE group_id=NEW.id;
 INSERT OR IGNORE INTO community_notifications(event_key,member_id,kind,path,created_at,extra,delivered)
 SELECT 'card-report:'||NEW.id||':'||reporter,reporter,'card_report_result','/mine/reports',NEW.closed_at,json_object('result',NEW.result),1
 FROM card_reports WHERE group_id=NEW.id GROUP BY reporter;
END;
