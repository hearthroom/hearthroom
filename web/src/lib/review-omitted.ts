/**
 * 審核試玩這段對話開局時沒帶上的作者預設擴充。舞台讀到後交過來（StageHost.reviewOmittedDefaults），
 * 遊玩頁用 ReviewOmittedNotice 畫。只有審核試玩會設；舊舞台不會叫，這裡就一直是 null，什麼都不畫。
 */
import { shallowRef } from "vue";
import { needsAdultConsent } from "./adult-consent";
import { adultUnavailable } from "./country-region";
import type { SiteMe } from "./api";

export interface OmittedDefault { workshopId: string; reason: string }
type Viewer = Pick<SiteMe, "countryRegion" | "ageVerified" | "adultConsent"> | null | undefined;
export type OmittedRow = "ready" | "adult" | "regionUnset" | "regionUnavailable" | "lookup";

export const reviewOmitted = shallowRef<{ conversationId: string; items: OmittedDefault[] } | null>(null);

/** items 是 null（剛換對話，還沒讀到）或空的，就沒有東西要說。 */
export function setReviewOmitted(conversationId: string, items: OmittedDefault[] | null): void {
  reviewOmitted.value = conversationId && items?.length ? { conversationId, items } : null;
}

/** 伺服器給看得到限制級的條件是地區、年齡與聲明三樣，這裡照帳號現在的狀態說還差哪一樣；都齊了就是開新對話會加入。 */
function gateRow(viewer: Viewer): OmittedRow {
  if (adultUnavailable(viewer)) return "regionUnavailable";
  if (!viewer?.countryRegion) return "regionUnset";
  return needsAdultConsent(viewer) ? "adult" : "ready";
}

const ORDER: OmittedRow[] = ["ready", "adult", "regionUnset", "regionUnavailable", "lookup"];

export function omittedRows(items: readonly OmittedDefault[], viewer: Viewer): { row: OmittedRow; count: number }[] {
  const counts = new Map<OmittedRow, number>();
  for (const { reason } of items) {
    const row = reason === "adult_confirmation" || reason === "region" ? gateRow(viewer) : "lookup";
    counts.set(row, (counts.get(row) ?? 0) + 1);
  }
  return ORDER.flatMap((row) => { const count = counts.get(row); return count ? [{ row, count }] : []; });
}

/** 收起記在這段對話上、這個分頁裡：重新整理還是收著，開了新對話就重新展開。 */
const FOLDED_KEY = "hr-review-omitted-folded";
export function isOmittedFolded(conversationId: string): boolean {
  try { return sessionStorage.getItem(FOLDED_KEY) === conversationId; } catch { return false; }
}
export function foldOmitted(conversationId: string, folded: boolean): void {
  try {
    if (folded) sessionStorage.setItem(FOLDED_KEY, conversationId);
    else sessionStorage.removeItem(FOLDED_KEY);
  } catch { /* 無痕模式：重新整理會再展開 */ }
}
