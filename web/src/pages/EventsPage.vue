<script setup lang="ts">
/**
 * 賽事頁（/events，只對測試分組開，門在 FeatureGate）：一頁看完目前與歷屆。
 * - 預設合併進行中的屆次，勾選後可單看一屆。橫幅優先顯示選中的報名中屆次。
 * - 篩選全在網址上（?type=&editions=&edition=&sort=&group=&tag=），預設值不寫。不認得或已經不適用的值照預設看，並從網址拿掉，
 *   所以網址說的永遠是畫面上的那一份；上一頁、下一頁、重新整理都回得來。
 *   整理網址等卡片回來才做：標籤與名次在不在，那時才知道，一起拿掉就只換一次網址。
 * - 階段與「已放出幾組」一律照伺服器的時刻；到下一個會變的時刻、或切回這個分頁時重讀一次。
 * - 自己報的卡列在橫幅下面；報名、換卡、退出之後連同屆次一起重讀，張數、按鈕與清單才會一致。
 * - 卡片照伺服器的頁讀，一頁 EVENT_PAGE_SIZE 張；每次換條件編一個新號，舊號的回應（含「載入更多」）到了也不採用。
 */
import { awardDate } from "../../../shared/event-awards";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import CardGrid from "@/components/CardGrid.vue";
import EventEntryDialog from "@/components/EventEntryDialog.vue";
import { adultTagsVisible } from "@/lib/adult-consent";
import { ApiError, fetchRoleDetail } from "@/lib/api";
import { fetchEventCards, fetchEvents, firstBatchDeadline, myEvents, quotaWaitNote, resubmitNote, uncertain, withdrawEvent, type EventCard, type EventCards, type EventList, type EventSort, type EventSummary, type MyEntry, type MyEvent } from "@/lib/card-events";
import { cardThumb } from "@/lib/card-thumb";
import { confirmDialog } from "@/lib/confirm";
import { displayName } from "@/lib/display-name";
import { monthDayTime, whole } from "@/lib/format";
import { pageTitle } from "@/lib/i18n";
import { loginPath } from "@/lib/login-return";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { eventContentLocked, EVENT_PAGE_SIZE, type EventKind } from "../../../shared/card-events";
import { isAdultTag, TAG_CATALOG, tagLabel } from "../../../shared/tag-catalog";

const KINDS: readonly EventKind[] = ["contest", "activity"];
const SORT_LABELS: Record<EventSort, string> = { rank: "events.sort.rank", heat: "card.stat.heat", favorites: "card.stat.follow", talks: "card.stat.talk" };
/** 橫幅挑哪一屆：照階段排，同一級才照列表（開始時間由新到舊） */
const BANNER_RANK: readonly (readonly string[])[] = [["signup"], ["closed", "locked", "running"], ["upcoming"]];
const TOP = 3;

const { t } = useI18n();
const { lp, locale } = useLocalePath();
const route = useRoute();
const router = useRouter();
const session = useSession();

/** 換語言、換帳號、成人設定變了（跟首頁榜單看同樣幾項），整頁重讀 */
const viewer = computed(() => {
  const p = session.profile;
  return JSON.stringify([locale.value, session.me?.accountNumId ?? null, p?.showNsfw ?? null, p?.ageVerified ?? null, p?.adultConsent ?? null]);
});

const events = ref<EventList | null>(null);
const eventsFailed = ref(false);
const now = computed(() => events.value?.now ?? 0);
let eventsAsk = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** 只留一個計時器。背景分頁到點不讀，切回來時本來就會讀；太遠的時刻 setTimeout 會溢位，先到上限再說 */
function lookAgainIn(ms: number) {
  timer = setTimeout(() => { if (document.visibilityState !== "hidden") void loadEvents(true); }, Math.min(ms, 2 ** 31 - 1));
}
/** quiet：畫面已經有內容時的重讀，失敗就留著原本的，一分鐘後再試 */
async function loadEvents(quiet = false) {
  const mine = ++eventsAsk;
  clearTimeout(timer);
  if (!quiet) eventsFailed.value = false;
  try {
    const answer = await fetchEvents();
    if (mine !== eventsAsk) return;
    events.value = answer;
    eventsFailed.value = false;
    void loadMine();
    if (answer.nextAt !== null) lookAgainIn(answer.nextAt - answer.now + 1000);
  } catch {
    if (mine !== eventsAsk) return;
    if (quiet && events.value) { if (wrote) mineFailed.value = true; lookAgainIn(60_000); return; }
    events.value = null;
    eventsFailed.value = true;
  }
}
watch(viewer, () => void loadEvents(), { immediate: true });
const onVisible = () => { if (document.visibilityState === "visible") void loadEvents(true); };
onMounted(() => document.addEventListener("visibilitychange", onVisible));

