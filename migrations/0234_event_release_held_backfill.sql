-- Backfill for 0233: cards already in the release queue. Writes only queued cards.
UPDATE cards SET event_release_held = 1
WHERE id IN (SELECT card_id FROM card_event_release_queue) AND event_release_held = 0;
