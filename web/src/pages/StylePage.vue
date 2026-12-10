<script setup lang="ts">
/**
 * 外觀頁（衣櫃）：六個類別，每類列出目錄裡的裝扮，分「聖誕星 2026」與「贊助」兩組；右邊即時預覽。
 * 點一件就換上並存檔，存不了就退回原本的並說明。擁有的永久可戴，跟 XMAS2026 開關無關；
 * 沒擁有的聖誕裝扮只在活動期間（預覽模式下只有內部帳號）列出來並寫怎麼拿，平常只列擁有的。
 */
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import SlotTabs from "@/components/style/SlotTabs.vue";
import CosmeticGrid from "@/components/style/CosmeticGrid.vue";
import StylePreview from "@/components/style/StylePreview.vue";
import { clearNameCards } from "@/components/NameCard.vue";
import { useSession } from "@/lib/session";
import { pageTitle } from "@/lib/i18n";
import { communityRequest, type CommunityView } from "@/lib/community";
import { clearAppearanceCache, skinOf, type AppearancePreferences, type EffectiveAppearance } from "@/lib/community-appearance";
import { festiveOn, ownsTheme, useAppearance } from "@/lib/appearance";
import { COSMETICS, cosmetic, type Slot } from "../../../shared/cosmetics";

type Prefs = Required<AppearancePreferences>;
type Equip = Exclude<Slot, "pet">;
const FIELD: Record<Equip, keyof Prefs> = { theme: "theme", frame: "frame", avatar: "avatar", banner: "banner", name: "nameStyle", tag: "tag" };
const SLOTS = Object.keys(FIELD) as Equip[];

const { t } = useI18n();
const route = useRoute();
const session = useSession();
const { setSkin, setFx } = useAppearance();
const view = ref<CommunityView | null>(null);
const failed = ref(false), busy = ref(false), error = ref("");
const slot = ref<Equip>(SLOTS.includes(route.query.slot as Equip) ? (route.query.slot as Equip) : "theme");
const draft = reactive<Prefs>({ avatarSource: "site", nameStyle: "none", frame: "none", avatar: "none", banner: "none", tag: "none", theme: "none", publicAppearance: false });

const appearance = computed(() => view.value?.appearance);
const supporter = computed(() => !!appearance.value?.supporter.active);
const linked = computed(() => !!view.value?.link && view.value.link.state !== "cleanup");
const owns = (key: string) => !!appearance.value?.owned?.includes(key);
/** 預覽模式下內部帳號可以試穿沒擁有的網站主題：只套在這台裝置，不存檔 */
const trial = (key: string) => cosmetic(key)?.slot === "theme" && !owns(key) && ownsTheme(key);
/** 這一件現在能不能戴：贊助的看 Discord 助力，聖誕的看擁有 */
const usable = (value: string) => value === "none" || (value.startsWith("src:") ? linked.value
  : value === "discord" || cosmetic(value)?.series === "sponsor" ? supporter.value : owns(value));

/**
 * 跟服務端投影一樣的算法：贊助的只在助力期間顯示，Discord 裝飾抓不到時改畫爐火框。
 * shown：格子裡要畫出來的那一件，鎖著也照畫，讓人看得到戴上的樣子。
 */
function lookOf(p: Prefs, shown?: string): EffectiveAppearance {
  const a = appearance.value?.available ?? {};
  const decoration = (p.avatarSource === "guild" ? a.guildDecoration : undefined) ?? a.discordDecoration ?? null;
  const worn = (v: string) => v !== "none" && (v === shown || usable(v));
  const look: EffectiveAppearance = {
    avatarUrl: p.avatarSource === "site" ? null : p.avatarSource === "guild" ? (a.guildAvatar ?? a.discordAvatar ?? null) : (a.discordAvatar ?? null),
    decorationUrl: p.frame === "discord" && worn("discord") ? decoration : null,
    nameStyle: worn(p.nameStyle) ? p.nameStyle : "none",
    frame: p.frame === "discord" ? (worn("discord") ? (decoration ? "discord" : "hearth") : "none") : worn(p.frame) ? p.frame : "none",
  };
  for (const f of ["avatar", "banner", "tag", "theme"] as const) if (worn(p[f])) look[f] = p[f];
  return look;
}
const look = computed(() => lookOf(draft));

/** 每一格要換上的欄位：頭像分頁另有「來源」三格（本站、Discord、社群專用） */
function change(s: Equip, value: string): Partial<Prefs> {
  if (s !== "avatar") return { [FIELD[s]]: value };
  if (value === "none") return { avatar: "none", avatarSource: "site" };
  if (value.startsWith("src:")) return { avatar: "none", avatarSource: value.slice(4) as Prefs["avatarSource"] };
  return { avatar: value };
}
const lookFor = (value: string) => lookOf({ ...draft, ...change(slot.value, value) }, value);
const worn = computed(() => slot.value === "avatar" && draft.avatar === "none" && draft.avatarSource !== "site" ? `src:${draft.avatarSource}` : draft[FIELD[slot.value]] as string);

