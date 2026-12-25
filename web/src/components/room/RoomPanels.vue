<script setup lang="ts">
/**
 * 聯機房間的平台面板：邀請、成員、檢舉、封鎖、移出、結束，以及遊戲停住時選人接手。
 *
 * 由站台畫在卡片之上，卡片關不掉、也不能代按。宿主交進 RoomPanelHost，並用露出的兩個方法開面板：
 *   open(panel, memberId?, anchor?)  卡片要求打開面板時叫；開不了回 false
 *   confirmStart(retentionHours?, extensions?)  開房之前叫；第一次看須知，之後直接回 true；有開擴充時每次都列出這間房會用哪些
 *   showWithdrawn()  房間因為這張卡不能再玩而結束時叫；別的結束原因不要叫
 * 倒數的那一條看 info.closingAt 自己出現。
 * 停住的那一條看 info.leadPaused 自己出現，停住的人回來就自己收掉。
 *
 * 檢舉與封鎖不靠房間連線，所以房間結束時這兩張留著，其餘的關掉。
 */
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useSession } from "@/lib/session";
import { dateTime } from "@/lib/format";
import { useLocalePath } from "@/lib/use-locale";
import { useRoomsMessages } from "@/lib/games-messages";
import { installPrompt } from "@/lib/pwa";
import { blockRoomMember, roomErrorCode, takeoverChoices, type RoomAnchor, type RoomExtension, type RoomPanelHost, type RoomPanelMember, type RoomPanelName } from "@/lib/rooms";
import PresetSheet from "@/components/preset/PresetSheet.vue";
import ActionToast from "@/components/ActionToast.vue";
import RoomClosing from "./RoomClosing.vue";
import RoomInvite from "./RoomInvite.vue";
import RoomExtensions from "./RoomExtensions.vue";
import RoomNotes from "./RoomNotes.vue";
import RoomReport from "./RoomReport.vue";
import RoomRow from "./RoomRow.vue";

const props = defineProps<{ host: RoomPanelHost; /** 封鎖名單的網址；卡片子網域沒有站內路由時由宿主給完整網址。 */ blocksHref?: string }>();
const { t } = useI18n();
const { lp } = useLocalePath();
const session = useSession();
const ready = useRoomsMessages();

type Person = Pick<RoomPanelMember, "id" | "name" | "avatarUrl">;
interface RoomRef { code: string; cardName: string }
type View =
  | { name: "start"; retentionHours?: number | null; extensions?: readonly RoomExtension[]; /** 須知看過了，只列擴充 */ seen?: boolean }
  | { name: "restricted"; until: number }
  | { name: "invite" | "members" | "takeover" | "end" }
  | { name: "member" | "remove"; who: Person }
  | { name: "block" | "blocksFull"; who: Person; room: RoomRef }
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
const blocksUrl = computed(() => props.blocksHref ?? lp("/settings/content#blocked"));

// ---- 面板的進出 ----
const body = ref<HTMLElement | null>(null);
/** 開第一張時焦點由 PresetSheet 放；在面板裡換張時由這裡放。 */
async function show(next: View[], focus = true) {
  const inside = stack.value.length > 0;
  error.value = "";
  stack.value = next;
  if (!inside || !next.length || !focus) return;
  await nextTick();
  (body.value?.querySelector<HTMLElement>("[data-autofocus]") ?? body.value?.querySelector<HTMLElement>("input, textarea, button, a"))?.focus();
}
const push = (next: View) => show([...stack.value, next]);
const back = () => { if (view.value?.name === "start") finishStart(false); else void show(stack.value.slice(0, -1)); };
const closeAll = () => show([]);

function open(panel: RoomPanelName, memberId?: string | null, anchor?: RoomAnchor): boolean {
  const now = state.value;
  if (!now || view.value?.name === "start") return false;
  if (panel !== "member") { void show([{ name: panel }]); return true; }
  const who = now.members.find((m) => m.id === memberId);
  if (!who) return false;
  if (who.id === now.info.self) void show([{ name: "members" }]);
  else if (anchor) void show([{ name: "report", who: person(who), room: roomRef()!, anchor }]);
  else void show([{ name: "member", who: person(who) }]);
  return true;
}
const person = ({ id, name, avatarUrl }: Person): Person => ({ id, name, avatarUrl });
const roomRef = (): RoomRef | null => state.value ? { code: state.value.code, cardName: state.value.cardName } : null;

