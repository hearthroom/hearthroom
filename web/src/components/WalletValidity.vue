<script setup lang="ts">
import { ref, useId } from "vue";

defineProps<{ hasExpiries: boolean }>();
const emit = defineEmits<{ showExpiries: [] }>();

const open = ref(false);
const headingId = useId();
const contentId = useId();
</script>

<template>
  <section class="panel validity" :aria-labelledby="headingId" data-testid="wallet-validity">
    <div class="validity__head">
      <div class="validity__intro">
        <h2 :id="headingId">{{ $t("wallet.validity.title") }}</h2>
        <p>{{ $t("wallet.validity.summary") }}</p>
      </div>
      <button
        type="button"
        class="btn btn--ghost btn--sm validity__toggle"
        :aria-controls="contentId"
        :aria-expanded="open"
        @click="open = !open"
      >
        {{ open ? $t("wallet.validity.hide") : $t("wallet.validity.show") }}
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
    </div>

    <div :id="contentId" :hidden="!open" class="validity__columns">
      <div class="validity__column">
        <h3>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12c2.2-3 3.3-4.5 5.5-4.5a4.5 4.5 0 0 1 0 9c-2.2 0-3.3-1.5-5.5-4.5s-3.3-4.5-5.5-4.5a4.5 4.5 0 0 0 0 9c2.2 0 3.3-1.5 5.5-4.5Z" /></svg>
          {{ $t("wallet.validity.perm.title") }}
        </h3>
        <p>{{ $t("wallet.validity.perm.def") }}</p>
        <ul class="validity__list">
          <li>
            <strong>{{ $t("wallet.validity.perm.purchased.name") }}</strong>
            <p>{{ $t("wallet.validity.perm.purchased.rule") }}</p>
          </li>
          <li>
            <strong>{{ $t("wallet.validity.perm.dailyClaimed.name") }}</strong>
            <p>{{ $t("wallet.validity.perm.dailyClaimed.rule") }}</p>
          </li>
          <li>
            <strong>{{ $t("wallet.validity.perm.grants.name") }}</strong>
            <p>{{ $t("wallet.validity.perm.grants.rule") }}</p>
          </li>
        </ul>
      </div>
      <div class="validity__column">
        <h3>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
          {{ $t("wallet.validity.exp.title") }}
        </h3>
        <p>{{ $t("wallet.validity.exp.def") }}</p>
        <ul class="validity__list">
          <li>
            <div class="validity__daily">
              <strong>{{ $t("wallet.validity.exp.dailyUnclaimed.name") }}</strong>
              <span class="validity__tag">{{ $t("wallet.validity.exp.dailyUnclaimed.tag") }}</span>
            </div>
            <p>{{ $t("wallet.validity.exp.dailyUnclaimed.rule") }}</p>
          </li>
          <li>
            <strong>{{ $t("wallet.validity.exp.timedGrants.name") }}</strong>
            <p>{{ $t("wallet.validity.exp.timedGrants.rule") }}</p>
          </li>
        </ul>
        <button v-if="hasExpiries" type="button" class="link validity__detail" @click="emit('showExpiries')">
          {{ $t("wallet.validity.detail") }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.validity { padding: var(--s-4) var(--s-5); overflow-wrap: anywhere; }
.validity__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-3); }
.validity__intro { flex: 1 1 32ch; min-inline-size: 0; }
.validity h2, .validity h3, .validity p { margin: 0; }
.validity h2 { font-size: 15px; font-weight: 600; }
.validity p { color: var(--text-2); font-size: 12px; line-height: 1.5; }
.validity__intro p { margin-top: var(--s-1); font-size: 13px; }
.validity svg { fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.validity__toggle svg { width: 14px; height: 14px; transition: transform var(--dur) var(--ease); }
.validity__toggle[aria-expanded="true"] svg { transform: rotate(180deg); }

.validity__columns:not([hidden]) {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--s-6);
  margin-top: var(--s-4);
  border-top: 1px solid var(--line);
  padding-top: var(--s-4);
}
.validity__column + .validity__column { border-inline-start: 1px solid var(--line); padding-inline-start: var(--s-6); }
.validity h3 { display: flex; align-items: center; gap: var(--s-2); font-size: 14px; font-weight: 600; }
.validity h3 svg { width: 18px; height: 18px; flex: none; color: var(--text-2); }
.validity h3 + p { margin-top: var(--s-1); }
.validity__list { list-style: none; padding: 0; margin: var(--s-1) 0 0; }
.validity__list li { padding-block: 10px; }
.validity__list li + li { border-top: 1px solid var(--line); }
.validity__list strong { font-size: 14px; font-weight: 600; }
.validity__daily { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--s-1) var(--s-2); }
.validity__tag {
  display: inline-flex;
  align-items: center;
  padding-inline: var(--s-2);
  min-height: 22px;
  border-radius: var(--r-pill);
  background: var(--surface-2);
  color: var(--warning-text);
  font-size: 12px;
  font-weight: 600;
}
.validity__detail {
  padding: 0;
  min-height: var(--h-sm);
  border: 0;
  background: none;
  color: var(--accent-text);
  font: inherit;
  font-size: 13px;
  text-align: start;
  cursor: pointer;
}
.validity__detail:hover { color: var(--accent-text); }
.validity:lang(ko) { word-break: keep-all; }
.validity:lang(ja) { word-break: auto-phrase; }

@media (max-width: 759px) {
  .validity { padding: var(--s-4); }
  .validity__columns:not([hidden]) { grid-template-columns: minmax(0, 1fr); gap: var(--s-4); }
  .validity__column + .validity__column {
    border-inline-start: 0;
    border-top: 1px solid var(--line);
    padding-inline-start: 0;
    padding-top: var(--s-4);
  }
}
@media (pointer: coarse) {
  .validity__toggle, .validity__detail { position: relative; }
  .validity__toggle::after, .validity__detail::after { content: ""; position: absolute; inset: -7px 0; }
}
@media (prefers-reduced-motion: reduce) {
  .validity__toggle svg { transition: none; }
}
</style>