// ---- 我的參賽 ----
const mine = ref<MyEvent[]>([]);
const mineFailed = ref(false);
/** 還沒送審過的卡站上沒有卡名與封面，向供應商補；補不到就說未命名 */
const faces = ref<Record<string, { name: string; cover: string }>>({});
let mineAsk = 0, mineOf = "";
/** 送出過報名、換卡或退出，但還沒重讀成功：清單可能跟伺服器不一樣，讀不到就要說 */
let wrote = false, gone = false;
function reread() {
  if (gone) return;
  wrote = true;
  // 寫入之前就送出的重讀，答案不算數
  mineAsk++;
  void loadEvents(true);
}
async function loadMine() {
  const ask = ++mineAsk;
  if (mineOf !== viewer.value) { mine.value = []; faces.value = {}; mineOf = viewer.value; }
  mineFailed.value = false;
  if (!session.me) return;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("auth");
    const list = await myEvents(events.value?.items ?? [], token);
    if (ask !== mineAsk) return;
    mine.value = list;
    wrote = false;
    await Promise.all(list.flatMap((m) => m.entries).filter((e) => !e.name && !faces.value[e.roleId]).map(async ({ roleId }) => {
      const role = await fetchRoleDetail(roleId, token, locale.value).catch(() => null);
      if (ask !== mineAsk || typeof role?.roleName !== "string" || !role.roleName) return;
      const cover = [role.roleBackground, role.roleAvatar].find((u) => typeof u === "string" && u);
      faces.value = { ...faces.value, [roleId]: { name: role.roleName, cover: cover ? String(cover) : "" } };
    }));
  } catch {
    if (ask === mineAsk) mineFailed.value = true;
  }
}
const nameOf = (e: MyEntry) => e.name ? displayName(e.name, locale.value) : faces.value[e.roleId]?.name ?? t("review.originality.untitled");
const coverOf = (e: MyEntry) => e.coverUrl ?? faces.value[e.roleId]?.cover ?? "";
const taken = (m: MyEvent) => m.entries.filter((e) => !e.removed).length;
const banners = computed(() => mine.value.find((m) => m.event.id === banner.value?.id));
const full = computed(() => !!banners.value && taken(banners.value) >= banners.value.limit);
/** 一列：狀態、說明，以及作者現在能做的事 */
const myRows = computed(() => mine.value.filter(m => viewing.value.some(e => e.id === m.event.id)).flatMap((m) => m.entries.map((entry) => {
  const { event } = m, group = event.groups.find((g) => g.no === entry.group);
  const locked = eventContentLocked(event.phase, event.contentUntil, now.value, event.contentResumeAt);
  const open = !locked || !!entry.updateCredits;
  const out = !!entry.published;
  const updateOnly = open && !event.rehearsal && event.phase !== "signup";
  const waiting = !entry.removed && open ? quotaWaitNote(entry) : "";
  const label = entry.removed ? "events.mine.removed" : entry.awardExcluded ? "events.mine.excluded" : entry.review === "approved" ? (out ? "mine.badge.listed" : event.rehearsal ? "events.mine.approved.trial" : "events.mine.approved") : waiting ? "events.auto.waiting.label" : { none: "events.mine.none", pending: "mine.badge.pending", rejected: "mine.badge.rejected" }[entry.review];
  const hint = entry.removed ? t("events.mine.removed.hint")
    : entry.awardExcluded ? t("events.mine.excluded.hint")
    : !open && !event.rehearsal ? t("events.editor.locked") + (event.contentResumeAt ? " " + t("events.editor.resume", { time: monthDayTime(event.contentResumeAt) }) : "")
    : locked && entry.updateCredits ? t("events.editor.credits", { n: entry.updateCredits })
    : resubmitNote(event, entry) ? resubmitNote(event, entry)
    : event.contentResumeAt && now.value >= event.contentResumeAt ? t("events.editor.resumed")
    : waiting ? waiting
    : entry.autoStatus === "failed" ? t("events.auto.failed")
    : updateOnly ? t("events.editor.fixed") + (event.contentUntil ? " " + t("events.editor.untilLock", { time: monthDayTime(event.contentUntil) }) : "")
    : entry.review !== "approved" ? (open ? t("events.mine.deadline", { time: monthDayTime(firstBatchDeadline(event)) }) : t("events.mine.missed"))
    : event.rehearsal ? t("events.trial") : out ? "" : group ? t("events.release.group", { n: group.no, time: monthDayTime(group.releaseAt) }) : firstRelease(event);
  return {
    m, entry, hint, resubmit: !!hint && hint === resubmitNote(event, entry), label: t(label), pre: !entry.removed && !out && !event.rehearsal,
    // 等額度時按送審只會被擋，改過稿或過期才放回來
    fix: !entry.removed && open && !waiting && (entry.review === "none" ? t("events.enter.toReview") : entry.review === "rejected" ? t("events.mine.fix") : updateOnly && t("events.editor.update")),
    change: !entry.removed && event.phase === "signup",
  };
})));
/** 選卡的彈層：換卡時帶著要換下的那一張 */
const entering = ref<{ m: MyEvent; replace?: { roleId: string; name: string; cover: string } } | null>(null);
function openPicker() {
  const event = banner.value;
  if (!event || event.phase !== "signup" || full.value) return;
  // 自己的清單還沒到或讀不到時照樣能報，名額由伺服器把關
  entering.value = { m: banners.value ?? { event, entries: [], limit: 1 } };
}
async function withdraw({ m, entry }: { m: MyEvent; entry: MyEntry }) {
  await confirmDialog({
    title: t("events.mine.withdraw.title", { name: nameOf(entry), title: m.event.title }), message: t("events.mine.withdraw.message"),
    confirmText: t("events.mine.withdraw.confirm"), cancelText: t("events.mine.withdraw.keep"), danger: true, phraseWrap: true,
    onConfirm: async () => {
      const token = await session.accessToken();
      if (!token) throw new ApiError(401, t("auth.expired"));
      await withdrawEvent(m.event.id, entry.roleId, token).catch((e) => {
        // 已經不在名單上：上一次其實成功了，或剛被移出。重讀就會看到現況
        if (e instanceof ApiError && e.status === 404) return;
        throw uncertain(e) ? new ApiError(409, t("events.unsure")) : e;
      }).finally(reread);
    },
  });
}

