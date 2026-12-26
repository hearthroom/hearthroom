<script setup lang="ts">
/**
 * 聯機房間的平台面板：邀請、成員、檢舉、封鎖、移出、結束，以及遊戲停住時選人接手。
 *
 * 由站台畫在卡片之上，卡片關不掉、也不能代按。宿主交進 RoomPanelHost，並用露出的方法開面板：
 *   open(panel, memberId?, anchor?)  卡片要求打開面板時叫；開不了回 false
 *   asked(notice)  本人提問問得怎樣（誰問誰付），只有他自己這一頁會叫
 *   showWithdrawn()  房間因為這張卡不能再玩而結束時叫；別的結束原因不要叫
 * 倒數的那一條看 info.closingAt 自己出現。
 * 停住的那一條只給旁觀的人：玩家在畫面前時系統一定已經挑了人接手，閃一下反而嚇到人。
 *
 * AI 積分：房間給了 state.funding 才有。誰在支付寫在成員面板；AI 停下來時出一條，不蓋住遊戲。
 *
 * 檢舉與封鎖不靠房間連線，所以房間結束時這兩張留著，其餘的關掉。
 */
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useSession } from "@/lib/session";
import { mainSiteLinks } from "@/lib/site";
import { topUpUrl } from "@/lib/topup";
import { dateTime, whole } from "@/lib/format";
import { askedRooms, fundingModes, fundingRefused, rememberAsked, stopFunding, useRoomFunding, type FundingEvent, type FundingMode, type FundingState, type RoomAskNotice } from "@/lib/room-funding";
import { useLocalePath } from "@/lib/use-locale";
import { useRoomsMessages } from "@/lib/games-messages";
import { installPrompt } from "@/lib/pwa";
import { blockRoomMember, roomErrorCode, unblock, type RoomAnchor, type RoomPanelHost, type RoomPanelMember, type RoomPanelName } from "@/lib/rooms";
import PresetSheet from "@/components/preset/PresetSheet.vue";
import ActionToast from "@/components/ActionToast.vue";
import RoomClosing from "./RoomClosing.vue";
import RoomInvite from "./RoomInvite.vue";
import RoomPay from "./RoomPay.vue";
import RoomPayment from "./RoomPayment.vue";
import RoomReport from "./RoomReport.vue";
import RoomRow from "./RoomRow.vue";
import RoomSpending from "./RoomSpending.vue";

const props = defineProps<{ host: RoomPanelHost; /** 封鎖名單的網址；卡片子網域沒有站內路由時由宿主給完整網址。 */ blocksHref?: string }>();
const { t, locale } = useI18n();
const { lp } = useLocalePath();
const session = useSession();
const ready = useRoomsMessages();

type Person = Pick<RoomPanelMember, "id" | "name" | "avatarUrl">;
interface RoomRef { code: string; cardName: string }
type View =
  | { name: "restricted"; until: number }
  | { name: "blockedExtensions"; names: string[] }
  | { name: "invite" | "members" | "end" | "payment" }
  /** 有 limit 就是改上限；有 share 是已經在分攤的人重新加入或改成全由他支付。from：從自己哪一種支付來的，那筆不在了就收起來。 */
  | { name: "pay"; roomId: string; modes: FundingMode[]; limit?: number | null; share?: { limit: number | null; short?: boolean }; from?: FundingMode }
  | { name: "spending"; roomId: string; total?: number }
  | { name: "member" | "remove"; who: Person }
  | { name: "blocksFull"; who: Person; room: RoomRef }
  | { name: "report"; who: Person; room: RoomRef; anchor?: RoomAnchor };

const stack = ref<View[]>([]);
const view = computed(() => stack.value[stack.value.length - 1] ?? null);
const state = computed(() => props.host.state);
const info = computed(() => state.value?.info ?? null);
const closing = computed(() => info.value?.closingAt ?? null);
const withdrawn = ref(false);
/** 玩到一半、或正要看房間為什麼結束時，不跳「裝到主畫面」。 */
watch(() => !!state.value || withdrawn.value, (on) => { installPrompt.inRoom = on; }, { immediate: true });
onUnmounted(() => { installPrompt.inRoom = false; });
const isHost = computed(() => !!info.value && info.value.host === info.value.self);
const busy = ref(false);
const error = ref("");
const reportTitle = ref("");
const payTitle = ref("");
const blocksUrl = computed(() => props.blocksHref ?? lp("/settings/content#blocked"));

/** 說明頁在主站；卡片 App 網域沒有這一頁。 */
const aboutUrl = computed(() => { const site = mainSiteLinks({ locale: locale.value, lp }); return site.origin + site.lp("/room-credits"); });

// ---- 面板的進出 ----
const body = ref<HTMLElement | null>(null);
/** 開第一張時焦點由 PresetSheet 放；在面板裡換張時由這裡放。 */
async function show(next: View[], focus = true) {
  const inside = stack.value.length > 0;
  error.value = "";
  stack.value = next;
  if (!inside || !next.length || !focus) return;
  await nextTick();
  const first = body.value?.querySelector<HTMLElement>("[data-autofocus], input[type=radio], textarea") ?? body.value;
  first?.focus({ preventScroll: first === body.value });
}
const push = (next: View) => show([...stack.value, next]);
const back = () => show(stack.value.slice(0, -1));
const closeAll = () => show([]);

