<script setup lang="ts">
/**
 * 社群管理裡單一賽事的編輯頁：/review/events/<id>，新的一屆是 events/new。上半是設定與時間，下半是參賽卡與分組。
 * 只有應用管理員能改（canEdit 由服務端判）；其他審核人看得到同一張表單，但每一格都鎖著。聖誕那一屆的賽程固定，管理員仍可退卡。
 *
 * 存檔、衝突、操作編號與離開提醒照活動編輯頁（ReviewCampaignEditPage）。這裡多出來的：
 * - 時間一律用台北時區編輯與顯示，畫面寫明；datetime-local 只到分，所以沒動過的時間原值送回，不然帶秒的已過時間會被當成改過。
 * - 時間表與分組共用一個版本號，所以存完一邊要把另一邊的版本號一起往前推；推不動就是別人改過，下一次存會被擋下。
 * - 已過的截止時間與已放出的組鎖住並寫原因；真正的規則在服務端，這裡只是先說。
 * - 分組只送改過的列；撞到別人的修改時重讀名單、留著自己還沒存的選擇，並列出哪幾張在別處改過。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink, onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router';
import { ApiError } from '@/lib/api';
import { POST_LOCALES, type Localized } from '@/lib/blog';
import { DEFAULT_TIMEZONE, epochToZoned, localized, uploadCampaignBanner, zonedToEpoch, zoneName } from '@/lib/campaign';
import {
  assignEventGroups, EventError, fetchStaffEvent, fetchStaffEvents, manageEventEntry, type EntryAction, removeEventEntry, saveStaffEvent, setStaffEventState, uncertain,
  type StaffEntry, type StaffEvent, type StaffEventDetail, type StaffEventInput,
} from '@/lib/card-events';
import { confirmDialog, confirmForm } from '@/lib/confirm';
import { displayName } from '@/lib/display-name';
import { monthDayTime } from '@/lib/format';
import { LOCALES, pageTitle } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { useLocalePath } from '@/lib/use-locale';
import { XMAS_2026 } from '../../../shared/xmas-2026';
import { DAY_MS, EVENT_DEFAULTS, eventPhase, releaseSchedule, type EventKind } from '../../../shared/card-events';

const { t, locale } = useI18n();
const session = useSession();
const route = useRoute();
const router = useRouter();
const { lp } = useLocalePath();

type Lc = (typeof POST_LOCALES)[number];
type Num = number | '';
const TIMES = ['signupFrom', 'signupUntil', 'contentUntil', 'contentResumeAt'] as const;
type TimeKey = (typeof TIMES)[number];
const KINDS: readonly EventKind[] = ['contest', 'activity'];
/** 服務端收 1 到 20 組 */
const MAX_GROUPS = 20;
type Form = { id: string; kind: EventKind; title: Record<Lc, string>; intro: Record<Lc, string>; bannerKey: string | null; times: Record<TimeKey, string>; releases: string[]; perAuthor: Num; scoreDays: Num };

const zoned = (ms: number | null | undefined) => (ms === null || ms === undefined ? '' : epochToZoned(ms, DEFAULT_TIMEZONE));
/** 畫面上的時間換回 epoch；跟原本那一刻顯示得一樣就是沒動過，用原值 */
const epoch = (local: string, was?: number | null) => (was !== null && was !== undefined && zoned(was) === local ? was : zonedToEpoch(local, DEFAULT_TIMEZONE));
const perLocale = (l: Localized = {}) => Object.fromEntries(POST_LOCALES.map((k) => [k, l[k] ?? ''])) as Record<Lc, string>;
const compact = (l: Record<Lc, string>) => Object.fromEntries(Object.entries(l).filter(([, v]) => v.trim())) as Localized;
const empty = (): Form => ({
  id: '', kind: 'contest', title: perLocale(), intro: perLocale(), bannerKey: null, times: { signupFrom: '', signupUntil: '', contentUntil: '', contentResumeAt: '' },
  releases: Array<string>(EVENT_DEFAULTS.groups).fill(''), perAuthor: EVENT_DEFAULTS.perAuthor, scoreDays: EVENT_DEFAULTS.scoreDays,
});
const fromEvent = (e: StaffEvent): Form => ({
  id: e.id, kind: e.kind, title: perLocale(e.title), intro: perLocale(e.intro), bannerKey: e.bannerKey,
  times: { signupFrom: zoned(e.signupFrom), signupUntil: zoned(e.signupUntil), contentUntil: zoned(e.contentUntil), contentResumeAt: zoned(e.contentResumeAt) }, releases: e.releases.map(zoned), perAuthor: e.perAuthor, scoreDays: e.scoreDays,
});
const toInput = (f: Form, was: StaffEvent | null): StaffEventInput => ({
  id: f.id.trim(), kind: f.kind, title: compact(f.title), intro: compact(f.intro), bannerKey: f.bannerKey,
  ...(Object.fromEntries(TIMES.map((k) => [k, epoch(f.times[k], was?.[k])])) as Record<TimeKey, number | null>),
  perAuthor: Number(f.perAuthor), scoreDays: Number(f.scoreDays), groups: f.releases.map((at, i) => ({ no: i + 1, releaseAt: epoch(at, was?.releases[i]) })),
});

const canEdit = ref(false);
const loading = ref(true);
const error = ref('');
const done = ref('');
/** 這一頁的基準：新的一屆還沒存過是 null */
const base = ref<StaffEvent | null>(null);
const form = ref<Form>(empty());
const saved = ref(JSON.stringify(form.value));
const formDirty = computed(() => JSON.stringify(form.value) !== saved.value);
const lang = ref<Lc>('zh-Hant');
const busy = ref(false);
const conflict = ref(false);
const formError = ref('');
const fieldError = ref('');
/** 分組時間被退回時：哪幾組要改、怎麼說 */
const groupIssue = ref<{ groups: number[]; text: string }>({ groups: [], text: '' });
/** 排時間用的間隔天數，不存：存的是每一組的時間 */
const interval = ref<Num>(EVENT_DEFAULTS.intervalDays);
/** 開著頁面時到點，鎖與階段要跟著變 */
const now = ref(Date.now());
const clock = setInterval(() => { now.value = Date.now(); }, 30_000);
onBeforeUnmount(() => clearInterval(clock));