// ---- 篩選：網址上的值先對照現有的選項，對不上就當沒寫 ----
const asked = (key: string) => typeof route.query[key] === "string" && route.query[key] ? route.query[key] as string : undefined;
const kind = computed(() => KINDS.find((k) => k === asked("type")));
const all = computed(() => events.value?.items ?? []);
const editions = computed(() => all.value.filter(e => !kind.value || e.kind === kind.value));
const active = (e: EventSummary) => ["signup", "closed", "locked", "running"].includes(e.phase);
// 沒有 editions 時跟隨進行中的屆次，空字串表示使用者取消了全部。保留單屆的舊連結。
const checked = computed(() => {
  const explicit = typeof route.query.editions === "string" ? new Set(route.query.editions.split(",")) : null;
  return all.value.filter(e => explicit ? explicit.has(e.id) : active(e) || e.id === asked("edition"));
});
const selected = computed(() => checked.value.filter(e => !kind.value || e.kind === kind.value));
const focus = computed(() => selected.value.find(e => e.id === asked("edition")));
const viewing = computed(() => focus.value ? [focus.value] : selected.value);
const edition = computed(() => viewing.value.length === 1 ? viewing.value[0] : undefined);
const roster = computed(() => viewing.value.map(e => e.id).join(","));
const sections = computed(() => [
  { label: "events.editions.active", items: editions.value.filter(active) },
  { label: "events.editions.history", items: editions.value.filter(e => e.phase === "ended" || e.phase === "cancelled") },
  { label: "events.phase.upcoming", items: editions.value.filter(e => e.phase === "upcoming") },
].filter(section => section.items.length));
const picker = () => filters.value?.querySelector<HTMLElement>("[data-edition-picker]");
const expanded = ref(false);
function closeOutside(e: Event) {
  if (!picker()?.contains(e.target as Node)) expanded.value = false;
}
onMounted(() => {
  document.addEventListener("pointerdown", closeOutside);
  document.addEventListener("focusin", closeOutside);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", closeOutside);
  document.removeEventListener("focusin", closeOutside);
});
function dismiss() {
  expanded.value = false;
  picker()?.querySelector("button")?.focus();
}
/** 只有一組等於沒分組 */
const groups = computed(() => (edition.value && edition.value.groups.length > 1 ? edition.value.groups : []));
const group = computed(() => groups.value.find((g) => String(g.no) === asked("group")));
const askedSort = computed(() => (Object.keys(SORT_LABELS) as EventSort[]).find((s) => s === asked("sort")));
/** 標籤是類型目錄的鍵；沒開成人內容的人帶著成人類型的連結進來，當沒選（帳號設定還沒到時先照送，由伺服器決定） */
const tag = computed(() => {
  const key = asked("tag");
  if (!key || !TAG_CATALOG.some((e) => e.key === key)) return undefined;
  return isAdultTag(key) && session.profile && !adultTagsVisible(session) ? undefined : key;
});
const tagName = (key: string) => { const entry = TAG_CATALOG.find((e) => e.key === key); return entry ? tagLabel(entry, locale.value) : key; };
const released = (e: EventSummary) => e.groups.filter((g) => g.releaseAt <= now.value).length;

const page = ref<EventCards | null>(null);
const loading = ref(false);
const failed = ref(false);
const loadingMore = ref(false);
const moreFailed = ref(false);
const offset = ref(0);
let cardsAsk = 0;
let shownFor = "";

/** 沒選排序時伺服器照什麼排：有最終名次就照名次。卡片還沒到之前不知道，先都不亮 */
const defaultSort = computed<EventSort | undefined>(() => page.value ? (page.value.ranked ? "rank" : "heat") : undefined);
const sort = computed(() => askedSort.value ?? defaultSort.value);
const filter = () => ({ sort: askedSort.value, group: group.value?.no, tag: tag.value });

async function loadCards() {
  const mine = ++cardsAsk, id = roster.value;
  // 換屆次就清空（舊卡留著會像是新的這一屆的），換人或改成人設定也是（舊卡可能是他不該再看到的）；
  // 只換條件時舊卡先留在原地變淡，捲動位置不動
  const showing = JSON.stringify([viewer.value, id]);
  if (showing !== shownFor) page.value = null;
  shownFor = showing;
  failed.value = moreFailed.value = loadingMore.value = false;
  loading.value = !!id;
  if (!id) return;
  const query = filter();
  try {
    const answer = await fetchEventCards(id, query);
    if (mine !== cardsAsk) return;
    // 這一組沒有這個標籤、這一屆還沒有名次：連同其他不認得的值一起拿掉，網址一變就會照新條件重讀
    const stale = [...(query.tag !== undefined && !answer.tags.includes(query.tag) ? ["tag"] : []), ...(query.sort === "rank" && !answer.ranked ? ["sort"] : [])];
    if (stale.length) { tidy(stale); return; }
    page.value = answer;
    offset.value = EVENT_PAGE_SIZE;
  } catch {
    if (mine !== cardsAsk) return;
    // 讀不到時不留舊卡：上面的篩選已經是新的，留著會對不上
    page.value = null;
    failed.value = true;
  }
  loading.value = false;
}
// 到點開始、又放出一組、名次公布時也要重讀，所以階段、組數與核對狀態也算在內
watch(() => events.value && JSON.stringify([viewer.value, viewing.value.map(e => [e.id, e.phase, e.publicCards, released(e), !!e.awardsReview]), filter()]), (key) => { if (key) void loadCards(); }, { immediate: true });