function open(panel: RoomPanelName, memberId?: string | null, anchor?: RoomAnchor): boolean | Promise<boolean> {
  const now = state.value;
  if (!now) return false;
  if (panel === "payment") {
    if (!now.funding && now.aiOff === undefined) return false;
    return openPayment(false);
  }
  if (panel === "invite" || panel === "members") { void show([{ name: panel }]); return true; }
  // 舞台認得、這一版還沒有的面板：說做不到，不開一張空的
  if (panel !== "member") return false;
  const who = now.members.find((m) => m.id === memberId);
  if (!who) return false;
  if (who.id === now.info.self) void show([{ name: "members" }]);
  else if (anchor) void show([{ name: "report", who: person(who), room: roomRef()!, anchor }]);
  else void show([{ name: "member", who: person(who) }]);
  return true;
}
const person = ({ id, name, avatarUrl }: Person): Person => ({ id, name, avatarUrl });
const roomRef = (): RoomRef | null => state.value ? { code: state.value.code, cardName: state.value.cardName } : null;

/** 被處分的人想開房或進房時，由宿主叫。 */
const showRestricted = (until: number) => { void show([{ name: "restricted", until }]); };
const showBlockedExtensions = (names: string[]) => { if (names.length) void show([{ name: "blockedExtensions", names }]); };
const showWithdrawn = () => { withdrawn.value = true; };
defineExpose({ open, waitFunding, showRestricted, showBlockedExtensions, showWithdrawn, asked });

watch(state, (now) => {
  if (now) { withdrawn.value = false; return; }
  const keep = stack.value.filter((v) => v.name === "report" || v.name === "blocksFull" || v.name === "restricted" || v.name === "blockedExtensions" || v.name === "spending");
  if (keep.length !== stack.value.length) void show(keep);
});

// ---- 房主的動作 ----
async function run(action: () => Promise<unknown>, done?: () => void) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await action();
    done?.();
  } catch (err) {
    error.value = roomErrorCode(err) === "NOT_ALLOWED" ? t("rooms.notHost") : t("rooms.actionFailed");
  } finally {
    busy.value = false;
  }
}
const setLocked = (on: boolean) => run(() => props.host.setLocked(on));
const removeMember = (who: Person) => run(() => props.host.remove(who.id), () => { void show(stack.value.filter((v) => !("who" in v) || v.who.id !== who.id)); });
const endRoom = () => run(() => props.host.end(), () => { void closeAll(); });

// ---- 成員 ----
function memberNote(m: RoomPanelMember): string {
  const now = info.value!;
  const parts: string[] = [];
  if (m.id === now.host) parts.push(t("rooms.members.host"));
  if (m.spectator) parts.push(t("rooms.members.spectator"));
  // 在線狀態不公開的房間一律不寫：現任主控者自己看得到，也不在這裡顯示，免得旁邊的人瞄到
  if (now.presence === "everyone" && m.id !== now.self && (m.presence === "away" || m.presence === "offline")) parts.push(t(`rooms.members.${m.presence}`));
  if (m.muted) parts.push(t("rooms.members.blocked"));
  return parts.join(t("rooms.members.separator"));
}
const display = (m: Person) => m.id === info.value?.self ? t("rooms.members.you", { name: m.name }) : m.name;
const live = (who: Person) => state.value?.members.find((m) => m.id === who.id) ?? null;

// ---- 封鎖：可以解除，所以按下去就做，不先問 ----
interface Toast { message: string; label?: string; act?: () => void }
const toast = ref<Toast | null>(null);
async function block(who: Person, room: RoomRef) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    const { roomSynced, blockId } = await blockRoomMember({ code: room.code, cardName: room.cardName }, who, token);
    // 名單已經存好；還在這個房間、房間卻沒跟上時才說，並給重試
    const late = roomSynced === false && state.value?.code === room.code;
    toast.value = late ? { message: t("rooms.block.late", { name: who.name }), label: t("rooms.block.retry"), act: () => { void block(who, room); } }
      : { message: t("rooms.block.done", { name: who.name }), ...(blockId ? { label: t("rooms.block.undo"), act: () => { void undoBlock(blockId, who, room); } } : {}) };
    await closeAll();
  } catch (err) {
    if (roomErrorCode(err) === "block_limit_reached") { toast.value = null; await push({ name: "blocksFull", who, room }); }
    else if (view.value) error.value = t("rooms.actionFailed");
    else toast.value = { message: t("rooms.actionFailed"), label: t("rooms.block.retry"), act: () => { void block(who, room); } };
  } finally {
    busy.value = false;
  }
}
async function undoBlock(id: string, who: Person, room: RoomRef) {
  if (busy.value) return;
  busy.value = true;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    await unblock({ id }, token, room.code);
    toast.value = { message: t("rooms.blocks.unblocked", { name: who.name }) };
  } catch {
    toast.value = { message: t("rooms.actionFailed"), label: t("rooms.block.retry"), act: () => { void undoBlock(id, who, room); } };
  } finally {
    busy.value = false;
  }
}