const over = computed(() => base.value?.state === 'cancelled' || base.value?.state === 'settled');
const fixed = computed(() => base.value?.entryMode === 'window' || base.value?.id === XMAS_2026.pick.eventId);
const editable = computed(() => canEdit.value && !over.value && !fixed.value);
const canRemove = computed(() => canEdit.value && !over.value && base.value?.entryMode === 'signup');
const locked = computed(() => !editable.value || busy.value);
const phase = computed(() => (base.value ? eventPhase(base.value, now.value) : 'draft'));
/** 時間過了、還沒有人結束的試辦：卡片會一直鎖著 */
const trialOver = computed(() => !!base.value?.rehearsal && base.value.state === 'open' && phase.value === 'ended');
const readOnlyNote = computed(() => (fixed.value ? t(canRemove.value ? 'events.manage.fixedSchedule' : 'events.error.event_read_only') : over.value ? t('events.manage.overNote') : !canEdit.value ? t('events.manage.readOnly') : ''));

const ops = new Map<string, string>();
const opFor = (key: string) => { let id = ops.get(key); if (!id) { id = crypto.randomUUID(); ops.set(key, id); } return id; };
/** 沒有確切答案的失敗：可能已經做了，再按一次用的是同一個操作編號 */
const message = (e: unknown) => (uncertain(e) && !(e instanceof LocalError) ? t('events.unsure') : e instanceof Error ? e.message : t('moderation.error.retry'));
class LocalError extends Error {}
const nameOf = (e: StaffEvent) => localized(e.title, String(locale.value)) || e.id;
const localeLabel = (code: string) => LOCALES.find((l) => l.code === code)?.label ?? code;
const zoneLabel = computed(() => zoneName(DEFAULT_TIMEZONE, String(locale.value)));
const bad = (key: string) => fieldError.value === key;
const routeId = () => (route.params.id && route.params.id !== 'new' ? String(route.params.id) : '');
async function token() {
  const value = await session.accessToken();
  if (!value) throw new LocalError(t('auth.expired'));
  return value;
}

// ---- 時間表 ---------------------------------------------------------------------

const releasedCount = computed(() => (base.value?.state === 'open' ? base.value.releases.filter((at) => at <= now.value).length : 0));
const groupCounts = computed(() => Array.from({ length: MAX_GROUPS }, (_, i) => i + 1).filter((n) => n >= releasedCount.value));
/** 鎖住的原因；空字串是可以改 */
const timeLock = (k: TimeKey) => {
  const at = base.value?.state === 'open' ? base.value[k] : null;
  return at === null || at === undefined || at > now.value ? '' : t(k === 'signupFrom' ? 'events.manage.lock.started' : 'events.manage.lock.passed');
};
const releaseLock = (i: number) => (i < releasedCount.value ? t('events.manage.lock.released') : '');
const releaseAt = (i: number) => epoch(form.value.releases[i] ?? '', base.value?.releases[i]);
/** 從最後一個不動的組（還沒有組放出時是第一組）起，照間隔重排後面的組 */
function respace() {
  const from = Math.max(0, releasedCount.value - 1), at = releaseAt(from), days = Number(interval.value), list = form.value.releases;
  if (at === null || !(days >= 1)) return;
  form.value.releases = [...list.slice(0, from + 1), ...releaseSchedule(at, days, list.length - from).slice(1).map(zoned)];
}
/** 增減組數只動尾巴，已經單獨調過的組不會被重排 */
function resize(count: number) {
  const list = form.value.releases.slice(0, count), days = Number(interval.value);
  while (list.length < count) {
    const last = epoch(list.at(-1) ?? '', base.value?.releases[list.length - 1]);
    list.push(last === null || !(days >= 1) ? '' : zoned(last + days * DAY_MS));
  }
  form.value.releases = list;
}
/** 報名截止預留四小時，手動改過的放出時間與禁更區間不再覆寫。 */
let lastCutoff: number | null = null;
let lastFirst: number | null = null;
let lastResume: number | null = null;
function setTime(key: TimeKey, value: string) {
  form.value.times[key] = value;
  if (key !== 'signupUntil' || releasedCount.value) return;
  const cutoff = epoch(value);
  if (cutoff === null) return;
  if (!form.value.releases[0] || (lastCutoff !== null && form.value.releases[0] === zoned(lastCutoff + EVENT_DEFAULTS.reviewGapMs))) {
    setRelease(0, zoned(cutoff + EVENT_DEFAULTS.reviewGapMs));
  }
  lastCutoff = cutoff;
}
function setRelease(i: number, value: string) {
  form.value.releases[i] = value;
  const first = releaseAt(0);
  if (i || first === null) return;
  respace();
  const { times, scoreDays, releases } = form.value;
  if (!timeLock('contentUntil') && (!times.contentUntil || times.contentUntil === zoned(lastFirst))) times.contentUntil = zoned(first);
  const resume = (releaseAt(releases.length - 1) ?? first) + Number(scoreDays) * DAY_MS;
  if (!timeLock('contentResumeAt') && (!times.contentResumeAt || times.contentResumeAt === zoned(lastResume))) times.contentResumeAt = zoned(resume);
  lastResume = resume;
  lastFirst = first;
}
/** 服務端只說是分組時間不對，這裡找出是哪幾組：缺時間、沒有比前一組晚，或動到已經過去的時間 */
function explainGroups(code: string) {
  const at = form.value.releases.map((_, i) => releaseAt(i)), was = base.value?.releases ?? [];
  const pickGroups = (wrong: (ms: number | null, i: number) => boolean) => at.flatMap((ms, i) => (wrong(ms, i) ? [i] : []));
  if (code === 'event_group_released') {
    groupIssue.value = { groups: pickGroups((ms, i) => ms !== was[i] && Math.min(ms ?? Infinity, was[i] ?? Infinity) <= Date.now()), text: t('events.error.event_group_released') };
    return;
  }
  const blank = pickGroups((ms) => ms === null);
  groupIssue.value = blank.length ? { groups: blank, text: t('events.manage.releaseError') }
    : { groups: pickGroups((ms, i) => i > 0 && ms! <= at[i - 1]!), text: t('events.manage.releaseOrder') };
}
const totalDays = computed(() => {
  const n = form.value.releases.length, first = releaseAt(0), last = releaseAt(n - 1);
  const span = first !== null && last !== null ? (last - first) / DAY_MS : (n - 1) * Number(interval.value);
  return Math.round((span + Number(form.value.scoreDays)) * 10) / 10;
});

