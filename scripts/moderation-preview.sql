SELECT CASE
  WHEN m.provider<>'arkolink' OR c.id IS NULL OR c.public_blocked<>1
    OR c.provider_public_blocked<>0 OR m.board_hidden=1 OR d.card_id IS NOT NULL
    OR r.removed=1 OR l.card_id IS NOT NULL THEN 'independent_restriction'
  WHEN k.action IS NOT 'suspend' THEN 'case_mismatch'
  WHEN k.status='disputed' THEN 'disputed'
  WHEN v.hosted_revision_id IS NULL OR w.id IS NULL OR k.version_id IS NOT c.approved_version_id
    OR c.approved_hosted_role_id IS NOT v.hosted_revision_id THEN 'version_mismatch'
  WHEN EXISTS(SELECT 1 FROM review_submissions s WHERE s.card_id=c.id AND s.status='pending') THEN 'in_review'
  WHEN p.work_id IS NULL THEN 'unbound'
  WHEN p.sync_state<>'complete' OR p.moderation_revision<>p.confirmed_moderation_revision THEN 'syncing'
  WHEN p.work_id<>v.work_id THEN 'work_mismatch'
  WHEN p.access<>'public' THEN 'access_mismatch'
  WHEN p.restriction<>'suspended' THEN 'restriction_mismatch'
  WHEN p.approved_role_id IS NOT v.hosted_revision_id THEN 'approval_mismatch'
  WHEN c.status<>'approved' THEN 'status_mismatch'
  ELSE 'verify_provider'
END AS bucket, count(*) AS n
FROM moderation_state m
LEFT JOIN cards c USING(provider,source_role_id)
LEFT JOIN managed_work_access p USING(provider,source_role_id)
LEFT JOIN moderation_cases k ON k.provider=m.provider AND k.source_role_id=m.source_role_id
  AND k.status IN ('pending','disputed')
LEFT JOIN hosting_versions v ON v.version_id=k.version_id AND v.state='approved'
  AND v.card_id=c.id AND v.provider=m.provider AND v.source_role_id=m.source_role_id
LEFT JOIN works w ON w.id=v.work_id AND w.source_provider=m.provider
  AND w.source_role_id=m.source_role_id AND w.member_id=v.member_id AND w.member_id=k.author_member_id
LEFT JOIN reviewer_card_deletions d ON d.card_id=c.id AND d.state<>'restored'
LEFT JOIN permanent_card_removals r ON r.provider=m.provider AND r.source_role_id=m.source_role_id
LEFT JOIN landing_exclusions l ON l.card_id=c.id
WHERE m.public_blocked=1
GROUP BY 1
