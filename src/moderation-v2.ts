import type { Env } from './types';

// Only gates new commands. Recovery and persisted review floors survive rollback.
export function moderationV2Enabled(env: Pick<Env, 'MODERATION_V2_ENABLED'>): boolean {
  return env.MODERATION_V2_ENABLED === 'true';
}

// During a rollback "read-only" stops new proposals but still fences public caches.
export function moderationVisibilityEnabled(env: Pick<Env, 'MODERATION_V2_ENABLED'>): boolean {
  return moderationV2Enabled(env) || env.MODERATION_V2_ENABLED === 'read-only';
}