// ---- AI 積分 ----
const funding = useRoomFunding({
  link: () => state.value?.funding ?? null,
  identity: () => state.value?.code,
  token: () => session.accessToken(),
  reopen: async () => props.host.openFunding?.(),
  told: toldFunding,
  personal: (link, ids) => props.host.personal?.(link, ids),
});
let openingPayment: Promise<boolean> | null = null;
function openPayment(fromMembers: boolean): boolean | Promise<boolean> {
  const before = stack.value;
  const showPayment = () => {
    if (before !== stack.value || !funding.current() || !payStep.value) return false;
    void show(fromMembers ? [...before, payStep.value] : [payStep.value]);
    return true;
  };
  if (funding.current()) return showPayment();
  if (!openingPayment) {
    openingPayment = waitFunding().then(ok => ok && showPayment()).finally(() => { openingPayment = null; });
  }
  return openingPayment;
}
async function waitFunding(ms?: number) {
  try { return await funding.waitFunding(ms) && funding.current(); }
  catch { toast.value = { message: t("rooms.actionFailed") }; return false; }
}
async function beforePay(mode: FundingMode, id?: string) {
  const from = stake.value;
  return await funding.waitFunding() && funding.current() && id === money.value?.mine?.paymentId &&
    from === stake.value && modes.value.includes(mode) && (!!from || canPay.value);
}
const money = computed(() => { const now = funding.state.value; return now && state.value?.aiOff ? { ...now, ai: { status: "off" as const } } : now; });
const nameOf = (id: string) => state.value?.members.find((m) => m.id === id)?.name ?? "";
// 收起表單不等於請求失敗。只在同房、付款版本未前進且尚未收到明確結果時重用。
const attempts = new Map<string, string>();
watch([
  () => state.value?.funding?.roomId,
  () => Math.max(state.value?.funding?.revision ?? 0, money.value?.revision ?? 0),
], () => attempts.clear());
/** 一個人全付時才有。 */
const payer = computed(() => money.value?.funding?.mode === "host" ? money.value.funding.payers[0] ?? null : null);
/** 自己這時要付的是哪一種；按了停止分攤仍付到這一局結束，也算。 */
const stake = computed<FundingMode | null>(() => { const now = money.value, m = now?.mine; return m && m.status !== "ended" ? m.mode ?? now.funding?.mode ?? "host" : null; });
const modes = computed(() => fundingModes(money.value));
/** 離開的人還會一起付到這一局結束，名單上卻找不到了：記住看過的名字。 */
const seen = new Map<string, string>();
watch(() => state.value?.members, (list) => { for (const m of list ?? []) seen.set(m.id, display(m)); }, { immediate: true });
/** 正在分攤的人，自己放最後。有人的名字不知道就整份不列，免得看起來像少了人。 */
const split = computed(() => {
  const now = money.value?.funding;
  if (now?.mode !== "split") return null;
  const members = state.value?.members ?? [], found = [...now.payers].sort((a, b) => Number(a.isSelf) - Number(b.isSelf)).map((p) => { const m = members.find((one) => one.id === p.memberId); return m ? display(m) : seen.get(p.memberId) ?? ""; });
  const names = found.every(Boolean) ? found : [];
  return { names, text: new Intl.ListFormat(locale.value, { type: "conjunction" }).format(names), alone: now.payers.length === 1 && now.payers[0]!.isSelf };
});
const going = computed(() => money.value?.ai.status === "ready");
const stalled = computed(() => ["needs_payer", "payer_short"].includes(money.value?.ai.status ?? ""));
/** 站方或這張卡現在不能用 AI：誰補積分、改上限都沒有用。 */
const offNote = computed(() => {
  const now = money.value;
  return !now ? "" : !now.available || now.ai.status === "off" ? t("rooms.pay.off") : now.ai.status === "card_unavailable" ? t("rooms.pay.cardOff") : "";
});
const payNote = computed(() => {
  const now = money.value;
  if (!now || offNote.value) return offNote.value;
  if (now.ai.status === "payer_short" || (now.mine?.status === "paused" && !going.value) || (now.mine?.status === "stopping" && stalled.value)) return t("rooms.pay.paused");
  if (now.mine?.status === "stopping") return t("rooms.pay.stoppingShort");
  if (split.value) {
    const { names, text, alone } = split.value;
    return alone ? t("rooms.pay.onlyYouShort") : names.length > 1 ? t("rooms.pay.splitBy", { names: text }) : names.length ? t("rooms.pay.splitByOne", { name: text }) : t("rooms.pay.modeSplit");
  }
  if (!payer.value) return t("rooms.pay.nobody");
  return payer.value.isSelf ? t("rooms.pay.byYou") : t("rooms.pay.by", { name: nameOf(payer.value.memberId) });
});
/** 沒有人支付，或支付的人暫停了：這時別人可以支付。別人在分攤時，隨時可以加入或改由自己全付。 */
const canPay = computed(() => { const now = money.value; return !!now && !stake.value && modes.value.length > 0 && (now.funding?.mode === "split" || ["needs_payer", "payer_short"].includes(now.ai.status)); });
/** 成員面板的「AI 積分」點下去到哪裡；沒有他能做的就只是一列字。 */
const payStep = computed<View | null>(() => {
  const now = money.value, roomId = state.value?.funding?.roomId;
  if (!now || !roomId) return null;
  if (stake.value) return { name: "payment" };
  // 兩種都有時先停在一人付，分攤要他自己選
  if (canPay.value) return { name: "pay", roomId, modes: [...modes.value].sort() };
  return now.mine?.status === "ended" && now.mine.spent ? { name: "spending", roomId, total: now.mine.spent } : null;
});
/** AI 停了，請別人接著付。支付的人暫停時也算：不說是誰、為什麼。 */
const offer = computed(() => orphaned.value || (canPay.value && (funding.dropped.value || money.value!.ai.status === "payer_short")));
/** 他停止分攤以後，AI 才因為沒有人付停下。自己一按就停的不算，他知道。 */
const orphaned = ref(false);
watch(money, (now, was) => {
  if (now?.mine?.status !== "stopping" || !stalled.value) orphaned.value = false;
  else if (was?.mine?.status === "stopping" && was.ai.status === "ready") orphaned.value = true;
});
const offerHidden = ref(false);
// 自己收起過，這間房就不再問他，之後從成員面板付；沒收起過的人，下一次暫停還是看得到
watch(() => state.value?.funding?.roomId, () => { offerHidden.value = false; });
/** 自己支付、AI 因此停了：積分不夠或上限不夠。分攤時只要還有人付得出來，AI 沒停，就不出這一條。收起只收這一次，換了上限還是不夠會再說；原因在「AI 積分」面板也看得到。 */
const pause = computed(() => { const m = money.value?.mine; return !offNote.value && !going.value && stake.value && m?.status === "paused" && m.pauseReason ? `${m.pauseReason} ${m.paymentId}` : ""; });
const pauseHidden = ref("");
watch(pause, (now) => { if (!now) pauseHidden.value = ""; });
/** 一次只出一條；房間要結束時都不出。 */
const payBar = computed(() => !state.value || closing.value !== null || paused.value ? null
  : pause.value ? pause.value === pauseHidden.value ? null : pause.value.startsWith("limit") ? "limit" as const : "credits" as const
  : offer.value && !offerHidden.value ? "dropped" as const : null);