async function loadMore() {
  const mine = cardsAsk, id = roster.value;
  if (!id || loadingMore.value) return;
  loadingMore.value = true;
  moreFailed.value = false;
  try {
    const answer = await fetchEventCards(id, { ...filter(), offset: offset.value });
    if (mine !== cardsAsk || !page.value) return;
    const have = new Set(page.value.items.map((i) => i.card.id));
    page.value = { ...page.value, total: answer.total, items: [...page.value.items, ...answer.items.filter((i) => !have.has(i.card.id))] };
    // 照頁大小往後推，不照拿到的張數：剛下架的卡會讓一頁少幾張
    offset.value += EVENT_PAGE_SIZE;
  } catch {
    if (mine === cardsAsk) moreFailed.value = true;
  } finally {
    if (mine === cardsAsk) loadingMore.value = false;
  }
}

// ---- 網址 ----
function tidy(stale: string[] = []) {
  const used: Record<string, unknown> = { type: kind.value, edition: focus.value?.id, sort: askedSort.value, group: group.value && String(group.value.no), tag: tag.value };
  const drop = Object.keys(used).filter((k) => k in route.query && (stale.includes(k) || route.query[k] !== used[k]));
  if (drop.length) void router.replace({ query: Object.fromEntries(Object.entries(route.query).filter(([k]) => !drop.includes(k))), hash: route.hash });
}
watch(() => [events.value, route.query, loading.value], () => { if (events.value && !loading.value) tidy(); }, { immediate: true });

function go(patch: Record<string, string | undefined>) {
  void router.push({ query: Object.fromEntries(Object.entries({ ...route.query, ...patch }).filter(([, v]) => v !== undefined)) });
}
// 類型、屆次改變時清空分組和標籤。類型「全部」需明確移除 type。
function goKind(k?: EventKind) {
  go({ type: k, edition: k && focus.value?.kind === k ? focus.value.id : undefined, group: undefined, tag: undefined });
}
function showEdition(id?: string) {
  if (id === focus.value?.id || (id && selected.value.length === 1)) return;
  go({ edition: id, group: undefined, tag: undefined });
}
function toggleEdition(e: EventSummary) {
  const next = new Set(checked.value.map(item => item.id));
  if (!next.delete(e.id)) next.add(e.id);
  const defaults = all.value.every(item => next.has(item.id) === active(item));
  go({ editions: defaults ? undefined : [...next].join(","), edition: undefined, group: undefined, tag: undefined });
}

interface Option { label: string; title?: string; on: boolean; pick: () => void; off?: () => void }
const tags = computed(() => [...new Set([...(page.value?.tags ?? []), ...(tag.value ? [tag.value] : [])])]);
const rows = computed<{ name: string; options: Option[] }[]>(() => [
  { name: "type", options: [undefined, ...KINDS].map((k) => ({ label: t(k ? `events.type.${k}` : "events.all"), on: kind.value === k, pick: () => goKind(k) })) },
  { name: "edition", options: [] },
  { name: "sort", options: (Object.keys(SORT_LABELS) as EventSort[]).filter((s) => s !== "rank" || page.value?.ranked || askedSort.value === "rank").map((s) => ({ label: t(SORT_LABELS[s]), on: sort.value === s, pick: () => go({ sort: s === defaultSort.value ? undefined : s }) })) },
  { name: "group", options: groups.value.length ? [undefined, ...groups.value].map((g) => ({ label: g ? t("events.group", { n: g.no }) : t("events.all"), on: group.value?.no === g?.no, pick: () => go({ group: g && String(g.no) }) })) : [] },
  // 選中的標籤再點一次就拿掉；讀不到卡片時也要留著它，不然關不掉
  { name: "tag", options: tags.value.length ? [undefined, ...tags.value].map((key) => ({ label: key ? tagName(key) : t("events.all"), on: tag.value === key, pick: () => go({ tag: key }), off: key ? () => go({ tag: undefined }) : undefined })) : [] },
].filter((row) => row.name === "edition" || row.options.length));
/** 點已經選中的那顆什麼都不變 */
const press = (o: Option) => { if (!o.on) o.pick(); else if (o.off) o.off(); };
/** 手機上一列橫向捲：選中的那顆在畫面外就捲到它，否則看不出現在看的是哪一屆。只在選中的換了時動，不搶使用者自己捲的位置 */
const filters = ref<HTMLElement | null>(null);
watch(() => roster.value + ":" + rows.value.map((row) => `${row.name}${row.options.findIndex((o) => o.on)}`).join(), () => {
  for (const chip of filters.value?.querySelectorAll(".ev-chip.is-on:not(.ev-edition), .ev-edition:has([aria-pressed=true])") ?? []) {
    const strip = chip.closest<HTMLElement>(".ev-filters__chips");
    if (!strip) continue;
    const at = chip.getBoundingClientRect(), view = strip.getBoundingClientRect();
    if (at.left < view.left || at.right > view.right) strip.scrollLeft += at.left - view.left;
  }
}, { flush: "post" });

