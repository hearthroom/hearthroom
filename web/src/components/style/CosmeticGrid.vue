<script setup lang="ts">
/**
 * 外觀頁一組裝扮：擁有的可以點，戴著的標「佩戴中」；沒擁有的鎖著並寫怎麼拿。
 * 每一格用跟正式站一樣的元件畫（頭像、名字、橫幅），主題用它的底圖。
 * value 是裝扮鍵；'none' 是不戴，'src:discord'／'src:guild' 是頭像來源，'discord' 是目前的 Discord 裝飾。
 */
import { useI18n } from "vue-i18n";
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import CommunityName from "@/components/CommunityName.vue";
import CosmeticBanner from "@/components/CosmeticBanner.vue";
import { skinOf, type EffectiveAppearance } from "@/lib/community-appearance";
import { cosmeticName, eventClock } from "@/lib/pass";
import { cosmetic, type Cosmetic, type Slot } from "../../../../shared/cosmetics";

defineProps<{ slot: Slot; items: { value: string; owned: boolean; trial?: boolean }[]; worn: string; name: string; src?: string; busy?: boolean; lookFor: (value: string) => EffectiveAppearance }>();
const emit = defineEmits<{ pick: [value: string] }>();
const { t, locale } = useI18n();

function label(slot: Slot, value: string): string {
  if (value === "none") return t(slot === "avatar" ? "communityAppearance.avatarSite" : slot === "theme" ? "style.none.theme" : "style.none");
  if (value === "src:discord") return t("communityAppearance.avatarDiscord");
  if (value === "src:guild") return t("communityAppearance.avatarGuild");
  if (value === "discord" || value === "hearth") return t(`communityAppearance.frames.${value}`);
  const item = cosmetic(value);
  if (item?.series === "sponsor") return t(`communityAppearance.styles.${value}`);
  // 動態版跟靜態版同名，差別寫在「動態」標籤上
  return cosmeticName(t, value);
}
/** 怎麼拿；來源不明時回 null，畫面只寫「尚未擁有」 */
function lock(value: string): string | null {
  const source: Cosmetic["source"] | undefined = value === "discord" ? { kind: "sponsor" } : cosmetic(value)?.source;
  if (source?.kind === "sponsor") return t("appearance.xmas.lock.sponsor");
  if (source?.kind === "rank") return t("appearance.xmas.lock.rank");
  if (source?.kind === "pass" && source.row && source.level) return t(`appearance.xmas.lock.${source.row}`, { n: source.level });
  if (source?.kind === "pass" && source.row) return t(source.row === "plus" ? "appearance.xmas.lock.withPlus" : "appearance.xmas.lock.withBasic");
  return null;
}
const pickable = (item: { owned: boolean; trial?: boolean }) => item.owned || !!item.trial;
/** 限時款寫用到什麼時候，擁有的也寫 */
const until = (value: string) => { const end = cosmetic(value)?.until; return end ? t("cosmetics.until", { time: eventClock(Date.parse(end), locale.value) }) : ""; };
const motion = (value: string) => cosmetic(value)?.series === "xmas2026" ? cosmetic(value)!.motion : null;
</script>

