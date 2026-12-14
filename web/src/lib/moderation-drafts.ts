import { shallowReactive } from "vue";
import type { LookupValue } from "@/components/LookupField.vue";
import type { CardReportResult } from "../../../shared/card-reports";

export interface Draft {
  reason?: string;
  action?: string;
  tags?: string;
  fandom?: LookupValue;
  board?: string;
  hours?: number;
  outcome?: CardReportResult | "";
  internal?: string;
  message?: string;
}
const storageKey = "hearthroom.moderation.drafts.v1";
const limit = 30;
const entries = shallowReactive(new Map<string, Draft>());
let owner = "";

export function clearModerationDrafts() {
  entries.clear();
  owner = "";
  try { sessionStorage.removeItem(storageKey); } catch { /* Memory only. */ }
}

export function draftStore(identity: string) {
  if (owner && owner !== identity) clearModerationDrafts();
  if (!owner) {
    owner = identity;
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      if (saved?.owner === owner && Array.isArray(saved.entries)) {
        for (const [key, draft] of saved.entries.slice(-limit)) entries.set(key, draft);
      } else sessionStorage.removeItem(storageKey);
    } catch { /* Storage may be blocked. */ }
  }
  return {
    get(key: string) { return identity === owner ? entries.get(key) : undefined; },
    put(key: string, draft?: Draft) {
      if (!key || !owner || owner !== identity) return;
      entries.delete(key);
      if (draft) entries.set(key, draft);
      if (entries.size > limit) entries.delete(entries.keys().next().value!);
      try {
        sessionStorage.setItem(storageKey, JSON.stringify({owner, entries:[...entries]}));
      } catch {
        // A stale mirror must not resurrect a submitted draft after a reload.
        try { sessionStorage.removeItem(storageKey); } catch { /* Memory only. */ }
      }
    },
  };
}
