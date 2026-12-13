import { SITE_HOSTS } from "../shared/site-hosts";

export const SHORT_CODE = /^[A-Za-z0-9]{8}$/;
export const SHORT_CARD_ID = /^[a-zA-Z0-9-]{1,80}$/;
export const REFERRAL_CODE = /^[A-Z0-9]{4,32}$/;
export const CAMPAIGN_CODE = /^[A-Z0-9]{8}$/;
const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export interface ShortLinkTarget {
  kind: "invite" | "card";
  memberId: string | null;
  ref: string;
  cardId: string;
  campaignCode: string;
}

interface ShortLinkConfig {
  shareOrigins: string[];
  siteOrigin: string | null;
}

export interface ShortLinkSettingsEnv {
  CACHE: KVNamespace;
  SHORT_LINKS_LOCAL_TEST?: string;
}

function configuredOrigins(value: unknown, site: boolean, isLocal: boolean): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (typeof item !== "string") return [];
    const url = URL.parse(item);
    if (!url || url.origin !== item) return [];
    if (isLocal && url.hostname === "localhost" && url.port && ["http:", "https:"].includes(url.protocol)) return [item];
    if (url.protocol !== "https:" || url.port || !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(url.hostname)) return [];
    const family = SITE_HOSTS.find(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
    return (site ? url.hostname === family : !family) ? [item] : [];
  });
}

export async function readShortLinkConfig(env: ShortLinkSettingsEnv): Promise<ShortLinkConfig> {
  const config = await env.CACHE.get<Partial<ShortLinkConfig>>("short-links:v1", "json");
  const isLocal = env.SHORT_LINKS_LOCAL_TEST === "true";
  return {
    shareOrigins: configuredOrigins(config?.shareOrigins, false, isLocal),
    siteOrigin: configuredOrigins([config?.siteOrigin], true, isLocal)[0] ?? null,
  };
}

function generateCode(): string {
  let code = "";
  while (code.length < 8) {
    for (const byte of crypto.getRandomValues(new Uint8Array(12))) {
      // 248 is a multiple of 62. Discard the remainder for a uniform distribution.
      if (byte < 248) code += alphabet[byte % alphabet.length];
      if (code.length === 8) return code;
    }
  }
  return code;
}

export async function mintShortCode(db: D1Database, target: ShortLinkTarget): Promise<string> {
  const key = [target.memberId ?? "", target.kind, target.cardId, target.campaignCode] as const;
  const existing = db.prepare("SELECT code, referral_code FROM short_links WHERE IFNULL(owner_member_id, '')=? AND kind=? AND card_id=? AND campaign_code=?").bind(...key);
  const insert = db.prepare(`INSERT INTO short_links (code, owner_member_id, kind, card_id, campaign_code, referral_code)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING code`);
  for (let attempt = 0; attempt < 5; attempt++) {
    const saved = await existing.first<{ code: string; referral_code: string }>();
    if (!saved) {
      const created = await insert.bind(generateCode(), target.memberId, target.kind, target.cardId, target.campaignCode, target.ref).first<string>("code");
      if (created) return created;
    } else {
      if (saved.referral_code === target.ref) return saved.code;
      const updated = await db.prepare("UPDATE short_links SET referral_code=? WHERE code=? RETURNING code")
        .bind(target.ref, saved.code).first<string>("code");
      if (updated) return updated;
    }
  }
  throw new Error("Short link allocation exhausted");
}

export async function shortLinkDestination(db: D1Database, code: string, origin: string): Promise<URL | null> {
  const target = await db.prepare("SELECT kind, card_id, referral_code, campaign_code FROM short_links WHERE code=? AND (kind<>'card' OR NOT EXISTS(SELECT 1 FROM reviewer_card_deletions d WHERE d.card_id=short_links.card_id AND d.state<>'restored'))")
    .bind(code).first<{ kind: string; card_id: string; referral_code: string; campaign_code: string }>();
  if (!target) return null;
  const path = target.kind === "invite" ? "/" : `/cards/${target.card_id}`;
  if (target.kind === "card" && !SHORT_CARD_ID.test(target.card_id)) return null;
  const url = new URL(path, origin);
  if (REFERRAL_CODE.test(target.referral_code)) url.searchParams.set("ref", target.referral_code);
  if (CAMPAIGN_CODE.test(target.campaign_code)) url.searchParams.set("s", target.campaign_code);
  return url;
}
