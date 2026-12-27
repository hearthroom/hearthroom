<script setup lang="ts">
/**
 * 發獎名單：核對、雙人剔除與恢復、放行，以及放行後的發放進度。/review/events/<id>/awards
 *
 * 一張卡一列；整頁只有一個狀態、最多一顆主按鈕。名單以伺服器回的為準：每個動作都回最新名單，
 * 別人先動過（409）就關掉確認框、換成最新的，並在表頂說哪裡變了。
 * i18n-ignore：只給站方看，只有繁體中文。
 */
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute } from "vue-router";
import { ApiError } from "@/lib/api";
import { confirmDialog, type ConfirmOptions } from "@/lib/confirm";
import { ACTION_TEXT, awardErrorText, awardStep, cardLabel, changeText, fetchAwards, num, prizeText, PRIZE_TEXT, PROPOSED, REASON_TEXT, rowActions, stale, STATUS_TEXT, time, type RowAction } from "@/lib/event-awards";
import { pageTitle } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { awardDate, type AwardCard, type AwardListView, type AwardPayout, type AwardProposal } from "../../../shared/event-awards";

const { t } = useI18n();
const { lp } = useLocalePath();
const session = useSession();
const event = String(useRoute().params.id);

const view = ref<AwardListView | null>(null);
const loading = ref(true), busy = ref(false);
const error = ref(""), done = ref("");
/** 按過「核對完成」才說哪些提案擋著；提案都處理完就收起來 */
const triedReview = ref(false);
const opened = ref(new Set<number>());
const now = ref(Date.now());

async function token(): Promise<string> {
  const value = await session.accessToken();
  if (!value) throw new ApiError(401, t("auth.expired"));
  return value;
}
let asked = 0;
async function load(quiet = false) {
  const mine = ++asked;
  if (!quiet) { loading.value = true; error.value = ""; }
  try {
    const next = await fetchAwards(event, await token());
    if (mine === asked) view.value = next;
  } catch (e) { if (mine === asked && !quiet) error.value = awardErrorText(e); } finally { if (mine === asked) loading.value = false; }
}
/** 送出一個動作。別人先動過：換成最新名單，回 true 讓確認框關掉；其他失敗往外丟，確認框留著可以再按。 */
async function send(step: string, operationId: string, body?: Record<string, unknown>): Promise<boolean> {
  error.value = done.value = "";
  try {
    const next = await awardStep(event, step, operationId, await token(), body);
    asked++;
    view.value = next;
    return true;
  } catch (e) {
    if (!stale(e)) throw e instanceof ApiError ? new ApiError(e.status, awardErrorText(e), e.code) : e;
    await load(true);
    error.value = awardErrorText(e);
    if (e.code === "event_awards_pending") triedReview.value = true;
    return false;
  }
}
/** 每次打開確認框用一個操作編號，沒收到回應時再按一次不會重複。 */
function ask(step: string, options: ConfirmOptions, body?: (v: { text: string; date?: string }) => Record<string, unknown>, said = "") {
  const operationId = crypto.randomUUID();
  return confirmDialog({
    cancelText: "取消", pendingText: "還沒收到結果。請再按一次，不會重複處理。", ...options,
    onConfirm: async (v) => { if (await send(step, operationId, body?.(v))) done.value = said; },
  });
}
const reasonField = (label: string, hint?: string) => ({ label, hint, required: true, multiline: true, maxlength: 300 });