const SEEN = "rooms.notes.seen";
let startDone: ((ok: boolean) => void) | null = null;
function seenNotes(): boolean { try { return localStorage.getItem(SEEN) === "1"; } catch { return false; } }
function confirmStart(retentionHours?: number | null, extensions: readonly RoomExtension[] = []): Promise<boolean> {
  const seen = seenNotes();
  if (seen && !extensions.length) return Promise.resolve(true);
  startDone?.(false);
  void show([{ name: "start", retentionHours, extensions, seen }]);
  return new Promise((resolve) => { startDone = resolve; });
}
function finishStart(ok: boolean) {
  if (ok) { try { localStorage.setItem(SEEN, "1"); } catch { /* 存不了就下次再看一次 */ } }
  void closeAll();
  startDone?.(ok);
  startDone = null;
}
/** 被處分的人想開房或進房時，由宿主叫。 */
const showRestricted = (until: number) => { startDone?.(false); startDone = null; void show([{ name: "restricted", until }]); };
const showWithdrawn = () => { withdrawn.value = true; };
defineExpose({ open, confirmStart, showRestricted, showWithdrawn });

watch(state, (now) => {
  if (now) { withdrawn.value = false; return; }
  const keep = stack.value.filter((v) => v.name === "report" || v.name === "block" || v.name === "blocksFull" || v.name === "start" || v.name === "restricted");
  if (keep.length !== stack.value.length) void show(keep);
});
watch(() => info.value?.leadPaused, (paused) => {
  minimized.value = false;
  pausedError.value = "";
  if (!paused && stack.value.some((v) => v.name === "takeover")) void show(stack.value.filter((v) => v.name !== "takeover"));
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

// ---- 封鎖 ----
const toast = ref<{ message: string; retry?: () => void } | null>(null);
async function block(who: Person, room: RoomRef) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("session required");
    const result = await blockRoomMember({ code: room.code, cardName: room.cardName }, who, token);
    // 名單已經存好；還在這個房間、房間卻沒跟上時才說，並給重試
    const late = result.roomSynced === false && state.value?.code === room.code;
    toast.value = late ? { message: t("rooms.block.late", { name: who.name }), retry: () => { void block(who, room); } } : { message: t("rooms.block.done", { name: who.name }) };
    if (view.value?.name === "block") await closeAll();
  } catch (err) {
    if (roomErrorCode(err) === "block_limit_reached") await show([...stack.value.filter((v) => v.name !== "block"), { name: "blocksFull", who, room }]);
    else error.value = t("rooms.actionFailed");
  } finally {
    busy.value = false;
  }
}

// ---- 遊戲停住 ----
const choices = computed(() => state.value?.info.leadPaused ? takeoverChoices(state.value) : null);
const minimized = ref(false);
const pausedError = ref("");
const pausedText = computed(() => {
  const c = choices.value;
  if (!c) return "";
  return t(c.others.length ? "rooms.paused.pick" : c.waitForHost && c.self ? "rooms.paused.wait" : c.self ? "rooms.paused.self" : "rooms.paused.watch");
});
async function takeover(who: Person) {
  if (busy.value) return;
  busy.value = true;
  error.value = pausedError.value = "";
  let message = "";
  try {
    await props.host.takeover(who.id);
  } catch (err) {
    const code = roomErrorCode(err);
    // CONFLICT：已經有人接手（那就收起來），或這個人的頁面在背景
    if (code === "CONFLICT" && !info.value?.leadPaused) return;
    message = code === "NOT_ALLOWED" && !isHost.value && info.value?.presence === "everyone" ? t("rooms.paused.hostHere")
      : (code === "CONFLICT" || code === "INVALID_ARGS") && who.id !== info.value?.self ? t("rooms.takeover.gone", { name: who.name })
      : t("rooms.actionFailed");
  } finally {
    busy.value = false;
    if (message) { if (view.value) error.value = message; else pausedError.value = message; }
  }
}
const selfMember = computed(() => state.value?.members.find((m) => m.id === info.value?.self) ?? null);

