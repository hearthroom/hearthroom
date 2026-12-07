<script setup lang="ts">
/**
 * 深淺色與主題的選擇器本體：頁首的外觀彈層與使用者設定的「外觀與語言」共用這一份（settings-ia），
 * 兩邊讀寫同一個 useAppearance，在設定裡改了頁首立刻跟著變。
 * roomy：設定頁用，觸控目標放大到 44 高。badge：接在「外觀」標籤後面的標記（設定頁放「此裝置」）。
 */
import { computed, useId } from "vue";
import { festiveOn, MODES, ownsTheme, THEMES, THEMES_XMAS, useAppearance, type Skin } from "@/lib/appearance";
import { track } from "@/lib/track";

defineProps<{ roomy?: boolean }>();
const { mode, theme, resolvedMode, setMode, setTheme, skin, setSkin, fx, setFx } = useAppearance();
const modeLabel = useId();
const themeLabel = useId();
const xmasLabel = useId();
/**
 * 聖誕主題：擁有的可以選（靜態或動態版其一就算）。活動期間沒擁有的也列出來，鎖著並寫明通行證哪一級解鎖；
 * 活動沒開或收起之後只列擁有的，一套都沒有就整排不出現。
 */
const xmasRow = computed(() => THEMES_XMAS
  .map((t) => ({ ...t, owned: ownsTheme(t.key) || ownsTheme(`${t.key}_a`) }))
  .filter((t) => t.owned || festiveOn()));
/** 擁有現在這套的動態版，才有動效開關 */
const fxOwned = computed(() => !!skin.value && ownsTheme(`theme_xmas_${skin.value}_a`));
function pickSkin(id: Skin) {
  setSkin(id);
  track("appearance", { detail: "skin", subject: id });
}
</script>

<template>
  <div class="ap-controls" :class="{ 'ap-controls--roomy': roomy }">
    <p :id="modeLabel" class="ap__label">{{ $t("appearance.title") }}<slot name="badge" /></p>
    <div class="seg ap__modes" role="radiogroup" :aria-labelledby="modeLabel" :aria-disabled="skin ? 'true' : undefined">
      <button v-for="m in MODES" :key="m" type="button" class="seg__item" :class="{ 'seg__item--on': !skin && mode === m }" role="radio" :aria-checked="!skin && mode === m" :disabled="!!skin" @click="setMode(m); track('appearance', { detail: 'mode', subject: m })">
        {{ $t(`appearance.mode.${m}`) }}
      </button>
    </div>
    <p v-if="skin" class="ap__hint">{{ $t("appearance.xmas.darkOnly") }}</p>

    <p :id="themeLabel" class="ap__label">{{ $t("appearance.theme") }}</p>
    <div class="ap__themes" role="radiogroup" :aria-labelledby="themeLabel">
      <button
        v-for="t in THEMES"
        :key="t.id"
        type="button"
        class="ap__swatch"
        :class="{ 'is-on': !skin && theme === t.id }"
        :style="{ '--sw': resolvedMode === 'dark' ? t.swatchDark : t.swatch }"
        :data-theme-id="t.id"
        role="radio"
        :aria-checked="!skin && theme === t.id"
        @click="setTheme(t.id); track('appearance', { detail: 'theme', subject: t.id })"
      >
        <span class="ap__dot" aria-hidden="true" />
        <span class="ap__name">{{ $t(`appearance.theme.${t.id}`) }}</span>
      </button>
    </div>

    <template v-if="xmasRow.length">
      <p :id="xmasLabel" class="ap__label">{{ $t("appearance.xmas") }}</p>
      <div class="ap__skins" role="radiogroup" :aria-labelledby="xmasLabel">
        <button
          v-for="t in xmasRow"
          :key="t.id"
          type="button"
          class="ap__skin"
          :class="{ 'is-on': skin === t.id, 'is-locked': !t.owned }"
          :data-skin-id="t.id"
          role="radio"
          :aria-checked="skin === t.id"
          :aria-disabled="t.owned ? undefined : 'true'"
          @click="t.owned && pickSkin(t.id)"
        >
          <span class="ap__kv" :style="{ backgroundImage: `url(/skins/xmas/${t.id}/bg.webp)` }" aria-hidden="true">
            <svg v-if="!t.owned" viewBox="0 0 16 16"><path d="M5 7V5a3 3 0 0 1 6 0v2M4 7h8v6H4z" /></svg>
          </span>
          <span class="ap__name">{{ $t(`appearance.xmas.${t.id}`) }}</span>
          <small v-if="!t.owned" class="ap__lock">{{ $t(`appearance.xmas.lock.${t.source.row === "free" ? "free" : "basic"}`, { n: t.source.level }) }}</small>
        </button>
      </div>
      <label v-if="fxOwned" class="ap__row">
        <span>{{ $t("appearance.xmas.fx") }}</span>
        <input type="checkbox" class="ap__switch" role="switch" :checked="fx" @change="setFx(($event.target as HTMLInputElement).checked)" />
      </label>
    </template>
  </div>