// ---- 動作 ----
async function review() {
  if (busy.value || !view.value) return;
  busy.value = true;
  try { await send("review", crypto.randomUUID(), { digest: view.value.digest }); } catch (e) { error.value = awardErrorText(e); } finally { busy.value = false; }
}
function release() {
  const v = view.value!;
  void ask("release", { title: "放行發獎？", message: `共 ${num(v.totals.payouts)} 筆發放、${num(v.totals.credits)} 積分。發出的積分不能追回。`, confirmText: "放行", danger: true }, () => ({ digest: v.digest }));
}
function act(card: AwardCard, action: RowAction) {
  const name = cardLabel(card), sent = "已提出，管理員確認後才生效。";
  if (action === "exclude") return void ask("marks", { title: `剔除「${name}」`, message: "", confirmText: "提出剔除", field: reasonField("理由（作者會收到）", "請用作者看得懂的語言填寫。") }, (v) => ({ cardId: card.cardId, action, reason: v.text }), sent);
  if (action === "restore") return void ask("marks", { title: `恢復「${name}」`, message: "", confirmText: "提出恢復", field: reasonField("理由") }, (v) => ({ cardId: card.cardId, action, reason: v.text }), sent);
  if (action === "cancel") return void quick(`marks/${card.proposal!.id}/cancel`);
  void quick(`marks/${card.exclusion!.id}/${action}`);
}
/** 不必確認的小動作：可以再改回來 */
async function quick(step: string) {
  if (busy.value) return;
  busy.value = true;
  try { await send(step, crypto.randomUUID()); } catch (e) { error.value = awardErrorText(e); } finally { busy.value = false; }
}
function confirmProposal(p: AwardProposal, name: string) {
  const exclude = p.action === "exclude", reason = p.reason.replace(/[。．.]+$/, "");
  void ask(`marks/${p.id}/confirm`, {
    title: `${PROPOSED[p.action].confirm}「${name}」？`, confirmText: PROPOSED[p.action].confirm, danger: exclude,
    message: `理由：${reason}。${exclude ? "後面的名次會遞補，作者會立刻收到通知。" : ""}`,
  });
}
const recalculate = () => ask("recalculate", { title: "重算名單", message: "重算後要重新核對。", confirmText: "重算", field: reasonField("理由") }, (v) => ({ reason: v.text }));
/** 活動照台北時間排：日期就是台北那一天的 00:00 */
const dayOf = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
const changeDate = () => ask("expected-date", {
  title: "修改預計公布日期", message: "", confirmText: "儲存", field: reasonField("理由"),
  date: { label: "預計公布日期", hint: "會顯示在活動頁。", initial: view.value!.expectedAt === null ? "" : dayOf(view.value!.expectedAt) },
}, (v) => ({ expectedAt: Date.parse(`${v.date}T00:00:00+08:00`), reason: v.text }));
const retry = (card: AwardCard, p: AwardPayout) => ask(`payouts/${encodeURIComponent(p.key)}/retry`, {
  title: "重新發放這筆積分？", subject: cardLabel(card), danger: true, confirmText: "重新發放",
  message: `${prizeText(p)}，${num(p.amount)} 積分。請先確認問題已排除，而且作者還沒收到。發出的積分不能追回。`,
});

// ---- 畫面 ----
const open = computed(() => !!view.value && !view.value.released);
const names = computed(() => new Map(view.value?.cards.map((c) => [c.cardId, cardLabel(c)])));
const nameOf = (id: number) => names.value.get(id) ?? `#${id}`;
const proposals = computed(() => view.value?.cards.filter((c) => c.proposal) ?? []);
const changed = computed(() => new Set(view.value?.changes.map((c) => c.cardId)));
const until = computed(() => (view.value?.blocked.until && view.value.blocked.until > now.value ? view.value.blocked.until : null));
const held = computed(() => !open.value || !view.value!.canManage ? [] : [
  ...(view.value!.blocked.appeals.length ? ["還有申訴沒處理完，處理後才能放行。"] : []),
  ...(until.value ? [`${time(until.value)}（台北時間）後才能放行，目前仍在申訴期間。`] : []),
]);
const paidOf = (c: AwardCard) => (c.payouts ?? []).filter((p) => p.status === "paid").reduce((n, p) => n + p.amount, 0);
/** 需要人看的付款：轉人工，或試過但還沒成功 */
const troubled = (c: AwardCard) => (c.payouts ?? []).filter((p) => p.status !== "paid" && p.reason);
const reasonsOf = (c: AwardCard) => [...new Set(troubled(c).map((p) => REASON_TEXT[p.reason!]))].join("、");
/** 收據跟約定不符時積分已經入帳，重送只會拿回同一張收據，所以不給重新發放（處理方式在 docs/card-events.md） */
const payoutState = (p: AwardPayout) => p.status === "paid" ? "已付" : [p.status === "manual" ? "需人工處理" : "發放中", p.reason && REASON_TEXT[p.reason]].filter(Boolean).join(" · ");
function toggle(id: number) { if (!opened.value.delete(id)) opened.value.add(id); }

