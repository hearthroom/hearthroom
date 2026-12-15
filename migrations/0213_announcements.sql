CREATE TABLE announcements (
  id TEXT PRIMARY KEY NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('news','models')),
  audience TEXT NOT NULL CHECK(audience IN ('everyone','members','list')),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER CHECK(ends_at IS NULL OR ends_at>starts_at),
  popup INTEGER NOT NULL DEFAULT 0 CHECK(popup IN (0,1)),
  popup_until INTEGER,
  content TEXT NOT NULL CHECK(json_valid(content)),
  targets TEXT,
  published_at INTEGER NOT NULL DEFAULT (unixepoch()*1000)
);
CREATE INDEX announcements_start ON announcements(starts_at DESC,id DESC);
CREATE INDEX announcements_popup ON announcements(starts_at) WHERE popup=1;
CREATE TABLE announcement_targets (
  announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  PRIMARY KEY(announcement_id,member_id)
) WITHOUT ROWID;
CREATE TABLE announcement_reads (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  read_at INTEGER NOT NULL,
  PRIMARY KEY(member_id,announcement_id)
) WITHOUT ROWID;

-- Resolve public handles once, in the same statement as the publish. No partial delivery.
CREATE TRIGGER announcement_delivery AFTER INSERT ON announcements BEGIN
  INSERT INTO announcement_targets(announcement_id, member_id)
    SELECT NEW.id, (SELECT id FROM members WHERE handle=t.value)
    FROM json_each(NEW.targets) t WHERE NEW.audience='list';
  SELECT CASE WHEN NEW.audience='list' AND NOT EXISTS
    (SELECT 1 FROM announcement_targets WHERE announcement_id=NEW.id)
    THEN RAISE(ABORT,'missing recipients') END;
  UPDATE announcements SET targets=NULL WHERE id=NEW.id AND targets IS NOT NULL;
  -- A scheduled successor supersedes its predecessor at start, never resurrecting it on expiry.
  UPDATE announcements SET popup_until=NEW.starts_at
    WHERE NEW.popup=1 AND popup=1 AND id<>NEW.id AND starts_at<=NEW.starts_at
      AND (ends_at IS NULL OR ends_at>NEW.starts_at) AND (popup_until IS NULL OR popup_until>NEW.starts_at);
  UPDATE announcements SET popup_until=(SELECT min(starts_at) FROM announcements WHERE popup=1 AND starts_at>NEW.starts_at)
    WHERE NEW.popup=1 AND id=NEW.id;
END;
