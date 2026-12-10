import { env } from 'cloudflare:workers';
import { CURRENT_PROVIDER_ID, RETIRED_PROVIDER_ID } from '../shared/provider-id';
import type { Env } from './types';

export function previousProviderNamespace(bindings: Pick<Env, 'AUTH_PREVIOUS_PROVIDER_NAMESPACE'>): string | undefined {
  const value = bindings.AUTH_PREVIOUS_PROVIDER_NAMESPACE?.trim();
  if (value && value !== CURRENT_PROVIDER_ID && value !== RETIRED_PROVIDER_ID && /^[a-z][a-z0-9_-]{1,31}$/.test(value)) return value;
}

// One namespace per deployed Worker version keeps durable receipt hashes and
// payment deduplication keys stable across requests and scheduled jobs.
const deployment = env as Env;
export const PREVIOUS_PROVIDER_ID = previousProviderNamespace(deployment);
if (deployment.AUTH_PROVIDER_CUTOVER_REQUIRED === 'true' && !PREVIOUS_PROVIDER_ID) {
  throw new Error('Missing provider compatibility namespace');
}
const receiptNamespace = PREVIOUS_PROVIDER_ID ?? CURRENT_PROVIDER_ID;

export function isCurrentProviderAlias(value: unknown): boolean {
  return value === CURRENT_PROVIDER_ID || (PREVIOUS_PROVIDER_ID !== undefined && value === PREVIOUS_PROVIDER_ID);
}

export function providerReceiptNamespace(provider: string): string {
  return isCurrentProviderAlias(provider) ? receiptNamespace : provider;
}
