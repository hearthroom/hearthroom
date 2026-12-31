/**
 * 本人的置頂操作。主頁「作品」分區給 cards，按下照新順序重排；「我的卡片」不給，卡片順序不因置頂改變。
 *
 * 主頁「作品」分區的置頂操作：按下當場改畫面，沒存成功就回到原樣。
 * 順序以伺服端回的完整清單為準（含作者目前看不到的卡）；往前往後只在看得到的卡之間對調，
 * 否則按了畫面沒變。
 */
import { computed, nextTick, ref, type Ref } from "vue";
import { useI18n } from "vue-i18n";
import type { PinAction } from "./PinMenu.vue";
import { fetchPins, PinsFull, savePins, type Pins } from "@/lib/card-pins";
import { contentLang } from "@/lib/i18n";
import type { CommunityCard } from "@/lib/types";

/** 置頂用得到的兩個欄位；id 是本站卡號 */
export type PinTarget = Pick<CommunityCard, "id" | "name">;

export function useCardPins(deps: {
  cards?: Ref<CommunityCard[]>;
  token: () => Promise<string | null | undefined>;
  /** 寫入後照目前頁面規則重讀；firstPage＝置頂或替換後要回第 1 頁 */
  reload?: (firstPage: boolean) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const state = ref<Pins | null>(null), readFailed = ref(false);
  const message = ref(""), announcement = ref("");
  /** 已滿框要換上的那張卡 */
  const replacing = ref<PinTarget | null>(null);
  /** 寫入一次一筆；存檔中又按的操作排在後面，輪到時照最新順序算 */
  let queue: Promise<unknown> = Promise.resolve(), sequence = 0;
  const pending = ref(0);
  /** 還有寫入沒做完 */
  const saving = computed(() => pending.value > 0);
  // 一筆出錯不能讓後面排的全部沒動作
  const enqueue = (job: () => unknown) => {
    pending.value++;
    queue = queue.then(job).catch(() => {}).finally(() => { pending.value--; });
  };

  const ids = computed(() => state.value?.pins.map((p) => p.id) ?? []);
  /** 畫面上看得到的置頂卡，照作者排的順序 */
  const visible = () => ids.value.filter((id) => deps.cards?.value.some((c) => c.id === id));

  async function load() {
    const seq = ++sequence;
    readFailed.value = false;
    try {
      const token = await deps.token();
      if (!token) throw new Error("auth");
      const next = await fetchPins(token, contentLang(locale.value));
      if (seq === sequence) state.value = next;
    } catch {
      if (seq === sequence) { state.value = null; readFailed.value = true; }
    }
  }
  function reset() { sequence++; state.value = null; readFailed.value = false; replacing.value = null; message.value = ""; }

  function actions(card: PinTarget): PinAction[] {
    if (!ids.value.includes(card.id)) return ["pin"];
    const order = visible(), at = order.indexOf(card.id);
    return [...(at > 0 ? ["earlier" as const] : []), ...(at < order.length - 1 ? ["later" as const] : []), "unpin"];
  }

  /** 畫面先照新順序排：置頂的在前，其餘維持原本的相對順序 */
  function arrange(order: string[]) {
    if (!deps.cards) return;
    const byId = new Map(deps.cards.value.map((c) => [c.id, c]));
    const head = order.flatMap((id) => byId.get(id) ?? []);
    deps.cards.value = [...head, ...deps.cards.value.filter((c) => !order.includes(c.id))]
      .map((c) => ({ ...c, pinned: order.includes(c.id) }));
  }

  const trigger = (id: string) => document.querySelector<HTMLButtonElement>(`[data-pin-menu="${id}"] > button`);
  async function focus(id: string) {
    await nextTick();
    trigger(id)?.focus({ preventScroll: true });
  }

  async function save(card: PinTarget, next: string[], done: { toast?: string; moved?: boolean; firstPage?: boolean }) {
    if (!state.value) return;
    message.value = ""; announcement.value = "";
    const before = { cards: deps.cards?.value, state: state.value };
    const expected = ids.value;
    // 換掉的那張不在畫面上排序，新卡接手它的位置
    arrange(next);
    await focus(card.id);
    try {
      const token = await deps.token();
      if (!token) throw new Error("auth");
      state.value = await savePins(token, contentLang(locale.value), expected, next);
      if (done.toast) message.value = done.toast;
      if (done.moved) announcement.value = t("pins.moved", { name: card.name, n: visible().indexOf(card.id) + 1 });
      await deps.reload?.(!!done.firstPage);
      await focus(card.id);
    } catch (error) {
      if (deps.cards && before.cards) deps.cards.value = before.cards;
      if (error instanceof PinsFull) {
        state.value = error.state;
        replacing.value = card;
        // 別的裝置改過置頂：卡片的標記與順序也重讀
        await deps.reload?.(false);
      } else {
        state.value = before.state;
        message.value = t("library.saveFailed");
        await Promise.all([load(), deps.reload?.(false)]);
        await focus(card.id);
      }
    }
  }

  function perform(card: PinTarget, action: PinAction) {
    if (!state.value) return;
    const current = ids.value;
    if (action === "pin") {
      if (current.length >= state.value.limit) { message.value = ""; replacing.value = card; return; }
      return save(card, [card.id, ...current], { toast: t("pins.pinned"), firstPage: true });
    }
    if (action === "unpin") return save(card, current.filter((id) => id !== card.id), { toast: t("pins.unpinned") });
    const order = visible(), other = order[order.indexOf(card.id) + (action === "earlier" ? -1 : 1)];
    if (!other) return;
    return save(card, current.map((id) => (id === card.id ? other : id === other ? card.id : id)), { moved: true });
  }
  const act = (card: PinTarget, action: PinAction) => enqueue(() => perform(card, action));

  function replace(old: string) {
    const card = replacing.value;
    if (!card) return;
    replacing.value = null;
    enqueue(() => save(card, ids.value.map((id) => (id === old ? card.id : id)), { toast: t("pins.pinned"), firstPage: true }));
  }
  async function cancel() {
    const card = replacing.value;
    replacing.value = null;
    if (card) await focus(card.id);
  }

  return { state, readFailed, message, announcement, replacing, saving, load, reset, actions, act, replace, cancel };
}
