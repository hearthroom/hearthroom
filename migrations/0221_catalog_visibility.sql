-- idx_members_test_ids already covers the excluded member lookup (0125).
CREATE INDEX idx_managed_unlisted ON managed_work_access(provider,source_role_id)
WHERE access<>'public' OR restriction<>'none' OR sync_state<>'complete' OR moderation_revision<>confirmed_moderation_revision;

CREATE INDEX idx_cards_listed_heat ON cards(provider,zone,heat DESC,talk_num DESC,registered_at DESC)
WHERE status='approved' AND board_hidden=0 AND public_blocked=0 AND provider_public_blocked=0;
