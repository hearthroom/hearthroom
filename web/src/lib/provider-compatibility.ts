import { CURRENT_PROVIDER_ID } from '../../../shared/provider-id';

let previousProvider: string | undefined;
let browserGrantBridge = false;

export function configureProviderCompatibility(namespace: unknown, bridge: unknown): void {
  previousProvider = typeof namespace === 'string' && namespace !== CURRENT_PROVIDER_ID
    && namespace !== 'retired' && /^[a-z][a-z0-9_-]{1,31}$/.test(namespace)
    ? namespace : undefined;
  browserGrantBridge = !!previousProvider && bridge === true;
}

export function previousProviderNamespace(): string | undefined {
  return previousProvider;
}

export function hasBrowserGrantBridge(): boolean {
  return browserGrantBridge;
}

/** Use current keys for writes and preserve the original receipt until it can be copied or settled. */
export function providerReceiptStorage(keyOf: (namespace: string) => string, companions: readonly string[] = []) {
  const key = keyOf(CURRENT_PROVIDER_ID);
  const oldKey = previousProvider ? keyOf(previousProvider) : undefined;
  const suffixes = [...companions, ''];
  let original: string | null = null;

  function clearPrevious() {
    if (oldKey && original !== null && localStorage.getItem(oldKey) === original) {
      for (const suffix of suffixes) localStorage.removeItem(oldKey + suffix);
    }
  }

  try {
    if (oldKey) {
      const current = localStorage.getItem(key);
      const previous = localStorage.getItem(oldKey);
      if (previous !== null && (current === null || current === previous)) {
        original = previous;
        const entries = suffixes.map(suffix => [suffix, localStorage.getItem(oldKey + suffix)] as const);
        for (const [suffix, value] of entries) {
          if (value !== null && localStorage.getItem(key + suffix) === null) localStorage.setItem(key + suffix, value);
        }
        if (entries.every(([suffix, value]) => value === null || localStorage.getItem(key + suffix) === value)) clearPrevious();
      }
    }
  } catch { /* The previous record remains available if copying fails. */ }

  return {
    key,
    read(suffix = ''): string | null {
      try {
        const current = localStorage.getItem(key + suffix);
        if (current !== null || !oldKey || original === null || localStorage.getItem(oldKey) !== original) return current;
        const primary = localStorage.getItem(key);
        return primary === null || primary === original ? localStorage.getItem(oldKey + suffix) : null;
      } catch { return null; }
    },
    clear() {
      try {
        clearPrevious();
        for (const suffix of suffixes) localStorage.removeItem(key + suffix);
      } catch { /* Local storage may be unavailable. */ }
    },
  };
}