// ---- 橫幅 ----
// 列表照開始時間排，晚開始的活動（例如聖誕）會排在前面：照排序取會讓還沒開始的那一屆蓋掉報名中、等待開賽或比賽中的那一屆
const banner = computed(() => {
  if (edition.value) return edition.value;
  const items = viewing.value.length ? viewing.value : route.query.editions === undefined ? editions.value : [];
  for (const phases of BANNER_RANK) {
    const hit = items.find((e) => phases.includes(e.phase));
    if (hit) return hit;
  }
  return items[0];
});
const count = (key: string, n: number, named: Record<string, unknown> = {}) => t(key, { n: whole(n), ...named }, n);
/** 還沒有卡公開時，第一批什麼時候公開 */
const firstRelease = (e: EventSummary) => e.groups.length && e.groups[0]!.releaseAt > now.value ? t("events.release.first", { time: monthDayTime(e.groups[0]!.releaseAt) }) : "";
const startLine = (e: EventSummary) => {
  if (e.startsAt === null) return "";
  const time = monthDayTime(e.startsAt);
  if (e.entryMode === "window") return t("events.banner.starts", { time });
  return t(e.groups.length > 1 ? "events.banner.opensGroups" : "events.banner.opens", { time, groups: e.groups.length, release: monthDayTime(e.groups[0]!.releaseAt) });
};
const bannerLine = computed(() => {
  const e = banner.value;
  if (!e || e.phase === "cancelled") return "";
  if (e.phase === "upcoming") return startLine(e);
  if (e.phase === "signup") return count("events.banner.signup", e.entered, { time: monthDayTime(e.signupUntil!) });
  if (e.phase === "closed" || e.phase === "locked") {
    return count(e.groups.length > 1 ? "events.banner.closedGroups" : "events.banner.closed", e.entered, { groups: e.groups.length, time: monthDayTime(e.groups[0]!.releaseAt) });
  }
  if (e.phase === "ended" && e.entryMode === "signup") return count("events.banner.ended", e.entered);
  if (e.groups.length < 2) return count("events.banner.cards", e.publicCards);
  const next = e.groups.find((g) => g.releaseAt > now.value);
  return next
    ? count("events.banner.groupsOut", e.publicCards, { groups: e.groups.length, out: released(e), next: next.no, time: monthDayTime(next.releaseAt) })
    : count("events.banner.groupsAllOut", e.publicCards, { groups: e.groups.length });
});
/** 最終名次前三：另外讀一次，下面的卡片可能正照別的方式排、或篩過。讀不到就不放 */
const top = ref<EventCard[]>([]);
let topAsk = 0;
watch(() => banner.value?.phase === "ended" && banner.value.publicCards > 0 && !banner.value.awardsReview ? JSON.stringify([viewer.value, banner.value.id]) : null, async (key) => {
  const mine = ++topAsk;
  top.value = [];
  if (!key) return;
  const answer = await fetchEventCards(banner.value!.id, { sort: "rank" }).catch(() => null);
  if (mine === topAsk && answer) top.value = answer.items.filter((i) => i.rank !== null && i.rank <= TOP);
}, { immediate: true });

const emptyHint = computed(() => {
  const e = edition.value;
  if (!e) {
    if (viewing.value.length) return t("events.empty.cards.hint");
    if (banner.value?.phase === "upcoming") return startLine(banner.value);
    return editions.value.length ? t("events.editions.choose") : t("events.empty.none.hint");
  }
  if (e.rehearsal) return t("events.trial");
  if (group.value && group.value.releaseAt > now.value) return t("events.release.group", { n: group.value.no, time: monthDayTime(group.value.releaseAt) });
  return firstRelease(e) || (e.phase === "upcoming" && startLine(e)) || t("events.empty.cards.hint");
});

// 每次導航（含只換篩選）路由守衛都會先放回站名，所以跟著網址重寫
watch([locale, () => route.fullPath], () => { document.title = pageTitle(t("nav.events")); }, { immediate: true, flush: "post" });
/** 預覽期不給搜尋引擎收錄。只在成員的頁面上加：伺服器對 /events 的回應要跟亂打的網址一樣，多一個標頭就看得出來 */
const robots = document.createElement("meta");
robots.name = "robots";
robots.content = "noindex";
onMounted(() => document.head.append(robots));
onBeforeUnmount(() => {
  gone = true;
  eventsAsk++; cardsAsk++; topAsk++; mineAsk++;
  clearTimeout(timer);
  document.removeEventListener("visibilitychange", onVisible);
  robots.remove();
});
</script>

