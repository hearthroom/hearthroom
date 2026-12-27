/**
 * 卡片使用麥克風的網站這一半（舞台的 StageHost.microphone；設計在 docs studio 的 2026-12-22-sandbox-microphone）：
 * 總開關、玩家對每張卡的選擇、卡片資訊面板的開關、次數。詢問、錄音與錄音中的標示都在舞台。
 *
 * 選擇記在這台裝置，按帳號與卡號分開（換版不重問）；登出清掉（lib/stage-storage）。
 */
import { shallowRef, watch } from "vue";
import workletUrl from "../../../stage/src/pages/canvas/ms-mic.worklet.js?url&no-inline";
import { devicePage, reloadFailure, whyNotHere } from "@/lib/device-page";
import { microphoneAnswer } from "@/lib/features";
import { playSocial } from "@/lib/play-social";
import { playingCardOf } from "@/lib/sandbox-card";
import { CARD_MICROPHONE_KEY as KEY, onStageSignOut } from "@/lib/stage-storage";
import { track } from "@/lib/track";

type Choice = "allowed" | "denied";

/** 現在這張卡能用麥克風時，卡片資訊面板畫一個開關；有 reload 就改畫「重新載入」；null＝不畫。 */
export const cardMicrophone = shallowRef<{ roleId: string; choice: Choice | null; choose: (allowed: boolean) => void; reload?: () => Promise<boolean> } | null>(null);

// 存不進瀏覽器時（隱私模式、滿了）這次開著的頁面仍要記得，否則按了允許還是錄不到。
let choices: Record<string, unknown> | null = null;
function read(): Record<string, unknown> {
  if (choices) return choices;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) return saved as Record<string, unknown>;
  } catch { /* 讀不到就當沒選過 */ }
  return {};
}
function write(next: Record<string, unknown>) {
  try { localStorage.setItem(KEY, JSON.stringify(next)); choices = null; } catch { choices = next; }
}
onStageSignOut(() => { choices = null; });

interface Deps {
  account: () => number | null;
  t: (key: string) => string;
  toast: (text: string) => () => void;
  notice: (options: { text: string; action: { label: string; run: () => Promise<void> } }) => () => void;
}

export function cardMicrophoneHost(deps: Deps) {
  const key = (roleId: string) => `${deps.account() ?? "guest"}:${playingCardOf(roleId) ?? roleId}`;
  // 試玩與只憑連結分享的卡沒有卡片資訊面板：把「不允許」存下來就再也改不回來，所以只記到離開這張卡。
  let refused: string | null = null;
  let hide = () => {};
  const failed = () => { hide = deps.toast(deps.t(reloadFailure())); };
  /** 按了錄音卻錄不到：說明原因。再按一次換掉上一則，不疊。 */
  const unavailable = () => {
    hide();
    const why = whyNotHere();
    hide = why === "reload"
      ? deps.notice({ text: deps.t("play.info.microphone.reloadHint"), action: { label: deps.t("play.info.microphone.reload"), run: async () => { if (!await devicePage.go()) failed(); } } })
      : deps.toast(deps.t(why === "embedded" ? "editor.test.microphone" : `play.microphone.${why}`));
  };
  return {
    enabled: () => microphoneAnswer.value,
    onChange: (fn: () => void) => watch(microphoneAnswer, () => fn()),
    workletUrl,
    page: { ...devicePage, unavailable },
    choice: {
      get(roleId: string): Choice | null {
        if (refused === roleId) return "denied";
        const value = read()[key(roleId)];
        return value === "allowed" || value === "denied" ? value : null;
      },
      set(roleId: string, choice: Choice | null) {
        refused = choice === "denied" && playSocial.card?.roleId !== roleId ? roleId : null;
        const keep = refused ? null : choice;
        const { [key(roleId)]: _, ...rest } = read();
        write(keep ? { ...rest, [key(roleId)]: keep } : rest);
      },
    },
    setCard(roleId: string, card: { choice: Choice | null; choose: (allowed: boolean) => void; reload?: () => Promise<boolean> } | null) {
      if (refused !== roleId) refused = null;
      if (!card) { hide(); hide = () => {}; }
      if (card) cardMicrophone.value = { roleId, ...card };
      else if (cardMicrophone.value?.roleId === roleId) cardMicrophone.value = null;
    },
    count: (event: string) => track("card_mic", { detail: event }),
  };
}
