<script setup lang="ts">
defineProps<{
  enabled: boolean;
  busy: boolean;
  legacyDefaultAttach?: boolean;
  ratedAboveCard: boolean;
  residentChars: number;
  packSummary?: { enabled: number; total: number };
  pendingPublication: boolean;
}>();
const emit = defineEmits<{ toggle: [boolean]; editWorld: [] }>();
</script>

<template>
  <section class="panel attach" aria-labelledby="workshop-default-attach-title">
    <div class="attach__head">
      <h3 id="workshop-default-attach-title">{{ $t("workshop.defaultAttach.title") }}</h3>
      <button class="attach__hit" type="button" role="switch" :aria-checked="enabled"
        aria-labelledby="workshop-default-attach-title" aria-describedby="workshop-default-attach-help"
        :disabled="busy" @click="emit('toggle', !enabled)">
        <span class="attach__track" aria-hidden="true"><span /></span>
      </button>
    </div>
    <p id="workshop-default-attach-help" class="muted ws-text">{{ $t(legacyDefaultAttach ? "workshop.defaultAttach.descLegacy" : "workshop.defaultAttach.desc") }}</p>
    <div v-if="enabled" class="attach__summary">
      <p>{{ residentChars ? $t("workshop.defaultAttach.resident", { chars: $n(residentChars) }) : $t("workshop.defaultAttach.keywordOnly") }}</p>
      <div class="attach__head attach__packs">
        <p v-if="packSummary?.total">{{ $t("workshop.defaultAttach.packs", { enabled: $n(packSummary.enabled), total: $n(packSummary.total) }, packSummary.total) }}</p>
        <button class="attach__link" type="button" @click="emit('editWorld')">
          {{ $t("workshop.defaultAttach.editWorld") }}
        </button>
      </div>
    </div>
    <p v-if="enabled && ratedAboveCard" class="notice">{{ $t("workshop.defaultAttach.ageHint") }}</p>
    <p v-if="pendingPublication" class="muted">{{ $t("workshop.defaultAttach.pendingPublish") }}</p>
  </section>
</template>

<style scoped>
.attach { display: grid; gap: var(--s-2); padding: var(--s-4); }
.attach p, .attach h3 { margin: 0; }
.attach__head { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); }
.attach__hit { display: grid; place-items: center; flex: 0 0 var(--h-lg); min-height: var(--h-lg); padding: 0; background: transparent; border: 0; cursor: pointer; }
.attach__track { display: flex; align-items: center; width: var(--h-md); height: 20px; padding: 2px; border-radius: var(--r-pill); background: var(--border-strong); }
.attach__track > span { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--surface); }
.attach__hit[aria-checked="true"] .attach__track { justify-content: flex-end; background: var(--accent-btn); }
.attach__hit[aria-checked="true"] .attach__track > span { background: var(--on-accent); }
.attach__hit:disabled { cursor: not-allowed; opacity: .45; }
.attach__summary { display: grid; gap: var(--s-2); background: var(--surface-2); border-radius: var(--r-md); padding: var(--s-3); }
.attach__packs { flex-wrap: wrap; }
.attach__link { min-height: var(--h-lg); padding: 0; border: 0; background: transparent; color: var(--accent-text); text-decoration: underline; text-underline-offset: .2em; text-align: start; cursor: pointer; }
</style>
