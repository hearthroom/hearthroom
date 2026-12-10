import { ADULT_TAG_KEYS, isAdultTagName } from "../shared/tag-catalog";

/**
 * 榜單與類型張數回給沒開成人內容的人之前，拿掉成人類型（shared/tag-catalog ADULT_TAG_KEYS）：
 * 卡片的 tags 去掉成人類型的名字，counts 去掉成人類型的鍵。
 *
 * 在回應出口做、不進快取：快取裡那份對誰都一樣，開了成人內容的人讀同一份時照舊看得到。
 * 首頁 HTML 夾帶的榜單（board-inline）也是讀這兩個端點，所以一併生效。
 */
export function withoutAdultTags(body: string): string {
  let data: unknown;
  try { data = JSON.parse(body); } catch { return body; }
  if (!data || typeof data !== "object") return body;
  const page = data as { items?: unknown; counts?: unknown };
  let changed = false;
  if (Array.isArray(page.items)) {
    for (const item of page.items as { tags?: unknown }[]) {
      if (!item || !Array.isArray(item.tags)) continue;
      const kept = (item.tags as unknown[]).filter((tag) => typeof tag !== "string" || !isAdultTagName(tag));
      if (kept.length !== item.tags.length) { item.tags = kept; changed = true; }
    }
  }
  if (page.counts && typeof page.counts === "object") {
    const counts = page.counts as Record<string, unknown>;
    for (const key of ADULT_TAG_KEYS) if (key in counts) { delete counts[key]; changed = true; }
  }
  return changed ? JSON.stringify(data) : body;
}
