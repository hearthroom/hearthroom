<script setup lang="ts">
import { componentPath, platformSourceOf } from "@/lib/games";
import { useComponentsMessages } from "@/lib/games-messages";
import { useLocalePath } from "@/lib/use-locale";
import type { UsedComponent } from "@/lib/types";

/**
 * 卡片頁右欄的「使用的組件」（ui.md §4.4）：作者宣告、而且對得上官方源或社群源上架版本的組件，
 * 一列一個，點進組件頁。其他源的組件不列（那是作者自己的倉庫，平台不替它背書）。
 */
defineProps<{ items: UsedComponent[] }>();
const { lp } = useLocalePath();
const ready = useComponentsMessages();
const sourceKey = (id: string) => `games.src.${platformSourceOf(id)}`;
</script>

<template>
  <section v-if="ready" class="panel used" aria-labelledby="used-h">
    <h2 id="used-h" class="used__title">{{ $t("games.card.comp.title") }}</h2>
    <p class="used__note">{{ $t("games.card.comp.note") }}</p>
    <ul class="used__list">
      <li v-for="c in items" :key="c.id">
        <RouterLink class="crow" :to="lp(componentPath({ id: c.id, source: { kind: platformSourceOf(c.id) } }))">
          <span class="crow__cover"><img v-if="c.cover" :src="c.cover" alt="" loading="lazy" decoding="async" /></span>
          <span class="crow__t"><b>{{ c.title }}</b><span>v{{ c.version }} · {{ $t(sourceKey(c.id)) }}</span></span>
          <svg class="crow__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
        </RouterLink>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.used { display: grid; gap: var(--s-1); padding: var(--s-4); }
.used__title { margin: 0; font-size: 15px; font-weight: 600; }
.used__note { margin: 0 0 var(--s-1); font-size: 12px; color: var(--text-3); overflow-wrap: anywhere; }
.used__list { margin: 0 calc(-1 * var(--s-2)); padding: 0; list-style: none; }
.used__list li + li { border-top: 1px solid var(--line); }
.crow { display: grid; grid-template-columns: 56px minmax(0, 1fr) auto; align-items: center; gap: var(--s-3); min-height: 44px; padding: 10px var(--s-2); border-radius: var(--r-sm); color: var(--text); text-decoration: none; }
.crow:hover { background: var(--surface-2); }
.crow__cover { position: relative; width: 56px; aspect-ratio: 16 / 9; border-radius: 6px; overflow: hidden; background: var(--surface-2); }
.crow__cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.crow__t { display: grid; gap: 2px; min-width: 0; }
.crow__t b { font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.crow__t span { font-size: 12px; color: var(--text-3); }
.crow__chev { width: 16px; height: 16px; color: var(--text-3); }
:lang(ko) .used__note { word-break: keep-all; }
</style>
