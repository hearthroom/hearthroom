<script setup lang="ts">
/**
 * 名字旁的勳章列＋「全部徽章（N）」。作者公開頁與「我的」頭部共用。
 *
 * 只放徽章的圖，名字、稀有度、取得時間與條件寫在氣泡裡：滑鼠移上去、鍵盤停上去或手指點一下就出現，
 * 移開、再點一次、點別處、捲動或按 Esc 收起來。氣泡只有字，不能點，所以不搶焦點。
 * 看別人時：作者關掉公開、或沒有對外可見的徽章，整列連同連結都不出現，不留空位。
 * 自己的頁面：連結永遠在（展示管理在徽章頁），就算還沒拿到任何徽章。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { RouterLink } from "vue-router";
import { useI18n } from "vue-i18n";
import { communityRequest } from "@/lib/community";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import { honorName, parseHonorKey, periodLabel, timesLabel, type Honor } from "@/lib/honors";
import { badgeRarity } from "@/lib/badge-rarity";
import { badgeText, type BadgeCollection, type CollectedBadge } from "../../../shared/community-badges";
import BadgeMedal from "./BadgeMedal.vue";

/** collection：呼叫端已經讀好的徽章（「我的」頁）就直接用，不再讀一次 */
const props = defineProps<{ handle: string; own?: boolean; collection?: BadgeCollection | null }>();
// 根節點有兩個（列本身＋傳送到 body 的氣泡），呼叫端給的 class 要明確綁在列上，不然會被丟掉
defineOptions({ inheritAttrs: false });
const { t, locale } = useI18n();
const { lp } = useLocalePath();
const session = useSession();

const data = ref<BadgeCollection | null>(null);
let generation = 0;
async function load() {
  const n = ++generation;
  data.value = null;
  if (props.collection !== undefined) { data.value = props.collection; return; }
  try {
    const token = props.own ? await session.accessToken() : undefined;
    if (props.own && !token) return;
    const result = await communityRequest<BadgeCollection>(props.own ? "/me/community/badges" : `/community/members/${encodeURIComponent(props.handle)}/badges`, token);
    if (n === generation) data.value = result;
  } catch { /* 徽章讀不到時頭部照常顯示，只是沒有這一列 */ }
}
watch(() => [props.handle, props.own, props.collection], load, { immediate: true });

const earned = computed(() => data.value?.items.filter(b => b.state === "earned") ?? []);
const worn = computed(() => (data.value?.featured ?? []).map(key => earned.value.find(b => b.key === key)).filter((b): b is CollectedBadge => !!b));
/** 自己和別人看同一頁（/authors/:handle/badges）；自己的入口走 /me/badges，進去後換成那一頁 */
const allPath = computed(() => props.own ? lp("/me/badges") : lp(`/authors/${props.handle}/badges`));
const viewAll = computed(() => data.value?.ap ? t("badges.viewAllPoints", { n: earned.value.length, ap: new Intl.NumberFormat(locale.value).format(data.value.ap), level: data.value.level ?? 1 }) : t("badges.viewAll", { n: earned.value.length }));

/** lastPeriod：榜單榮譽最近一次那一組的起始日（後端契約），其他徽章沒有 */
type Worn = CollectedBadge & { lastPeriod?: string | null };
const honorOf = (b: CollectedBadge): Honor | null => parseHonorKey(b.key);
const nameOf = (b: CollectedBadge) => { const h = honorOf(b); return h ? honorName(t, h) : badgeText(b.titles, locale.value); };
const dateOf = (at: number) => new Intl.DateTimeFormat(locale.value, { dateStyle: "medium" }).format(at);
function whenOf(b: Worn): string {
  const h = honorOf(b);
  if (h && b.lastPeriod) {
    const period = periodLabel(h.window, b.lastPeriod, locale.value);
    return (b.count ?? 1) > 1 ? t("honor.recentMany", { n: b.count, period }) : t("honor.periodSingle", { period });
  }
  const at = b.lastAt ?? b.earnedAt;
  return at === null || at === undefined ? "" : t("badgeWall.earnedAt", { date: dateOf(at) });
}

