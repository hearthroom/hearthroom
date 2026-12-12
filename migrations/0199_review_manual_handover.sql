-- NULL keeps the submission in its normal queue. A non-NULL claim generation
-- identifies the active handover and its audit receipt for this submission.
ALTER TABLE review_submissions ADD COLUMN manual_review_id TEXT;

-- The same first-review classification as NEW_CARD in src/review.ts.
-- Use the insert of the unique event so retries and deferred publication
-- account for each effective decision once.
CREATE TRIGGER review_new_card_route_metric AFTER INSERT ON review_events
WHEN NEW.action IN ('review_ai_handover','review_manual_handover','first_decision')
BEGIN
 INSERT INTO ops_metrics(metric,operation,outcome,value)
 SELECT 'review_new_card_route','route',
   CASE NEW.action WHEN 'review_ai_handover' THEN 'ai_handover' WHEN 'review_manual_handover' THEN 'manual' ELSE NEW.to_state END,1
 FROM review_submissions s WHERE s.id=NEW.submission_id AND s.kind='first' AND s.reopen_of IS NULL AND s.flip_of IS NULL
 AND NOT EXISTS(
   SELECT 1 FROM review_submissions p INDEXED BY idx_submissions_card
   WHERE p.card_id=s.card_id AND p.status IN ('approved','rejected') AND p.reopen_of IS NULL
   AND (p.flip_of IS NULL OR p.status='approved' OR EXISTS(
     SELECT 1 FROM review_corrections fx WHERE fx.submission_id=p.id AND fx.state='complete'))
   AND NOT EXISTS(SELECT 1 FROM review_submissions pf WHERE pf.flip_of=p.id AND
     (pf.status='approved' OR EXISTS(SELECT 1 FROM review_corrections fx WHERE fx.submission_id=pf.id AND fx.state='complete')))
   AND (p.submitted_at<s.submitted_at OR (p.submitted_at=s.submitted_at AND p.rowid<s.rowid))
 )
 ON CONFLICT(metric,operation,outcome) DO UPDATE SET value=value+1;
END;
