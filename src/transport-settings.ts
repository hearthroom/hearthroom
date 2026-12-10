import type { Env } from './types';
import { previousProviderBinding } from './providers';

function credentialPair(clientId?: string, clientSecret?: string) {
  return clientId && clientSecret ? { client_id: clientId, client_secret: clientSecret } : undefined;
}

function previousCredentialPair(env: Env, capability: 'REWARDS' | 'CARD_REWARDS' | 'BADGES') {
  return credentialPair(
    previousProviderBinding(env, prefix => `${prefix}_${capability}_CLIENT_ID`),
    previousProviderBinding(env, prefix => `${prefix}_${capability}_CLIENT_SECRET`),
  );
}

// Each client is configured as a pair. While bindings are staged, use both
// values from the same set so a partially configured pair cannot interrupt service.
export function rewardReportingCredentials(env: Env) {
  return credentialPair(env.ARKOLINK_REWARDS_CLIENT_ID, env.ARKOLINK_REWARDS_CLIENT_SECRET)
    ?? previousCredentialPair(env, 'REWARDS');
}

export function cardRewardCredentials(env: Env) {
  return credentialPair(env.ARKOLINK_CARD_REWARDS_CLIENT_ID, env.ARKOLINK_CARD_REWARDS_CLIENT_SECRET)
    ?? previousCredentialPair(env, 'CARD_REWARDS');
}

export function cardRewardClientId(env: Env): string | undefined {
  return cardRewardCredentials(env)?.client_id ?? env.ARKOLINK_CARD_REWARDS_CLIENT_ID
    ?? previousProviderBinding(env, prefix => `${prefix}_CARD_REWARDS_CLIENT_ID`);
}

export function badgeStatsCredentials(env: Env) {
  return credentialPair(env.ARKOLINK_BADGES_CLIENT_ID, env.ARKOLINK_BADGES_CLIENT_SECRET)
    ?? previousCredentialPair(env, 'BADGES');
}

export function testAccountsEnabled(env: Env): boolean {
  return (env.TEST_ACCOUNTS_ENABLED ?? previousProviderBinding(env, prefix => `${prefix}_TEST_ACCOUNTS_ENABLED`)) === '1';
}
