-- Seek mature paid-invite crossings in award order without scanning other members.
CREATE INDEX badge_qualifications_paid_invites_100
ON badge_qualifications(paid_invites_100_at, member_id)
WHERE paid_invites_100_at IS NOT NULL AND paid_invites >= 100;
