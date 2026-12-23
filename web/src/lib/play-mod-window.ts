import { reactive } from "vue";

export const playModWindow = reactive({
  open: false,
  conversationId: "",
  trialWorkshopId: "",
  acceptedTurn: 0,
  settingsChanged: 0,
  showCapacity: undefined as (() => void) | undefined,
});

const displayedDefaultNotices = new Set<string>();
export const hasSeenDefaultNotice = (conversationId: string, noticeId: string) => displayedDefaultNotices.has(`${conversationId}/${noticeId}`);
export const markDefaultNoticeSeen = (conversationId: string, noticeId: string) => { displayedDefaultNotices.add(`${conversationId}/${noticeId}`); };
export const forgetDefaultNotice = (conversationId: string, noticeId: string) => { displayedDefaultNotices.delete(`${conversationId}/${noticeId}`); };

let scopeTaken = () => {};
/** 換了對話或打開視窗時通知短提示收掉。 */
export function onPlayModScopeTaken(run: () => void) { scopeTaken = run; }

export function openPlayModDefaultNotice(conversationId: string, noticeId: string): boolean {
  if (hasSeenDefaultNotice(conversationId, noticeId)) return false;
  openPlayModWindow(conversationId);
  return true;
}

export function recordPlayModDefaultNotice(conversationId: string, noticeId: string) {
  if (playModWindow.open && playModWindow.conversationId === conversationId) {
    markDefaultNoticeSeen(conversationId, noticeId);
  }
}

export function setPlayModScope(conversationId: string) {
  if (playModWindow.conversationId === conversationId) return;
  scopeTaken();
  playModWindow.open = false;
  playModWindow.conversationId = conversationId;
  playModWindow.trialWorkshopId = "";
  playModWindow.showCapacity = undefined;
}

export function openPlayModWindow(conversationId: string, trialWorkshopId = "", showCapacity?: () => void) {
  if (!conversationId) return;
  setPlayModScope(conversationId);
  playModWindow.trialWorkshopId = trialWorkshopId;
  playModWindow.showCapacity = showCapacity;
  playModWindow.open = true;
  scopeTaken();
}