// 開始、暫停和停止都會動到積分：右上角跟著更新
watch(() => { const m = money.value?.mine; return m ? `${m.paymentId} ${m.status}` : ""; }, (now) => { if (now) void session.refreshWallet?.(); });
// 正在改上限時不能用了：回到上一張
watch(offNote, (now) => { if (now && view.value?.name === "pay" && view.value.from) void (stack.value.length > 1 ? back() : show([{ name: "payment" }])); });
// 自己的支付停了，或這時已經有別人在付：開著的面板不留著
watch([stake, canPay], ([mine, can]) => {
  const from = stack.value.find((v) => v.name === "pay" && v.from);
  // 剛加入分攤、回應比狀態晚到或沒收到：換成看得到自己在分攤的那一張，不無聲關掉
  if (!from && mine === "split" && view.value?.name === "pay") return void show([...stack.value.slice(0, -1), { name: "payment" }]);
  if (from?.name === "pay" ? mine !== from.from : stack.value.some((v) => v.name === "payment") ? !mine : view.value?.name === "pay" && !can) void closeAll();
});
// 停止後再存上限會變成重新加入：正在改的表單收回，要加入得他自己按
watch(() => money.value?.mine?.status, (now) => { if (now === "stopping" && view.value?.name === "pay" && view.value.limit !== undefined) void show([...stack.value.slice(0, -1).filter((v) => v.name !== "payment"), { name: "payment" }]); });
/** 表單開著時付法變少了，只留現在還能用的；改上限和付法無關。 */
const payModes = (v: Extract<View, { name: "pay" }>) => v.limit === undefined ? v.modes.filter((m) => modes.value.includes(m)) : v.modes;
/** 伺服器收下了。改上限、從分攤改過來的回到上一張；剛加入分攤的留在這裡，看得到自己已經在分攤。 */
function paid(now: FundingState) {
  const under = stack.value[stack.value.length - 2];
  if (under?.name === "payment") void back();
  else if (now.mine?.mode === "split" && now.mine.status !== "ended" && !(view.value?.name === "pay" && view.value.limit !== undefined)) void show([...stack.value.slice(0, -1), { name: "payment" }]);
  else void closeAll();
  funding.apply(now);
}