<template>
  <div class="page ev">
    <h1 class="ev__title">{{ t("nav.events") }}</h1>

    <div v-if="eventsFailed" class="notice notice--error ev__error" role="alert">
      <p>{{ t("home.firstError") }}</p>
      <button type="button" class="btn" @click="loadEvents()">{{ t("home.retry") }}</button>
    </div>

    <template v-else-if="!events">
      <div class="ghost ev__ghost" aria-hidden="true" />
      <CardGrid :cards="[]" loading />
    </template>

    <template v-else>
      <section v-if="banner" class="panel ev-banner" data-event-banner>
        <img v-if="banner.bannerUrl" class="ev-banner__img" :src="banner.bannerUrl" alt="" decoding="async" />
        <div class="ev-banner__body">
          <div class="ev-banner__text">
            <span class="ev-banner__phase" :class="{ 'is-live': banner.phase === 'signup' || banner.phase === 'running' }">{{ t(`events.phase.${banner.phase === "locked" ? "closed" : banner.phase}`) }}</span>
            <h2 class="ev-banner__name">{{ banner.title }}</h2>
            <p v-if="bannerLine" class="ev-banner__line">{{ bannerLine }}</p>
            <p v-if="banner.phase === 'signup' && !banner.rehearsal && banner.groups.length" class="muted ev-banner__intro">{{ t("events.editor.start", { time: monthDayTime(banner.groups[0]!.releaseAt) }) }}</p>
            <p v-if="banner.rehearsal" class="ev-banner__line">{{ t("events.trial") }}</p>
            <p v-if="banner.intro" class="muted ev-banner__intro">{{ banner.intro }}</p>
            <!-- 核對期間佔最終名次的位置；放行後原地換成前三名 -->
            <div v-if="banner.awardsReview" class="ev-banner__review" role="status" data-awards-review>
              <h3>{{ t("events.review.title") }}</h3>
              <p v-if="banner.awardsReview.expectedAt !== null">{{ t("events.review.expected", { date: awardDate(banner.awardsReview.expectedAt, locale) }) }}</p>
            </div>
            <div v-else-if="top.length" class="ev-banner__top">
              <h3>{{ t("events.sort.rank") }}</h3>
              <ol>
                <li v-for="{ card, rank } in top" :key="card.id">
                  <span class="medal" :class="`medal--${rank}`" role="img" :aria-label="t('board.rank', { n: rank })">{{ rank }}</span>
                  <RouterLink class="link" :to="lp(`/cards/${card.num ?? card.id}`)">{{ displayName(card.name, locale) }}</RouterLink>
                </li>
              </ol>
            </div>
          </div>
          <!-- 桌機在右邊，手機換到文字下面 -->
          <div v-if="banner.phase === 'signup' && !full" class="ev-banner__enter">
            <button v-if="session.me" type="button" class="btn btn--primary btn--lg" data-event-enter @click="openPicker">{{ t("events.enter.open") }}</button>
            <RouterLink v-else class="btn btn--primary btn--lg" data-event-enter :to="lp(loginPath(route.fullPath))">{{ t("events.enter.login") }}</RouterLink>
          </div>
          <section v-if="myRows.length || mineFailed" class="ev-mine" :class="{ 'ev-mine--single': myRows.length === 1 && full && !mineFailed }" aria-labelledby="ev-mine-title" data-my-entries>
            <h2 id="ev-mine-title" class="ev-mine__title">{{ t("events.mine.title") }}
              <span v-if="banner.phase === 'signup' && full" class="chip">{{ t("events.enter.full", { n: banners!.limit }, banners!.limit) }}</span>
            </h2>
            <div v-if="mineFailed" class="notice notice--error ev__error" role="alert">
              <p>{{ t(myRows.length ? "events.mine.stale" : "events.mine.failed") }}</p>
              <button type="button" class="btn" @click="reread">{{ t("home.retry") }}</button>
            </div>
            <ul v-if="myRows.length" class="ev-mine__list">
              <li v-for="row in myRows" :key="`${row.m.event.id}/${row.entry.roleId}`" class="ev-mine__row" data-my-entry>
                <img v-if="coverOf(row.entry)" class="ev-mine__cover" :src="cardThumb(coverOf(row.entry))" alt="" loading="lazy" decoding="async" />
                <span v-else class="ev-mine__cover" aria-hidden="true" />
                <div class="ev-mine__text">
                  <p class="ev-mine__name">{{ nameOf(row.entry) }} <span v-if="row.pre" class="chip ev-mine__pre">{{ t("events.editor.pre") }}</span> <span class="chip">{{ row.label }}</span></p>
                  <p v-if="mine.length > 1" class="subtle">{{ row.m.event.title }}</p>
                  <p v-if="row.hint" class="muted ev-mine__hint" :class="{ 'ev-mine__hint--act': row.resubmit }">{{ row.hint }}</p>
                </div>
                <div v-if="row.fix || row.change" class="ev-mine__actions">
                  <RouterLink v-if="row.fix" class="btn" data-fix :to="lp(`/cards/${encodeURIComponent(row.entry.roleId)}/edit?section=publish`)">{{ row.fix }}</RouterLink>
                  <template v-if="row.change">
                    <button type="button" class="btn" :aria-label="`${t('events.mine.replace')}: ${nameOf(row.entry)}`" @click="entering = { m: row.m, replace: { roleId: row.entry.roleId, name: nameOf(row.entry), cover: coverOf(row.entry) } }">{{ t("events.mine.replace") }}</button>
                    <button type="button" class="btn btn--ghost" :aria-label="`${t('events.mine.withdraw')}: ${nameOf(row.entry)}`" @click="withdraw(row)">{{ t("events.mine.withdraw") }}</button>
                  </template>
                </div>
              </li>
            </ul>
          </section>
        </div>
      </section>

      <div v-if="events.items.length" ref="filters" class="ev-filters">
        <div v-for="row in rows" :key="row.name" class="ev-filters__row" role="group" :aria-label="t(`events.filter.${row.name}`)" :data-filter="row.name">
          <template v-if="row.name === 'edition'">
            <div class="ev-picker" data-edition-picker @keydown.esc.stop="dismiss">
              <button type="button" class="ev-picker__trigger" :aria-expanded="expanded" aria-controls="edition-menu" data-edition-toggle @click="expanded = !expanded">
                {{ t("events.filter.edition") }}
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m2 4 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </button>
              <div v-show="expanded" id="edition-menu" class="ev-picker__menu panel">
                <p v-if="!sections.length" class="subtle">{{ t("events.empty.none.title") }}</p>
                <fieldset v-for="section in sections" :key="section.label">
                  <legend>{{ t(section.label) }}</legend>
                  <label v-for="e in section.items" :key="e.id" :class="{ 'is-checked': selected.includes(e) }">
                    <input type="checkbox" :checked="selected.includes(e)" :data-edition-check="e.id" @change="toggleEdition(e)" />
                    <span>{{ e.title }}</span>
                    <small v-if="e.startsAt">{{ new Date(e.startsAt).toLocaleDateString(locale, { timeZone: 'Asia/Taipei' }) }}</small>
                  </label>
                </fieldset>
              </div>
            </div>
            <div class="ev-filters__chips ev-editions">
              <span v-if="!selected.length" class="subtle">{{ t(editions.length ? "events.editions.choose" : "events.empty.none.title") }}</span>
              <button v-if="selected.length > 1" type="button" class="chip ev-chip" :class="{ 'is-on': !focus }" :aria-pressed="!focus" data-combined @click="showEdition()">{{ t("events.editions.combined") }}</button>
              <span v-for="e in selected" :key="e.id" class="chip ev-chip ev-edition" :class="{ 'is-on': !focus || focus.id === e.id }">
                <button type="button" class="ev-chip__text" :title="e.title" :aria-pressed="edition?.id === e.id" :data-edition="e.id" @click="showEdition(e.id)">{{ e.title }}</button>
                <button type="button" class="ev-edition__remove" :aria-label="t('events.editions.remove', { title: e.title })" :data-remove-edition="e.id" @click="toggleEdition(e)">×</button>
              </span>
            </div>
          </template>
          <template v-else>
            <span class="ev-filters__label" aria-hidden="true">{{ t(`events.filter.${row.name}`) }}</span>
            <div class="ev-filters__chips">
              <button v-for="(o, i) in row.options" :key="i" type="button" class="chip ev-chip" :class="{ 'is-on': o.on }" :aria-pressed="o.on" :title="o.title" @click="press(o)"><span class="ev-chip__text">{{ o.label }}</span></button>
            </div>
          </template>
        </div>
      </div>

      <div v-if="failed" class="notice notice--error ev__error" role="alert">
        <p>{{ t("home.firstError") }}</p>
        <button type="button" class="btn" @click="loadCards">{{ t("home.retry") }}</button>
      </div>
      <CardGrid
        v-else
        discovery
        :cards="page?.items.map((i) => i.card) ?? []"
        :ranks="page?.items.map((i) => i.rank) ?? []"
        :loading="loading && !page"
        :busy="loading"
        :empty-title="t(viewing.length ? 'events.empty.cards.title' : editions.length ? 'events.editions.empty' : 'events.empty.none.title')"
        :empty-hint="emptyHint"
      />

      <div v-if="page && offset < page.total" class="ev__more">
        <p v-if="moreFailed" class="notice notice--error" role="alert">{{ t("home.appendError") }}</p>
        <button type="button" class="btn" data-more :disabled="loadingMore || loading" :aria-busy="loadingMore || undefined" @click="loadMore">{{ t(moreFailed ? "home.retry" : "comment.loadMore") }}</button>
      </div>
    </template>
    <EventEntryDialog v-if="entering" :event="entering.m.event" :entries="entering.m.entries" :replace="entering.replace" @close="entering = null" @changed="reread" />
  </div>
