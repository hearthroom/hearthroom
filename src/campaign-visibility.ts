// Public discovery only. Keep ended campaigns available to participants, reviewers, and payout logic.
export const HIDDEN_SHARE_CAMPAIGN = `(cmp.status = 'ended' AND EXISTS (
  SELECT 1 FROM community_settings
  WHERE key = 'hidden_share_campaign:' || cmp.slug AND value = 'true'
))`;

export const PUBLIC_SHARE_CAMPAIGN = `cmp.status <> 'draft' AND NOT ${HIDDEN_SHARE_CAMPAIGN}`;
