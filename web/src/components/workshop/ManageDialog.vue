<script setup lang="ts">
/**
 * 管理已加入的擴充（ui.md §3.4）：桌機 560 寬的視窗，手機從底部升起的 sheet。
 *
 *   一句規則（越下面越優先）→ 字數與建議檔位（只講字數與檔位，不講點數）→ 清單（開關、↑↓）→ 完成。
 *
 * 開關與排序按下就存（伺服器回什麼畫什麼），沒有「儲存」；主行動是「完成」。↑↓ 是基準線（拖曳之後再加），
 * 移動後焦點留在移動後那一列的同一顆鍵。放不下時，最上面那一列標「改為關鍵詞觸發」（照樣開始時會降的那一件）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import ExtensionCover from "./ExtensionCover.vue";
import WorkshopIcon from "./WorkshopIcon.vue";
import { confirmDialog, confirmState } from "@/lib/confirm";
import { wrapTab } from "@/lib/focus-trap";
import { useSession } from "@/lib/session";
import { firstDemoted, tierLabel, usageState } from "@/lib/workshop";
import { leaveExtension, moveExtension, setEnabled, switchToRecommended, type CardWorkshopState } from "@/lib/card-workshop";

const props = defineProps<{ state: CardWorkshopState }>();
const emit = defineEmits<{ close: []; toast: [string] }>();
const { t, locale } = useI18n();
const session = useSession();
const box = ref<HTMLElement | null>(null);
const error = ref("");

const defaultItems = computed(() => props.state.selection?.defaultItems ?? []);
const defaultIDs = computed(() => new Set([...(props.state.selection?.defaultManagedIds ?? []), ...defaultItems.value.map(item => item.workshopId)]));
const items = computed(() => (props.state.selection?.items ?? []).filter(item => !defaultIDs.value.has(item.workshopId)));
const usage = computed(() => props.state.usage);
const level = computed(() => (usage.value ? usageState(usage.value) : null));
const demoted = computed(() => (level.value === "over" ? firstDemoted(items.value) : null));
const recTier = computed(() => tierLabel(usage.value?.recommendedContextTokens));
const curTier = computed(() => tierLabel(usage.value?.currentContextTokens));
const canSwitch = computed(() => level.value !== "ok" && !!usage.value?.recommendedContextTier && usage.value.recommendedContextTier !== usage.value.currentContextTier);
// 類型清單：中文、日文用頓號，英文、韓文用逗號。不用 Intl.ListFormat 的 narrow/unit：它在中日文不加任何分隔，三個詞會黏在一起
const KIND_LABEL: Record<string, string> = { lore: "workshop.kind.lore", display: "workshop.kind.regex", opening: "workshop.kind.opening" };
const kindList = (kinds: string[]) => kinds.filter((k) => KIND_LABEL[k]).map((k) => t(KIND_LABEL[k])).join(/^(zh|ja)/.test(String(locale.value)) ? "、" : ", ");
/** 每列先寫是哪一層（作者 DLC／玩家擴充），舊回應沒有 kind 就不寫 */
const layerOf = (kind?: string) => (kind === "dlc" ? t("workshop.layer.dlc") : kind === "lorebook" ? t("workshop.layer.extChip") : "");
const chars = (v: number | undefined) => new Intl.NumberFormat(locale.value).format(v ?? 0);

async function run(job: (token: string) => Promise<unknown>) {
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await job(token);
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("state.actionFailed");
  }
}
const toggle = (id: string, on: boolean) => run((tk) => setEnabled(props.state, id, on, tk));
async function move(id: string, delta: -1 | 1) {
  await run((tk) => moveExtension(props.state, id, delta, tk));
  await nextTick();
  // 焦點跟著那一列走：同一顆鍵還能按就留在它上面，到頂（底）了換到另一顆
  const row = box.value?.querySelector<HTMLElement>(`[data-ws-row="${CSS.escape(id)}"]`);
  const same = row?.querySelector<HTMLButtonElement>(delta < 0 ? "[data-move=up]" : "[data-move=down]");
  (same && !same.disabled ? same : row?.querySelector<HTMLButtonElement>(delta < 0 ? "[data-move=down]" : "[data-move=up]"))?.focus();
}
async function remove(id: string, name: string, creatorDeleted?: boolean) {
  if (creatorDeleted && !await confirmDialog({
    title: t("workshop.delete.confirmLeaveTitle", { name }),
    message: t("workshop.delete.confirmLeave", { name }),
    confirmText: t("workshop.detail.remove"), cancelText: t("dialog.cancel"),
    danger: true, dangerAppearance: "subdued", phraseWrap: true,
  })) return;
  if (!box.value) return;
  await run(async (tk) => {
    await leaveExtension(props.state, id, tk);
    emit("toast", t("workshop.toast.removed", { name }));
  });
  await nextTick();
  if (!error.value) box.value?.querySelector<HTMLElement>("[data-ws-close]")?.focus();
}
const switchTier = () => run(async (tk) => { if (await switchToRecommended(props.state, tk)) emit("toast", t("workshop.toast.switched", { tier: curTier.value })); });

