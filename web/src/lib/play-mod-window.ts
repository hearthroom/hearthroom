import { reactive } from "vue";

export const playModWindow = reactive({
  open: false,
  conversationId: "",
  acceptedTurn: 0,
  settingsChanged: 0,
  showCapacity: undefined as (() => void) | undefined,
});

const displayedDefaultNotices = new Set<string>();

export function openPlayModDefaultNotice(conversationId: string, noticeId: string): boolean {
  if (displayedDefaultNotices.has(`${conversationId}/${noticeId}`)) return false;
  openPlayModWindow(conversationId);
  return true;
}

export function recordPlayModDefaultNotice(conversationId: string, noticeId: string) {
  if (playModWindow.open && playModWindow.conversationId === conversationId) {
    displayedDefaultNotices.add(`${conversationId}/${noticeId}`);
  }
}

export function setPlayModScope(conversationId: string) {
  if (playModWindow.conversationId === conversationId) return;
  playModWindow.open = false;
  playModWindow.conversationId = conversationId;
  playModWindow.showCapacity = undefined;
}

export function openPlayModWindow(conversationId: string, showCapacity?: () => void) {
  if (!conversationId) return;
  setPlayModScope(conversationId);
  playModWindow.showCapacity = showCapacity;
  playModWindow.open = true;
}
