<script setup lang="ts">
import AccountIcon from "@/components/AccountIcon.vue";
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import ReviewBadge from "@/components/ReviewBadge.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { compact, whole } from "@/lib/format";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import { useOwnAppearance } from "@/lib/community-appearance";
import { can } from "@/lib/provider";
import { useReviewer } from "@/lib/review";
import { logoutWithRoutes } from "@/lib/logout";
import NewMark from "@/components/NewMark.vue";
import CommunityIcon from "@/components/CommunityIcon.vue";
import { useCheckin } from "@/lib/checkin-store";
import { useWorkshopSharePending } from "@/lib/workshop-share-pending";

import CompactSiteSections from "./CompactSiteSections.vue";
import AppearanceMenu from "./AppearanceMenu.vue";
import LocaleSwitch from "./LocaleSwitch.vue";
import { navigateMenu } from "@/lib/menu-navigation";
const props = defineProps<{ compact?: boolean }>();
const appearance = ref<InstanceType<typeof AppearanceMenu> | null>(null);
const language = ref<InstanceType<typeof LocaleSwitch> | null>(null);
const menu = ref<HTMLElement | null>(null);
const menuTop = ref(0);
const session = useSession();
// 頂欄是自己的頭像：照本人戴著的外觀畫，公開開關關著也一樣
const ownLook = useOwnAppearance(() => session.profile?.handle, () => session.accessToken());
const { pendingCount: workshopPending, hasWorkshopCards, refreshPending: refreshWorkshopPending } = useWorkshopSharePending();
// 窄螢幕把頁首那排導覽整排藏起來，這個選單就是手機上唯一的路——審核入口也得在這裡有一份。
const reviewerStore = useReviewer();
// 簽到：今天還沒簽，頭像與選單的「簽到」各一個點（頭像上跟審核佇列共用同一顆，ui.md §1.1、美術總監 Q8）
const checkin = useCheckin();
const reviewDot = computed(() => reviewerStore.reviewer && reviewerStore.pending > 0);
watch(() => session.me?.accountNumId, (id) => { if (id && !checkin.panel && !checkin.disabled) void checkin.load(); }, { immediate: true });
const { lp } = useLocalePath();
import { useHeaderOverlay } from "@/lib/site-links";
const open = ref(false);
useHeaderOverlay(open);
watch(() => props.compact, () => { open.value = false; });
const opener = () => root.value?.querySelector<HTMLElement>(".acct__btn") ?? null;
watch(open, async value => { if (value) { void refreshWorkshopPending(); await nextTick(); menuTop.value = menu.value?.getBoundingClientRect().top ?? 0; } });
function menuKey(e: KeyboardEvent) { if (open.value && menu.value) navigateMenu(e, menu.value); }
function preference(which: "appearance" | "language") {
  open.value = false;
  // A microtask can run before the document click listener; hand off after dispatch.
  setTimeout(() => (which === "appearance" ? appearance.value : language.value)?.openFrom(opener()), 0);
}
function menuClick(e: MouseEvent) {
  if ((e.target as HTMLElement).closest("a,button")) open.value = false;
}
function focusOut(e: FocusEvent) { if (e.relatedTarget && !root.value?.contains(e.relatedTarget as Node)) open.value = false; }

/**
 * 頁首的積分：顯示實際餘額（跟積分頁同一個數：一般＋限時）。只寫「積分與會員」幾個字沒有資訊量（owner 2026-10-11），
 * 讀不到餘額就整顆不放；百萬以上縮寫，免得把頁首撐開。
 * 窄頁首（手機、平板、App）的選單在「積分與會員」後面也帶同一個數：手機頁首放不下這顆鈕。
 * 寬頁首的選單不帶：鈕就在頭像旁邊，重複一次沒有資訊量。
 */
const balance = computed(() => {
  const w = session.wallet;
  if (!w) return null;
  const n = w.score + w.tempScore;
  return n >= 1_000_000 ? compact(n) : whole(n);
});
const root = ref<HTMLElement | null>(null);
/** 點外面或按 Esc 就收起來。 */
function onDocClick(e: MouseEvent) {
  if (root.value && !root.value.contains(e.target as Node)) open.value = false;
}
function onKey(e: KeyboardEvent) {
  if (e.key === "Escape" && open.value) { open.value = false; root.value?.querySelector<HTMLElement>("button")?.focus(); }
}
onMounted(() => { document.addEventListener("click", onDocClick); document.addEventListener("keydown", onKey); });
onBeforeUnmount(() => { document.removeEventListener("click", onDocClick); document.removeEventListener("keydown", onKey); });

</script>