<template>
  <div class="cos-grid">
    <button
      v-for="item in items"
      :key="item.value"
      type="button"
      class="cos-tile"
      :class="{ 'cos-tile--on': worn === item.value, 'cos-tile--lock': !pickable(item) }"
      :data-item="item.value"
      :aria-pressed="worn === item.value"
      :aria-disabled="pickable(item) && !busy ? undefined : 'true'"
      @click="pickable(item) && !busy && emit('pick', item.value)"
    >
      <span v-if="worn === item.value" class="cos-tile__worn">{{ $t("style.worn") }}</span>
      <svg v-if="!pickable(item)" class="cos-tile__lock" viewBox="0 0 12 12" aria-hidden="true"><rect x="2.5" y="5.2" width="7" height="5" rx="1.2" /><path d="M4 5.2V4a2 2 0 0 1 4 0v1.2" /></svg>
      <span class="cos-tile__art" aria-hidden="true">
        <span v-if="slot === 'theme'" class="cos-tile__theme" :style="item.value === 'none' ? undefined : { backgroundImage: `url(/skins/xmas/${skinOf(item.value)}/kv.webp)` }" />
        <CosmeticBanner v-else-if="slot === 'banner' && item.value !== 'none'" :item="item.value" class="cos-tile__banner" />
        <span v-else-if="slot === 'banner'" class="cos-tile__banner cos-tile__banner--plain" />
        <CommunityName v-else-if="slot === 'name' || slot === 'tag'" :name="name" :appearance="lookFor(item.value)" />
        <CommunityAvatar v-else :src="src" :name="name" :appearance="lookFor(item.value)" class="cos-tile__face" />
      </span>
      <span class="cos-tile__name">{{ label(slot, item.value) }}</span>
      <span v-if="motion(item.value)" class="cos-tile__motion">{{ $t(`style.motion.${motion(item.value)}`) }}</span>
      <span v-if="item.trial" class="cos-tile__how">{{ $t("style.trial") }}</span>
      <span v-else-if="!item.owned" class="cos-tile__how"><template v-if="lock(item.value)"><span class="sr-only">{{ $t("style.locked") }} </span>{{ lock(item.value) }}</template><template v-else>{{ $t("style.locked") }}</template></span>
      <span v-if="until(item.value)" class="cos-tile__how" data-until>{{ until(item.value) }}</span>
    </button>
  </div>
</template>

<style scoped>
.cos-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 9.5rem), 1fr)); gap: var(--s-3); }
.cos-tile {
  position: relative; display: grid; justify-items: center; align-content: start; gap: var(--s-2); min-width: 0;
  padding: var(--s-6) var(--s-3) var(--s-4); border: 0; border-radius: var(--r-lg);
  background: var(--surface); box-shadow: inset 0 0 0 1px var(--line); color: var(--text); text-align: center; cursor: pointer;
  transition: box-shadow var(--dur) var(--ease);
}
.cos-tile:hover:not(.cos-tile--lock) { box-shadow: inset 0 0 0 1px var(--line-strong); }
.cos-tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.cos-tile--on, .cos-tile--on:hover:not(.cos-tile--lock) { box-shadow: inset 0 0 0 2px var(--accent); }
.cos-tile--lock { cursor: default; }
.cos-tile--lock .cos-tile__art, .cos-tile--lock .cos-tile__name { opacity: .5; }
.cos-tile--lock .cos-tile__art { filter: grayscale(.6); }
.cos-tile[aria-disabled="true"]:not(.cos-tile--lock) { cursor: progress; }
.cos-tile__worn { position: absolute; top: var(--s-2); left: var(--s-2); padding: 1px 7px; border-radius: var(--r-sm); font-size: 11px; font-weight: 700; background: var(--accent-btn); color: var(--on-accent); }
.cos-tile__lock { position: absolute; top: 10px; right: 10px; width: 14px; height: 14px; fill: none; stroke: var(--text-3); stroke-width: 1.4; }
.cos-tile__art { display: grid; place-items: center; width: 100%; min-height: 4.5rem; }
.cos-tile__face { width: 3.75rem; height: 3.75rem; }
.cos-tile__theme { display: block; width: 100%; aspect-ratio: 16 / 10; border-radius: var(--r-sm); background: var(--surface-2) center / cover no-repeat; box-shadow: inset 0 0 0 1px var(--line); }
.cos-tile__banner { display: block; width: 100%; aspect-ratio: 1440 / 525; border-radius: var(--r-sm); }
.cos-tile__banner--plain { background: var(--surface-2); box-shadow: inset 0 0 0 1px var(--line); }
.cos-tile__art :deep(.community-name) { justify-content: center; flex-wrap: wrap; font-size: 15px; font-weight: 700; }
.cos-tile__name { font-size: 13.5px; font-weight: 600; overflow-wrap: anywhere; }
.cos-tile__motion { padding: 1px 7px; border-radius: var(--r-pill); font-size: 11px; font-weight: 600; background: var(--surface-2); color: var(--text-2); }
.cos-tile__how { font-size: 12px; color: var(--text-2); overflow-wrap: anywhere; }
</style>