</template>

<style scoped>
.ev__title { margin: 0 0 var(--s-4); font-size: 26px; font-weight: 700; line-height: 1.25; }
.ev__ghost { height: 120px; margin-bottom: var(--s-5); border-radius: var(--r-lg); }
.ev__error { display: grid; gap: var(--s-2); justify-items: start; }
.ev__error p { margin: 0; }

.ev-banner { overflow: hidden; margin-bottom: var(--s-5); }
.ev-banner__img { display: block; width: 100%; height: clamp(120px, 24vw, 240px); object-fit: cover; background: var(--surface-2); }
.ev-banner__body { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-4); padding: var(--s-5); }
.ev-banner__text { flex: 1 1 280px; min-width: 0; display: grid; gap: var(--s-2); justify-items: start; overflow-wrap: anywhere; }
.ev-banner__phase { display: inline-flex; align-items: center; min-height: 24px; padding: 0 10px; border-radius: var(--r-pill); background: var(--surface-2); color: var(--text-2); font-size: 12px; font-weight: 600; }
.ev-banner__phase.is-live { background: var(--accent-soft); color: var(--accent-text); }
.ev-banner__name { margin: 0; font-size: 20px; font-weight: 700; line-height: 1.3; }
.ev-banner__line { margin: 0; font-size: 14px; line-height: 1.6; font-variant-numeric: tabular-nums; }
.ev-banner__intro { margin: 0; font-size: 13px; line-height: 1.6; white-space: pre-line; }
.ev-banner__review { justify-self: stretch; display: grid; gap: var(--s-1); margin-top: var(--s-2); padding: var(--s-3) var(--s-4); border: 1px solid var(--line-strong); border-radius: var(--r-md); background: var(--surface-2); }
.ev-banner__review h3 { margin: 0; font-size: 14px; font-weight: 600; color: var(--text); }
.ev-banner__review p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--text-2); font-variant-numeric: tabular-nums; }
.ev-banner__top h3 { margin: var(--s-2) 0; font-size: 13px; font-weight: 600; }
.ev-banner__top ol { display: grid; gap: var(--s-2); margin: 0; padding: 0; list-style: none; }
.ev-banner__top li { display: flex; align-items: baseline; gap: var(--s-2); font-size: 14px; }
.ev-banner__top .medal { flex: none; }

.ev-banner__enter { display: grid; gap: var(--s-2); justify-items: end; }

