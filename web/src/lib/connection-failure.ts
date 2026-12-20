/**
 * fetch 連不上（請求沒有收到任何回應）時，瀏覽器丟的是 TypeError，訊息是各家的英文原文：
 * Chrome「Failed to fetch」、Safari「Load failed」、Firefox「NetworkError when attempting to fetch resource.」。
 * 只認這幾句，程式本身的 TypeError 照原樣顯示，不被說成連線中斷。
 */
export function isConnectionFailure(err: unknown): boolean {
  return err instanceof TypeError && /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?)$/.test(err.message);
}
