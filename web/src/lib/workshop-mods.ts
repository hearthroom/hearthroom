export interface ModPack {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  defaultEnabled: boolean;
  residentChars: number;
}

export interface ConversationMod {
  workshopId: string;
  kind: "dlc" | "lorebook" | "universal" | "own";
  /** 玩家自己做的、沒有給作者看過也沒公開過。 */
  onlyMe?: boolean;
  name: string;
  coverUrl?: string;
  defaultAttached?: boolean;
  requiresAdultConfirmation?: boolean;
  status: "resident" | "triggered" | "disabled" | "removed";
  reason?: string;
  enabled: boolean;
  residentChars: number;
  packs?: ModPack[];
  packCount?: number;
  enabledPackCount?: number;
  packCatalogVersion?: string;
  scriptCanSwitchPacks?: boolean;
}

export interface ConversationMods {
  version: string;
  items: ConversationMod[];
  availableCount: number;
  triggeredCount: number;
  workshopClosed: boolean;
  /** 這場對話是試玩時才有：試玩的是哪一份擴充。從一般入口打開同一份存檔也會帶。 */
  trialWorkshopId?: string;
  canToggleTrialDlc?: boolean;
  openingName?: string;
  privateEntryCount: number;
  activePrivateEntryCount: number;
  autoAttached?: { id: string; count: number; name?: string };
}

export type ModAction =
  | { action: "toggle"; workshopId: string; enabled: boolean }
  | { action: "packs"; packs: Array<{ workshopId: string; packId: string; enabled: boolean }> }
  | { action: "order"; order: string[] }
  | { action: "remove" | "confirm_default"; workshopId: string }
  | { action: "ack_default_attach" | "disable_auto_attached"; noticeId: string }
  | { action: "add" }
  | { action: "join_universal"; workshopId: string }
  | { action: "private_entry"; entryId: string; enabled: boolean };

export interface PrivateModEntry {
  id: string;
  name: string;
  content: string;
  keywords: string[];
}

export interface PrivateModBook {
  revision: string;
  entryContentMax: number;
  version: string;
  entries: Array<PrivateModEntry & { enabled: boolean; resident?: boolean }>;
  residentChars: number;
}

export interface UniversalMod {
  id: string;
  revision: string;
  name: string;
  summary: string;
  entries: PrivateModEntry[];
}

export interface UniversalModChoice {
  id: string;
  name: string;
  summary: string;
  entryCount: number;
  residentChars: number;
  updatedAt: number;
  joined: boolean;
}

export const WORKSHOP_PACK_LIMIT = 10_000;
export const WORKSHOP_INLINE_PACKS = 20;

export function filterWorkshopPacks<T extends { name: string; description?: string }>(packs: readonly T[], query: string): readonly T[] {
  const term = query.trim().toLowerCase();
  if (!term) return packs;
  return packs.filter(pack => pack.name.toLowerCase().includes(term) || pack.description?.toLowerCase().includes(term));
}