const groups = computed(() => {
  const s = slot.value;
  const tiles = (values: string[]) => values.map((value) => ({ value, owned: usable(value), trial: trial(value) }));
  const xmas = COSMETICS.filter((c) => c.slot === s && c.series === "xmas2026" && (owns(c.key) || festiveOn())).map((c) => c.key);
  const sponsor = [...COSMETICS.filter((c) => c.slot === s && c.series === "sponsor").map((c) => c.key), ...(s === "frame" && linked.value ? ["discord"] : [])];
  return [
    { id: "base", items: tiles(["none"]) },
    { id: "discord", items: tiles(s === "avatar" && linked.value ? ["src:discord", "src:guild"] : []) },
    { id: "xmas2026", items: tiles(xmas) },
    { id: "sponsor", items: tiles(sponsor) },
  ].filter((g) => g.items.length);
});

/** quiet：存檔失敗後重讀最新狀態（例如助力剛到期），讀不到也不蓋掉整頁 */
async function load(quiet = false) {
  if (!quiet) failed.value = false;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    view.value = await communityRequest<CommunityView>("/me/community", token);
    if (view.value.appearance) Object.assign(draft, view.value.appearance.preferences);
  } catch {
    if (!quiet) failed.value = true;
  }
}
/** 網站主題套到這台裝置：動態版開落雪與彩燈，靜態版關掉 */
function applyTheme(key: string) {
  setSkin((skinOf(key) as Parameters<typeof setSkin>[0]) ?? null);
  if (key !== "none") setFx(cosmetic(key)?.motion === "animated");
}
/** 戴著的主題再點一次、或預覽試穿：只在這台裝置套用，不存檔 */
function pick(value: string) {
  if (slot.value === "theme" && (value === worn.value || trial(value))) return applyTheme(value);
  if (value !== worn.value) void save(change(slot.value, value));
}
/** 先換上（預覽立刻跟著變）再存；存不了就整份退回 */
async function save(patch: Partial<Prefs>) {
  if (busy.value) return;
  const before = { ...draft };
  Object.assign(draft, patch);
  busy.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    view.value = await communityRequest<CommunityView>("/me/community/appearance", token, "PATCH", { ...draft });
    if (view.value.appearance) Object.assign(draft, view.value.appearance.preferences);
    clearAppearanceCache(session.profile?.handle);
    clearNameCards();
    if ("theme" in patch) applyTheme(draft.theme);
  } catch (e) {
    Object.assign(draft, before);
    error.value = e instanceof Error ? e.message : t("community.failed");
    await load(true);
  } finally {
    busy.value = false;
  }
}
const publicLook = computed({ get: () => draft.publicAppearance, set: (on: boolean) => void save({ publicAppearance: on }) });

onMounted(() => {
  document.title = pageTitle(t("style.title"));
  void load();
});
</script>

<template>
  <div v-if="session.me" class="page style-page">
    <h1 class="display style-page__title">{{ $t("style.title") }}</h1>
    <p class="muted style-page__lead">{{ $t("style.lead") }}</p>
    <p v-if="failed" class="notice notice--error" role="alert">{{ $t("community.failed") }} <button type="button" class="btn btn--sm" @click="load()">{{ $t("linked.retry") }}</button></p>
    <p v-else-if="!view" class="muted" role="status">{{ $t("state.loading") }}</p>
    <p v-else-if="!view.enabled || !appearance" class="notice" role="status">{{ $t("community.unavailable") }}</p>
    <div v-else class="style-page__body">
      <div class="style-page__main">
        <SlotTabs v-model="slot" />
        <p v-if="appearance.supporter.stale" role="status" class="notice">{{ $t("communityAppearance.stale") }}</p>
        <p v-if="error" role="alert" class="notice notice--error">{{ error }}</p>
        <div id="style-panel" role="tabpanel" :aria-labelledby="`style-tab-${slot}`" :aria-busy="busy">
          <section v-for="group in groups" :key="group.id" class="style-page__group">
            <div v-if="group.id !== 'base'" class="style-page__sec">
              <h2>{{ $t(`style.group.${group.id}`) }}</h2>
              <span v-if="group.id === 'xmas2026'" class="subtle">{{ $t("style.group.xmas2026Note") }}</span>
            </div>
            <CosmeticGrid :slot="slot" :items="group.items" :worn="worn" :name="session.displayName" :src="session.avatarUrl" :busy="busy" :look-for="lookFor" @pick="pick" />
          </section>
        </div>
      </div>
      <StylePreview v-model:public="publicLook" :look="look" :name="session.displayName" :handle="session.profile?.handle" :src="session.avatarUrl" :supporter="supporter" :busy="busy" />
    </div>
  </div>
</template>

<style scoped>
.style-page { max-width: 1240px; }
.style-page__title { margin: 0 0 var(--s-1); font-size: 26px; }
.style-page__lead { margin: 0 0 var(--s-4); }
.style-page__body { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: var(--s-5); align-items: start; }
@media (max-width: 980px) { .style-page__body { grid-template-columns: minmax(0, 1fr); } }
.style-page__main { display: grid; gap: var(--s-3); min-width: 0; }
.style-page__group + .style-page__group { margin-top: var(--s-2); }
.style-page__sec { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--s-2) var(--s-3); margin: var(--s-4) 0 var(--s-3); }
.style-page__sec h2 { margin: 0; font-size: 15px; }
</style>