const title = computed(() => {
  const v = view.value;
  switch (v?.name) {
    case "start": return t("rooms.start.title");
    case "restricted": return t("rooms.restricted.title");
    case "invite": return t("rooms.invite.title");
    case "members": return t("rooms.members.title");
    case "takeover": return t("rooms.takeover.title");
    case "end": return t("rooms.end.title");
    case "member": return v.who.name;
    case "remove": return t("rooms.remove.title", { name: v.who.name });
    case "block": return t("rooms.block.title", { name: v.who.name });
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
    <Teleport v-if="choices" to="body">
      <button v-if="minimized" type="button" class="room-paused room-paused--small" data-testid="room-paused-open" @click="minimized = false">{{ $t("rooms.paused.title") }}</button>
      <section v-else class="room-paused" role="status" data-testid="room-paused">
        <div class="room-paused__text">
          <strong>{{ $t("rooms.paused.title") }}</strong>
          <!-- 那幾句都說進度還在；房間要結束時不成立 -->
          <p v-if="closing === null">{{ pausedText }}</p>
          <p v-if="pausedError" class="room-paused__error" role="alert">{{ pausedError }}</p>
        </div>
        <button type="button" class="btn btn--icon btn--ghost room-paused__hide" :aria-label="$t('rooms.paused.hide')" @click="minimized = true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
        <button v-if="choices.others.length" type="button" class="btn btn--primary btn--lg room-paused__go" data-testid="room-pick" @click="show([{ name: 'takeover' }])">{{ $t("rooms.paused.choose") }}</button>
        <button v-else-if="choices.self" type="button" class="btn btn--lg room-paused__go" :class="{ 'btn--primary': !choices.waitForHost }" :disabled="busy" data-testid="room-takeover-self" @click="takeover(selfMember!)">{{ $t("rooms.paused.me") }}</button>
      </section>
    </Teleport>

    <PresetSheet v-if="view" :title="title" testid="room-panel" @close="back">
      <div ref="body" class="room-panel" :data-view="view.name">
        <template v-if="view.name === 'start'">
          <p class="muted">{{ $t("rooms.start.body") }}</p>
          <RoomExtensions :items="view.extensions" mine />
          <RoomNotes v-if="!view.seen" :retention-hours="view.retentionHours" />
          <div class="modal__actions">
            <button type="button" class="btn" @click="finishStart(false)">{{ $t("dialog.cancel") }}</button>
            <button type="button" class="btn btn--primary" data-autofocus data-testid="room-start" @click="finishStart(true)">{{ $t("rooms.start.open") }}</button>
          </div>
        </template>

        <template v-else-if="view.name === 'restricted'">
          <p class="muted">{{ $t("rooms.restricted.body", { time: dateTime(view.until) }) }}</p>
          <div class="modal__actions"><button type="button" class="btn btn--primary" data-autofocus data-testid="restricted-ok" @click="closeAll">{{ $t("rooms.ok") }}</button></div>
        </template>

        <RoomInvite v-else-if="view.name === 'invite' && state" :url="state.url" :card-name="state.cardName" :locked="state.info.locked || closing !== null" :can-unlock="isHost && closing === null" :busy="busy" @unlock="setLocked(false)" />

        <template v-else-if="view.name === 'members' && state">
          <button v-if="choices?.others.length" type="button" class="btn btn--primary btn--lg" @click="push({ name: 'takeover' })">{{ $t("rooms.paused.choose") }}</button>
          <div class="room-panel__rows">
            <RoomRow v-for="m in state.members" :key="m.id" person :title="display(m)" :avatar="m.avatarUrl" :note="memberNote(m)" :action="m.id !== state.info.self" @click="m.id !== state.info.self && push({ name: 'member', who: person(m) })" />
          </div>
          <button v-if="closing === null" type="button" class="btn btn--lg" data-testid="room-invite" @click="push({ name: 'invite' })">{{ $t("rooms.invite.title") }}</button>
          <div v-if="isHost" class="room-panel__rows room-panel__host">
            <label v-if="closing === null" class="room-panel__switch">
              <span><strong>{{ $t("rooms.members.lock") }}</strong><small>{{ $t("rooms.members.lockHint") }}</small></span>
              <input type="checkbox" role="switch" :checked="state.info.locked" :disabled="busy" data-testid="room-lock" @change="($event.target as HTMLInputElement).checked = state!.info.locked; setLocked(!state!.info.locked)" />
            </label>
            <RoomRow action danger :title="$t('rooms.members.end')" data-testid="room-end" @click="push({ name: 'end' })">
              <template #icon><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9" /></svg></template>
            </RoomRow>
          </div>
        </template>

        <template v-else-if="view.name === 'takeover' && choices">
          <p class="muted">{{ $t("rooms.takeover.body") }}</p>
          <div class="room-panel__rows">
            <RoomRow v-if="choices.self && selfMember" person action :disabled="busy" :title="display(selfMember)" :avatar="selfMember.avatarUrl" :note="state!.info.leadSlipped.includes(selfMember.id) ? $t('rooms.takeover.slipped') : ''" @click="takeover(selfMember)" />
            <RoomRow v-for="m in choices.others" :key="m.id" person action :disabled="busy" :title="m.name" :avatar="m.avatarUrl" :note="state!.info.leadSlipped.includes(m.id) ? $t('rooms.takeover.slipped') : ''" @click="takeover(m)" />
          </div>
        </template>

        <div v-else-if="view.name === 'member'" class="room-panel__rows">
          <RoomRow action :title="$t('rooms.member.report')" data-testid="member-report" @click="push({ name: 'report', who: view.who, room: roomRef()! })">
            <template #icon><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V4h11l-2 4 2 4H6" /></svg></template>
          </RoomRow>
          <RoomRow v-if="live(view.who)?.muted" :to="blocksUrl" :title="$t('rooms.member.unblock')">
            <template #icon><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M6 6l12 12" /></svg></template>
          </RoomRow>
          <RoomRow v-else action :title="$t('rooms.member.block')" data-testid="member-block" @click="push({ name: 'block', who: view.who, room: roomRef()! })">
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
        <template v-else-if="view.name === 'block'">
          <p class="muted">{{ $t("rooms.block.body", { name: view.who.name }) }}</p>
          <div class="room-panel__confirm">
            <button type="button" class="btn" data-autofocus @click="back">{{ $t("dialog.cancel") }}</button>
            <button type="button" class="btn room-panel__danger" :disabled="busy" data-testid="block-confirm" @click="block(view.who, view.room)">{{ $t("rooms.member.block") }}</button>
          </div>
        </template>
        <template v-else-if="view.name === 'blocksFull'">
          <p class="muted">{{ $t("rooms.block.fullBody", { name: view.who.name }) }}</p>
          <div class="modal__actions">
            <button type="button" class="btn" @click="back">{{ $t("dialog.cancel") }}</button>
            <a class="btn btn--primary" :href="blocksUrl" target="_blank" rel="noopener">{{ $t("rooms.block.manage") }}</a>
          </div>
        </template>

        <RoomReport
          v-else-if="view.name === 'report'" :key="view.who.id" v-model:title="reportTitle" :can-block="!live(view.who)?.muted"
          :target="{ roomCode: view.room.code, memberId: view.who.id, nickname: view.who.name, avatarUrl: view.who.avatarUrl, anchor: view.anchor }"
          @close="closeAll" @block="show([{ name: 'block', who: view.who, room: view.room }])"
        />

        <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
      </div>
    </PresetSheet>

    <Teleport to="body">
      <ActionToast v-if="toast" class="room-toast" :message="toast.message" :action-label="toast.retry ? $t('rooms.block.retry') : undefined" :busy="busy" @action="toast.retry?.()" @dismiss="toast = null" />
    </Teleport>
  </template>
</template>

<style scoped>
.room-panel { display: grid; gap: var(--s-3); }
.room-panel :deep(p) { margin: 0; }
.room-panel__rows { display: grid; margin: 0 calc(-1 * var(--s-2)); }
.room-panel__host { padding-top: var(--s-2); border-top: 1px solid var(--line); }
.room-panel__switch { display: flex; align-items: center; gap: var(--s-3); min-height: 56px; padding: var(--s-1) var(--s-2); cursor: pointer; }
.room-panel__switch span { flex: 1; min-width: 0; display: grid; gap: 1px; }
.room-panel__switch strong { font-weight: 500; font-size: 15px; }
.room-panel__switch small { font-size: 13px; line-height: 1.45; color: var(--text-2); }
.room-panel__switch input { width: 20px; height: 20px; flex: none; accent-color: var(--accent-btn); }
.room-panel__confirm { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--s-2); margin-top: var(--s-1); }
.room-panel__danger { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 55%, transparent); background: transparent; }
@media (max-width: 480px) {
  .room-panel__confirm { flex-direction: column; }
  .room-panel__confirm .btn { width: 100%; min-height: var(--h-lg); height: auto; padding-block: var(--s-2); white-space: normal; }
}
/* 停住的橫條與失敗提示都壓過安裝提示（z-index 95），不然「接手」「再試一次」按不到。
   提示一句話加一顆按鈕，不讓它縮成半個螢幕寬 */
.room-toast { width: max-content; z-index: 97; }
.room-paused {
  position: fixed; z-index: 96; left: 50%; bottom: calc(var(--s-3) + env(safe-area-inset-bottom)); transform: translateX(-50%);
  width: min(560px, calc(100vw - 2 * var(--s-3))); padding: var(--s-3) var(--s-4) var(--s-4);
  display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--s-2) var(--s-3);
  background: var(--surface); color: var(--text); border-radius: var(--r-lg); box-shadow: 0 0 0 1px var(--line), var(--shadow-md);
}
.room-paused__text p { margin: 2px 0 0; font-size: 14px; line-height: 1.5; color: var(--text-2); }
.room-paused__text .room-paused__error { color: var(--danger); }
.room-paused__hide { width: var(--h-lg); height: var(--h-lg); margin: calc(-1 * var(--s-1)) calc(-1 * var(--s-2)) 0 0; }
.room-paused__go { grid-column: 1 / -1; }
.room-paused--small { display: block; width: auto; min-height: 44px; padding: var(--s-2) var(--s-4); border: 0; border-radius: var(--r-pill); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
</style>