// ---- 氣泡 ----
const tip = ref<{ badge: CollectedBadge; left: number; top: number; arrow: number; below: boolean } | null>(null);
const bubble = ref<HTMLElement | null>(null);
const tipId = useId();
const EDGE = 12, GAP = 8;
/** 放在徽章正上方、夾在畫面內；上面放不下就放下面 */
async function open(badge: CollectedBadge, e: Event) {
  const at = (e.currentTarget as HTMLElement).getBoundingClientRect();
  tip.value = { badge, left: 0, top: 0, arrow: 0, below: false };
  await nextTick();
  const el = bubble.value;
  if (!el || tip.value?.badge !== badge) return;
  const center = at.left + at.width / 2;
  const left = Math.max(EDGE, Math.min(center - el.offsetWidth / 2, document.documentElement.clientWidth - el.offsetWidth - EDGE));
  const below = at.top - el.offsetHeight - GAP < EDGE;
  tip.value = { badge, left, top: below ? at.bottom + GAP : at.top - el.offsetHeight - GAP, arrow: center - left, below };
}
const close = () => { tip.value = null; };
const isOpen = (b: CollectedBadge) => tip.value?.badge.key === b.key;
/** 滑鼠移入已經開著，點一下不收；手指與鍵盤點一下開、再點一下收 */
let hovering = false;
function enter(b: CollectedBadge, e: PointerEvent) { if (e.pointerType !== "mouse") return; hovering = true; void open(b, e); }
function leave(e: PointerEvent) { if (e.pointerType !== "mouse") return; hovering = false; close(); }
function press(b: CollectedBadge, e: Event) { if (isOpen(b) && !hovering) close(); else void open(b, e); }
/** 只有鍵盤停上去才開：手指點下去也會給焦點，那一次交給 click */
function focused(b: CollectedBadge, e: FocusEvent) { if ((e.currentTarget as HTMLElement).matches(":focus-visible")) void open(b, e); }
const row = ref<HTMLElement | null>(null);
const onPointerDown = (e: Event) => { if (tip.value && !row.value?.contains(e.target as Node)) close(); };
const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
onMounted(() => { addEventListener("scroll", close, { passive: true, capture: true }); addEventListener("resize", close); document.addEventListener("pointerdown", onPointerDown); document.addEventListener("keydown", onKey); });
onBeforeUnmount(() => { removeEventListener("scroll", close, { capture: true }); removeEventListener("resize", close); document.removeEventListener("pointerdown", onPointerDown); document.removeEventListener("keydown", onKey); });
</script>

<template>
  <!-- 自己的頁面永遠留著入口（展示管理在那一頁）；看別人時沒有對外可見的徽章就整列不出現 -->
  <div v-if="own || earned.length" class="worn" v-bind="$attrs">
    <ul v-if="worn.length" ref="row" class="worn__row" :aria-label="t('community.badgeLabel')">
      <li v-for="badge in worn" :key="badge.key">
        <button
          type="button" class="worn__medal" :data-badge="badge.key" :aria-label="[nameOf(badge), timesLabel(badge.count)].filter(Boolean).join(' ')" :aria-describedby="isOpen(badge) ? tipId : undefined"
          @pointerenter="enter(badge, $event)" @pointerleave="leave" @focus="focused(badge, $event)" @blur="close" @click="press(badge, $event)"
        >
          <BadgeMedal :badge="badge" />
          <span v-if="timesLabel(badge.count)" class="worn__times" aria-hidden="true">{{ timesLabel(badge.count) }}</span>
        </button>
      </li>
    </ul>
    <RouterLink class="worn__all" :to="allPath">{{ viewAll }}</RouterLink>
  </div>

  <Teleport to="body">
    <div
      v-if="tip" :id="tipId" ref="bubble" class="worn-tip" :class="[`worn-tip--${badgeRarity(tip.badge)}`, { 'worn-tip--below': tip.below }]"
      role="tooltip" :style="{ left: tip.left + 'px', top: tip.top + 'px', '--arrow': tip.arrow + 'px' }"
    >
      <p class="worn-tip__name"><b>{{ nameOf(tip.badge) }}</b><span class="worn-tip__rarity">{{ t(`badgeWall.rarity.${badgeRarity(tip.badge)}`) }}</span></p>
      <p class="worn-tip__condition">{{ badgeText(tip.badge.descriptions, locale) }}</p>
      <p v-if="whenOf(tip.badge)" class="worn-tip__when">{{ whenOf(tip.badge) }}</p>
    </div>
  </Teleport>