.ev-mine { flex: 1 1 100%; min-width: 0; }
.ev-mine--single { flex: 1 1 450px; }
.ev-mine--single .ev-mine__title { font-size: 13px; color: var(--text-2); margin-bottom: var(--s-2); }
.ev-mine__pre { background: var(--accent-soft); color: var(--accent-text); }
.ev-mine__title { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s-2); margin: 0 0 var(--s-3); font-size: 16px; font-weight: 600; }
.ev-mine .ev__error + .ev-mine__list { margin-top: var(--s-3); }
.ev-mine__list { display: grid; gap: var(--s-4); margin: 0; padding: 0; list-style: none; }
.ev-mine__row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3); }
.ev-mine__cover { flex: none; width: 42px; height: 56px; border-radius: var(--r-sm); object-fit: cover; background: var(--surface-2); }
.ev-mine__text { flex: 1 1 200px; min-width: 0; display: grid; gap: var(--s-1); overflow-wrap: anywhere; }
.ev-mine__text p { margin: 0; }
.ev-mine__name { font-size: 15px; font-weight: 600; line-height: 1.5; }
.ev-mine__hint { font-size: 13px; line-height: 1.6; font-variant-numeric: tabular-nums; }
/* 不自己動手就趕不上：跟旁邊「審核中」「還沒送審」的說明要一眼分得開 */
.ev-mine__hint--act { color: var(--danger); }
.ev-mine__actions { display: flex; flex-wrap: wrap; gap: var(--s-2); }

/* 篩選：跟首頁的類型列同一個樣子，名稱一欄、籤一欄；手機上一列不折行，橫向捲 */
.ev-filters { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: var(--s-2) var(--s-3); margin-bottom: var(--s-4); }
.ev-filters__row { display: contents; }
.ev-filters__label { display: flex; align-items: center; min-height: var(--h-sm); align-self: start; font-size: 12px; font-weight: 500; color: var(--text-3); white-space: nowrap; }
.ev-filters__chips { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
/* 屆次名稱最長 120 字：一顆最寬就是這一欄，多的用省略號（全名在提示與下面那句） */
.ev-chip { flex: none; max-width: 100%; height: var(--h-sm); padding: 0 12px; font-size: 13px; white-space: nowrap; }
.ev-chip__text { overflow: hidden; min-width: 0; text-overflow: ellipsis; }
.ev-chip.is-on { background: var(--accent-tint); color: var(--accent-text); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent); }

.ev-picker { position: relative; align-self: start; }
.ev-picker__trigger, .ev-edition button { border: 0; background: transparent; cursor: pointer; }
.ev-picker__trigger { display: flex; align-items: center; gap: 3px; min-height: var(--h-sm); padding: 0; color: var(--text-2); font-size: 13px; font-weight: 600; }
.ev-picker__trigger[aria-expanded=true] { color: var(--accent-text); }
.ev-picker__trigger[aria-expanded=true] svg { transform: rotate(180deg); }
.ev-picker__menu { position: absolute; top: calc(100% + 5px); left: 0; z-index: 10; width: min(350px, calc(100vw - 48px)); max-height: min(380px, 50vh); overflow: auto; padding: var(--s-2); box-shadow: 0 8px 28px #211d3120; }
.ev-picker fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
.ev-picker fieldset + fieldset { margin-top: var(--s-2); }
.ev-picker legend { font-size: 12px; font-weight: 600; color: var(--text-3); padding: 6px 10px; }
.ev-picker label { display: flex; align-items: center; gap: 8px; padding: 10px; border-radius: var(--r-sm); font-size: 14px; cursor: pointer; overflow-wrap: anywhere; }
.ev-picker label:hover { background: var(--surface-2); }
.ev-picker label.is-checked { background: var(--accent-tint); color: var(--accent-text); }
.ev-picker input { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--accent); }
.ev-picker small { margin-left: auto; color: var(--text-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
.ev-editions { align-items: center; }
.ev-editions > .subtle { white-space: normal; }
.ev-edition { padding: 0; gap: 0; }
.ev-edition button { height: 100%; color: inherit; background: transparent; font: inherit; }
.ev-edition .ev-chip__text { padding: 0 4px 0 12px; white-space: nowrap; }
.ev-edition .ev-edition__remove { flex: none; min-width: 28px; padding: 0 6px 1px 0; border-radius: var(--r-pill); font-size: 17px; }
.ev-edition button:hover { color: var(--accent); }
@media (pointer: coarse) { .ev-edition, .ev-picker__trigger { min-height: 36px; } .ev-edition .ev-edition__remove { min-width: 36px; } }
.ev__more { display: grid; gap: var(--s-3); justify-items: center; margin-top: var(--s-5); }
.ev__more .notice { margin: 0; }

@media (max-width: 640px) {
  .ev__title { margin-bottom: var(--s-3); font-size: 22px; }
  .ev-banner { margin-bottom: var(--s-4); }
  .ev-banner__body { padding: var(--s-4); }
  .ev-banner__name { font-size: 18px; }
  .ev-banner__enter { flex: 1 1 100%; justify-items: stretch; }
  .ev-mine { flex-basis: 100%; }
  .ev-mine__text { flex-basis: calc(100% - 42px - var(--s-3)); }
  .ev-mine__actions { flex: 1 1 100%; }
  .ev-mine__actions .btn { flex: 1; }
  .ev-filters__chips { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; margin-right: calc(-1 * var(--s-4)); padding-right: var(--s-4); }
  .ev-filters__chips::-webkit-scrollbar { display: none; }
}
@media (pointer: coarse) { .ev__more .btn, .ev__error .btn, .ev-mine__actions .btn { height: var(--h-lg); } }
:lang(ko) .ev-banner__body, :lang(ko) .ev-mine { word-break: keep-all; }
:lang(ja) .ev-banner__body, :lang(ja) .ev-mine { word-break: auto-phrase; }
</style>