/** 發放每分鐘跑一次，申訴期限也會自己到：開著頁面時跟著更新 */
let timer: ReturnType<typeof setInterval>;
const refresh = () => { now.value = Date.now(); if (document.visibilityState === "visible" && view.value && !busy.value) void load(true); };
onMounted(() => {
  document.title = pageTitle("聖誕活動發獎名單");
  void load();
  timer = setInterval(() => { if (view.value?.status === "releasing") refresh(); else now.value = Date.now(); }, 60_000);
  document.addEventListener("visibilitychange", refresh);
});
onBeforeUnmount(() => { asked++; clearInterval(timer); document.removeEventListener("visibilitychange", refresh); });
</script>

<template>
  <section class="aw" lang="zh-Hant" data-awards :aria-busy="loading || busy" aria-labelledby="aw-h">
    <RouterLink class="btn btn--sm btn--ghost aw-back" :to="lp('/review/events')" data-action="back">← 賽事管理</RouterLink>

    <div class="panel aw-panel">
      <header class="aw-head">
        <div class="aw-head__text">
          <h2 id="aw-h">聖誕活動發獎名單 <span v-if="view" class="chip aw-chip" :class="`aw-chip--${view.status}`" data-status>{{ STATUS_TEXT[view.status] }}</span></h2>
          <p v-if="view" class="subtle aw-meta">
            <span>第 {{ view.revision }} 版，{{ time(view.createdAt) }}（台北時間）產生</span>
            <span v-if="view.reviewed">已核對：{{ view.reviewed.by }} {{ time(view.reviewed.at) }}</span>
            <span v-else-if="open">目前版本尚未核對</span>
            <span v-if="view.released">已放行：{{ view.released.by }} {{ time(view.released.at) }}</span>
          </p>
        </div>
        <button v-if="view?.status === 'pending_review'" type="button" class="btn btn--primary" data-action="review" :disabled="busy" @click="review">核對完成</button>
        <button v-else-if="view?.status === 'reviewed' && view.canManage" type="button" class="btn btn--primary" data-action="release" :disabled="busy || held.length > 0" @click="release">放行發獎</button>
      </header>

      <p v-if="error" class="notice notice--error aw-error" role="alert" data-error>{{ error }} <button v-if="!view" type="button" class="btn btn--sm" @click="load()">{{ t("blog.retry") }}</button></p>
      <p v-if="done" class="notice" role="status" data-done>{{ done }}</p>
      <div v-if="loading && !view" class="ghost aw-ghost" />

      <template v-if="view">
        <p v-if="open && !view.canManage" class="notice" data-reviewer-note>剔除與恢復提出後，由管理員確認。放行由管理員操作。</p>
        <p v-if="open && triedReview && proposals.length" class="notice notice--error" role="alert" data-pending-note>這些卡的提案還沒確認，目前不能完成核對：{{ proposals.map(cardLabel).join("、") }}</p>
        <p v-for="line in held" :key="line" class="notice" data-held>{{ line }}</p>
        <div v-if="open && view.changes.length" class="notice notice--error" role="alert" data-changes>
          <strong>名單有變動，請看過再放行。</strong>
          <ul class="aw-changes"><li v-for="(c, i) in view.changes" :key="i">{{ changeText(c, nameOf(c.cardId)) }}</li></ul>
        </div>

        <div class="aw-sum">
          <p class="aw-sum__total">共 {{ num(view.totals.cards) }} 張卡，{{ num(view.totals.credits) }} 積分</p>
          <div v-if="open" class="aw-sum__side">
            <span class="subtle">預計公布：{{ view.expectedAt === null ? "未定" : awardDate(view.expectedAt, "zh-Hant") }}</span>
            <template v-if="view.canManage">
              <button type="button" class="btn btn--sm btn--ghost" data-action="date" :disabled="busy" @click="changeDate">修改日期</button>
              <button type="button" class="btn btn--sm btn--ghost aw-sum__recalc" data-action="recalculate" :disabled="busy" @click="recalculate">重算名單</button>
            </template>
          </div>
          <p v-else class="subtle" data-progress>已付 {{ num(view.totals.paid) }}/{{ num(view.totals.payouts) }} 筆<span v-if="view.totals.manual" class="aw-warn">；需人工處理 {{ num(view.totals.manual) }} 筆</span></p>
        </div>

        <section v-if="open && view.canManage && proposals.length" class="aw-proposals" aria-labelledby="aw-p" data-proposals>
          <h3 id="aw-p">待確認提案（{{ proposals.length }}）</h3>
          <ul>
            <li v-for="c in proposals" :key="c.cardId" :data-proposal="c.cardId">
              <div class="aw-proposals__text">
                <p><strong>{{ cardLabel(c) }}</strong> <span class="chip aw-chip" :class="`aw-chip--${c.proposal!.action}`">{{ PROPOSED[c.proposal!.action].chip }}</span></p>
                <p class="subtle">{{ c.proposal!.by }} {{ PROPOSED[c.proposal!.action].said }}：{{ c.proposal!.reason }}</p>
              </div>
              <div class="aw-actions">
                <button v-if="c.proposal!.mine" type="button" class="btn btn--sm btn--ghost" data-action="cancel" :disabled="busy" @click="quick(`marks/${c.proposal!.id}/cancel`)">撤回</button>
                <template v-else>
                  <button type="button" class="btn btn--sm" :class="{ 'btn--danger': c.proposal!.action === 'exclude' }" data-action="confirm" :disabled="busy" @click="confirmProposal(c.proposal!, cardLabel(c))">{{ PROPOSED[c.proposal!.action].confirm }}</button>
                  <button type="button" class="btn btn--sm btn--ghost" data-action="decline" :disabled="busy" @click="quick(`marks/${c.proposal!.id}/cancel`)">不採用</button>
                </template>
              </div>
            </li>
          </ul>
        </section>

        <div class="aw-scroll">
          <table class="aw-table">
            <thead><tr>
              <th scope="col" class="aw-n">名次</th><th scope="col">卡片</th><th scope="col">作者</th><th scope="col" class="aw-n">熱度</th><th scope="col" class="aw-n">聊天數</th><th scope="col">獎項</th><th scope="col" class="aw-n">積分</th>
              <template v-if="!open"><th scope="col" class="aw-n">已付／應付</th><th scope="col">未發出原因</th></template>
              <th scope="col"><span class="sr-only">操作</span></th>
            </tr></thead>
            <tbody v-for="c in view.cards" :key="c.cardId">
              <tr :data-card="c.cardId" :class="{ 'is-out': c.state !== 'listed', 'is-changed': open && changed.has(c.cardId) }">
                <td class="aw-n aw-rank">{{ c.rank ?? "—" }}</td>
                <th scope="row" class="aw-card">
                  <RouterLink v-if="c.state === 'listed' && !c.adultHidden" class="link" :to="lp(`/cards/${c.cardId}`)">{{ cardLabel(c) }}</RouterLink><span v-else>{{ cardLabel(c) }}</span>
                  <span class="subtle aw-id">#{{ c.cardId }}</span>
                  <span v-if="c.state !== 'listed' || c.proposal" class="aw-tags">
                    <span v-if="c.state === 'excluded'" class="chip aw-chip">已剔除</span>
                    <span v-else-if="c.state === 'unlisted'" class="chip aw-chip">已下架</span>
                    <span v-else-if="c.state === 'withdrawn'" class="chip aw-chip">作者已退出</span>
                    <span v-if="c.exclusion && c.exclusion.appeal !== 'none'" class="chip aw-chip" :class="{ 'aw-chip--exclude': c.exclusion.appeal === 'open' }">{{ c.exclusion.appeal === "open" ? "申訴處理中" : "申訴已處理" }}</span>
                    <span v-if="c.proposal" class="chip aw-chip" :class="`aw-chip--${c.proposal.action}`">{{ PROPOSED[c.proposal.action].chip }}</span>
                  </span>
                  <span v-if="c.exclusion" class="subtle aw-why">理由：{{ c.exclusion.reason }}</span>
                  <span v-if="c.proposal" class="subtle aw-why">{{ c.proposal.by }} {{ PROPOSED[c.proposal.action].said }}：{{ c.proposal.reason }}</span>
                </th>
                <td data-label="作者">{{ c.author }} <span class="subtle aw-id">#{{ c.accountNo }}</span></td>
                <td class="aw-n" data-label="熱度">{{ c.unscored ? "讀不到" : num(c.heat) }}</td>
                <td class="aw-n" data-label="聊天數">{{ num(c.talks) }}</td>
                <td data-label="獎項">{{ c.prizes.map((p) => PRIZE_TEXT[p]).join("＋") || "—" }}</td>
                <td class="aw-n aw-credits">{{ c.credits ? num(c.credits) : "—" }}</td>
                <template v-if="!open">
                  <td class="aw-n" data-label="已付／應付">{{ c.credits ? `${num(paidOf(c))}／${num(c.credits)}` : "—" }}</td>
                  <td data-label="未發出原因" :class="{ 'aw-warn': troubled(c).length }">{{ reasonsOf(c) || "—" }}</td>
                  <td class="aw-do">
                    <div v-if="troubled(c).length" class="aw-actions">
                      <button type="button" class="btn btn--sm btn--ghost" :aria-expanded="opened.has(c.cardId)" data-action="parts" @click="toggle(c.cardId)">{{ opened.has(c.cardId) ? "收起明細" : "查看拆筆" }}</button>
                    </div>
                  </td>
                </template>
                <td v-else class="aw-do">
                  <div v-if="rowActions(c, view).length" class="aw-actions">
                    <button v-for="a in rowActions(c, view)" :key="a" type="button" class="btn btn--sm" :class="{ 'btn--ghost': a !== 'resolve', 'btn--danger': a === 'exclude' }" :data-action="a" :aria-label="`${ACTION_TEXT[a]}：${cardLabel(c)}`" :disabled="busy" @click="act(c, a)">{{ ACTION_TEXT[a] }}</button>
                  </div>
                </td>
              </tr>
              <tr v-if="!open && opened.has(c.cardId) && troubled(c).length" class="aw-parts" :data-parts="c.cardId">
                <td colspan="10">
                  <ul>
                    <li v-for="p in c.payouts" :key="p.key">
                      <span>{{ prizeText(p) }}</span><span class="aw-parts__n">{{ num(p.amount) }}</span>
                      <span :class="{ 'aw-warn': p.status === 'manual' }">{{ payoutState(p) }}</span>
                      <button v-if="p.status === 'manual' && p.reason !== 'terms_mismatch' && view.canManage" type="button" class="btn btn--sm" data-action="retry" :disabled="busy" @click="retry(c, p)">重新發放</button>
                    </li>
                  </ul>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.aw { display: grid; gap: var(--s-4); min-width: 0; }