/** 面板開著時提示會被蓋在後面，改由面板自己說。 */
const restored = ref(false);
watch(() => view.value?.name, () => { restored.value = false; });
let endedToast: typeof toast.value = null, startedToast: typeof toast.value = null;
// 那個人又停了：「你不用付」不再成立，跟著收掉
watch(payer, (now) => { if (!now && toast.value && toast.value === startedToast) toast.value = null; });
function toldFunding(event: FundingEvent) {
  if (event.kind === "started") {
    const name = nameOf(event.payer.memberId);
    if (event.payer.isSelf) { if (view.value?.name !== "payment") toast.value = { message: t("rooms.pay.startedMine") }; }
    else if (name) { toast.value = { message: t("rooms.pay.started", { name }) }; startedToast = toast.value; }
    return;
  }
  if (event.kind === "splitRestored") { if (view.value?.name === "payment") restored.value = true; else toast.value = { message: t("rooms.pay.restored") }; return; }
  // 結束的提示還開著就換數字；已經收掉就不再跳一次，明細裡看得到最新的
  if (event.kind === "recounted") { if (toast.value && toast.value === endedToast) endedToast.message = t("rooms.pay.ended", { n: whole(event.spent) }); return; }
  const { roomId, reason, spent } = event;
  if (spent) { toast.value = { message: t("rooms.pay.ended", { n: whole(spent) }), label: t("rooms.pay.detail"), act: () => { toast.value = null; void show([{ name: "spending", roomId, total: money.value?.mine?.spent ?? spent }]); } }; endedToast = toast.value; }
  else if (reason === "stopped") toast.value = { message: t("rooms.pay.stopped") };
  else if (reason === "time_limit") toast.value = { message: t("rooms.pay.timeUp") };
  else if (reason === "other_room") toast.value = { message: t("rooms.pay.otherRoom") };
}

// ---- 本人提問：誰問誰付 ----
const askedIn = ref(askedRooms());
/** 問過的人看得到自己的明細；「AI 積分」那一列已經通到明細時不重複。 */
const askedRoom = computed(() => { const id = state.value?.funding?.roomId; return id && askedIn.value.includes(id) && payStep.value?.name !== "spending" ? id : null; });
/** 別人支付房間 AI 時剛說過「你不用付」，所以第一次提問由站上說清楚，不靠卡片。忙線、斷線、不能用由卡片說。 */
function asked(notice: RoomAskNotice) {
  const roomId = state.value?.funding?.roomId;
  if (notice.kind === "ended") { void session.refreshWallet?.(); return; }
  if (notice.kind === "refused") {
    if (notice.reason === "credits") toast.value = { message: t("rooms.pay.creditsShort"), label: t("rooms.pay.topUp"), act: () => { toast.value = null; window.open(topUpUrl(), "_blank", "noopener"); } };
    return;
  }
  if (!roomId || askedIn.value.includes(roomId)) return;
  askedIn.value = [...askedIn.value, roomId];
  rememberAsked(askedIn.value);
  toast.value = { message: t("rooms.ask.mine") };
}
async function stopPaying() {
  const roomId = state.value?.funding?.roomId, paymentId = money.value?.mine?.paymentId;
  if (busy.value || !roomId || !paymentId) return;
  busy.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    if (!await funding.waitFunding() || !funding.current() || paymentId !== money.value?.mine?.paymentId || money.value.mine.status === "stopping" || !stake.value) return;
    const next = await stopFunding(token, { roomId, paymentId });
    if (state.value?.funding?.roomId !== roomId) return;
    attempts.clear();
    funding.apply(next);
    // 停止鈕換成別的了：焦點留在面板裡，用鍵盤的人才不會掉出去
    await nextTick();
    if (view.value?.name === "payment" && !body.value?.contains(document.activeElement)) body.value?.focus({ preventScroll: true });
  } catch (err) {
    if (state.value?.funding?.roomId === roomId && fundingRefused(err)) attempts.clear();
    if (view.value) error.value = t("rooms.actionFailed"); else toast.value = { message: t("rooms.actionFailed") };
    void funding.refresh();
  } finally {
    busy.value = false;
  }
}
const setLimit = (from: View[]) => {
  const roomId = state.value?.funding?.roomId, mine = money.value?.mine;
  if (roomId && mine && stake.value) void show([...from, { name: "pay", roomId, modes: [stake.value], limit: mine.creditLimit, from: stake.value }]);
};
/** 已經在分攤的人：重新加入，或改成全由他支付。 */
const payFromShare = (mode: FundingMode) => {
  const roomId = state.value?.funding?.roomId, mine = money.value?.mine;
  if (roomId && mine && stake.value) void push({ name: "pay", roomId, modes: [mode], share: { limit: mine.creditLimit, short: mine.pauseReason === "limit" }, from: stake.value });
};

// ---- 遊戲停住 ----
const paused = computed(() => !!info.value?.leadPaused && !!selfMember.value?.spectator);
const selfMember = computed(() => state.value?.members.find((m) => m.id === info.value?.self) ?? null);

const blockedExtNames = computed(() => {
  if (view.value?.name !== "blockedExtensions") return "";
  return new Intl.ListFormat(locale.value, { type: "conjunction" }).format(
    view.value.names.map((name) => t("rooms.extensions.quoted", { name })),
  );
});

