-- Include approvals that were durably recorded before the retry queue existed.
UPDATE work_publication_permits AS g SET recovery_activity_at=d.decided_at
FROM review_submissions s JOIN work_review_decisions d ON d.submission_id=s.id
JOIN hosting_versions v ON v.submission_id=s.id
WHERE g.version_id=v.version_id AND g.state='prepared' AND g.recovery_activity_at IS NULL
AND s.status='pending' AND v.state='pending';