.aw p, .aw h2, .aw h3 { margin: 0; }
.aw-back { justify-self: start; }
.aw-panel { display: grid; gap: var(--s-4); padding: var(--s-5); min-width: 0; }
.aw-ghost { height: 320px; border-radius: var(--r-md); }
.aw-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-3); }
.aw-head__text { display: grid; gap: var(--s-1); min-width: 0; }
.aw-head h2 { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); font-size: 20px; }
.aw-meta { display: flex; flex-wrap: wrap; gap: 2px var(--s-4); font-variant-numeric: tabular-nums; }
.aw-error { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3); }
.aw-chip { cursor: default; height: 22px; font-weight: 500; white-space: nowrap; }
.aw-chip, .aw-chip:hover { background: var(--surface-2); color: var(--text-2); }
.aw-chip--reviewed, .aw-chip--done, .aw-chip--reviewed:hover, .aw-chip--done:hover { background: var(--success-soft); color: var(--success); }
.aw-chip--releasing, .aw-chip--restore, .aw-chip--releasing:hover, .aw-chip--restore:hover { background: var(--accent-tint); color: var(--accent-text); }
.aw-chip--partial, .aw-chip--exclude, .aw-chip--partial:hover, .aw-chip--exclude:hover { background: var(--gold-soft); color: var(--warning-text); }
.aw-warn { color: var(--warning-text); }
.aw-changes { margin: var(--s-1) 0 0; padding-inline-start: 1.2em; font-variant-numeric: tabular-nums; }