const title = computed(() => {
  const v = view.value;
  switch (v?.name) {
    case "restricted": return t("rooms.restricted.title");
    case "blockedExtensions": return t("rooms.extensions.openBlockedTitle");
    case "pay": return payTitle.value;
    case "payment": return t("rooms.pay.method");
    case "spending": return t("rooms.spending.title");
    case "invite": return t("rooms.invite.title");
    case "members": return t("rooms.members.title");
    case "end": return t("rooms.end.title");
    case "member": return v.who.name;
    case "remove": return t("rooms.remove.title", { name: v.who.name });
    case "blocksFull": return t("rooms.block.fullTitle");
    case "report": return reportTitle.value;
    default: return "";
  }
});
</script>

<template>
  <template v-if="ready">
    <Teleport v-if="closing !== null || withdrawn" to="body">
      <RoomClosing :closing-at="closing" :now="() => host.now()" :has-saves="state?.hasSaves ?? false" @dismiss="withdrawn = false" />
    </Teleport>
    <Teleport v-if="paused" to="body">
      <section class="room-paused" role="status" data-testid="room-paused">
        <strong>{{ $t("rooms.paused.title") }}</strong>
        <!-- 房間要結束時不說會繼續 -->
        <p v-if="closing === null">{{ $t("rooms.paused.body") }}</p>
      </section>
    </Teleport>

    <!-- 放在上面：玩家可能還在操作，卡片的輸入框與按鈕多半在下方，不能蓋住 -->
    <Teleport v-if="payBar" to="body">
      <section class="room-bar" role="status" :data-testid="`room-pay-${payBar}`">
        <div class="room-bar__text">
          <strong>{{ $t("rooms.pay.paused") }}</strong>
          <p>{{ $t(payBar === "credits" ? "rooms.pay.creditsShort" : payBar === "limit" ? "rooms.pay.limitShort" : "rooms.pay.dropped") }}</p>
        </div>
        <div class="room-bar__actions">
          <a v-if="payBar === 'credits'" class="btn btn--primary" :href="topUpUrl()" target="_blank" rel="noopener" data-testid="room-pay-main">{{ $t("rooms.pay.topUp") }}</a>
          <button v-else type="button" class="btn btn--primary" data-testid="room-pay-main" @click="payBar === 'limit' ? setLimit([]) : orphaned && modes.includes('split') ? payFromShare('split') : open('payment')">{{ $t(payBar === "limit" ? "rooms.pay.adjust" : orphaned && modes.includes("split") ? "rooms.pay.split" : modes.includes("host") ? "rooms.pay.title" : "rooms.pay.split") }}</button>
        </div>
        <button type="button" class="btn btn--icon btn--ghost room-bar__close" :aria-label="$t('dialog.close')" data-testid="room-pay-close" @click="payBar === 'dropped' ? offerHidden = true : pauseHidden = pause">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </section>
    </Teleport>

    <PresetSheet v-if="view" :title="title" testid="room-panel" @close="back">
      <!-- 從卡片裡打開時瀏覽器當成用鍵盤，焦點落在關閉鈕會多一圈框：沒有指定按鈕的面板，焦點先放在內容 -->
      <div ref="body" class="room-panel" :data-view="view.name" tabindex="-1" :data-autofocus="['restricted', 'blockedExtensions', 'remove', 'end'].includes(view.name) ? undefined : ''">
        <template v-if="view.name === 'restricted'">
          <p class="muted">{{ $t("rooms.restricted.body", { time: dateTime(view.until) }) }}</p>
          <div class="modal__actions"><button type="button" class="btn btn--primary" data-autofocus data-testid="restricted-ok" @click="closeAll">{{ $t("rooms.ok") }}</button></div>
        </template>
        <template v-else-if="view.name === 'blockedExtensions'">
          <p class="muted">{{ $t("rooms.extensions.openBlockedBody", { names: blockedExtNames }, view.names.length) }}</p>
          <div class="modal__actions"><button type="button" class="btn btn--primary" data-autofocus data-testid="blocked-extensions-ok" @click="closeAll">{{ $t("rooms.ok") }}</button></div>
        </template>

        <RoomInvite v-else-if="view.name === 'invite' && state" :code="state.code" :url="state.url" :card-name="state.cardName" :locked="state.info.locked || closing !== null" :can-unlock="isHost && closing === null" :busy="busy" @unlock="setLocked(false)" />

        <template v-else-if="view.name === 'members' && state">
          <div class="room-panel__rows">
            <RoomRow v-for="m in state.members" :key="m.id" person :title="display(m)" :avatar="m.avatarUrl" :note="memberNote(m)" :action="m.id !== state.info.self" @click="m.id !== state.info.self && push({ name: 'member', who: person(m) })" />
          </div>
          <div v-if="payNote || askedRoom" class="room-panel__rows room-panel__host">
            <RoomRow v-if="payNote" :title="$t('rooms.pay.method')" :note="payNote" :action="!!payStep" data-testid="room-payment" @click="payStep && openPayment(true)" />
            <RoomRow v-if="askedRoom" action :title="$t('rooms.spending.title')" data-testid="room-asked" @click="push({ name: 'spending', roomId: askedRoom })" />
          </div>
          <button v-if="closing === null" type="button" class="btn btn--lg" data-testid="room-invite" @click="push({ name: 'invite' })">{{ $t("rooms.invite.title") }}</button>
          <div v-if="isHost" class="room-panel__rows room-panel__host">
            <label v-if="closing === null" class="room-panel__switch">
              <strong>{{ $t("rooms.members.lock") }}</strong>
              <input type="checkbox" role="switch" :checked="state.info.locked" :disabled="busy" data-testid="room-lock" @change="($event.target as HTMLInputElement).checked = state!.info.locked; setLocked(!state!.info.locked)" />
            </label>
            <RoomRow action danger :title="$t('rooms.members.end')" data-testid="room-end" @click="push({ name: 'end' })">
              <template #icon><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9" /></svg></template>
            </RoomRow>
          </div>
        </template>

        <div v-else-if="view.name === 'member'" class="room-panel__rows">
          <RoomRow action :title="$t('rooms.member.report')" data-testid="member-report" @click="push({ name: 'report', who: view.who, room: roomRef()! })">
            <template #icon><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V4h11l-2 4 2 4H6" /></svg></template>
          </RoomRow>
          <RoomRow v-if="live(view.who)?.muted" :to="blocksUrl" :title="$t('rooms.member.unblock')">
            <template #icon><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M6 6l12 12" /></svg></template>
          </RoomRow>
          <RoomRow v-else action :title="$t('rooms.member.block')" :disabled="busy" data-testid="member-block" @click="block(view.who, roomRef()!)">
            <template #icon><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M6 6l12 12" /></svg></template>
          </RoomRow>
          <RoomRow v-if="isHost && live(view.who)" action :title="$t('rooms.member.remove')" data-testid="member-remove" @click="push({ name: 'remove', who: view.who })">
            <template #icon><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9" /></svg></template>
          </RoomRow>
        </div>

        <!-- 危險的動作：留下的選項在前、焦點也在那裡 -->
        <template v-else-if="view.name === 'remove'">
          <p class="muted">{{ $t("rooms.remove.body", { name: view.who.name }) }}</p>
          <div class="room-panel__confirm">
            <button type="button" class="btn" data-autofocus @click="back">{{ $t("rooms.remove.keep", { name: view.who.name }) }}</button>
            <button type="button" class="btn room-panel__danger" :disabled="busy" data-testid="remove-confirm" @click="removeMember(view.who)">{{ $t("rooms.member.remove") }}</button>
          </div>
        </template>
        <template v-else-if="view.name === 'end'">
          <p class="muted">{{ $t("rooms.end.body") }}</p>
          <div class="room-panel__confirm">
            <button type="button" class="btn" data-autofocus @click="back">{{ $t("rooms.end.keep") }}</button>
            <button type="button" class="btn room-panel__danger" :disabled="busy" data-testid="end-confirm" @click="endRoom">{{ $t("rooms.members.end") }}</button>
          </div>
        </template>
        <template v-else-if="view.name === 'blocksFull'">
          <p class="muted">{{ $t("rooms.block.fullBody", { name: view.who.name }) }}</p>
          <div class="modal__actions">
            <button type="button" class="btn" @click="back">{{ $t("dialog.cancel") }}</button>
            <a class="btn btn--primary" :href="blocksUrl" target="_blank" rel="noopener">{{ $t("rooms.block.manage") }}</a>
          </div>
        </template>

        <!-- 改完上限回到上一張，看得到新的上限 -->
        <RoomPay
          v-else-if="view.name === 'pay'" :key="`${view.roomId} ${view.modes}`" v-model:title="payTitle" :room-id="view.roomId" :payment-id="money?.mine?.paymentId" :attempts="attempts" :before-pay="beforePay" :modes="payModes(view)" :limit="view.limit" :share="view.share" :about-href="aboutUrl"
          @close="back" @done="paid" @gone="(off) => { closeAll(); if (off) toast = { message: $t('rooms.pay.off') }; funding.refresh(); }"
        />
        <RoomPayment
          v-else-if="view.name === 'payment' && money?.mine" :mine="money.mine" :busy="busy" :off="offNote" :about-href="aboutUrl" :modes="modes" :restored="restored"
          :split="stake === 'split' ? { names: split?.text ?? '', alone: !!split?.alone, going, stalled } : undefined" @stop="stopPaying" @limit="setLimit(stack)" @pay="payFromShare"
        />
        <RoomSpending v-else-if="view.name === 'spending'" :key="view.roomId" :room-id="view.roomId" :total="view.total" />

        <RoomReport
          v-else-if="view.name === 'report'" :key="view.who.id" v-model:title="reportTitle" :can-block="!live(view.who)?.muted"
          :target="{ roomCode: view.room.code, memberId: view.who.id, nickname: view.who.name, avatarUrl: view.who.avatarUrl, anchor: view.anchor }"
          @close="closeAll" @block="block(view.who, view.room)"
        />

        <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
      </div>
    </PresetSheet>

    <Teleport to="body">
      <ActionToast v-if="toast" class="room-toast" :class="{ 'room-toast--top': paused || (!payBar && closing === null) }" :message="toast.message" :action-label="toast.label" :busy="busy" @action="toast.act?.()" @dismiss="toast = null" />
    </Teleport>
  </template>
