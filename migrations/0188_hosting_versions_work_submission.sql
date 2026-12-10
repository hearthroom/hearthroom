-- Author edits find the work's review submissions without scanning every version.
CREATE INDEX idx_hosting_versions_work_submission ON hosting_versions(work_id, submission_id);