.aw-sum { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2) var(--s-4); font-variant-numeric: tabular-nums; }
.aw-sum__total { font-size: 15px; font-weight: 600; }
.aw-sum__side { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-1); }
.aw-sum__recalc { position: relative; }
.aw-sum__recalc::before { content: ""; position: absolute; inset-inline-start: -3px; top: 25%; height: 50%; border-inline-start: 1px solid var(--line-strong); }

.aw-proposals { display: grid; gap: var(--s-3); padding: var(--s-4); border: 1px solid var(--line-strong); border-inline-start: 3px solid var(--warning-text); border-radius: var(--r-md); }
.aw-proposals h3 { font-size: 14px; }
.aw-proposals ul, .aw-parts ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-3); }
.aw-proposals li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2) var(--s-4); }
.aw-proposals__text { flex: 1 1 260px; min-width: 0; display: grid; gap: 2px; overflow-wrap: anywhere; }
.aw-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--s-2); }

.aw-scroll { overflow-x: auto; min-width: 0; }
.aw-table { width: 100%; border-collapse: collapse; font-size: 13.5px; font-variant-numeric: tabular-nums; }
.aw-table :is(th, td) { padding: var(--s-3) var(--s-2); text-align: start; vertical-align: top; font-weight: 400; white-space: nowrap; }
.aw-table thead th { padding-block: var(--s-2); font-size: 12px; font-weight: 500; color: var(--text-3); }
.aw-table tbody { border-top: 1px solid var(--line); }
.aw-table .aw-n { text-align: end; }
.aw-table .aw-rank, .aw-table .aw-credits { font-weight: 600; }
.aw-table .aw-card { min-width: 200px; white-space: normal; overflow-wrap: anywhere; line-height: 1.6; }
.aw-card > .link, .aw-card > span:first-child { font-weight: 600; }
.aw-id { font-size: 12.5px; }
.aw-card .aw-id { margin-inline-start: var(--s-1); }
.aw-tags { display: flex; flex-wrap: wrap; gap: var(--s-1); margin-top: 2px; }
.aw-why { display: block; font-size: 12.5px; }
.is-out > * { color: var(--text-3); }
.is-changed > :first-child { box-shadow: inset 3px 0 0 var(--warning-text); }
.aw-parts > td { padding-top: 0; }
.aw-parts ul { gap: var(--s-2); padding: var(--s-3) var(--s-4); border-radius: var(--r-sm); background: var(--surface-2); white-space: normal; }
.aw-parts li { display: grid; grid-template-columns: minmax(150px, max-content) 90px minmax(0, 1fr) auto; align-items: center; gap: var(--s-3); min-height: var(--h-sm); }
.aw-parts li + li { padding-top: var(--s-2); border-top: 1px solid var(--line); }
.aw-parts__n { text-align: end; }

