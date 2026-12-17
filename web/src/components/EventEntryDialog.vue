<script setup lang="ts">
/**
 * 賽事頁的「選卡參賽」與「換卡」：從還沒公開的卡裡選一張，報名後告訴作者下一步。
 * 這裡標出不能選的只是先說一聲，資格由伺服器決定；它拒絕時原因留在彈層裡。
 * 請求還沒回來之前不能關，免得作者不知道到底報了沒有。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import { ApiError, fetchMyCards, type MyCard } from "@/lib/api";
import { enterEvent, uncertain, type EventSummary, type MyEntry } from "@/lib/card-events";
import { cardThumb } from "@/lib/card-thumb";
import { confirmDialog } from "@/lib/confirm";
import { wrapTab } from "@/lib/focus-trap";
import { monthDayTime } from "@/lib/format";
import { DEFAULT_PROVIDER } from "@/lib/provider";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";

const props = defineProps<{ event: EventSummary; entries: MyEntry[]; replace?: { roleId: string; name: string; cover: string } }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const { t } = useI18n();
const { lp } = useLocalePath();
const session = useSession();

const cards = ref<MyCard[]>([]);
const more = ref(false);
const loading = ref(false);
const failed = ref(false);
const draft = ref("");
const q = ref("");
const picked = ref("");
const busy = ref(false);
const error = ref("");
const done = ref<MyCard | null>(null);
const box = ref<HTMLElement | null>(null);
const idOf = (c: MyCard) => c.sourceRoleId ?? c.roleId;
const choice = computed(() => cards.value.find((c) => idOf(c) === picked.value));

async function token() {
  const value = await session.accessToken();
  if (!value) throw new ApiError(401, t("auth.expired"));
  return value;
}
let ask = 0, page = 0;
/** fresh：從第一頁重讀（剛打開、換了搜尋字、或重試） */
async function load(fresh = true) {
  const mine = ++ask, next = fresh ? 1 : page + 1;
  loading.value = true;
  failed.value = false;
  if (fresh) { cards.value = []; more.value = false; picked.value = ""; }
  try {
    const answer = await fetchMyCards(await token(), { provider: DEFAULT_PROVIDER, access: "nonpublic", q: q.value, page: next, pageSize: 24, fresh: true });
    if (mine !== ask) return;
    const have = new Set(cards.value.map(idOf));
    cards.value = [...cards.value, ...answer.items.filter((c) => !have.has(idOf(c)))];
    more.value = answer.hasNext;
    page = next;
  } catch {
    if (mine === ask) failed.value = true;
  }
  if (mine === ask) loading.value = false;
}
function search() { q.value = draft.value.trim(); void load(); }

/** 為什麼不能選；空字串是可以 */
function blocked(c: MyCard): string {
  const entry = props.entries.find((e) => e.roleId === idOf(c));
  if (entry) return t(entry.removed ? "events.enter.removed" : "events.enter.taken");
  if (c.workVisibility?.everPublic) return t("events.enter.public");
  return c.workVisibility && c.workVisibility.access !== "private" ? t("events.enter.shared") : "";
}

async function put(card: MyCard) {
  const key = await token();
  await enterEvent(props.event.id, idOf(card), key, props.replace?.roleId).catch((e) => { throw uncertain(e) ? new ApiError(409, t("events.unsure")) : e; });
}
async function submit() {
  const card = choice.value;
  if (!card || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    if (props.replace) {
      const old = props.replace;
      const ok = await confirmDialog({
        title: t("events.mine.replace.title", { old: old.name, new: card.name }), message: t("events.mine.replace.message", { old: old.name, new: card.name }),
        items: [{ name: old.name, image: old.cover ? cardThumb(old.cover) : undefined }, { name: card.name, image: cover(card) }],
        confirmText: t("events.enter.swap"), focusCancel: true, phraseWrap: true, onConfirm: () => put(card),
      });
      if (!ok) return;
    } else await put(card);
    done.value = card;
    emit("changed");
    await nextTick();
    box.value?.querySelector<HTMLElement>(".modal__actions .btn--primary, .modal__actions .btn")?.focus();
  } catch (e) {
    error.value = e instanceof Error ? e.message : t("state.actionFailed");
  } finally { busy.value = false; }
}
const cover = (c: MyCard) => { const url = c.backgroundUrl || c.avatarUrl; return url ? cardThumb(url) : undefined; };
const close = () => { if (!busy.value) emit("close"); };

