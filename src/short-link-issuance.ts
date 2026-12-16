import { clientIp } from './client-ip';
import type { Context } from "hono";
import { SITE_HOSTS } from "../shared/site-hosts";
import type { Pending } from "./analytics";
import { requireMember } from "./members";
import { openApiBaseOf } from "./providers";
import { CAMPAIGN_CODE, mintShortCode, readShortLinkConfig, REFERRAL_CODE, SHORT_CARD_ID } from "./short-links";
import { HttpError, type Env } from "./types";

type IssuanceContext = Context<{ Bindings: Env; Variables: { ev: Pending } }>;

export async function issueShortLink(c: IssuanceContext, getCard: (id: string) => Promise<{ id: string; num: number }>) {
  c.header("Cache-Control", "private, no-store");
  const url = new URL(c.req.url);
  const local = c.env.SHORT_LINKS_LOCAL_TEST === "true" && url.hostname === "localhost";
  const official = url.protocol === "https:" && SITE_HOSTS.some(host => url.hostname === host || url.hostname === `www.${host}`);
  if ((!local && !official) || c.req.header("Origin") !== url.origin) throw new HttpError(403, "forbidden");
  const body = await c.req.json<{ kind?: unknown; cardId?: unknown; s?: unknown }>().catch(() => null);
  const kind = body?.kind;
  if (kind !== "invite" && kind !== "card") throw new HttpError(400, "invalid_arguments");
  const cardId = kind === "card" ? body?.cardId : "";
  if (typeof cardId !== "string" || (kind === "card" && !SHORT_CARD_ID.test(cardId))) throw new HttpError(400, "invalid_arguments");

  const allowed = await c.env.SHORT_MINT_LIMIT?.limit({ key: clientIp(c.req.raw) || "unknown" });
  if (!allowed) throw new HttpError(503, "short_link_unavailable");
  if (!allowed.success) throw new HttpError(429, "rate_limited");
  const { shareOrigins: [shareOrigin], siteOrigin } = await readShortLinkConfig(c.env);
  if (!shareOrigin || !siteOrigin) throw new HttpError(503, "short_link_unavailable");

  const bearer = c.req.header("Authorization");
  const member = kind === "invite" || bearer ? await requireMember(c) : null;
  const card = kind === "card" ? await getCard(cardId) : null;
  let ref = "";
  if (member && bearer) {
    // Inspect the upstream response directly; never send the member's token to a redirect target.
    const referral = await fetch(openApiBaseOf(c.env, member.provider) + "/open/v1/me/referral", {
      headers: { Authorization: bearer }, signal: AbortSignal.timeout(2500), redirect: "manual",
    }).catch(() => { throw new HttpError(503, "short_link_unavailable"); });
    if (referral.ok) {
      const summary = await referral.json<{ enabled?: boolean; code?: string }>()
        .catch(() => { throw new HttpError(503, "short_link_unavailable"); });
      if (summary?.enabled && typeof summary.code === "string" && REFERRAL_CODE.test(summary.code)) ref = summary.code;
    } else if (referral.status !== 403) {
      throw new HttpError(503, "short_link_unavailable");
    }
  }
  if (kind === "invite" && !ref) throw new HttpError(403, "short_link_unavailable");

  const s = body?.s;
  let campaignCode = "";
  if (card && member && typeof s === "string" && CAMPAIGN_CODE.test(s)) {
    const owned = await c.env.DB.prepare("SELECT 1 FROM share_contents WHERE share_code=? AND member_id=? AND card_id=?")
      .bind(s, member.id, card.num).first();
    if (owned) campaignCode = s;
  }
  const code = await mintShortCode(c.env.DB, { kind, memberId: member?.id ?? null, ref, cardId: card?.id ?? "", campaignCode });
  return c.json({ url: new URL(`/${code}`, shareOrigin).href });
}
