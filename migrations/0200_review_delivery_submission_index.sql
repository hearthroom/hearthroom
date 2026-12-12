-- 領取、轉人工和退回會重排通知。以送審單找通知，避免掃過其他單。
CREATE INDEX review_deliveries_submission ON review_deliveries(submission_id)
WHERE submission_id IS NOT NULL;
