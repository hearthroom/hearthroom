import { shallowRef } from "vue";
import { ApiError } from "@/lib/api";
import { applyConversationMod, fetchConversationMods } from "@/lib/workshop";
import { forgetDefaultNotice, hasSeenDefaultNotice, markDefaultNoticeSeen, onPlayModScopeTaken, openPlayModWindow, playModWindow, setPlayModScope } from "@/lib/play-mod-window";

type Token = () => Promise<string | null>;
interface PlayModNotice {
  id: string;
  conversationId: string;
  version: string;
  count: number;
  name?: string;
  token: Token;
}

/** 沙盒遊戲卡的「已自動加入擴充」短提示：不蓋住遊戲，收起後才算看過。 */
export const playModNotice = shallowRef<PlayModNotice>();
let request = 0;
// 換了對話，或玩家自己打開了擴充視窗（視窗裡有同一則提示）：短提示收掉，不算看過。
onPlayModScopeTaken(() => { request++; playModNotice.value = undefined; });

export async function showPlayModNotice(conversationId: string, noticeId: string, token: Token) {
  if (hasSeenDefaultNotice(conversationId, noticeId)) return;
  setPlayModScope(conversationId);
  if (playModWindow.open) return;
  const mine = ++request;
  try {
    const bearer = await token();
    if (!bearer) return;
    const view = await fetchConversationMods(conversationId, bearer);
    const added = view.autoAttached;
    if (mine !== request || view.workshopClosed || !added || hasSeenDefaultNotice(conversationId, added.id)) return;
    playModNotice.value = { id: added.id, conversationId, version: view.version, count: added.count, name: added.name, token };
  } catch { /* 讀不到就下次進來再提示 */ }
}

/** 按「管理擴充」：交給視窗，視窗裡仍看得到這則提示與「關閉此項」，由視窗記成看過。 */
export function managePlayModNotice() {
  const notice = playModNotice.value;
  if (notice) openPlayModWindow(notice.conversationId);
}

/** 按「×」或時間到自己收起。 */
export async function dismissPlayModNotice() {
  const notice = playModNotice.value;
  if (!notice) return;
  playModNotice.value = undefined;
  markDefaultNoticeSeen(notice.conversationId, notice.id);
  const ack = (version: string, bearer: string) =>
    applyConversationMod(notice.conversationId, version, { action: "ack_default_attach", noticeId: notice.id }, bearer);
  try {
    const bearer = await notice.token();
    if (!bearer) throw new Error("Missing workshop session");
    try {
      await ack(notice.version, bearer);
    } catch (err) {
      if (!(err instanceof ApiError) || err.code !== "selection_stale") throw err;
      const latest = await fetchConversationMods(notice.conversationId, bearer);
      if (latest.autoAttached?.id === notice.id) await ack(latest.version, bearer);
    }
  } catch {
    // 沒記到：下次進來再提示一次
    forgetDefaultNotice(notice.conversationId, notice.id);
  }
}
