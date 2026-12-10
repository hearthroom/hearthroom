-- Only fast_track_check events with source=ineligible_duplicate carry this snapshot.
-- The comparison card and ratio belong to the reviewer projection, not the author's result.
ALTER TABLE review_events ADD COLUMN duplicate_match TEXT;
