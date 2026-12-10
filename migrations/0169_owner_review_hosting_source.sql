CREATE INDEX idx_owner_review_hosting_source
 ON hosting_versions(source_role_id,submission_id) WHERE submission_id IS NOT NULL;