// ---- 讀取與存檔 -------------------------------------------------------------------

function apply(e: StaffEvent | null) {
  ops.clear();
  base.value = e;
  lastCutoff = e?.signupUntil ?? null;
  lastFirst = e?.releases[0] ?? null;
  lastResume = e?.releases.length ? e.releases.at(-1)! + e.scoreDays * DAY_MS : null;
  form.value = e ? fromEvent(e) : empty();
  saved.value = JSON.stringify(form.value);
  const gap = e && e.releases.length > 1 ? (e.releases[1]! - e.releases[0]!) / DAY_MS : NaN;
  interval.value = Number.isInteger(gap) ? gap : EVENT_DEFAULTS.intervalDays;
  conflict.value = false; formError.value = ''; fieldError.value = '';
  now.value = Date.now();
}
async function load() {
  loading.value = true; error.value = ''; done.value = '';
  try {
    const id = routeId(), access = await token();
    picks.value = {}; moved.value = []; entriesError.value = ''; entriesDone.value = '';
    entrySearch.value = ''; unreadyOnly.value = false;
    if (id) { const res = await fetchStaffEvent(id, access); canEdit.value = res.canEdit; apply(res.event); takeEntries(res); }
    else { canEdit.value = (await fetchStaffEvents(access)).canEdit; apply(null); entries.value = []; }
    lang.value = 'zh-Hant';
  } catch (e) { error.value = e instanceof ApiError && e.status === 404 ? t('state.notFound') : e instanceof Error ? e.message : t('moderation.error.retry'); } finally { loading.value = false; }
}

watch(() => [loading.value, route.hash], () => {
  if (!loading.value && route.hash === '#entries') document.getElementById('entries')?.scrollIntoView({ block: 'start' });
}, { flush: 'post' });

async function save() {
  if (!editable.value || busy.value) return;
  formError.value = ''; fieldError.value = ''; done.value = '';
  // 五種語言都要有名稱：切到缺的那一個，不讓人自己找
  const missing = POST_LOCALES.find((l) => !form.value.title[l].trim());
  if (missing) { lang.value = missing; fieldError.value = 'title'; return; }
  const prev = base.value, input = toInput(form.value, prev), sent = JSON.stringify(form.value);
  const key = `save:${prev?.revision ?? ''}:${JSON.stringify(input)}`;
  busy.value = true;
  try {
    const res = await saveStaffEvent(input, opFor(key), await token(), prev?.revision);
    ops.delete(key);
    // 重送被認成同一次時，回來的可能是別人較新的版本；存檔途中我又改了的話不拿它當基準
    if (prev && res.revision !== prev.revision + 1 && JSON.stringify(form.value) !== sent) { conflict.value = true; return; }
    base.value = res; conflict.value = false;
    advanceEntries(res);
    saved.value = JSON.stringify(fromEvent(res));
    if (JSON.stringify(form.value) === sent) form.value = fromEvent(res);
    done.value = t('events.manage.saved');
    if (!prev) await router.replace(lp(`/review/events/${res.id}`));
  } catch (e) {
    if (e instanceof ApiError && e.code === 'event_revision_conflict') conflict.value = true;
    else { formError.value = message(e);
      const { code } = e as ApiError;
      fieldError.value = e instanceof EventError ? e.field : { event_exists: 'id', event_score_days_invalid: 'scoreDays', event_group_released: 'groups' }[code] ?? '';
      if (bad('groups')) explainGroups(code);
    }
  } finally { busy.value = false; }
}

async function loadLatest() {
  const id = base.value?.id;
  if (!id) return;
  busy.value = true; formError.value = '';
  try {
    const res = await fetchStaffEvent(id, await token());
    canEdit.value = res.canEdit;
    apply(res.event); takeEntries(res);
  } catch (e) { formError.value = message(e); } finally { busy.value = false; }
}

/** 表單以外的寫入回來了：時間表沒被別人動過就往前推，動過就留在原處並標成衝突，下一次存檔會被擋下。 */
function holdBase(res: StaffEvent) {
  const prev = base.value!;
  if (JSON.stringify(fromEvent(res)) === JSON.stringify(fromEvent(prev))) { base.value = res; conflict.value = false; }
  else if (!formDirty.value) apply(res);
  else { base.value = { ...prev, state: res.state }; conflict.value = true; }
}
async function change(state: 'open' | 'cancelled') {
  const prev = base.value;
  if (!prev || !editable.value || busy.value) return;
  const title = nameOf(prev), kind = prev.rehearsal ? 'trial' : 'real';
  if (!(await confirmDialog(state === 'open'
    ? { title: t('events.manage.open.title', { title }), message: t('events.manage.open.message'), confirmText: t('events.manage.open') }
    : {
      title: t(`events.manage.end.${kind}.title`, { title }), message: t('events.manage.end.cards'), consequences: [t('events.manage.end.again'), t(`events.manage.end.${kind}.final`)],
      confirmText: t(`events.manage.end.${kind}`), cancelText: t('events.manage.end.keep'), danger: true,
    }))) return;
  const key = `state:${prev.id}:${state}`;
  busy.value = true; formError.value = ''; fieldError.value = ''; done.value = '';
  try {
    const res = await setStaffEventState(prev.id, state, opFor(key), await token(), prev.revision);
    ops.delete(key);
    advanceEntries(res);
    holdBase(res);
    now.value = Date.now();
    done.value = t(state === 'open' ? 'events.manage.opened' : `events.manage.end.${kind}.done`);
  } catch (e) {
    // 按下去之後才發現有人改過：什麼都沒做，換成最新版本給他看過再決定（有沒存的修改時這顆鈕按不到，不會蓋掉什麼）
    if (e instanceof ApiError && e.code === 'event_revision_conflict') { await loadLatest(); formError.value ||= t('events.manage.changedFirst'); } else formError.value = message(e);
  } finally { busy.value = false; }
}

