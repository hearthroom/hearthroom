import type { AppearanceView } from "./community-appearance";
import { COMMUNITY_API } from "./config";
import { currentProvider } from "./provider";
import { ApiError } from "./api";
import { deviceToken } from "./reward-device";
import { i18n, LOCALE_CODES, SOURCE_LOCALE } from "./i18n";
import { discordReturnPath, takeDiscordReturnLocale } from "./discord-attempt";
export interface CommunityView {
  appearance?: AppearanceView;
  enabled: boolean;
  invite: string | null;
  link: { name: string; state: string } | null;
  xp: number;
  level: number;
  badges: string[];
  xpEnabled: boolean;
  preferences: {
    public_badges: number;
    public_level: number;
    notifications: number;
    like_notifications?: number;
    discord_dm: number;
    case_access: number;
  };
}
export interface CommunityNotice {
  id: string;
  kind: string;
  /** A path on this site; for Arkolink account notices (enforcement_notice, enforcement_result) an absolute https link to the appeal page on the console. */
  path: string;
  created_at: number;
  read_at: number | null;
  /** Who did it (public handle and display name), when the event has a person behind it. */
  actor?: { handle: string; name: string } | null;
  /** Which card, named in the requested language. */
  card?: { id: number; name: string } | null;
  /** Kind-specific detail: review verdict, first review or update, reviewer note, new work or update, like count, comment id, listings granted, appeal deadline (ISO) or appeal decision. */
  extra?: Record<string, unknown> | null;
}
export interface CommunityCase {
  id: string;
  title: string;
  category: string;
  state: string;
  version: number;
  createdAt: number;
  locked: boolean;
  archived: boolean;
  resolution: string | null;
  events: { kind: string; body: string; seq: number }[];
  conversation: string | null;
}
export function communityCaseStatus(c: Pick<CommunityCase, "state" | "category" | "resolution" | "archived" | "locked">) {
  if (c.state === "closed")
    return c.resolution === "passed" || c.resolution === "not_adopted" ? c.resolution : "closed";
  const feedback = c.category === "review" || c.category === "card_report";
  if (c.locked && (feedback || c.archived)) return "paused";
  return c.state;
}
export async function communityRequest<T>(
  path: string,
  token?: string | null,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  /** 失敗時先把整份回應交給呼叫端：錯誤碼之外還帶資料的才用。 */
  onFailure?: (result: Record<string, unknown>) => void,
): Promise<T> {
  const response = await fetch(COMMUNITY_API + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Provider": currentProvider(),
      ...(token ? { Authorization: `Bearer ${token}`, "X-Device-Token": deviceToken() } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    cache: "no-store",
    redirect: "error",
  });
  const result = await response.json();
  if (!response.ok) {
    onFailure?.(result);
    const code = typeof result.error === "string" ? result.error : "";
    const key =
      code === "community_supporter_required" ? "supporterRequired"
      : code === "cosmetic_not_owned" ? "cosmeticNotOwned"
      : code === "community_link_required" ? "linkRequired"
      : code === "community_link_conflict"
        ? "conflict"
        : code === "community_expired"
          ? "expired"
          : code === "community_case_link_required"
            ? "caseConsent"
            : response.status === 429
              ? "rateLimited"
              : "failed";
    throw new ApiError(
      response.status,
      i18n.global.t("community." + key),
      code,
    );
  }
  return result as T;
}
export function captureDiscordReturn() {
  const hash = new URLSearchParams(location.hash.slice(1)),
    receipt = hash.get("discord_receipt"),
    error = hash.get("discord_error");
  if (!receipt && !error) return;
  // A fresh outcome replaces any older outcome waiting on the profile page.
  sessionStorage.removeItem("community.discord.receipt");
  sessionStorage.removeItem("community.discord.error");
  if (receipt) sessionStorage.setItem("community.discord.receipt", receipt);
  else if (error) sessionStorage.setItem("community.discord.error", error);
  // MePage does not mount the callback consumer: even a missing browser proof
  // must reach the community page so it can show recovery guidance.
  const rememberedLocale = takeDiscordReturnLocale();
  const locale = location.pathname.match(/^\/(en|ja|ko|zh-Hans)(?:\/|$)/)?.[1]
    ?? (rememberedLocale && LOCALE_CODES.includes(rememberedLocale) && rememberedLocale !== SOURCE_LOCALE ? rememberedLocale : undefined);
  let target = (locale ? "/" + locale : "") + "/me/community";
  const saved = discordReturnPath();
  sessionStorage.removeItem("community.discord.return");
  if (saved) {
    try {
      const url = new URL(saved, location.origin);
      if (
        url.origin === location.origin &&
        /^\/(?:en\/|ja\/|ko\/|zh-Hans\/)?me(?:\/community)?$/.test(url.pathname)
      )
        target = url.pathname + url.search;
    } catch {
      /* Keep the local community page. */
    }
  }
  history.replaceState(history.state, "", target);
}
async function requestKey(scope: string, input: unknown) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(scope + ":" + JSON.stringify(input)),
  );
  return (
    "community.case." +
    Array.from(new Uint8Array(hash), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join("")
  );
}
export async function communityRequestId(scope: string, input: unknown) {
  const key = await requestKey(scope, input),
    now = Date.now();
  for (let i = sessionStorage.length - 1; i >= 0; i--) {
    const k = sessionStorage.key(i)!;
    if (k.startsWith("community.case.")) {
      try {
        if (JSON.parse(sessionStorage.getItem(k)!).expires < now)
          sessionStorage.removeItem(k);
      } catch {
        sessionStorage.removeItem(k);
      }
    }
  }
  const saved = sessionStorage.getItem(key);
  if (saved) return JSON.parse(saved).id as string;
  const id = crypto.randomUUID();
  sessionStorage.setItem(key, JSON.stringify({ id, expires: now + 86400000 }));
  return id;
}
export async function forgetCommunityRequest(scope: string, input: unknown) {
  sessionStorage.removeItem(await requestKey(scope, input));
}
export function takeDiscordReceipt() {
  const receipt = sessionStorage.getItem("community.discord.receipt");
  sessionStorage.removeItem("community.discord.receipt");
  return receipt;
}