</template>

<style scoped>
.room-panel { display: grid; gap: var(--s-3); }
.room-panel :deep(p) { margin: 0; }
/* 韓文在空白處換行，不從詞中間斷開 */
.room-panel:lang(ko), .room-bar:lang(ko) { word-break: keep-all; overflow-wrap: anywhere; }
.room-panel__rows { display: grid; margin: 0 calc(-1 * var(--s-2)); }
.room-panel__host { padding-top: var(--s-2); border-top: 1px solid var(--line); }
.room-panel:focus { outline: none; }
/* 長的清單還能往下捲時，底部淡出，不把最後一列攔腰切斷；捲到底時落在面板的留白裡，看不見 */
.room-panel:is([data-view="members"], [data-view="spending"]) { display: flex; flex-direction: column; padding-bottom: 12px; }
.room-panel:is([data-view="members"], [data-view="spending"])::after { content: ""; position: sticky; bottom: calc(-1 * var(--s-4)); flex: none; height: 28px; margin: calc(-1 * var(--s-3)) calc(-1 * var(--s-2)) -28px; background: linear-gradient(transparent, var(--surface)); pointer-events: none; }
.room-panel__switch { display: flex; align-items: center; gap: var(--s-3); min-height: 56px; padding: var(--s-1) var(--s-2); cursor: pointer; }
.room-panel__switch strong { flex: 1; min-width: 0; font-weight: 500; font-size: 15px; }
.room-panel__switch input { appearance: none; position: relative; flex: none; width: 36px; height: 22px; margin: 0; border-radius: var(--r-pill); background: var(--border-strong); cursor: pointer; transition: background var(--dur) var(--ease); }
.room-panel__switch input::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform var(--dur) var(--ease); }
.room-panel__switch input:checked { background: var(--accent-btn); }
.room-panel__switch input:checked::after { transform: translateX(14px); }
.room-panel__switch input:disabled { opacity: .5; cursor: default; }
/* 矮的手機：每列收窄，一般人數的房間不用捲就看得到最後的「結束房間」 */
@media (max-height: 700px) {
  .room-panel[data-view="members"] { gap: var(--s-2); }
  .room-panel[data-view="members"] :deep(.room-row), .room-panel__switch { min-height: 48px; }
}
.room-panel__confirm { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--s-2); margin-top: var(--s-1); }
.room-panel__danger { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 55%, transparent); background: transparent; }
@media (max-width: 480px) {
  .room-panel__confirm { flex-direction: column; }
  .room-panel__confirm .btn { width: 100%; min-height: var(--h-lg); height: auto; padding-block: var(--s-2); white-space: normal; }
}
/* 停住的橫條與失敗提示都壓過安裝提示（z-index 95），不然看不到，「再試一次」也按不到。
   提示一句話加一顆按鈕，不讓它縮成半個螢幕寬 */
