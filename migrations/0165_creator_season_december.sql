-- 十二月創作季：保留同一期進度、原有點數池與既有發放。新規則起於台北 12/01 00:00。
ALTER TABLE card_reward_campaigns ADD COLUMN tier_starts_at INTEGER
  CHECK(tier_starts_at IS NULL OR (tier_starts_at >= starts_at AND tier_starts_at < ends_at));
ALTER TABLE card_reward_campaigns ADD COLUMN tier_weekly_limit INTEGER
  CHECK((tier_starts_at IS NULL AND tier_weekly_limit IS NULL) OR (tier_starts_at IS NOT NULL AND tier_weekly_limit IS NOT NULL AND tier_weekly_limit BETWEEN 1 AND 100));
ALTER TABLE card_reward_campaigns ADD COLUMN no_worldbook_discount INTEGER
  CHECK((tier_starts_at IS NULL AND no_worldbook_discount IS NULL) OR (tier_starts_at IS NOT NULL AND no_worldbook_discount IS NOT NULL AND no_worldbook_discount >= 0));
ALTER TABLE card_reward_campaigns ADD COLUMN no_regex_discount INTEGER
  CHECK((tier_starts_at IS NULL AND no_regex_discount IS NULL) OR (tier_starts_at IS NOT NULL AND no_regex_discount IS NOT NULL AND no_regex_discount >= 0 AND no_regex_discount + no_worldbook_discount < reward));

-- 只存啟用狀態，不複製封存內容。位元 1：世界書，位元 2：顯示規則。NULL 表示尚無封存證據。
ALTER TABLE review_submissions ADD COLUMN reward_features INTEGER CHECK(reward_features BETWEEN 0 AND 3);
ALTER TABLE card_rewards ADD COLUMN tier_aware INTEGER NOT NULL DEFAULT 0 CHECK(tier_aware IN (0, 1));

-- D1 遷移先於 Worker 部署。若舊 Worker 在生效後仍接到發獎請求，保留在待發放清單，
-- 絕不能以舊固定金額建立新紀錄。同 key 重試只做 UPDATE，仍走原有金額。
CREATE TRIGGER card_reward_tier_writer BEFORE INSERT ON card_rewards
WHEN NEW.tier_aware = 0 AND EXISTS (
 SELECT 1 FROM card_reward_campaigns k WHERE k.id = NEW.campaign_id AND NEW.created_at >= k.tier_starts_at
)
BEGIN
 SELECT RAISE(ABORT, 'card_reward_tier_writer_required');
END;

-- 同裝置計數、白名單、補充包及週起點沿用 0144。只切換額度來源。
DROP TRIGGER community_weekly_limit;
CREATE TRIGGER community_weekly_limit BEFORE INSERT ON card_registrations
WHEN NEW.pack_id IS NULL AND
 (SELECT COUNT(DISTINCT u.work_key) FROM community_registration_usage u
  WHERE u.pack_id IS NULL
   AND u.registered_at >= ((NEW.registered_at-345600000)/604800000)*604800000+345600000
   AND u.registered_at < ((NEW.registered_at-345600000)/604800000)*604800000+950400000
   AND (
    u.member_id=COALESCE(
     (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
     (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
    OR (
     EXISTS (
      SELECT 1 FROM quota_device_policy p
      WHERE p.id=1 AND p.effective_at IS NOT NULL AND NEW.registered_at >= p.effective_at
       AND (p.scope='all' OR EXISTS (
        SELECT 1 FROM card_reward_campaigns k
        WHERE k.status='active' AND k.starts_at<=NEW.registered_at AND k.ends_at>NEW.registered_at))
     )
     AND NOT EXISTS (
      SELECT 1 FROM quota_device_exemptions ex
      WHERE ex.member_id=COALESCE(
       (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
       (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
       AND ex.revoked_at IS NULL
     )
     AND NOT EXISTS (
      SELECT 1 FROM quota_device_exemptions ex2
      WHERE ex2.member_id=u.member_id AND ex2.revoked_at IS NULL
     )
     AND (
      (NEW.device_hash IS NOT NULL AND (
       u.device_hash=NEW.device_hash
       OR EXISTS (SELECT 1 FROM reward_devices rd WHERE rd.device_hash=NEW.device_hash AND rd.member_id=u.member_id)
      ))
      OR (u.device_hash IS NOT NULL AND EXISTS (
       SELECT 1 FROM reward_devices myd
       WHERE myd.member_id=COALESCE(
        (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
        (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
        AND myd.device_hash=u.device_hash
      ))
      OR EXISTS (
       SELECT 1 FROM reward_devices myd
       JOIN reward_devices otd ON otd.device_hash=myd.device_hash
       WHERE myd.member_id=COALESCE(
        (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
        (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
        AND otd.member_id=u.member_id
      )
     )
    )
   )
 ) >= COALESCE((SELECT MAX(CASE WHEN NEW.registered_at >= tier_starts_at THEN tier_weekly_limit ELSE weekly_limit END) FROM card_reward_campaigns WHERE status='active' AND starts_at<=NEW.registered_at AND ends_at>NEW.registered_at), 3)
 AND NOT EXISTS (
  SELECT 1 FROM community_registration_usage u2
  WHERE u2.member_id=COALESCE(
    (SELECT owner_member_id FROM member_connections WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)),
    (SELECT member_id FROM member_identities WHERE provider=NEW.provider AND external_id=CAST(NEW.author_num_id AS TEXT)))
  AND u2.work_key=COALESCE((SELECT w.source_provider||':'||w.source_role_id FROM work_copies cp JOIN works w ON w.id=cp.work_id WHERE cp.provider=NEW.provider AND cp.role_id=NEW.source_role_id),NEW.provider||':'||NEW.source_role_id)
  AND u2.registered_at >= ((NEW.registered_at-345600000)/604800000)*604800000+345600000
  AND u2.registered_at < ((NEW.registered_at-345600000)/604800000)*604800000+950400000
 )
BEGIN
 SELECT RAISE(ABORT,'weekly_quota_exceeded');
END;

INSERT INTO audit_log(id,subject_kind,subject_id,actor_member_id,actor_kind,action,reason,before_json,after_json,operation_id,created_at)
 SELECT 'creator-december-20261130','card_reward',id,NULL,'system','configure','Creator Season December rules',
 json_object('endsAt',ends_at,'weeklyLimit',weekly_limit,'reward',reward),
 json_object('endsAt',1798732800000,'tierStartsAt',1796054400000,'tierWeeklyLimit',3,'noWorldbookDiscount',5000,'noRegexDiscount',3000,'reward',reward),
 'creator-december-20261130',CAST(unixepoch('now') AS INTEGER)*1000
 FROM card_reward_campaigns WHERE id='creator-season-1' AND status='active' AND ends_at=1796054400000 AND weekly_limit=6 AND reward=20000 AND tier_starts_at IS NULL;
UPDATE card_reward_campaigns SET ends_at=1798732800000,tier_starts_at=1796054400000,tier_weekly_limit=3,no_worldbook_discount=5000,no_regex_discount=3000,
 updated_at=CAST(unixepoch('now') AS INTEGER)*1000
 WHERE id='creator-season-1' AND status='active' AND ends_at=1796054400000 AND weekly_limit=6 AND reward=20000 AND tier_starts_at IS NULL;
