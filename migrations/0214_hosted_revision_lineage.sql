-- Historical revisions participate even after retirement. Keep conflicting
-- mappings visible to the ownership check, which rejects ambiguous works.
CREATE INDEX hosting_versions_lineage ON hosting_versions(provider, hosted_revision_id, work_id)
 WHERE hosted_revision_id IS NOT NULL;