<template>
  <div v-if="session.me" ref="root" class="acct" @keydown="menuKey">
    <!-- 餘額放在頁首：這是登入後最常想瞄一眼的數字 -->
    <RouterLink v-if="balance" :to="lp('/wallet')" class="acct__credits" :title="$t('wallet.balance')" :aria-label="`${$t('wallet.balance')} ${balance}`">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l1.9 4.1 4.5.5-3.3 3.1.9 4.4L8 11.4l-3.9 2.2.9-4.4L1.6 6.1l4.5-.5z" /></svg>
      {{ balance }}
    </RouterLink>

    <button class="acct__btn" :aria-label="$t('nav.menu')" aria-haspopup="menu" :aria-expanded="open" @click="open = !open">
      <ReviewBadge dot />
      <span v-if="checkin.canCheckIn && !reviewDot" class="acct__dot"><span class="sr-only">{{ $t("nav.checkin.dot") }}</span></span>
      <CommunityAvatar :appearance="ownLook" :src="session.avatarUrl" :name="session.displayName" class="acct__face" />
    </button>

    <!-- 項目一多就分組：人先找組、再找項目。頁首已有入口的（通知有鈴鐺、對話與收藏有頂部分頁）不在這裡重複。 -->
    <div v-if="open" ref="menu" class="menu panel" :class="{ 'menu--compact': props.compact }" data-discovery-overlay role="menu" :style="{ '--menu-top': `${menuTop}px` }" @click="menuClick" @focusout="focusOut">
      <RouterLink :to="lp('/me')" class="menu__head" role="menuitem">
        <CommunityAvatar :appearance="ownLook" :src="session.avatarUrl" :name="session.displayName" class="menu__face" />
        <span class="menu__who">
          <strong class="menu__name">{{ session.displayName }}</strong>
          <span class="menu__sub">{{ $t("nav.me") }}</span>
        </span>
        <AccountIcon name="arrow" class="menu__chevron" />
      </RouterLink>
      <!-- 寬一點的螢幕分兩欄：左邊「我的東西」，右邊「偏好與網站」，一眼看完不用捲；手機窄螢幕照舊一欄 -->
      <div class="menu__cols">
        <div class="menu__col">
          <div class="menu__group">
            <p class="menu__label">{{ $t('home.rewardsGroup') }}</p>
            <RouterLink :to="lp('/wallet')" class="menu__item" role="menuitem"><AccountIcon name="wallet" />{{ $t("nav.wallet") }}<span v-if="balance && props.compact" class="menu__aside menu__balance">{{ balance }}</span></RouterLink>
            <RouterLink v-if="!checkin.disabled" :to="lp('/checkin')" class="menu__item" role="menuitem"><AccountIcon name="calendar" />{{ $t("nav.checkin") }}<span v-if="checkin.canCheckIn" class="menu__dot"><span class="sr-only">{{ $t("nav.checkin.dot") }}</span></span></RouterLink>
            <RouterLink :to="lp('/me/referral')" class="menu__item" role="menuitem"><AccountIcon name="gift" />{{ $t("referral.title") }}</RouterLink>
          </div>
          <div class="menu__group">
            <p class="menu__label">{{ $t('home.contentGroup') }}</p>
            <RouterLink :to="lp('/mine')" class="menu__item" role="menuitem"><AccountIcon name="cards" />{{ $t("nav.mine") }}</RouterLink>
            <RouterLink v-if="hasWorkshopCards" :to="lp('/mine?tab=workshop-management')" class="menu__item" role="menuitem">
              <AccountIcon name="folder" />{{ $t("workshop.managePage.nav") }}
              <span v-if="workshopPending" class="menu__dot"><span class="sr-only">{{ $t("workshop.managePage.dotSr") }}</span></span>
            </RouterLink>
            <RouterLink :to="lp('/me/badges')" class="menu__item" role="menuitem"><CommunityIcon name="award" />{{ $t("badgeWall.title") }}</RouterLink>
            <RouterLink :to="lp('/style')" class="menu__item" role="menuitem"><AccountIcon name="spark" />{{ $t("style.title") }}</RouterLink>
            <RouterLink :to="lp('/achievements')" class="menu__item" role="menuitem"><CommunityIcon name="crown" />{{ $t("achievements.title") }}</RouterLink>
            <RouterLink v-if="can('presets')" :to="lp('/me/presets')" class="menu__item" role="menuitem"><AccountIcon name="news" />{{ $t("preset.nav") }}</RouterLink>
            <RouterLink v-if="can('instructions')" :to="lp('/me/instructions')" class="menu__item" role="menuitem"><AccountIcon name="chat" />{{ $t("instructions.nav") }}</RouterLink>
            <RouterLink v-if="can('library')" :to="lp('/resources')" class="menu__item" role="menuitem"><AccountIcon name="folder" />{{ $t("nav.resources") }}<NewMark k="menu.resources" /></RouterLink>
            <RouterLink v-if="reviewerStore.reviewer || reviewerStore.blogWriter" :to="lp(reviewerStore.reviewer ? '/review' : '/review/blog')" class="menu__item" role="menuitem"><AccountIcon name="shield" />{{ $t("nav.review") }}<ReviewBadge /></RouterLink>
          </div>
        </div>
        <div class="menu__col">
          <CompactSiteSections :opener="opener" no-pet-menu @activate="open = false" @appearance="preference('appearance')" @language="preference('language')">
            <template #settings><RouterLink :to="lp('/settings')" role="menuitem">{{ $t('nav.settings') }}</RouterLink></template>
          </CompactSiteSections>
        </div>
      </div>
      <div class="menu__group">
        <button class="menu__item" role="menuitem" @click="logoutWithRoutes(session)"><AccountIcon name="logout" />{{ $t("nav.logout") }}</button>
      </div>
    </div>
    <AppearanceMenu ref="appearance" external />
    <LocaleSwitch ref="language" external />
  </div>