let opener: HTMLElement | null = null;
onMounted(async () => {
  opener = document.activeElement as HTMLElement | null;
  void load();
  await nextTick();
  box.value?.querySelector<HTMLElement>("input")?.focus();
});
onBeforeUnmount(() => { ask++; opener?.focus(); });
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @click.self="close">
      <section ref="box" class="modal panel event-entry" role="dialog" aria-modal="true" aria-labelledby="event-entry-title" data-event-entry
        @keydown.esc.prevent.stop="close" @keydown.tab="wrapTab($event, box, 'a[href], button:not(:disabled), input:not(:disabled)')">
        <template v-if="done">
          <h2 id="event-entry-title" class="modal__title">{{ t("events.enter.done", { name: done.name, title: event.title }) }}</h2>
          <p role="status">{{ t(done.workVisibility?.review === "pending" ? "events.enter.pending" : "events.enter.send", { time: monthDayTime(event.contentUntil!) }) }}</p>
          <div class="modal__actions">
            <button type="button" class="btn" @click="close">{{ t("dialog.close") }}</button>
            <RouterLink v-if="done.workVisibility?.review !== 'pending'" class="btn btn--primary" :to="lp(`/cards/${encodeURIComponent(idOf(done))}/edit?section=publish`)">{{ t("events.enter.toReview") }}</RouterLink>
          </div>
        </template>
        <template v-else>
          <h2 id="event-entry-title" class="modal__title">{{ replace ? t("events.enter.replaceTitle", { name: replace.name }) : t("events.enter.title", { title: event.title }) }}</h2>
          <p class="muted event-entry__rules">{{ t("events.enter.rules") }}</p>
          <p v-if="event.rehearsal" class="notice" data-trial>{{ t("events.ask.trial") }}</p>
          <form role="search" @submit.prevent="search">
            <label class="event-entry__search">
              <span class="sr-only">{{ t("mine.search.label") }}</span>
              <input v-model="draft" type="search" class="input" :placeholder="t('mine.search.placeholder')" maxlength="100" enterkeyhint="search" />
            </label>
            <button type="submit" class="btn">{{ t("board.search.submit") }}</button>
          </form>
          <div class="event-entry__list" :aria-busy="loading || undefined">
            <div v-if="cards.length" class="visibility-options" role="radiogroup" aria-labelledby="event-entry-title">
              <label v-for="c in cards" :key="idOf(c)" class="visibility-option" :class="{ 'visibility-option--selected': picked === idOf(c), 'visibility-option--disabled': blocked(c) }">
                <img v-if="cover(c)" class="event-entry__cover" :src="cover(c)" alt="" loading="lazy" decoding="async" />
                <span v-else class="event-entry__cover" aria-hidden="true" />
                <span class="visibility-option__body">
                  <span class="visibility-option__title">{{ c.name }}</span>
                  <span v-if="blocked(c)" :id="`event-entry-${idOf(c)}`" class="visibility-option__description">{{ blocked(c) }}</span>
                </span>
                <input v-model="picked" type="radio" name="event-entry" :value="idOf(c)" :disabled="!!blocked(c) || busy" :aria-describedby="blocked(c) ? `event-entry-${idOf(c)}` : undefined" />
              </label>
            </div>
            <template v-if="loading"><div v-for="n in cards.length ? 1 : 3" :key="n" class="ghost event-entry__ghost" aria-hidden="true" /></template>
            <div v-else-if="failed" class="notice notice--error" role="alert">{{ t("home.firstError") }} <button type="button" class="btn" @click="load(!cards.length)">{{ t("home.retry") }}</button></div>
            <p v-else-if="!cards.length" class="muted" role="status">{{ q ? t("mine.searchEmpty", { q }) : t("events.enter.empty") }}</p>
            <button v-else-if="more" type="button" class="btn" data-more @click="load(false)">{{ t("comment.loadMore") }}</button>
          </div>
          <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
          <div class="modal__actions">
            <button type="button" class="btn" data-cancel :disabled="busy" @click="close">{{ t("dialog.cancel") }}</button>
            <button type="button" class="btn btn--primary" data-confirm :disabled="!choice || busy" :aria-busy="busy || undefined" @click="submit">{{ t(replace ? "events.enter.swap" : "events.enter.confirm") }}</button>
          </div>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
/* 頭、搜尋與按鈕固定，中間的清單捲 */
.event-entry { width: min(480px, 100%); display: flex; flex-direction: column; overflow: hidden; }
.event-entry p, .modal__title { margin: 0; overflow-wrap: anywhere; }
.event-entry__rules { font-size: 13px; line-height: 1.6; }
.event-entry form { display: flex; gap: var(--s-2); }
.event-entry__search { flex: 1; min-width: 0; }
.event-entry__list { flex: 1 1 auto; min-height: 120px; overflow-y: auto; display: grid; gap: var(--s-2); align-content: start; }
.event-entry__cover { flex: none; width: 33px; height: 44px; border-radius: var(--r-sm); object-fit: cover; background: var(--surface-2); }
.event-entry__ghost { height: 72px; border-radius: var(--r-sm); }
.visibility-option { align-items: center; }
.visibility-option__title { overflow-wrap: anywhere; }
.event-entry:lang(ko) { word-break: keep-all; }
.event-entry:lang(ja) { word-break: auto-phrase; }
</style>
