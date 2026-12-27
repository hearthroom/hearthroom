<script setup lang="ts">
/**
 * 社群管理的「賽事」分頁：全部屆次，開始時間新到舊。新增與編輯在自己的頁面（ReviewEventEditPage）。
 * 審核人都看得到，只有應用管理員能改（canEdit 由服務端判）。時間一律寫明時區。
 */
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { formatPeriod, localized } from '@/lib/campaign';
import { fetchStaffEvents, type StaffEvent } from '@/lib/card-events';
import { pageTitle } from '@/lib/i18n';
import { useSession } from '@/lib/session';
import { useLocalePath } from '@/lib/use-locale';
import { XMAS_2026 } from '../../../shared/xmas-2026';
import { DAY_MS, eventPhase } from '../../../shared/card-events';

const { t, locale } = useI18n();
const session = useSession();
const { lp } = useLocalePath();

const items = ref<StaffEvent[]>([]);
const canEdit = ref(false);
const loading = ref(true);
const error = ref('');

async function load() {
  loading.value = true; error.value = '';
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t('auth.expired'));
    const res = await fetchStaffEvents(token);
    items.value = res.items; canEdit.value = res.canEdit;
  } catch (e) { error.value = e instanceof Error ? e.message : t('moderation.error.retry'); } finally { loading.value = false; }
}
/** 名單在結算之後才有 */
const settled = Date.now() >= Date.parse(XMAS_2026.pick.settle);
const phaseOf = (e: StaffEvent) => eventPhase(e, Date.now());
/** 報名制從報名開始到結算；時間窗活動就是它的時間窗 */
const periodOf = (e: StaffEvent) => formatPeriod({
  startsAt: e.signupFrom ?? e.windowFrom, endsAt: e.releases.length ? e.releases.at(-1)! + e.scoreDays * DAY_MS : e.windowUntil, timezone: null,
}, String(locale.value));
onMounted(() => { document.title = pageTitle(t('moderation.title')); void load(); });
</script>

<template>
  <section class="panel evl" data-events :aria-busy="loading" aria-labelledby="evl-h">
    <div class="evl-head">
      <h2 id="evl-h">{{ t('moderation.tab.events') }}</h2>
      <RouterLink v-if="canEdit" class="btn btn--sm btn--primary" data-action="new-event" :to="lp('/review/events/new')">{{ t('events.manage.new') }}</RouterLink>
    </div>
    <p v-if="error" class="notice notice--error" role="alert">{{ error }} <button type="button" class="btn btn--sm" @click="load">{{ t('blog.retry') }}</button></p>
    <p v-else-if="!loading && !canEdit" class="notice" data-read-only>{{ t('events.manage.readOnly') }}</p>
    <template v-if="loading && !items.length"><div v-for="n in 2" :key="n" class="ghost evl-ghost" /></template>
    <p v-else-if="!items.length && !error" class="subtle">{{ t('events.manage.empty') }}</p>
    <ul v-else class="evl-list">
      <li v-for="e in items" :key="e.id" class="evl-row" :data-event="e.id">
        <span class="evl-row__name">{{ localized(e.title, String(locale)) || e.id }}</span>
        <span class="evl-row__chips">
          <span v-if="e.rehearsal" class="chip evl-chip">{{ t('events.manage.trial') }}</span>
          <span class="chip evl-chip">{{ t(`events.phase.${phaseOf(e)}`) }}</span>
        </span>
        <span class="subtle evl-row__period">{{ periodOf(e) }}</span>
        <div class="evl-actions">
          <RouterLink v-if="canEdit && e.entryMode === 'signup' && e.state === 'open'" class="btn btn--sm" data-action="entries" :to="lp(`/review/events/${e.id}`) + '#entries'">{{ t('events.manage.roster') }}</RouterLink>
          <RouterLink v-if="e.id === XMAS_2026.pick.eventId && settled" class="btn btn--sm" data-action="awards" :to="lp(`/review/events/${e.id}/awards`)">{{ t('events.manage.awards') }}</RouterLink>
          <RouterLink class="btn btn--sm btn--ghost" data-action="edit" :to="lp(`/review/events/${e.id}`)">{{ canEdit && e.entryMode === 'signup' && e.id !== XMAS_2026.pick.eventId ? t('campaign.settings.edit') : t('campaign.settings.view') }}</RouterLink>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.evl-actions { display: flex; gap: var(--s-2); flex-wrap: wrap; }
/* 版型照運營設定的活動列表（CampaignSettingsPanel） */
.evl { padding: var(--s-5); display: grid; gap: var(--s-4); min-width: 0; align-content: start; }
.evl-head { display: flex; align-items: center; gap: var(--s-3); flex-wrap: wrap; }
.evl-head h2 { font-size: 17px; margin: 0; margin-right: auto; }
.evl-ghost { height: 56px; border-radius: var(--r-md); }
.evl-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-1); }
.evl-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 2px var(--s-3); padding: var(--s-3); border-radius: var(--r-md); transition: background var(--dur) var(--ease); }
.evl-row:hover { background: var(--surface-2); }
.evl-row__name { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.evl-row__chips { display: flex; gap: var(--s-1); flex-wrap: wrap; justify-content: flex-end; }
.evl-row__period { grid-column: 1 / 3; grid-row: 2; font-variant-numeric: tabular-nums; }
.evl-actions { grid-column: 3; grid-row: 1 / 3; }
.evl-chip { cursor: default; height: 22px; }
.evl-chip:hover { background: var(--surface-2); color: var(--text-2); }
@media (max-width: 760px) {
  .evl { padding: var(--s-4); }
  .evl-row { grid-template-columns: minmax(0, 1fr) auto; }
  .evl-row__chips { grid-column: 1; justify-content: flex-start; }
  .evl-row__period { grid-column: 1; grid-row: auto; }
  .evl-actions { grid-column: 2; grid-row: 1 / 4; flex-direction: column; }
  .evl-actions .btn { min-height: 44px; }
  .evl-head .btn { min-height: 44px; }
}
</style>