</template>

<style scoped>
.acct { position: relative; display: flex; align-items: center; gap: var(--s-2); }
.acct__dot, .menu__dot { width: 8px; height: 8px; border-radius: var(--r-pill); background: var(--accent); box-shadow: 0 0 0 2px var(--surface); }
.acct__dot { position: absolute; right: 0; top: 0; }
.menu__dot { margin-inline-start: auto; flex: none; }

.acct__credits {
  display: inline-flex; align-items: center; gap: 5px;
  height: 32px; padding: 0 12px 0 10px;
  border-radius: var(--r-pill);
  background: var(--surface-2);
  font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums;
  transition: background var(--dur) var(--ease);
}
.acct__credits:hover { background: var(--border); }
.acct__credits svg { width: 13px; height: 13px; fill: var(--gold); filter: drop-shadow(0 1px 1px rgba(242, 176, 30, 0.35)); }

.acct__btn { position:relative; padding: 2px; background: none; border: 0; border-radius: var(--r-pill); cursor: pointer; display: inline-flex; }
.acct__btn:hover { background: var(--surface-2); }
.acct__face { width: 30px; height: 30px; border-radius: var(--r-pill); object-fit: cover; font-size: 13px; }

.menu {
  position: absolute; top: calc(100% + 8px); right: 0; z-index: 40;
  min-width: 220px; max-width: min(280px, calc(100vw - 24px)); padding: 6px; max-height: calc(100dvh - var(--menu-top, 60px) - 12px); overflow-y: auto;
  box-shadow: 0 0 0 1px var(--line), var(--shadow-md);
  animation: fade var(--dur) var(--ease);
}
.menu__head {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 10px; border-radius: var(--r-sm); color: var(--text);
}
.menu__head:hover { background: var(--surface-2); }
.menu__face { width: 36px; height: 36px; flex: none; border-radius: var(--r-pill); object-fit: cover; font-size: 15px; }
.menu__who { display: grid; gap: 1px; min-width: 0; flex: 1; }
.menu__name { font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu__sub { font-size: 12px; color: var(--text-2); }
.menu__chevron { width: 16px; height: 16px; color: var(--text-2); }
/* 組與組之間一條細線；第一組上面那條把頭像卡跟清單隔開 */
.menu__group { display: grid; padding-top: 6px; margin-top: 6px; border-top: 1px solid var(--line); }
.menu__item {
  display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px 10px; text-align: left;
  background: none; border: 0; border-radius: var(--r-sm);
  font-size: 13.5px; color: var(--text); cursor: pointer;
}
.menu__item svg { width: 18px; height: 18px; color: var(--text-2); }
.menu__item:hover { background: var(--surface-2); }
/* 列尾的值（「積分與會員」後面的餘額）：靠右、不換行。跟標籤之間只靠列本身的 gap：
   窄頁首的選單寬 280，英文標籤 145 加六位數餘額剛好一行放得下，再多一點內距就把標籤擠成兩行 */
.menu__aside { margin-inline-start: auto; flex: none; font-size: 13px; color: var(--text-2); white-space: nowrap; }
.menu__balance { font-weight: 600; font-variant-numeric: tabular-nums; }
@keyframes fade { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
.menu__label { margin: var(--s-1) var(--s-2); font-size: 12px; font-weight: 600; color: var(--text-3); }
.menu--compact { position: fixed; top: calc(var(--site-header-h, var(--header-h)) + var(--s-2)); right: var(--s-3); max-height: calc(100dvh - var(--site-header-h, var(--header-h)) - var(--s-5)); width: min(280px, calc(100vw - 24px)); }
.menu--compact .menu__item { min-height: var(--h-lg); font-size: 14px; }
/* 兩欄：欄頂那條線換成橫跨兩欄的一條，右欄的網站項目跟左欄同一個行高，兩邊才對得齊 */
@media (min-width: 600px) {
  .menu, .menu--compact { width: min(500px, calc(100vw - 24px)); max-width: none; }
  .menu__cols { display: grid; grid-template-columns: 1fr 1fr; margin-top: 6px; border-top: 1px solid var(--line); }
  .menu__col { min-width: 0; padding-bottom: 6px; }
  .menu__col + .menu__col { padding-inline-start: 6px; margin-inline-start: 6px; border-inline-start: 1px solid var(--line); }
  .menu__col > .menu__group:first-child, .menu__col :deep(.compact-group:first-child) { margin-top: 0; border-top: 0; }
  .menu:not(.menu--compact) :deep(.compact-group a), .menu:not(.menu--compact) :deep(.compact-group button), .menu:not(.menu--compact) :deep(.compact-other summary) { min-height: 0; padding: 8px 10px; font-size: 13.5px; }
  .menu:not(.menu--compact) :deep(.compact-group) { padding-top: 6px; }
  .menu:not(.menu--compact) :deep(.compact-other) { margin-top: 6px; }
}
</style>
