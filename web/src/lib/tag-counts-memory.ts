/**
 * 這個瀏覽器上次在首頁看到的類型張數（每個語區一份），只拿來在這次的張數讀回前撐住籤的寬度。
 *
 * 桌機的類型列攤開成幾排籤，每顆籤後面接張數；張數讀回才補上的話，籤變寬換行、籤列長高，下面的卡整片被推下去。
 * 首頁 HTML 帶了張數（沒登入的人）就用那份；沒帶的（登入的人）先照上次的數字排版，數字本身不顯示，讀回再換上真的。
 * 存不了或沒記錄就跟以前一樣讀到才補。
 */
const KEY = "hr.tagCounts";

export function recallTagCounts(zone: string): Record<string, number> | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { zone?: string; counts?: Record<string, number> } | null;
    return saved?.zone === zone && saved.counts && typeof saved.counts === "object" ? saved.counts : null;
  } catch {
    return null;
  }
}

export function rememberTagCounts(zone: string, counts: Record<string, number>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ zone, counts }));
  } catch {
    /* 存不了就下次讀到才補 */
  }
}