/* 手機：一張卡一塊，名次、卡名、積分在第一行，其餘兩欄 */
@media (max-width: 760px) {
  .aw-panel { padding: var(--s-4); }
  .aw-head > .btn { width: 100%; }
  .aw .btn { min-height: var(--h-lg); }
  .aw-sum__recalc::before { content: none; }
  /* 換行後要跟上面那行字對齊 */
  .aw-sum__side { column-gap: var(--s-4); }
  .aw-sum__side .btn { padding-inline: 0; }
  .aw-scroll { overflow: visible; }
  .aw-table, .aw-table tbody { display: block; }
  .aw-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .aw-table tr { display: grid; grid-template-columns: 1.6em minmax(0, 1fr) minmax(0, 1fr) max-content; gap: var(--s-2) var(--s-3); padding: var(--s-3) 0; }
  .aw-table :is(th, td) { padding: 0; white-space: normal; overflow-wrap: anywhere; }
  .aw-table .aw-rank { text-align: start; }
  .aw-table .aw-card { grid-column: 2 / 4; min-width: 0; }
  .aw-table .aw-credits { grid-column: 4; grid-row: 1; }
  .aw-table td[data-label] { text-align: start; }
  .aw-table td[data-label]::before { content: attr(data-label); display: block; font-size: 12px; color: var(--text-3); }
  .aw-table td[data-label="聊天數"], .aw-table td[data-label="未發出原因"] { grid-column: 3 / 5; }
  .aw-table td[data-label="作者"], .aw-table td[data-label="熱度"], .aw-table td[data-label="已付／應付"] { grid-column: 1 / 3; }
  .aw-table td[data-label="獎項"] { grid-column: 3 / 5; grid-row: 2; }
  .aw-do, .aw-parts > td { grid-column: 1 / -1; }
  .aw-do:empty, .aw-do:not(:has(button)) { display: none; }
  .aw-actions { justify-content: stretch; width: 100%; }
  .aw-actions .btn { flex: 1 1 auto; }
  .is-changed { box-shadow: inset 3px 0 0 var(--warning-text); padding-inline-start: var(--s-3) !important; }
  .is-changed > :first-child { box-shadow: none; }
  .aw-parts li { grid-template-columns: minmax(0, 1fr) auto; }
}
</style>