.room-toast { width: max-content; z-index: 97; }
/* 提示自己冒出來，平常放在上面，不蓋住卡片下方的輸入框；上面已經有橫條時才放下面 */
.room-toast--top { bottom: auto; top: calc(72px + env(safe-area-inset-top)); }
.room-paused, .room-bar {
  position: fixed; z-index: 96; left: 50%; bottom: calc(var(--s-3) + env(safe-area-inset-bottom)); transform: translateX(-50%);
  width: min(560px, calc(100vw - 2 * var(--s-3))); padding: var(--s-3) var(--s-4);
  background: var(--surface); color: var(--text); border-radius: var(--r-lg); box-shadow: 0 0 0 1px var(--line), var(--shadow-md);
}
.room-bar { bottom: auto; top: calc(60px + env(safe-area-inset-top)); display: grid; grid-template-columns: 1fr auto; align-items: center; gap: var(--s-2); padding: var(--s-2) var(--s-2) var(--s-3) var(--s-4); }
.room-bar__text { min-width: 0; }
.room-bar__close { grid-column: 2; grid-row: 1; align-self: start; width: var(--h-lg); height: var(--h-lg); }
.room-bar__actions { grid-column: 1 / -1; display: flex; justify-content: flex-end; margin-inline-end: var(--s-2); }
@media (min-width: 560px) {
  .room-bar { grid-template-columns: 1fr auto auto; padding-block: var(--s-2); }
  .room-bar__actions { grid-column: 2; grid-row: 1; }
  .room-bar__close { grid-column: 3; align-self: center; }
}
.room-panel :deep(.room-sum) { display: grid; margin: 0; }
.room-panel :deep(.room-sum div) { display: flex; justify-content: space-between; align-items: baseline; gap: var(--s-4); min-height: 32px; font-size: 14px; }
.room-panel :deep(.room-sum dt) { color: var(--text-2); }
.room-panel :deep(.room-sum dd) { margin: 0; font-weight: 500; text-align: end; font-variant-numeric: tabular-nums; }
.room-paused p, .room-bar p { margin: 2px 0 0; font-size: 14px; line-height: 1.5; color: var(--text-2); }
</style>
