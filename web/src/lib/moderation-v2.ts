import { useI18n } from "vue-i18n";
import original from "../locales/moderation-v2/zh-Hant.json";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { ReviewDetail } from "./api";
import { communityRequest } from "./community";
import { confirmState, settleConfirm } from "./confirm";
import { currentProvider } from "./provider";
import { useSession } from "./session";

export type Action = "make_private" | "delete";
export interface Target { cardId: number; version: string; expectedEpoch: number }
export interface Proposal extends Target {
  id: string; name: string; cardNumber?: number; coverUrl?: string | null; coverSensitive?: boolean;
  action: Action; status: "pending" | "applying" | "applied" | "rejected" | "withdrawn" | "stale" | "failed";
  reason: string; authorNote: string; createdBy: string; createdByMe: boolean; createdAt: number;
  expiresAt?: number; decidedBy?: string; decidedAt?: number; decisionNote?: string;
  canApprove: boolean; canReject: boolean; canWithdraw: boolean; readOnlyReason?: string;
}
export type Reading = Pick<ReviewDetail["detail"], "document" | "greetings" | "worldbook" | "authorAsset" | "costProfile" | "reviewLength">
  & Pick<ReviewDetail["submission"], "rating" | "ratingAnswers" | "ratingDescriptors">
  & { tags?: string[]; fandom?: string; submittedAt?: number; authorName?: string; worldbookAvailable?: boolean };
export interface CaseView extends Target {
  proposalId?: string; reportGroupId?: string; reportId?: string;
  availability: "available" | "unavailable"; detail: Reading | null; actions: Action[]; proposal?: Proposal;
}
export interface Removal {
  cardNumber: number; removalId: string; name: string; reason: string; state: string;
  hiddenAt: number | null; expiresAt: number | null; canRestore: boolean;
}

export function reviewerName(raw?: string | null, handle?: string) {
  const name = raw?.trim();
  if (!handle && name==="AI") return name;
  if (handle && name && (name==="AI" || /\(\s*\d+\s*\)$/.test(name.normalize("NFKC")))) return "";
  return name && name !== handle && name !== original.unset && /\p{Script=Han}/u.test(name) ? name : "";
}

// Keep the token, request and confirmation scoped to the current principal and selection.
export function useCaseRequests() {
  const session = useSession();
  const owner = computed(() => currentProvider()+":"+session.me?.accountNumId);
  const identity = computed(() => [owner.value, session.profile?.ageVerified,
    session.profile?.countryRegion, session.profile?.showNsfw].join(":"));
  let controller = new AbortController();
  let owned: typeof confirmState.current = null;
  function reset() {
    controller.abort();
    controller = new AbortController();
    if (owned && owned === confirmState.current) settleConfirm(false);
    owned = null;
  }
  onBeforeUnmount(reset);
  watch(identity, reset, { flush: "sync" });
  async function request<T>(path: string, body?: object) {
    const {signal} = controller;
    const provider = currentProvider();
    const access = await session.accessToken();
    signal.throwIfAborted();
    if (provider!==currentProvider() || !access) throw new Error("session required");
    const data = await communityRequest<T>(path, access, body ? "POST" : "GET", body, signal);
    signal.throwIfAborted();
    if (provider!==currentProvider()) throw new Error("provider changed");
    return data;
  }
  function track<T>(pending: Promise<T>) {
    owned = confirmState.current;
    return pending;
  }
  return { identity, owner, request, reset, track, signal: () => controller.signal };
}

export function useModerationMode(active: () => boolean = () => true) {
  const { identity, request, reset, signal } = useCaseRequests();
  const mode = ref<"loading" | "failed" | "legacy" | "v2">("loading");
  async function check() {
    reset();
    mode.value = "loading";
    if (!active()) return;
    const current = signal();
    try {
      const result = await request<{moderationV2:boolean}>("/moderation/capabilities");
      if (!current.aborted) mode.value = result.moderationV2 === true ? "v2" : result.moderationV2 === false ? "legacy" : "failed";
    } catch {
      if (!current.aborted) mode.value = "failed";
    }
  }
  watch([identity, active], check, { immediate:true, flush:"sync" });
  return { mode, check, v2:computed(() => mode.value === "v2") };
}

export function useReopenGuidance() {
  const { t } = useI18n();
  return (context: "reopen" | "reopenFrozen" | "frozenDecide" | "arbReopen") =>
    [t("moderationV2." + context), t("moderationV2.delistGuide", {
      works: t("moderation.tab.cards"), action: t("moderationV2.make_private"),
    })].join(" ");
}

export function caseError(error: unknown) {
  const {status,code} = (error ?? {}) as {status?:number;code?:string};
  if (code === "age_verification_required" || code === "moderation_self_review") return "moderation.error." + code;
  if (status === 403 || status === 404 || status === 401) return "moderationV2.denied";
  if (status === 409) return "moderationV2.conflict";
  if (status === 410) return "moderationV2.expired";
  return "moderation.error.retry";
}