</template>

<style scoped>
.ap__label { display: flex; align-items: center; gap: var(--s-2); margin: 0 0 6px; padding: 0 2px; font-size: 11.5px; font-weight: 600; color: var(--text-3); }
.ap__modes + .ap__label { margin-top: 14px; }
.ap__modes { display: flex; width: 100%; }
.ap__modes .seg__item { flex: 1; padding: 0 6px; }

.ap__themes { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
.ap__swatch {
  display: grid; justify-items: center; gap: 5px;
  padding: 8px 4px 6px;
  background: transparent; border: 0; border-radius: var(--r-sm);
  font-size: 11px; color: var(--text-2); cursor: pointer;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.ap__swatch:hover { background: var(--surface-2); color: var(--text); }
.ap__swatch.is-on { color: var(--text); font-weight: 600; }
.ap__dot {
  width: 22px; height: 22px; border-radius: var(--r-pill);
  background: var(--sw);
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.25);
  transition: transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.ap__swatch:hover .ap__dot { transform: scale(1.08); }
/* 選中的那顆：外圈一道跟底色同色的縫，再一圈自己的顏色 */
.ap__swatch.is-on .ap__dot { box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--sw); }
.ap__name { max-width: 100%; text-align: center; line-height: 1.2; overflow-wrap: anywhere; }
.ap__hint { margin: 6px 2px 0; font-size: 11.5px; color: var(--text-3); }
.ap__themes + .ap__label, .ap__hint + .ap__label { margin-top: 14px; }

/* 聖誕主題：一格一張暗底小圖，選中的外圈金邊；鎖著的半透明、下面寫哪一級解鎖 */
.ap__skins { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.ap__skin {
  display: grid; justify-items: center; gap: 4px; padding: 6px 4px;
  background: transparent; border: 0; border-radius: var(--r-sm);
  font-size: 11px; color: var(--text-2); cursor: pointer;
}
.ap__skin:hover:not(.is-locked) { background: var(--surface-2); color: var(--text); }
.ap__skin.is-on { color: var(--text); font-weight: 600; }
.ap__skin.is-locked { cursor: default; }
.ap__kv {
  position: relative; display: grid; place-items: center; width: 100%; aspect-ratio: 16 / 10; border-radius: 6px;
  background: center / cover no-repeat; box-shadow: inset 0 0 0 1px var(--line);
}
.ap__skin.is-on .ap__kv { box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--accent); }
.ap__skin.is-locked .ap__kv { opacity: 0.55; }
.ap__kv svg { width: 14px; height: 14px; fill: none; stroke: #fff; stroke-width: 1.5; stroke-linejoin: round; }
.ap__lock { font-size: 10.5px; color: var(--text-3); white-space: nowrap; }
.ap__row {
  display: flex; align-items: center; justify-content: space-between; gap: var(--s-3);
  margin-top: 10px; padding: 8px 2px 0; box-shadow: 0 -1px 0 var(--line); font-size: 12.5px; color: var(--text-2); cursor: pointer;
}
.ap__switch {
  appearance: none; position: relative; flex: none; width: 36px; height: 22px; margin: 0; border-radius: var(--r-pill);
  background: var(--border-strong); cursor: pointer; transition: background var(--dur) var(--ease);
}
.ap__switch::after {
  content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%;
  background: #fff; transition: transform var(--dur) var(--ease);
}
.ap__switch:checked { background: var(--accent-btn); }
.ap__switch:checked::after { transform: translateX(14px); }

/* 觸控目標放大：手機的頁首彈層，以及設定頁（任何寬度都是 44 高的點擊區） */
@media (max-width: 480px) {
  .ap__modes .seg__item { height: 40px; }
  .ap__swatch { padding: 10px 4px 8px; font-size: 12px; }
  .ap__dot { width: 28px; height: 28px; }
}
.ap-controls--roomy .ap__label { font-size: 12px; font-weight: 500; }
.ap-controls--roomy .ap__modes .seg__item { height: 40px; }
.ap-controls--roomy .ap__swatch { min-height: 44px; padding: 10px 4px 8px; font-size: 12px; }
.ap-controls--roomy .ap__dot { width: 28px; height: 28px; }
.ap-controls--roomy .ap__skin { min-height: 44px; font-size: 12px; }
</style>
