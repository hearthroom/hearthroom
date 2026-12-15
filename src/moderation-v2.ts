import type { Env } from './types';

// Only gates new commands. Recovery and persisted review floors survive rollback.
export function moderationV2Enabled(env: Pick<Env, 'MODERATION_V2_ENABLED'>): boolean {
  return env.MODERATION_V2_ENABLED === 'true';
}
