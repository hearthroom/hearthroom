import { LANDING_UPDATE_LIMIT, LANDING_UPDATE_TERMS, LANDING_UPDATE_TIERS } from "../shared/landing-updates";
import { pickUpdateText, type UpdateEntry, type UpdateLocale, type UpdateText } from "../shared/updates";
import { liveUpdates } from "./updates";
import type { Env } from "./types";

export type LandingUpdate = { id: string; tier: UpdateEntry["tier"]; title: string; body: string | null; liveAt: number };

const TERMS = LANDING_UPDATE_TERMS.map((t) => t.toLowerCase());
const texts = (t: UpdateText | null) => (t ? Object.values(t) : []);

/** 任一語言的標題或說明含排除字眼就整則不放 */
export function allAges(e: Pick<UpdateEntry, "title" | "body">): boolean {
  return ![...texts(e.title), ...texts(e.body)].some((s) => {
    const lower = s.toLowerCase();
    return TERMS.some((term) => lower.includes(term));
  });
}

/**
 * 介紹頁的更新日誌：沿用更新頁同一份已上線清單（最新在前），只取對所有人、
 * 全年齡且不談錢的條目，最多 LANDING_UPDATE_LIMIT 則。
 */
export async function landingUpdates(env: Env, locale: UpdateLocale, now: number): Promise<LandingUpdate[]> {
  const live = await liveUpdates(env, now);
  return live
    .filter((e) => e.audience === "everyone" && (LANDING_UPDATE_TIERS as readonly string[]).includes(e.tier) && allAges(e))
    .slice(0, LANDING_UPDATE_LIMIT)
    .map((e) => ({
      id: e.id,
      tier: e.tier,
      title: pickUpdateText(e.title, locale),
      body: e.body ? pickUpdateText(e.body, locale) : null,
      liveAt: e.first_live_at,
    }));
}