async function uploadBanner(e: Event) {
  const input = e.target as HTMLInputElement, file = input.files?.[0];
  input.value = '';
  if (!file) return;
  busy.value = true; formError.value = '';
  try { form.value.bannerKey = (await uploadCampaignBanner(await token(), file)).key; } catch (err) { formError.value = err instanceof Error ? err.message : t('moderation.error.retry'); } finally { busy.value = false; }
}

// ---- 參賽卡與分組 -----------------------------------------------------------------

const entries = ref<StaffEntry[]>([]);
/** 名單是哪個版本讀到的：分組時帶著它，別人之後改過就會被擋下 */
let entriesAt = 0;
/** 還沒存的選擇：只放跟名單不一樣的 */
const picks = ref<Record<string, number | null>>({});
const moved = ref<string[]>([]);
const entriesError = ref('');
const entriesDone = ref('');
const unreadyOnly = ref(false);
const entrySearch = ref('');

/** 收下剛讀到的名單：選擇留著，已經不能分組的、跟現況一樣的拿掉 */
function takeEntries(res: StaffEventDetail) {
  entries.value = res.entries; entriesAt = res.event.revision;
  keepPicks(res.event);
}
function keepPicks(event: StaffEvent) {
  const groups = new Set<number | null>([null, ...event.groups.map((g) => g.no)]);
  picks.value = Object.fromEntries(entries.value.filter((e) => e.state !== 'removed' && picks.value[e.roleId] !== undefined && picks.value[e.roleId] !== e.group && groups.has(picks.value[e.roleId]!))
    .map((e) => [e.roleId, picks.value[e.roleId]!]));
}
/** 自己剛寫了一版：名單正好是上一版才往前推，不然留著讓下一次分組被擋下、重讀。組數可能變少，選了不存在的組要拿掉 */
function advanceEntries(res: StaffEvent) {
  if (entriesAt === res.revision - 1) entriesAt = res.revision;
  keepPicks(res);
}

const cards = computed(() => entries.value.filter((e) => e.state !== 'removed'));
const ready = (e: StaffEntry) => e.state === 'entered' && e.review === 'approved';
const unready = computed(() => cards.value.filter((e) => !ready(e)));
const normalizeSearch = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const shown = computed(() => {
  const rows = unreadyOnly.value ? unready.value : entries.value;
  const query = normalizeSearch(entrySearch.value);
  if (!query) return rows;
  const number = query.replace(/^#\s*/, '');
  return rows.filter(e => e.cardId === number || (e.name && (
    normalizeSearch(e.name).includes(query) || normalizeSearch(cardName(e)).includes(query)
  )));
});
const groupOf = (e: StaffEntry) => (picks.value[e.roleId] === undefined ? e.group : picks.value[e.roleId]!);
const summary = computed(() => [...(base.value?.groups ?? []).map((g) => ({ ...g, key: String(g.no) })), { no: null, releaseAt: null, key: 'none' }].map((g) => {
  const list = cards.value.filter((e) => groupOf(e) === g.no);
  return { ...g, total: list.length, adult: list.filter((e) => e.adult).length, unready: list.filter((e) => !ready(e)).length, trial: !!base.value?.rehearsal && g.releaseAt !== null && g.releaseAt <= now.value };
}));
const assignable = computed(() => phase.value === 'closed' || phase.value === 'locked');
const assignNote = computed(() => (assignable.value || over.value ? '' : t(['draft', 'upcoming', 'signup'].includes(phase.value) ? 'events.manage.assign.before' : 'events.manage.assign.after')));
/** 不能再分組了（第一組到點、被取消，或服務端說階段已過）：沒存的選擇存不進去，留著只會擋住其他操作 */
function dropPicks() {
  if (!changed.value.length) return;
  picks.value = {}; entriesDone.value = t('events.manage.assign.dropped');
}
watch(assignable, (can) => { if (!can) dropPicks(); }, { flush: 'sync' });
const changed = computed(() => Object.entries(picks.value).map(([roleId, group]) => ({ roleId, group })));
const groupName = (no: number | null) => (no === null ? t('events.manage.noGroup') : t('events.group', { n: no }));
const when = (ms: number) => new Intl.DateTimeFormat(String(locale.value), { timeZone: DEFAULT_TIMEZONE, dateStyle: 'medium', timeStyle: 'short' }).format(ms);
const cardName = (e: StaffEntry) => (e.name ? displayName(e.name, String(locale.value)) : e.adultHidden ? t('review.author.adultHidden') : e.state === 'purged' || e.state === 'deleted' ? t('review.originality.untitled') : t('events.manage.neverSent'));
const cardLabel = (e: StaffEntry) => e.cardId ? `${cardName(e)} #${e.cardId}` : cardName(e);
/** 卡片不是正常參賽時先說這件事，其次才是審核進度 */
const stateName = (e: StaffEntry) => (e.state === 'removed' ? t('events.mine.removed') : e.state !== 'entered' ? t(`events.manage.state.${e.state}`)
  : t({ none: 'events.mine.none', pending: 'mine.badge.pending', approved: base.value?.rehearsal ? 'events.mine.approved.trial' : 'events.manage.approved', rejected: 'mine.badge.rejected' }[e.review]));

function choose(e: StaffEntry, value: string) {
  const { [e.roleId]: _, ...rest } = picks.value, group = value ? Number(value) : null;
  picks.value = group === e.group ? rest : { ...rest, [e.roleId]: group };
  entriesDone.value = '';
}
/** 重讀名單與版本；還沒存的表單與選擇都留著 */
async function rereadEntries() {
  const res = await fetchStaffEvent(base.value!.id, await token());
  canEdit.value = res.canEdit;
  holdBase(res.event);
  takeEntries(res);
}
async function saveGroups() {
  const items = changed.value, prev = base.value;
  if (!items.length || !prev || !editable.value || busy.value) return;
  const key = `groups:${entriesAt}:${JSON.stringify(items)}`;
  busy.value = true; entriesError.value = ''; entriesDone.value = ''; moved.value = [];
  try {
    const res = await assignEventGroups(prev.id, items, opFor(key), await token(), entriesAt);
    ops.delete(key);
    if (res.revision === entriesAt + 1) {
      const set = new Map(items.map((i) => [i.roleId, i.group]));
      entries.value = entries.value.map((e) => (set.has(e.roleId) ? { ...e, group: set.get(e.roleId)! } : e));
      entriesAt = res.revision; picks.value = {};
      holdBase(res);
    } else await rereadEntries();
    entriesDone.value = t('events.manage.assign.saved');
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'event_revision_conflict' || e.code === 'event_group_invalid')) {
      const before = new Map(entries.value.map((x) => [x.roleId, x]));
      try {
        await rereadEntries();
        moved.value = entries.value.filter((x) => { const was = before.get(x.roleId); return !was || was.group !== x.group || was.state !== x.state; }).map(cardName);
        if (assignable.value) entriesError.value = t(moved.value.length ? 'events.manage.assign.conflict' : 'events.manage.assign.refreshed');
      } catch (again) { entriesError.value = message(again); }
    } else if (e instanceof ApiError && e.code === 'event_phase_conflict') dropPicks();
    else entriesError.value = message(e);
  } finally { busy.value = false; }
}
async function remove(entry: StaffEntry) {
  const prev = base.value;
  if (!prev || !canRemove.value || busy.value) return;
  const answer = await confirmForm({
    title: t('events.manage.remove.title', { name: cardLabel(entry) }), message: t('events.manage.remove.message'), confirmText: t('events.manage.remove'), danger: true,
    check: { label: t('events.manage.ban'), initial: false },
    field: { label: t('events.manage.remove.reason'), required: true, multiline: true, maxlength: 300 },
  });
  if (!answer) return;
  const key = `remove:${entry.roleId}:${!!answer.checked}:${answer.text}`;
  busy.value = true; entriesError.value = ''; entriesDone.value = ''; moved.value = [];
  try {
    await removeEventEntry(prev.id, entry.roleId, answer.text, opFor(key), await token(), !!answer.checked);
    ops.delete(key);
    entries.value = answer.checked
      ? entries.value.map(e => e.roleId === entry.roleId ? { ...e, state: 'removed', updateCredits: 0 } : e)
      : entries.value.filter(e => e.roleId !== entry.roleId);
    const { [entry.roleId]: _, ...rest } = picks.value;
    picks.value = rest;
    entriesDone.value = t('events.manage.remove.done', { name: cardLabel(entry) });
  } catch (e) { entriesError.value = message(e); } finally { busy.value = false; }
}

