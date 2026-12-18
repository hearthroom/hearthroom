-- An absent key is locked, including for existing accounts.
ALTER TABLE members ADD COLUMN unlocked_tags TEXT NOT NULL DEFAULT '{}';
