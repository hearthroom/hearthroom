<script setup lang="ts">
/**
 * 外觀頁右側：個人頁頭部與一則留言的即時預覽，加上「公開我的外觀」開關。
 * 公開關著時預覽標「只有你看得到」：別人看到的是一般外觀。
 */
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import CommunityName from "@/components/CommunityName.vue";
import CosmeticBanner from "@/components/CosmeticBanner.vue";
import type { EffectiveAppearance } from "@/lib/community-appearance";

defineProps<{ look: EffectiveAppearance; name: string; handle?: string; src?: string; supporter?: boolean; busy?: boolean }>();
const open = defineModel<boolean>("public", { required: true });
</script>

<template>
  <aside class="style-preview">
    <section class="panel style-preview__box" :aria-label="$t('style.preview')">
      <p class="style-preview__label">{{ $t("style.preview") }}<span v-if="!open" class="style-preview__private">{{ $t("style.onlyYou") }}</span></p>
      <div class="style-preview__head">
        <CosmeticBanner v-if="look.banner" :item="look.banner" class="style-preview__banner" />
        <CommunityAvatar :src="src" :name="name" :appearance="look" class="style-preview__face" />
        <span class="style-preview__name"><CommunityName :name="name" :appearance="look" :supporter="supporter" /></span>
        <span v-if="handle" class="subtle">@{{ handle }}</span>
      </div>
      <div class="style-preview__comment">
        <CommunityAvatar :src="src" :name="name" :appearance="look" class="style-preview__small" />
        <div>
          <p class="style-preview__meta"><CommunityName :name="name" :appearance="look" :supporter="supporter" /><span class="subtle">{{ $t("time.justNow") }}</span></p>
          <p class="style-preview__text">{{ $t("style.previewComment") }}</p>
        </div>
      </div>
    </section>
    <section class="panel style-preview__box">
      <label class="style-preview__switch">
        <span>{{ $t("style.public") }}</span>
        <input v-model="open" type="checkbox" role="switch" class="style-preview__toggle" :disabled="busy" />
      </label>
      <p class="subtle style-preview__hint">{{ $t("style.publicHint") }}</p>
    </section>
  </aside>
</template>

<style scoped>
.style-preview { display: grid; gap: var(--s-3); align-content: start; }
@media (min-width: 981px) { .style-preview { position: sticky; top: 84px; } }
.style-preview__box { padding: var(--s-4); }
.style-preview__label { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--s-2); margin: 0 0 var(--s-3); font-size: 13px; font-weight: 600; color: var(--text-2); }
.style-preview__private { padding: 1px 8px; border-radius: var(--r-pill); font-size: 11.5px; background: var(--surface-2); color: var(--text-2); }
.style-preview__head {
  position: relative; overflow: hidden; isolation: isolate; display: grid; justify-items: center; gap: var(--s-2);
  padding: var(--s-5) var(--s-4); border-radius: var(--r-lg); background: var(--surface-2); text-align: center;
}
.style-preview__banner { position: absolute; inset: 0; z-index: -1; }
.style-preview__banner + .style-preview__face { margin-top: var(--s-6); }
.style-preview__face { width: 4.5rem; height: 4.5rem; }
.style-preview__name { max-width: 100%; font-size: 19px; font-weight: 800; }
.style-preview__name :deep(.community-name) { flex-wrap: wrap; justify-content: center; }
.style-preview__banner ~ .style-preview__name, .style-preview__banner ~ .subtle { padding: 0 var(--s-2); border-radius: var(--r-sm); background: color-mix(in srgb, var(--surface) 78%, transparent); }
.style-preview__comment { display: flex; gap: var(--s-3); padding-top: var(--s-4); min-width: 0; }
.style-preview__comment > div { min-width: 0; }
.style-preview__small { width: 2.25rem; height: 2.25rem; }
.style-preview__meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); margin: 0; font-weight: 600; }
.style-preview__text { margin: var(--s-1) 0 0; font-size: 13px; color: var(--text-2); }
.style-preview__switch { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); min-height: 44px; font-size: 14px; cursor: pointer; }
.style-preview__toggle {
  appearance: none; position: relative; flex: none; width: 40px; height: 24px; margin: 0; border-radius: var(--r-pill);
  background: var(--border-strong); cursor: pointer; transition: background var(--dur) var(--ease);
}
.style-preview__toggle::after { content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform var(--dur) var(--ease); }
.style-preview__toggle:checked { background: var(--accent-btn); }
.style-preview__toggle:checked::after { transform: translateX(16px); }
.style-preview__toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.style-preview__toggle:disabled { opacity: .6; cursor: progress; }
.style-preview__hint { margin: var(--s-2) 0 0; }
</style>