async function changeEntry(entry: StaffEntry, action: EntryAction) {
  const prev = base.value;
  if (!prev || !canRemove.value || busy.value) return;
  const key = action + ':' + entry.roleId;
  busy.value = true; entriesError.value = ''; entriesDone.value = '';
  try {
    const result = await manageEventEntry(prev.id, entry.roleId, action, opFor(key), await token());
    ops.delete(key);
    if (action === 'unban_entry') {
      entries.value = entries.value.filter(e => e.roleId !== entry.roleId);
      entriesDone.value = t('events.manage.unbanned', { name: cardLabel(entry) });
    } else entry.updateCredits = result.updateCredits;
  } catch (e) { entriesError.value = message(e); } finally { busy.value = false; }
}

const dirty = computed(() => formDirty.value || changed.value.length > 0);
const ask = async () => !dirty.value || (await confirmDialog({ message: t('blog.admin.unsaved'), confirmText: t('dialog.leave'), danger: true }));
onBeforeRouteLeave(ask);
// 換到另一屆（或回到新的一屆）也要問；第一次存好換成自己的網址不問
onBeforeRouteUpdate((to) => (base.value && to.params.id === base.value.id ? true : ask()));
const guard = (e: BeforeUnloadEvent) => { if (dirty.value) { e.preventDefault(); e.returnValue = ''; } };
onMounted(() => {
  document.title = pageTitle(t('moderation.title'));
  window.addEventListener('beforeunload', guard);
  void load();
});
onBeforeUnmount(() => window.removeEventListener('beforeunload', guard));
// 第一次存好會換到它自己的網址：那一屆已經在表單裡，不必重讀
watch(() => route.params.id, (id) => { if (/\/review\/events\/[^/]+$/.test(route.path) && (!id || id !== base.value?.id)) void load(); });
</script>

