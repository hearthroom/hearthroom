import { currentProvider, providerFromAlias, type ProviderId } from './provider';


/** A play URL chooses this game's service, never the community's signed-in identity. */
export function playProvider(raw: unknown): ProviderId {
  if (raw === undefined || raw === null || raw === '') return currentProvider();
  const provider = providerFromAlias(raw);
  if (provider) return provider;
  throw new Error('unknown_play_provider');
}
