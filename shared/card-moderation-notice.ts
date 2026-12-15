export const CARD_MODERATION_ACTIONS = [
  'made_private', 'deleted', 'restored_private', 'migrated_private',
  'suspend', 'delist', 'restore_listing', 'restore_public',
  'tags', 'fandom', 'rating', 'rating_floor', 'cover_mark', 'cover_clear',
  'compensation', 'review_metadata', 'provider_takedown', 'provider_restore',
] as const;

export type CardModerationAction = typeof CARD_MODERATION_ACTIONS[number];

export function isCardModerationAction(value: unknown): value is CardModerationAction {
  return typeof value === 'string' && (CARD_MODERATION_ACTIONS as readonly string[]).includes(value);
}

export const PROVIDER_TAKEDOWN_REASONS = [
  'illegal', 'minor_safety', 'sexual', 'violence', 'harassment', 'copyright', 'spam', 'other',
] as const;
