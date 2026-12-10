import { MAINTENANCE_LOCALES } from "./maintenance.ts";

export const SITE_NOTICE_KEY = "site_notice";
export const SITE_NOTICE_PATH = "/v1/site-notice";
export const SITE_NOTICE_ACTIONS = ["shown", "dismissed", "clicked"] as const;

export type SiteNoticeLocale = typeof MAINTENANCE_LOCALES[number];
export interface SiteNotice {
  id: string;
  startsAt: number;
  endsAt: number;
  messages: Partial<Record<SiteNoticeLocale, string>>;
  link: string | null;
}

export function isSiteNoticeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

function parseLink(value: unknown): string | null {
  // Browsers normalize backslashes and strip ASCII controls when resolving URLs.
  if (typeof value !== "string" || /[\\\u0000-\u0020\u007f]/.test(value)) return null;
  if (value.startsWith("/") && !value.startsWith("//")) {
    const url = new URL(value, "https://sukisuki.ai");
    return url.pathname.startsWith("//") ? null : url.pathname + url.search + url.hash;
  }
  if (!/^https:\/\//i.test(value)) return null;
  try {
    return new URL(value).href;
  } catch {
    return null;
  }
}

export function parseSiteNotice(value: unknown): SiteNotice {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid site notice");
  const { id, startsAt, endsAt, messages, link } = value as Record<string, unknown>;
  if (!isSiteNoticeId(id)) throw new Error("Notice id must use 1–64 letters, numbers, hyphens or underscores");
  if (typeof startsAt !== "number" || typeof endsAt !== "number"
      || !Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt)
      || startsAt < 0 || startsAt >= endsAt) {
    throw new Error("Invalid notice window: startsAt must precede endsAt");
  }
  if (!messages || typeof messages !== "object" || Array.isArray(messages)) {
    throw new Error("Provide at least one localized notice message");
  }
  const entries = Object.entries(messages);
  if (!entries.length) throw new Error("Provide at least one localized notice message");
  const localized: SiteNotice["messages"] = {};
  for (const [locale, message] of entries) {
    const supported = MAINTENANCE_LOCALES.find(language => language === locale);
    if (!supported || typeof message !== "string" || !message.trim() || [...message].length > 200) {
      throw new Error("Notice messages must use a supported locale and contain 1–200 characters");
    }
    localized[supported] = message;
  }
  return { id, startsAt, endsAt, messages: localized, link: parseLink(link) };
}

export function isSiteNoticeActive(notice: SiteNotice, now = Date.now()): boolean {
  return notice.startsAt <= now && now < notice.endsAt;
}