<template>
  <section class="evedit" data-event-editor :aria-busy="loading" :aria-label="t('moderation.tab.events')">
    <RouterLink class="btn btn--sm btn--ghost evedit-back" :to="lp('/review/events')" data-action="back">← {{ t('events.manage.back') }}</RouterLink>
    <p v-if="error" class="notice notice--error" role="alert">{{ error }} <button type="button" class="btn btn--sm" @click="load">{{ t('blog.retry') }}</button></p>
    <div v-else-if="loading" class="panel ghost evedit-ghost" />
    <template v-else>
    <form class="panel evf" data-event-form novalidate @submit.prevent="save">
      <div class="evf-head">
        <h2>{{ base ? nameOf(base) : t('events.manage.new') }}</h2>
        <span v-if="base" class="chip evf-chip" data-phase>{{ t(`events.phase.${phase}`) }}</span>
      </div>
      <p v-if="readOnlyNote" class="notice" data-read-only>{{ readOnlyNote }}</p>
      <p v-if="!base || base.rehearsal" class="subtle" data-trial>{{ t(base ? 'events.trial' : 'events.manage.trialFact') }}</p>
      <div v-if="trialOver" class="notice evf-row" data-trial-over>
        <span>{{ t('events.manage.trialOver') }}</span>
        <button v-if="editable" type="button" class="btn btn--sm btn--danger" data-action="cancel-event" :disabled="busy || dirty" @click="change('cancelled')">{{ t('events.manage.end.trial') }}</button>
      </div>
      <p v-if="formError" class="notice notice--error" role="alert" data-form-error>{{ formError }}</p>
      <p v-if="done && !formError" class="notice" role="status">{{ done }}</p>
      <div v-if="conflict" class="notice notice--error evf-row" role="alert" data-conflict>
        <span>{{ t('events.error.event_revision_conflict') }}</span>
        <button type="button" class="btn btn--sm" data-action="load-latest" :disabled="busy" @click="loadLatest">{{ t('campaign.loadLatest') }}</button>
      </div>

      <div class="evf-sec">
        <div class="seg evf-lang" role="group" :aria-label="t('campaign.field.language')" data-languages>
          <button v-for="l in POST_LOCALES" :key="l" type="button" class="seg__item" :class="{ 'seg__item--on': lang === l }" :aria-pressed="lang === l" :data-lang="l" @click="lang = l">{{ localeLabel(l) }}</button>
        </div>
        <label class="field">
          <span>{{ t('events.manage.field.title') }}</span>
          <input v-model="form.title[lang]" class="input" data-field="title" maxlength="120" :disabled="locked" :aria-invalid="bad('title') || undefined" />
          <span class="subtle">{{ t('events.manage.field.titleHint') }}</span>
          <span v-if="bad('title')" class="evf-err" role="alert" data-field-error="title">{{ t('events.manage.titleMissing', { language: localeLabel(lang) }) }}</span>
        </label>
        <label class="field">
          <span>{{ t('events.manage.field.intro') }}</span>
          <textarea v-model="form.intro[lang]" autocomplete="off" class="input" data-field="intro" rows="4" maxlength="5000" :disabled="locked" :aria-invalid="bad('intro') || undefined" />
          <span v-if="bad('intro')" class="evf-err" data-field-error="intro">{{ t('events.manage.fieldError') }}</span>
        </label>
        <div class="evf-grid">
          <label class="field">
            <span>{{ t('campaign.field.slug') }}</span>
            <input v-model="form.id" class="input" data-field="id" maxlength="40" autocapitalize="off" spellcheck="false" :disabled="locked || !!base" :aria-invalid="bad('id') || undefined" />
            <span class="subtle">{{ t('events.manage.field.idHint') }}</span>
            <span v-if="bad('id')" class="evf-err" data-field-error="id">{{ t('events.manage.fieldError') }}</span>
          </label>
          <label class="field">
            <span>{{ t('events.filter.type') }}</span>
            <select v-model="form.kind" class="input" data-field="kind" :disabled="locked"><option v-for="k in KINDS" :key="k" :value="k">{{ t(`events.type.${k}`) }}</option></select>
          </label>
          <label class="field">
            <span>{{ t('events.manage.field.perAuthor') }}</span>
            <input v-model="form.perAuthor" class="input" type="number" inputmode="numeric" min="1" max="20" step="1" data-field="perAuthor" :disabled="locked" :aria-invalid="bad('perAuthor') || undefined" />
            <span v-if="bad('perAuthor')" class="evf-err" data-field-error="perAuthor">{{ t('events.manage.fieldError') }}</span>
          </label>
        </div>
        <div v-if="editable || form.bannerKey" class="field">
          <span class="evf-label">{{ t('campaign.field.banner') }}</span>
          <img v-if="form.bannerKey" class="evf-banner" :src="`/v1/blog/images/${form.bannerKey.slice(5)}`" alt="" />
          <span v-if="editable" class="evf-row">
            <label class="btn btn--sm evf-upload">{{ t('campaign.field.upload') }}<input type="file" accept="image/*" class="evf-file" :disabled="locked" @change="uploadBanner" /></label>
            <button v-if="form.bannerKey" type="button" class="btn btn--sm btn--ghost" :disabled="locked" @click="form.bannerKey = null">{{ t('campaign.field.removeBanner') }}</button>
          </span>
          <span v-if="bad('bannerKey')" class="evf-err" data-field-error="bannerKey">{{ t('events.manage.fieldError') }}</span>
        </div>
      </div>

      <fieldset v-if="base?.entryMode !== 'window'" class="evf-sec evf-group">
        <legend>{{ t('events.manage.times') }}</legend>
        <p class="subtle" data-zone>{{ t('events.manage.zone', { zone: zoneLabel }) }}</p>
        <div class="evf-grid">
          <label v-for="k in TIMES" :key="k" class="field">
            <span>{{ t(`events.manage.field.${k}`) }}</span>
            <input :value="form.times[k]" @input="setTime(k, ($event.target as HTMLInputElement).value)" class="input" type="datetime-local" :data-field="k" :disabled="locked || !!timeLock(k)" :aria-invalid="bad(k) || undefined" :aria-describedby="timeLock(k) ? `ev-lock-${k}` : undefined" />
            <span v-if="k === 'signupUntil' && editable" class="subtle">{{ t('events.manage.reviewGap') }}</span>
            <span v-if="timeLock(k)" :id="`ev-lock-${k}`" class="subtle" :data-lock="k">{{ timeLock(k) }}</span>
            <span v-if="bad(k)" class="evf-err" :data-field-error="k">{{ t('events.manage.fieldError') }}</span>
          </label>
        </div>
        <div class="evf-grid">
          <label class="field">
            <span>{{ t('events.manage.field.groups') }}</span>
            <select :value="form.releases.length" class="input" data-field="groups" :disabled="locked" @change="resize(Number(($event.target as HTMLSelectElement).value))">
              <option v-for="n in groupCounts" :key="n" :value="n">{{ n === 1 ? t('events.manage.ungrouped') : t('events.manage.groupCount', { n }) }}</option>
            </select>
          </label>
          <label v-if="form.releases.length > 1" class="field">
            <span>{{ t('events.manage.field.interval') }}</span>
            <input v-model="interval" class="input" type="number" inputmode="numeric" min="1" max="60" step="1" data-field="interval" :disabled="locked || releasedCount >= form.releases.length" @input="respace" />
          </label>
          <label class="field">
            <span>{{ t('events.manage.field.scoreDays') }}</span>
            <input v-model="form.scoreDays" class="input" type="number" inputmode="numeric" min="1" max="30" step="1" data-field="scoreDays" :disabled="locked" :aria-invalid="bad('scoreDays') || undefined" />
            <span v-if="bad('scoreDays')" class="evf-err" data-field-error="scoreDays">{{ t('events.error.event_score_days_invalid') }}</span>
          </label>
        </div>
        <p v-if="form.releases.length > 1" class="subtle">{{ t('events.manage.scheduleHint') }}</p>
        <div class="evf-grid">
          <label v-for="(at, i) in form.releases" :key="i" class="field">
            <span>{{ form.releases.length === 1 ? t('events.manage.field.release') : t('events.manage.field.releaseOf', { group: groupName(i + 1) }) }}</span>
            <input :value="at" class="input" type="datetime-local" :data-field="`release.${i + 1}`" :disabled="locked || !!releaseLock(i)" :aria-invalid="(bad('groups') && groupIssue.groups.includes(i)) || undefined" :aria-describedby="bad('groups') && groupIssue.groups.includes(i) ? 'ev-groups-error' : releaseLock(i) ? `ev-lock-release-${i + 1}` : undefined" @input="setRelease(i, ($event.target as HTMLInputElement).value)" />
            <span v-if="releaseLock(i)" :id="`ev-lock-release-${i + 1}`" class="subtle" :data-lock="`release.${i + 1}`">{{ releaseLock(i) }}</span>
          </label>
        </div>
        <p v-if="bad('groups')" id="ev-groups-error" class="evf-err" data-field-error="groups">{{ groupIssue.text }}</p>
        <p class="evf-total" data-total>{{ t(form.releases.length === 1 ? 'events.manage.totalUngrouped' : 'events.manage.total', { n: totalDays }, totalDays) }}</p>
      </fieldset>

      <div v-if="editable" class="evf-actions">
        <button type="submit" class="btn btn--primary" data-action="save-event" :disabled="busy || !form.id.trim()">{{ t('events.manage.save') }}</button>
        <button v-if="base?.state === 'draft'" type="button" class="btn" data-action="open-event" :disabled="busy || dirty" @click="change('open')">{{ t('events.manage.open') }}</button>
        <button v-if="base && !trialOver" type="button" class="btn btn--danger" data-action="cancel-event" :disabled="busy || dirty" @click="change('cancelled')">{{ t(base.rehearsal ? 'events.manage.end.trial' : 'events.manage.end.real') }}</button>
      </div>
      <p v-if="editable && base && dirty" class="subtle">{{ t('events.manage.saveFirst') }}</p>
    </form>

    <section v-if="base && base.entryMode === 'signup'" id="entries" class="panel evf" data-entries aria-labelledby="ev-entries">
      <div class="evf-head"><h2 id="ev-entries">{{ t('events.manage.entries') }}</h2></div>
      <p v-if="entriesError" class="notice notice--error" role="alert" data-entries-error>{{ entriesError }}</p>
      <div v-if="moved.length" class="notice" data-groups-conflict>
        <p>{{ t('events.manage.assign.moved') }}</p>
        <ul class="evf-moved"><li v-for="(name, i) in moved" :key="i">{{ name }}</li></ul>
      </div>
      <p v-if="entriesDone" class="notice" role="status">{{ entriesDone }}</p>
      <p v-if="!entries.length" class="subtle">{{ t('events.manage.noEntries') }}</p>
      <template v-else>
        <div class="evf-scroll">
          <table class="evf-table">
            <caption class="sr-only">{{ t('events.manage.summary') }}</caption>
            <thead><tr><th scope="col">{{ t('events.filter.group') }}</th><th scope="col">{{ t('events.manage.field.release') }}</th><th scope="col">{{ t('events.manage.col.cards') }}</th><th scope="col">{{ t('events.manage.col.adult') }}</th><th scope="col">{{ t('events.manage.col.unready') }}</th></tr></thead>
            <tbody>
              <tr v-for="g in summary" :key="g.key" :data-group="g.key">
                <th scope="row">{{ groupName(g.no) }}</th>
                <td>{{ g.releaseAt === null ? '' : when(g.releaseAt) }}<span v-if="g.trial" class="evf-trial" data-rehearsal>{{ t('events.manage.rehearsal', { n: g.total - g.unready }, g.total - g.unready) }}</span></td>
                <td data-count>{{ g.total }}</td><td data-count>{{ g.adult }}</td><td data-count>{{ g.unready }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="evf-row evf-filters">
          <input v-model="entrySearch" type="search" enterkeyhint="search" autocomplete="off" class="input evf-search" data-field="entry-search"
            :placeholder="t('review.history.search.placeholder')" :aria-label="t('review.history.search.placeholder')" />
          <label class="evf-check"><input v-model="unreadyOnly" type="checkbox" data-filter-unready /><span data-unready>{{ t('events.manage.unreadyOnly', { n: unready.length }, unready.length) }}</span></label>
        </div>
        <p v-if="assignNote" class="subtle" data-assign-closed>{{ assignNote }}</p>
        <div v-if="!shown.length" data-entry-empty role="status">
          <strong>{{ t('review.history.search.emptyTitle') }}</strong>
          <p v-if="entrySearch.trim()" class="subtle">{{ t('review.history.search.emptyHint') }}</p>
        </div>
        <div v-else class="evf-scroll">
          <table class="evf-table evf-cards">
            <caption class="sr-only">{{ t('events.manage.entries') }}</caption>
            <thead><tr><th scope="col">{{ t('events.manage.col.card') }}</th><th scope="col">{{ t('events.manage.col.author') }}</th><th scope="col">{{ t('events.manage.col.state') }}</th><th scope="col">{{ t('events.filter.group') }}</th><th v-if="canRemove" scope="col"><span class="sr-only">{{ t('events.manage.remove') }}</span></th></tr></thead>
            <tbody>
              <tr v-for="e in shown" :key="e.roleId" :data-entry="e.roleId">
                <th scope="row">
                  {{ cardName(e) }}<span v-if="e.adult" class="chip evf-chip evf-adult">R18</span>
                  <span v-if="e.cardId" class="evf-card-id subtle" :aria-label="t('moderation.grid.cardNumber', { number: e.cardId })">#{{ e.cardId }}</span>
                </th>
                <td>{{ e.author }}</td>
                <td><span class="chip evf-chip" :class="{ 'evf-chip--ready': ready(e) }">{{ stateName(e) }}</span><div v-if="e.autoStatus === 'failed'" class="evf-err">{{ t('events.auto.failed') }}</div><div v-else-if="e.waitsUntil" class="muted">{{ t('events.auto.waiting.staff', { time: monthDayTime(e.waitsUntil) }) }}</div></td>
                <td>
                  <select v-if="e.state !== 'removed'" class="input evf-pick" :value="groupOf(e) ?? ''" :disabled="locked || !assignable" :aria-label="t('events.manage.groupFor', { name: cardLabel(e) })" @change="choose(e, ($event.target as HTMLSelectElement).value)">
                    <option value="">{{ t('events.manage.noGroup') }}</option>
                    <option v-for="g in base.groups" :key="g.no" :value="g.no">{{ groupName(g.no) }}</option>
                  </select>
                </td>
                <td v-if="canRemove">
                  <div class="evf-row evf-entry-actions">
                    <button v-if="e.state === 'removed'" type="button" class="btn btn--sm" data-action="unban" :disabled="busy" @click="changeEntry(e, 'unban_entry')">{{ t('events.manage.unban') }}</button>
                    <template v-else>
                      <template v-if="e.state === 'entered' && (!base?.contentResumeAt || now < base.contentResumeAt)">
                        <span class="subtle">{{ t('events.manage.credits', { n: e.updateCredits ?? 0 }) }}</span>
                        <button type="button" class="btn btn--sm" data-action="grant" :disabled="busy" @click="changeEntry(e, 'grant_update')">{{ t('events.manage.grant') }}</button>
                        <button v-if="e.updateCredits" type="button" class="btn btn--sm" data-action="revoke" :disabled="busy" @click="changeEntry(e, 'revoke_update')">{{ t('events.manage.revoke') }}</button>
                      </template>
                      <button type="button" class="btn btn--sm btn--ghost" data-action="remove" :disabled="busy" :aria-label="t('events.manage.remove.for', { name: cardLabel(e) })" @click="remove(e)">{{ t('events.manage.remove') }}</button>
                    </template>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="editable && assignable" class="evf-actions">
          <button type="button" class="btn btn--primary" data-action="save-groups" :disabled="busy || !changed.length" @click="saveGroups">{{ t('events.manage.assign.save') }}</button>
          <span v-if="changed.length" class="subtle evf-unsaved">{{ t('events.manage.assign.unsaved', { n: changed.length }, changed.length) }}</span>
        </div>
      </template>
    </section>
    </template>
  </section>
</template>

<style scoped>
/* 版型照活動編輯頁（ReviewCampaignEditPage），表格照分享活動看板 */
.evedit { display: grid; gap: var(--s-4); max-width: 960px; min-width: 0; }
.evedit-back { justify-self: start; }
.evedit-ghost { height: 480px; }
.evf { display: grid; gap: var(--s-4); padding: var(--s-5); min-width: 0; }
.evf-head { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }
.evf-head h2 { font-size: 20px; margin: 0; min-width: 0; overflow-wrap: anywhere; }
.evf-chip { cursor: default; height: 22px; }
.evf-chip:hover { background: var(--surface-2); color: var(--text-2); }
#entries { scroll-margin-top: 110px; }
.evf-chip--ready, .evf-chip--ready:hover { background: var(--success-soft); color: var(--success); }
.evf-adult { margin-inline-start: var(--s-2); }
.evf-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3); }
.evf-sec { display: grid; gap: var(--s-4); min-width: 0; }
.evf-group { border: 0; border-top: 1px solid var(--line); margin: 0; padding: var(--s-4) 0 0; }
.evf-group legend { float: left; font-size: 15px; font-weight: 600; padding: 0; }
.evf .field { margin-bottom: 0; gap: 6px; min-width: 0; }
.evf .field > span:first-child, .evf-label { font-size: 13px; font-weight: 600; }
.evf .input { width: 100%; }
.evf .input:disabled { background: var(--surface-2); color: var(--text-2); cursor: not-allowed; }
.evf-lang { justify-self: start; max-width: 100%; overflow-x: auto; }
.evf-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: var(--s-4); align-items: start; }
.evf-total { font-weight: 600; margin: 0; }
.evf-err { font-size: 12.5px; color: var(--danger); }
.evf [aria-invalid="true"] { border-color: var(--danger); }
.evf-banner { display: block; max-width: 100%; max-height: 160px; border-radius: var(--r-sm); object-fit: cover; box-shadow: 0 0 0 1px var(--line); }
.evf-upload { position: relative; cursor: pointer; }
.evf-file { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.evf-filters { justify-content: space-between; }
.evf-search { flex: 1 1 250px; min-width: 0; max-width: 380px; }
.evf-card-id { display: block; margin-top: 2px; font-size: 12.5px; user-select: all; }
.evf-entry-actions { justify-content: flex-end; flex-wrap: wrap; font-variant-numeric: tabular-nums; }
.evf-actions { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; padding-top: var(--s-4); border-top: 1px solid var(--line); }
.evf-scroll { overflow-x: auto; min-width: 0; }
.evf-table { width: 100%; border-collapse: collapse; font-size: 13.5px; font-variant-numeric: tabular-nums; }
.evf-table th, .evf-table td { padding: var(--s-2) var(--s-3); border-bottom: 1px solid var(--line); text-align: start; }
.evf-table thead th { font-size: 12px; font-weight: 500; color: var(--text-3); }
.evf-table tbody th { font-weight: 500; }
.evf-table :is(th, td) { white-space: nowrap; }
/* 手機上橫捲到分組與移出時，卡名留在左邊，才知道動的是哪一張 */
.evf-cards tbody th { position: sticky; inset-inline-start: 0; z-index: 1; min-width: 140px; white-space: normal; overflow-wrap: anywhere; background: var(--surface); }
.evf-table tbody tr:last-child > * { border-bottom: 0; }
.evf-trial { display: block; color: var(--text-2); }
.evf-table .evf-pick { min-width: 120px; }
.evf-check { display: flex; align-items: center; gap: var(--s-2); min-height: 44px; font-size: 14px; }
.evf-check input { flex: none; width: 1.125rem; height: 1.125rem; accent-color: var(--accent); }
.evf-moved { margin: var(--s-1) 0 0; padding-inline-start: 1.2em; }

@media (max-width: 760px) {
  .evf { padding: var(--s-4); }
  /* 卡名、組別和移出要同時放得進一個手機寬 */
  .evf-cards :is(th, td) { padding-inline: var(--s-2); }
  .evf-cards tbody th { min-width: 100px; }
  .evf-table .evf-pick { min-width: 104px; }
  .evf .input, .evf-actions .btn, .evf-row .btn, .evf-table .btn, .evedit-back { min-height: 44px; }
}
</style>