let restore: HTMLElement | null = null;
function onKey(e: KeyboardEvent) {
  if (confirmState.current || e.defaultPrevented) return;
  if (e.key === "Escape") { e.preventDefault(); emit("close"); return; }
  wrapTab(e, box.value);
}
onMounted(async () => {
  restore = document.activeElement as HTMLElement | null;
  document.addEventListener("keydown", onKey);
  await nextTick();
  // 焦點放在關閉鍵（框的頂端）：放在底部「完成」會讓整個框捲到底，標題與用量看不到
  box.value?.querySelector<HTMLElement>("[data-ws-close]")?.focus();
});
onBeforeUnmount(() => { document.removeEventListener("keydown", onKey); restore?.focus?.(); });
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop ws-manage-backdrop" @click.self="emit('close')">
      <section ref="box" class="modal panel ws-manage" role="dialog" aria-modal="true" aria-labelledby="ws-manage-title">
        <header class="ws-manage__head">
          <h2 id="ws-manage-title" class="modal__title">{{ $t("workshop.manage.title") }}</h2>
          <button type="button" class="btn btn--ghost btn--icon" data-ws-close :aria-label="$t('dialog.close')" @click="emit('close')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </header>

        <section v-if="defaultItems.length">
          <h3>{{ $t("workshop.defaultAttach.authorChip") }}</h3>
          <p class="subtle">{{ $t("workshop.defaultAttach.manageHint") }}</p>
          <ul class="ws-manage__list">
            <li v-for="item in defaultItems" :key="item.workshopId" class="ws-row ws-row--default">
              <ExtensionCover class="ws-row__ico" :src="item.coverUrl" :name="item.name" square />
              <span class="ws-row__text"><strong>{{ item.name }}</strong></span>
            </li>
          </ul>
        </section>
        <template v-if="items.length || defaultItems.length">
          <p v-if="items.length" class="ws-manage__rule ws-text">{{ $t("workshop.manage.rule") }}</p>

          <div v-if="usage" class="ws-manage__usage" :data-level="level">
            <p class="ws-text">{{ $t("workshop.manage.usage", { extChars: chars(usage.enabledWorkshopConstantChars), cardChars: chars(usage.baseConstantChars), total: chars(usage.totalConstantChars) }) }}</p>
            <div class="ws-manage__tier">
              <strong v-if="recTier">{{ $t("workshop.manage.recommend", { tier: recTier }) }}</strong>
              <!-- 不知道目前檔位時不畫狀態（不然會印出「目前 ，放不下」這種缺字的句子） -->
              <template v-if="curTier">
                <span v-if="level === 'ok'" class="chip ws-chip--ok">{{ $t("workshop.manage.status.ok", { tier: curTier }) }}</span>
                <span v-else-if="level === 'soft'" class="chip">{{ $t("workshop.manage.status.low", { tier: curTier }) }}</span>
                <span v-else class="chip ws-chip--warn">{{ $t("workshop.manage.status.over", { tier: curTier }) }}</span>
              </template>
              <button v-if="canSwitch" type="button" class="btn btn--sm ws-manage__switch" :disabled="state.busy" @click="switchTier">{{ $t("workshop.manage.switch", { tier: recTier }) }}</button>
            </div>
            <p v-if="level === 'soft'" class="subtle ws-text">{{ $t("workshop.manage.low.note") }}</p>
            <p v-else-if="level === 'over'" class="subtle ws-text">{{ $t("workshop.manage.over.note") }}</p>
          </div>

          <ol v-if="items.length" class="ws-manage__list">
            <li v-for="(item, i) in items" :key="item.workshopId" class="ws-row" :class="{ 'ws-row--off': !item.enabled || item.availability === 'removed' || item.availability === 'closed' }" :data-ws-row="item.workshopId">
              <span class="ws-row__n">{{ i + 1 }}</span>
              <ExtensionCover class="ws-row__ico" :src="item.coverUrl" :name="item.name" square />
              <span class="ws-row__text">
                <strong>{{ item.name }}</strong>
                <span class="subtle">
                  <template v-if="layerOf(item.kind)">{{ layerOf(item.kind) }} · </template>{{ kindList(item.kinds) }}
                  <template v-if="item.residentChars"> · {{ $t("workshop.manage.row.resident", { chars: chars(item.residentChars) }) }}</template>
                </span>
                <span v-if="item.workshopId === demoted" class="chip ws-chip--warn ws-row__flag"><WorkshopIcon name="warn" />{{ $t("workshop.manage.row.demoted") }}</span>
              </span>
              <span v-if="item.availability === 'removed'" class="ws-row__ctl">
                <span class="chip ws-chip--bad">{{ $t("workshop.manage.row.removed") }}</span>
                <button type="button" class="btn btn--sm" :disabled="state.busy" @click="remove(item.workshopId, item.name, item.creatorDeleted)">{{ $t("workshop.detail.remove") }}</button>
              </span>
              <span v-else class="ws-row__ctl">
                <button v-if="item.creatorDeleted" type="button" class="btn btn--sm" data-ws-leave :disabled="state.busy" @click="remove(item.workshopId, item.name, true)">{{ $t("workshop.detail.remove") }}</button>
                <button type="button" class="ws-switch" role="switch" :aria-checked="item.enabled" :aria-label="$t('workshop.manage.a11y.toggle', { name: item.name })" :disabled="state.busy" @click="toggle(item.workshopId, !item.enabled)" />
                <button type="button" class="btn btn--ghost btn--icon btn--sm" data-move="up" :aria-label="$t('workshop.manage.a11y.up', { name: item.name })" :disabled="state.busy || i === 0" @click="move(item.workshopId, -1)"><WorkshopIcon name="up" /></button>
                <button type="button" class="btn btn--ghost btn--icon btn--sm" data-move="down" :aria-label="$t('workshop.manage.a11y.down', { name: item.name })" :disabled="state.busy || i === items.length - 1" @click="move(item.workshopId, 1)"><WorkshopIcon name="down" /></button>
              </span>
            </li>
          </ol>
        </template>
        <div v-else-if="!defaultItems.length" class="ws-manage__empty">
          <strong>{{ $t("workshop.manage.empty.title") }}</strong>
          <p class="subtle ws-text">{{ $t("workshop.manage.empty.body") }}</p>
        </div>

        <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
        <div class="modal__actions">
          <button type="button" class="btn btn--primary ws-manage__done" @click="emit('close')">{{ $t("workshop.manage.done") }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
/* 只有清單捲動：標題、規則、用量與建議檔位、完成固定在框裡，清單再長也看得到 */
.ws-manage { width: min(560px, 100%); gap: var(--s-4); display: flex; flex-direction: column; overflow: hidden; }
.ws-manage > * { flex: none; }
.ws-manage__list { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.ws-manage__head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); }
.ws-manage__head .modal__title { margin: 0; }
.ws-manage__rule { margin: 0; font-size: 13.5px; color: var(--text-2); line-height: 1.6; }
.ws-manage__usage { display: grid; gap: var(--s-2); padding: var(--s-3) var(--s-4); border-radius: var(--r-md); background: var(--surface-2); font-size: 13.5px; }
.ws-manage__usage p { margin: 0; line-height: 1.6; }
.ws-manage__tier { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.ws-manage__switch { margin-inline-start: auto; }
.ws-manage__list { display: grid; gap: var(--s-2); margin: 0; padding: 0; list-style: none; }
.ws-row { display: grid; grid-template-columns: 20px 40px minmax(0, 1fr) auto; align-items: center; gap: var(--s-3); padding: var(--s-2) var(--s-3); border-radius: var(--r-md); background: var(--surface-2); }
.ws-row--default { grid-template-columns: 40px minmax(0, 1fr); }
.ws-row--off .ws-row__n, .ws-row--off .ws-row__ico, .ws-row--off .ws-row__text { opacity: 0.62; }
.ws-row__n { font-size: 13px; color: var(--text-3); text-align: center; font-variant-numeric: tabular-nums; }
.ws-row__ico { width: 40px; border-radius: var(--r-sm); }
.ws-row__text { display: grid; gap: 2px; min-width: 0; }
.ws-row__text strong { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-row__text .subtle { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ws-row__flag { justify-self: start; margin-top: 2px; }
.ws-row__ctl { display: flex; align-items: center; gap: 2px; }
.ws-row__ctl .ws-switch { margin-inline-end: var(--s-2); }
.ws-row__ctl svg { width: 16px; height: 16px; }
.ws-manage__empty { display: grid; gap: var(--s-1); padding: var(--s-5) 0; text-align: center; }
.ws-manage__empty p { margin: 0; }
@media (max-width: 480px) {
  /* 手機：從底部升起的 sheet，頂角 24（圓角表外唯一的例外） */
  .ws-manage-backdrop { padding: 0; }
  .ws-manage { width: 100%; max-height: 88dvh; border-radius: 24px 24px 0 0; padding-bottom: calc(var(--s-4) + env(safe-area-inset-bottom)); }
  .ws-manage__switch { margin-inline-start: 0; }
  .ws-row { grid-template-columns: 16px 36px minmax(0, 1fr); }
  .ws-row--default { grid-template-columns: 36px minmax(0, 1fr); }
  .ws-row__ico { width: 36px; }
  .ws-row__ctl { grid-column: 2 / -1; justify-content: flex-end; }
}
</style>