</template>

<style scoped>
.worn { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-1) var(--s-3); min-width: 0; max-width: 100%; }
.worn__row { display: flex; flex-wrap: wrap; gap: 2px; min-width: 0; margin: 0 0 0 -4px; padding: 0; list-style: none; }
.worn__medal { position: relative; display: grid; place-items: center; width: 52px; height: 52px; padding: 0; border: 0; border-radius: var(--r-pill); background: none; cursor: pointer; --medal: 52px; filter: drop-shadow(0 2px 5px rgba(0, 0, 0, 0.22)); transition: transform var(--dur) var(--ease); }
.worn__medal:hover { transform: translateY(-2px) scale(1.06); }
.worn__medal:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.worn__times { position: absolute; right: -1px; bottom: 1px; min-width: 18px; height: 17px; padding: 0 4px; border-radius: var(--r-pill); background: var(--text); color: var(--surface); font-size: 11px; font-weight: 700; line-height: 17px; text-align: center; font-variant-numeric: tabular-nums; }
.worn__all { display: inline-flex; flex: none; align-items: center; min-height: 28px; font-size: 13px; font-weight: 600; color: var(--accent-text); white-space: nowrap; }
.worn__all:hover { text-decoration: underline; }
@media (max-width: 640px) { .worn__all { flex-basis: 100%; } }
@media (prefers-reduced-motion: reduce) { .worn__medal, .worn__medal:hover { transition: none; transform: none; } }

.worn-tip { --ink: var(--text-2); position: fixed; z-index: 40; width: max-content; max-width: min(280px, calc(100vw - 24px)); padding: 10px 12px; border-radius: var(--r-md); background: var(--surface); color: var(--text); box-shadow: 0 0 0 1px var(--line-strong), var(--shadow-md); pointer-events: none; }
.worn-tip::after { content: ""; position: absolute; left: var(--arrow); bottom: -5px; width: 10px; height: 10px; margin-left: -5px; background: inherit; transform: rotate(45deg); box-shadow: 1px 1px 0 0 var(--line-strong); }
.worn-tip--below::after { bottom: auto; top: -5px; box-shadow: -1px -1px 0 0 var(--line-strong); }
.worn-tip p { margin: 0; overflow-wrap: anywhere; }
.worn-tip__name { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; font-size: 14px; line-height: 1.4; }
.worn-tip__rarity { padding: 0 7px; border-radius: var(--r-pill); background: color-mix(in srgb, var(--ink) 12%, transparent); color: var(--ink); font-size: 11.5px; font-weight: 700; line-height: 1.6; white-space: nowrap; }
.worn-tip .worn-tip__condition { margin-top: 4px; color: var(--text-2); font-size: 13px; line-height: 1.5; white-space: pre-line; }
.worn-tip .worn-tip__when { margin-top: 4px; color: var(--text-3); font-size: 12px; line-height: 1.5; }
/* 稀有度的字色跟徽章牆同一組 */
.worn-tip--fine { --ink: #1d7044; }
.worn-tip--rare { --ink: #1d5bd6; }
.worn-tip--epic { --ink: #6d28d9; }
.worn-tip--legendary, .worn-tip--unique { --ink: #9a5800; }
:root[data-mode="dark"] .worn-tip--fine { --ink: #7fdba6; }
:root[data-mode="dark"] .worn-tip--rare { --ink: #8ab8ff; }
:root[data-mode="dark"] .worn-tip--epic { --ink: #cfa6ff; }
:root[data-mode="dark"] .worn-tip--legendary, :root[data-mode="dark"] .worn-tip--unique { --ink: #ffe08a; }
.worn-tip p:lang(ko) { word-break: keep-all; }
</style>
