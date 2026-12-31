<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import AdultConsentDialog from "@/components/AdultConsentDialog.vue";
import { needsAdultConsent, underageLocked, viewerAdult } from "@/lib/adult-consent";
import { useSession } from "@/lib/session";
import ExtensionCover from "./ExtensionCover.vue";
import WorkshopIcon from "./WorkshopIcon.vue";
import PlayWorkshopPackList from "./PlayWorkshopPackList.vue";
import PlayPrivateModEntries from "./PlayPrivateModEntries.vue";
import { ApiError } from "@/lib/api";
import { fetchConversationMods, applyConversationMod, listUniversalMods, workshopResidentLimit } from "@/lib/workshop";
import { WORKSHOP_INLINE_PACKS, type ConversationMod, type ConversationMods, type ModAction, type ModPack, type UniversalModChoice } from "@/lib/workshop-mods";
import { useLocalePath } from "@/lib/use-locale";

const props = defineProps<{
  open: boolean;
  conversationId: string;
  trialWorkshopId?: string;
  token: () => Promise<string | null>;
  browseHref: string;
  acceptedTurn: number;
  settingsChanged: number;
  capacityPending?: boolean;
}>();
const emit = defineEmits<{ close: []; changed: [view: ConversationMods]; capacity: []; defaultNoticeShown: [conversationId: string, noticeId: string] }>();
const { t, n } = useI18n();
const session = useSession();
const adultConsentItem = ref<string>();
const ageLocked = ref(false);
const { lp } = useLocalePath();
const tr = (key: string, params: Record<string, string | number> = {}) => t("workshop.window." + key, params);
const dialog = ref<HTMLDialogElement | null>(null);
const defaultNoticeElement = ref<HTMLElement | null>(null);
const view = shallowRef<ConversationMods>();
const loading = ref(false);
const loadFailed = ref(false);
const busy = ref(false);
const pendingRow = ref("");
const sorted = ref(false);
const privateOpen = ref(false);
const universalOpen = ref(false);
const universalChoices = shallowRef<UniversalModChoice[]>([]);
const universalLoading = ref(false);
const universalFailed = ref(false);
const changed = ref(false);
const refreshed = ref(false);
const refusedName = ref("");
const expanded = ref<string[]>([]);
const packDetails = shallowRef<Record<string, { version: string; packs: ModPack[] }>>({});
const packLoading = ref(new Set<string>());
const packFailed = ref(new Set<string>());
const packRequests = new Map<string, symbol>();
const failure = shallowRef<{ row: string; action: ModAction }>();
let loadSequence = 0;
let conversationGeneration = 0;
let refreshAfterWrite = false;
let universalRequest = 0;

const LAYERS: Partial<Record<ConversationMod["kind"], string>> = { dlc: "dlc", universal: "universal", own: "own" };
const rowName = (item: ConversationMod) => item.name || t(item.requiresAdultConfirmation ? "workshop.defaultAttach.ageTitle" : "workshop.mine.row.untitled");
// The save says whether it is a trial; the page it was opened from may not know.
const trialId = computed(() => view.value?.trialWorkshopId ?? props.trialWorkshopId);
const canSwitch = computed(() => !trialId.value || view.value?.canToggleTrialDlc === true);
const items = computed(() => (view.value?.items ?? []).filter(item => !item.requiresAdultConfirmation || (!ageLocked.value && !trialId.value)));
const onCount = computed(() => items.value.filter(item => item.status === "resident" || item.status === "triggered").length);
const autoNotice = computed(() => trialId.value || view.value?.workshopClosed ? undefined : view.value?.autoAttached);
const showCapacityNotice = computed(() => !!props.capacityPending && !trialId.value);
const requiredNoticeCount = computed(() => Number(!!autoNotice.value) + Number(showCapacityNotice.value));
const showDemotedNotice = computed(() => !!view.value?.triggeredCount && requiredNoticeCount.value < 2);
const earlyNoticeCount = computed(() => requiredNoticeCount.value + Number(showDemotedNotice.value));
const slotsAfterOpening = computed(() => earlyNoticeCount.value + Number(!!view.value?.openingName) < 2);
const autoNoticeText = computed(() => {
  const notice = autoNotice.value;
  if (!notice) return "";
  const key = notice.count === 1 ? "autoAttachedOne" : "autoAttachedMany";
  return t("workshop.window.notice." + key, { name: notice.name ?? "", n: n(notice.count) }, notice.count);
});
watch(defaultNoticeElement, element => {
  const notice = autoNotice.value;
  if (element && notice && props.open && dialog.value?.open && !privateOpen.value && !universalOpen.value) {
    emit("defaultNoticeShown", props.conversationId, notice.id);
  }
}, { flush: "post" });
const isExpanded = (item: ConversationMod) => expanded.value.includes(item.workshopId);
const packTotal = (item: ConversationMod) => item.packCount ?? item.packs?.length ?? 0;
const packsFor = (item: ConversationMod) => item.packs ?? packDetails.value[item.workshopId]?.packs;
const enabledPacks = (item: ConversationMod) => item.packCount ? (item.enabledPackCount ?? 0) : item.packs?.filter(pack => pack.enabled).length ?? 0;
const rowActive = (item: ConversationMod) => item.status === "resident" || item.status === "triggered";

async function auth() {
  const token = await props.token();
  if (!token) throw new Error("Missing workshop session");
  return token;
}

async function load() {
  const sequence = ++loadSequence;
  const id = props.conversationId;
  const trial = props.trialWorkshopId;
  loading.value = true;
  loadFailed.value = false;
  try {
    const next = await fetchConversationMods(id, await auth(), { trialWorkshopId: trial });
    if (sequence === loadSequence) {
      view.value = next;
      packDetails.value = Object.fromEntries(
        Object.entries(packDetails.value).filter(([, detail]) => detail.version === next.version),
      );
      if (!next.workshopClosed) {
        if (!trialId.value) void loadUniversalChoices();
        for (const item of next.items) if (isExpanded(item)) void loadPacks(item);
      }
    }
  } catch {
    if (sequence === loadSequence) loadFailed.value = true;
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}

watch(() => [props.conversationId, props.trialWorkshopId], () => {
  conversationGeneration++;
  loadSequence++;
  refreshAfterWrite = false;
  loading.value = false;
  view.value = undefined;
  sorted.value = false;
  privateOpen.value = false;
  universalOpen.value = false;
  universalRequest++;
  universalChoices.value = [];
  universalLoading.value = false;
  expanded.value = [];
  packRequests.clear();
  packDetails.value = {};
  packLoading.value.clear();
  packFailed.value.clear();
  changed.value = false;
  refreshed.value = false;
  failure.value = undefined;
  refusedName.value = "";
  busy.value = false;
  pendingRow.value = "";
  adultConsentItem.value = undefined;
});
watch(() => [props.open, props.conversationId] as const, async ([open]) => {
  if (open) {
    ageLocked.value = underageLocked();
    await nextTick();
    if (!props.open) return;
    if (!dialog.value?.open) dialog.value?.showModal();
    if (busy.value) refreshAfterWrite = true;
    else void load();
  } else {
    const large = new Set(items.value.filter(item => packTotal(item) > WORKSHOP_INLINE_PACKS).map(item => item.workshopId));
    expanded.value = expanded.value.filter(id => !large.has(id));
    packRequests.clear();
    packLoading.value.clear();
    packFailed.value.clear();
    dialog.value?.close();
  }
}, { immediate: true });
watch(() => props.acceptedTurn, () => { changed.value = false; });
watch(() => props.settingsChanged, () => {
  changed.value = true;
  if (!props.open) return;
  if (busy.value) refreshAfterWrite = true;
  else void load();
});

async function loadPacks(item: ConversationMod) {
  if (!props.open || !item.packCount || !rowActive(item) || !view.value) return;
  const id = props.conversationId;
  const workshopId = item.workshopId;
  const version = view.value.version;
  if (packDetails.value[workshopId]?.version === version) return;
  const request = Symbol();
  packRequests.set(workshopId, request);
  packLoading.value.add(workshopId);
  packFailed.value.delete(workshopId);
  try {
    const detail = await fetchConversationMods(id, await auth(), {
      packWorkshopId: workshopId, trialWorkshopId: trialId.value,
    });
    if (packRequests.get(workshopId) !== request || id !== props.conversationId) return;
    if (view.value?.version !== version) return;
    if (detail.version !== version) {
      void load();
      return;
    }
    const packs = detail.items.find(candidate => candidate.workshopId === workshopId)?.packs;
    if (!packs) throw new Error("Missing workshop packages");
    packDetails.value = { ...packDetails.value, [workshopId]: { version, packs } };
  } catch {
    if (packRequests.get(workshopId) === request) packFailed.value.add(workshopId);
  } finally {
    if (packRequests.get(workshopId) === request) {
      packRequests.delete(workshopId);
      packLoading.value.delete(workshopId);
    }
  }
}

function expand(item: ConversationMod) {
  expanded.value = isExpanded(item)
    ? expanded.value.filter(id => id !== item.workshopId)
    : [...expanded.value, item.workshopId];
  if (isExpanded(item)) void loadPacks(item);
}

function togglePack(item: ConversationMod, pack: ModPack) {
  void mutate({ action: "packs", packs: [{ workshopId: item.workshopId, packId: pack.id, enabled: !pack.enabled }] }, item.workshopId);
}

async function mutate(action: ModAction, row: string, version = view.value?.version) {
  const entryTrial = props.trialWorkshopId;
  const trial = trialId.value;
  const switching = action.action === "toggle" || action.action === "packs";
  if (!version || busy.value || loading.value || (trial && !(switching && canSwitch.value))) return false;
  const id = props.conversationId;
  const generation = conversationGeneration;
  const sameScope = () => generation === conversationGeneration && id === props.conversationId && entryTrial === props.trialWorkshopId;
  const accepted = props.acceptedTurn;
  busy.value = true;
  pendingRow.value = row;
  failure.value = undefined;
  refusedName.value = "";
  refreshed.value = false;
  try {
    const token = await auth();
    let next: ConversationMods;
    try {
      next = await applyConversationMod(id, version, action, token, trial);
    } catch (err) {
      if (action.action !== "ack_default_attach" || !(err instanceof ApiError) || err.code !== "selection_stale" || !sameScope()) {
        throw err;
      }
      const latest = await fetchConversationMods(id, token, { trialWorkshopId: trial });
      if (!sameScope()) return false;
      version = latest.version;
      next = latest.autoAttached?.id === action.noticeId
        ? await applyConversationMod(id, version, action, token, trial)
        : latest;
    }
    if (!sameScope()) return false;
    loadSequence++;
    loading.value = false;
    const previousItems = new Map(view.value?.items.map(item => [item.workshopId, item]));
    const changedPacks = new Map(action.action === "packs" ? action.packs.map(pack => [pack.packId, pack]) : []);
    const nextDetails: typeof packDetails.value = {};
    for (const item of next.items) {
      const detail = packDetails.value[item.workshopId];
      const previous = previousItems.get(item.workshopId);
      if (!detail || detail.version !== version || !item.packCatalogVersion || previous?.packCatalogVersion !== item.packCatalogVersion || view.value?.version !== version) continue;
      const packs = action.action === "packs" ? detail.packs.map(pack => {
        const update = changedPacks.get(pack.id);
        return update?.workshopId === item.workshopId ? { ...pack, enabled: update.enabled } : pack;
      }) : detail.packs;
      if (packs.filter(pack => pack.enabled).length === (item.enabledPackCount ?? 0)) {
        nextDetails[item.workshopId] = { version: next.version, packs };
      }
    }
    packDetails.value = nextDetails;
    view.value = next;
    for (const item of next.items) if (isExpanded(item)) void loadPacks(item);
    if (action.action !== "ack_default_attach" && accepted === props.acceptedTurn) changed.value = true;
    emit("changed", next);
    return true;
  } catch (err) {
    if (!sameScope()) return false;
    if (err instanceof ApiError && err.status === 409) {
      await load();
      refreshed.value = !loadFailed.value;
    } else if (switching && err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      // Trying again would be refused again: say so and show what is really on.
      const item = view.value?.items.find(candidate => candidate.workshopId === row);
      await load();
      if (item && sameScope() && !loadFailed.value) refusedName.value = rowName(item);
    } else {
      failure.value = { row, action };
    }
    return false;
  } finally {
    if (sameScope()) {
      busy.value = false;
      pendingRow.value = "";
      if (refreshAfterWrite && props.open) void load();
      refreshAfterWrite = false;
    }
  }
}
function reopenModDialog() {
  if (props.open && dialog.value && !dialog.value.open) dialog.value.showModal();
}
function close() {
  const notice = autoNotice.value;
  if (notice && !privateOpen.value && !universalOpen.value) {
    void mutate({ action: "ack_default_attach", noticeId: notice.id }, "auto-attached");
  }
  emit("close");
}
async function confirmDefault(item: ConversationMod) {
  if (busy.value || loading.value || underageLocked()) return;
  if (needsAdultConsent(viewerAdult(session))) {
    dialog.value?.close();
    adultConsentItem.value = item.workshopId;
    return;
  }
  await mutate({ action: "confirm_default", workshopId: item.workshopId }, item.workshopId);
}
async function closeAdultConsent(accepted: boolean) {
  const id = adultConsentItem.value;
  ageLocked.value = underageLocked();
  adultConsentItem.value = undefined;
  await nextTick();
  reopenModDialog();
  if (accepted && id && props.open && items.value.some(item => item.workshopId === id && item.requiresAdultConfirmation)) {
    await mutate({ action: "confirm_default", workshopId: id }, id);
  }
}

function move(index: number, direction: number) {
  const order = items.value.map(item => item.workshopId);
  const from = order[index];
  const to = order[index + direction];
  if (!from || !to) return;
  const fullOrder = (view.value?.items ?? []).map(item => {
    if (item.workshopId === from) return to;
    if (item.workshopId === to) return from;
    return item.workshopId;
  });
  void mutate({ action: "order", order: fullOrder }, from);
}
function rowError(action: ModAction) {
  return action.action === "order" ? "error.sortFailed"
    : action.action === "toggle" || action.action === "packs" || action.action === "disable_auto_attached" ? "error.toggleFailed" : "error.actionFailed";
}
const scrollArea = ref<HTMLElement | null>(null);
let listScroll = 0;
function openPrivate() {
  listScroll = scrollArea.value?.scrollTop ?? 0;
  privateOpen.value = true;
  void nextTick(() => dialog.value?.querySelector<HTMLElement>("[data-mod-back]")?.focus());
}
async function loadUniversalChoices() {
  const request = ++universalRequest;
  universalLoading.value = true;
  universalFailed.value = false;
  try {
    const data = await listUniversalMods(await auth(), props.conversationId);
    if (request === universalRequest) universalChoices.value = data.items;
  } catch {
    if (request === universalRequest) universalFailed.value = true;
  } finally {
    if (request === universalRequest) universalLoading.value = false;
  }
}
function openUniversal() {
  listScroll = scrollArea.value?.scrollTop ?? 0;
  universalOpen.value = true;
  void loadUniversalChoices();
  void nextTick(() => dialog.value?.querySelector<HTMLElement>("[data-universal-back]")?.focus());
}
async function joinUniversal(item: UniversalModChoice) {
  if (await mutate({ action: "join_universal", workshopId: item.id }, item.id)) {
    universalChoices.value = universalChoices.value.map((choice) => choice.id === item.id ? { ...choice, joined: true } : choice);
  }
}
function returnToList() {
  const selector = universalOpen.value ? "[data-mod-universal]" : "[data-mod-private]";
  privateOpen.value = false;
  universalOpen.value = false;
  void nextTick(() => {
    if (scrollArea.value) scrollArea.value.scrollTop = listScroll;
    dialog.value?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  });
}
async function saveNotice() {
  const accepted = props.acceptedTurn;
  await load();
  if (accepted === props.acceptedTurn) changed.value = true;
  if (view.value) emit("changed", view.value);
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog" class="mod-window" :aria-labelledby="view?.workshopClosed ? 'play-mod-title' : universalOpen ? 'play-universal-title' : privateOpen ? 'play-private-mod-title' : 'play-mod-title'"
      @cancel.prevent="close" @click.self="close"
    >
      <PlayPrivateModEntries
        v-if="conversationId && !trialId" v-show="privateOpen && !view?.workshopClosed"
        :key="conversationId" :shown="open && privateOpen && !view?.workshopClosed"
        :conversation-id="conversationId" :auth="auth" :change-entry="mutate" :settings-busy="busy || loading"
        :version="view?.version" @back="returnToList" @close="emit('close')" @saved="saveNotice"
      />
      <section v-if="universalOpen && !view?.workshopClosed" class="mod-window__section">
        <header class="mod-window__head">
          <button type="button" class="btn btn--ghost mod-window__icon" data-universal-back :aria-label="t('workshop.mineEntries.back')" @click="returnToList">←</button>
          <h2 id="play-universal-title">{{ tr("universal.title") }}</h2>
          <button class="btn btn--ghost mod-window__icon" type="button" :aria-label="tr('close')" @click="emit('close')">×</button>
        </header>
        <div class="mod-window__scroll">
          <p class="mod-window__muted">{{ tr("universal.subtitle") }}</p>
          <p v-if="universalFailed" class="mod-window__notice" role="alert">
            {{ tr("state.loadFailed") }}
            <button class="btn" type="button" @click="loadUniversalChoices">{{ tr("state.retry") }}</button>
          </p>
          <div v-else-if="universalLoading && !universalChoices.length" class="mod-window__skeleton" aria-busy="true" />
          <div v-else-if="!universalChoices.length" class="mod-window__empty">
            <strong>{{ tr("universal.emptyTitle") }}</strong>
            <p>{{ tr("universal.emptyBody") }}</p>
            <a class="btn btn--primary" :href="lp('/mine?tab=workshops&new=universal')" target="_blank" rel="noopener">{{ tr("universal.createAction") }}</a>
          </div>
          <ul v-else class="mod-window__list">
            <li v-for="item in universalChoices" :key="item.id">
              <div class="mod-window__row" :aria-busy="pendingRow === item.id || undefined">
                <ExtensionCover class="mod-window__cover" :src="''" :name="item.name" square />
                <div class="mod-window__row-copy">
                  <strong>{{ item.name || t("workshop.mine.row.untitled") }}</strong>
                  <span class="mod-window__muted">{{ tr("row.resident", { chars: n(item.residentChars) }) }}</span>
                </div>
                <span v-if="item.joined || items.some(row => row.workshopId === item.id)" class="chip">{{ tr("universal.joinedChip") }}</span>
                <button v-else type="button" class="btn mod-window__universal-join" :disabled="busy || loading || universalLoading" @click="joinUniversal(item)">{{ tr("universal.joinAction") }}</button>
              </div>
              <p v-if="failure?.row === item.id" class="mod-window__row-error" role="alert">{{ tr("error.actionFailed") }}</p>
            </li>
          </ul>
        </div>
        <footer class="mod-window__foot">
          <a :href="lp('/mine?tab=workshops')" target="_blank" rel="noopener">{{ tr("universal.manageLink") }} <span aria-hidden="true">↗</span><span class="sr-only">{{ tr("footer.newTabSr") }}</span></a>
        </footer>
      </section>
      <section v-show="(!privateOpen && !universalOpen) || view?.workshopClosed" class="mod-window__section">
        <header class="mod-window__head">
          <h2 id="play-mod-title">{{ tr("title") }}</h2>
          <button class="btn btn--ghost mod-window__icon" type="button" :aria-label="tr('close')" autofocus @click="close">×</button>
        </header>
        <div ref="scrollArea" class="mod-window__scroll">
          <p class="mod-window__muted">{{ tr("subtitle") }}</p>
          <p v-if="changed" role="status" class="mod-window__notice">{{ tr("status.changed") }}</p>
          <p v-if="refreshed" role="status" class="mod-window__notice">{{ tr("notice.refreshed") }}</p>
          <p v-if="refusedName" role="alert" class="mod-window__notice">{{ tr("error.toggleRefused", { name: refusedName }) }}</p>
          <div v-if="loadFailed" role="alert" class="mod-window__notice">
            {{ tr("state.loadFailed") }} <button class="btn" type="button" @click="load">{{ tr("state.retry") }}</button>
          </div>
          <div v-else-if="!view && loading" class="mod-window__skeleton" aria-busy="true" />
          <template v-else-if="view">
            <p v-if="view.workshopClosed" class="mod-window__notice" data-mod-paused>{{ tr("notice.closed") }}</p>
            <template v-else>
              <div v-if="autoNotice" :key="autoNotice.id" ref="defaultNoticeElement" class="mod-window__notice" data-mod-auto-attached>
                <span role="status">{{ autoNoticeText }}</span>
                <button class="btn" type="button" :disabled="busy || loading"
                  @click="mutate({ action: 'disable_auto_attached', noticeId: autoNotice.id }, 'auto-attached')">
                  {{ tr(autoNotice.count === 1 ? "notice.autoAttachedOffOne" : "notice.autoAttachedOffMany") }}
                </button>
                <p v-if="failure?.row === 'auto-attached'" role="alert">{{ tr(rowError(failure.action)) }}</p>
              </div>
              <p v-if="showCapacityNotice" class="mod-window__notice">
                {{ tr("notice.overCapacity") }} <button class="btn" type="button" @click="emit('capacity')">{{ tr("notice.overCapacityAction") }}</button>
              </p>
              <p v-if="showDemotedNotice" class="mod-window__notice">{{ tr("notice.demoted", { n: view.triggeredCount }) }}</p>
              <p v-if="view.openingName && earlyNoticeCount < 2" class="mod-window__notice">{{ tr("notice.openingFrom", { name: view.openingName }) }}</p>
              <div v-if="!trialId && view.availableCount && slotsAfterOpening" class="mod-window__notice">
                {{ tr("notice.newlyAdded", { n: view.availableCount }) }}
                <button class="btn" type="button" :disabled="busy || loading" @click="mutate({ action: 'add' }, 'add')">{{ tr("notice.newlyAddedAction") }}</button>
                <p v-if="failure?.row === 'add'" role="alert">
                  {{ tr(rowError(failure.action)) }}
                  <button class="btn btn--ghost" type="button" :disabled="busy || loading" @click="mutate(failure.action, 'add')">{{ tr("state.retry") }}</button>
                </p>
              </div>
            </template>

            <div v-if="!items.length && !view.workshopClosed" class="mod-window__empty">
              <strong>{{ tr("empty.title") }}</strong>
              <p>{{ tr("empty.body") }}</p>
              <a v-if="browseHref && !trialId" class="btn btn--primary" :href="browseHref" target="_blank" rel="noopener">
                {{ tr("footer.browse") }} <span class="sr-only">{{ tr("footer.newTabSr") }}</span>
              </a>
            </div>
            <div v-if="items.length || view.workshopClosed" class="mod-window__list-head">
              <strong>{{ view.workshopClosed ? tr("list.paused") : tr("list.count", { on: onCount, total: items.length }) }}</strong>
              <button v-if="!trialId" class="btn btn--ghost" type="button" :disabled="busy || loading || view.workshopClosed || items.length < 2" @click="sorted = !sorted">
                {{ tr(sorted ? "list.sortDone" : "list.sort") }}
              </button>
            </div>
            <p v-if="sorted && !view.workshopClosed" class="mod-window__muted">{{ tr("list.sortHint") }}</p>
            <ul class="mod-window__list">
              <li v-for="(item, index) in items" :key="item.workshopId">
                <div class="mod-window__row" :aria-busy="pendingRow === item.workshopId || undefined"
                     :class="{ 'mod-window__row--muted': item.status === 'removed' || view.workshopClosed }">
                  <button
                    v-if="packTotal(item) && !sorted" class="btn btn--ghost mod-window__icon" type="button"
                    :disabled="!rowActive(item) || view.workshopClosed" :aria-expanded="rowActive(item) && isExpanded(item)"
                    :aria-label="tr(isExpanded(item) ? 'a11y.collapsePacks' : 'a11y.expandPacks', { name: item.name })"
                    @click="expand(item)"
                  >{{ isExpanded(item) && rowActive(item) ? "⌄" : "›" }}</button>
                  <span v-else class="mod-window__expand-space" aria-hidden="true" />
                  <ExtensionCover class="mod-window__cover" :src="item.coverUrl ?? ''" :name="item.name" square />
                  <div class="mod-window__row-copy">
                    <strong>{{ rowName(item) }}</strong>
                    <div class="mod-window__meta">
                      <span class="chip">{{ tr("layer." + (LAYERS[item.kind] ?? "ext")) }}</span>
                      <span v-if="item.onlyMe" data-mod-own>{{ tr("row.ownOnly") }}</span>
                      <span v-if="item.defaultAttached" class="chip">{{ t("workshop.defaultAttach.authorChip") }}</span>
                      <span v-if="item.requiresAdultConfirmation">{{ t("workshop.defaultAttach.ageActionHint") }}</span>
                      <span v-else-if="item.status === 'removed'">{{ tr("row.removedChip") }} · {{ tr("row.removedSub") }}</span>
                      <span v-else-if="view.workshopClosed || !item.enabled">{{ tr(item.enabled ? "row.pausedChip" : "row.offChip") }}</span>
                      <span v-else-if="item.reason === 'constant_char_limit'" data-mod-over>{{ tr("row.ownOver", { max: n(workshopResidentLimit("lorebook")) }) }}</span>
                      <template v-else>
                        <span v-if="item.status === 'triggered'">{{ tr("row.demoted") }}</span>
                        <span v-if="item.residentChars">{{ tr("row.resident", { chars: n(item.residentChars) }) }}</span>
                        <span v-if="packTotal(item)">{{ tr("row.packCount", { on: n(enabledPacks(item)), total: n(packTotal(item)) }) }}</span>
                      </template>
                    </div>
                  </div>
                  <template v-if="sorted && !view.workshopClosed">
                    <button class="btn btn--ghost mod-window__icon" type="button" :aria-label="tr('a11y.moveUp', { name: rowName(item) })" :disabled="busy || loading || index === 0" @click="move(index, -1)">↑</button>
                    <button class="btn btn--ghost mod-window__icon" type="button" :aria-label="tr('a11y.moveDown', { name: rowName(item) })" :disabled="busy || loading || index === items.length - 1" @click="move(index, 1)">↓</button>
                  </template>
                  <button
                    v-else-if="!trialId && item.status === 'removed' && !item.defaultAttached" class="btn btn--ghost" type="button" :disabled="busy || loading || view.workshopClosed"
                    @click="mutate({ action: 'remove', workshopId: item.workshopId }, item.workshopId)"
                  >{{ tr("row.removeAction") }}</button>
                  <button v-else-if="item.requiresAdultConfirmation" class="btn" type="button"
                    :aria-label="item.name ? t('workshop.defaultAttach.ageActionAria', { name: item.name }) : undefined"
                    :disabled="busy || loading || view.workshopClosed" @click="confirmDefault(item)">
                    {{ t("workshop.defaultAttach.ageAction") }}
                  </button>
                  <button
                    v-else-if="item.status !== 'removed' && canSwitch" class="mod-window__switch" role="switch" type="button" :aria-checked="item.enabled"
                    :aria-label="tr('a11y.toggle', { name: rowName(item) })" :disabled="busy || loading || view.workshopClosed"
                    @click="mutate({ action: 'toggle', workshopId: item.workshopId, enabled: !item.enabled }, item.workshopId)"
                  ><span /></button>
                </div>
                <template v-if="!sorted && !view.workshopClosed && rowActive(item) && isExpanded(item)">
                  <PlayWorkshopPackList v-if="packTotal(item) > WORKSHOP_INLINE_PACKS && packsFor(item)"
                    :packs="packsFor(item)!" :busy="busy || loading" :read-only="!canSwitch" :script-managed="item.scriptCanSwitchPacks" @toggle="togglePack(item, $event)" />
                  <p v-else-if="packLoading.has(item.workshopId)" class="mod-window__skeleton" role="status" :aria-label="tr('pack.loading')" />
                  <p v-else-if="packFailed.has(item.workshopId)" class="mod-window__row-error" role="alert">
                    {{ tr("pack.loadFailed") }}
                    <button type="button" class="btn btn--sm" @click="loadPacks(item)">{{ tr("pack.retry") }}</button>
                  </p>
                  <ul v-else class="mod-window__packs">
                  <li v-if="item.scriptCanSwitchPacks" class="mod-window__muted">{{ tr("pack.scriptManagedHint") }}</li>
                  <li v-for="pack in item.packs" :key="pack.id" class="mod-window__row">
                    <div class="mod-window__row-copy">
                      <strong>{{ pack.name }}</strong>
                      <div class="mod-window__meta">
                        <span v-if="pack.description">{{ pack.description }}</span>
                        <span v-if="pack.residentChars">{{ tr("row.resident", { chars: n(pack.residentChars) }) }}</span>
                      </div>
                    </div>
                    <button
                      v-if="canSwitch" class="mod-window__switch mod-window__switch--pack" role="switch" type="button" :aria-checked="pack.enabled"
                      :aria-label="tr('pack.a11yToggle', { name: pack.name })" :disabled="busy || loading"
                      @click="togglePack(item, pack)"
                    ><span /></button>
                  </li>
                </ul>
                </template>
                <p v-if="failure?.row === item.workshopId" class="mod-window__row-error" role="alert">
                  {{ tr(rowError(failure.action)) }}
                  <button class="btn btn--ghost" type="button" :disabled="busy || loading" @click="mutate(failure.action, item.workshopId)">{{ tr("state.retry") }}</button>
                </p>
              </li>
              <li v-if="!trialId && (!sorted || view.workshopClosed)">
                <button class="mod-window__private" type="button" data-mod-private :disabled="view.workshopClosed" @click="openPrivate">
                  <span class="mod-window__expand-space" aria-hidden="true" />
                  <span class="mod-window__cover mod-window__private-cover" aria-hidden="true">
                    <WorkshopIcon name="book" />
                  </span>
                  <span class="mod-window__row-copy">
                    <strong>{{ t("workshop.mineEntries.title") }}</strong>
                    <span v-if="view.workshopClosed" class="mod-window__muted">{{ t("workshop.mineEntries.rowSubClosed") }}</span>
                    <span v-else class="mod-window__muted">{{ view.privateEntryCount
                      ? t("workshop.mineEntries.rowSubCount", { on: view.activePrivateEntryCount, total: view.privateEntryCount })
                      : t("workshop.mineEntries.rowSubEmpty") }}</span>
                  </span>
                  <span aria-hidden="true">›</span>
                </button>
              </li>
              <li v-if="!trialId && !sorted && !view.workshopClosed && (items.length || universalChoices.length)">
                <button type="button" class="btn" data-mod-universal @click="openUniversal">{{ tr("universal.addEntry") }}</button>
              </li>
            </ul>
          </template>
        </div>
        <footer v-if="browseHref && !trialId && view && !view.workshopClosed && items.length" class="mod-window__foot">
          <a :href="browseHref" target="_blank" rel="noopener">
            {{ tr("footer.browse") }} <span aria-hidden="true">↗</span><span class="sr-only">{{ tr("footer.newTabSr") }}</span>
          </a>
        </footer>
      </section>
    </dialog>
  </Teleport>
  <AdultConsentDialog v-if="open && adultConsentItem" @close="closeAdultConsent(false)" @done="closeAdultConsent(true)" />
</template>

<style scoped>
.mod-window__foot a { color: var(--accent-text); text-decoration: underline; }
</style>
