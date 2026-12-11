<script setup lang="ts">
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useSession } from "@/lib/session";
import { communityRequest } from "@/lib/community";
import { REPORT_QUEUE_API } from "@/lib/card-reports";

const { t } = useI18n();
const session = useSession();
const hours = ref<{ minor: number | string; other: number | string }>({ minor: "", other: "" });
const editable = ref(false);
const saving = ref(false);
const error = ref("");
const done = ref(false);
let generation = 0;
let operation: { signature: string; id: string } | null = null;
type Settings = { hours: { minor: number; other: number }; canEdit: boolean };
async function token() {
  const access = await session.accessToken();
  if (!access) throw new Error("session required");
  return access;
}
async function load() {
  const run = ++generation;
  try {
    const data = await communityRequest<Settings>(REPORT_QUEUE_API + "/settings", await token());
    if (run === generation) { hours.value = data.hours; editable.value = data.canEdit; }
  } catch {
    if (run === generation) error.value = t("cardReports.queueFailed");
  }
}
watch(() => session.me?.accountNumId, () => {
  hours.value = { minor: "", other: "" };
  editable.value = false;
  error.value = "";
  done.value = false;
  void load();
}, { immediate: true });

async function save() {
  if (saving.value || !editable.value) return;
  done.value = false;
  error.value = "";
  const minor = Number(hours.value.minor), other = Number(hours.value.other);
  if ([minor, other].some(value => !Number.isInteger(value) || value < 1 || value > 720)) {
    error.value = t("cardReports.slaRange", { min: 1, max: 720 });
    return;
  }
  const signature = JSON.stringify([minor, other]);
  if (operation?.signature !== signature) operation = { signature, id: crypto.randomUUID() };
  const run = generation;
  saving.value = true;
  try {
    const data = await communityRequest<Settings>(REPORT_QUEUE_API + "/settings", await token(), "PUT", { minor, other, operationId: operation.id });
    if (run === generation) { hours.value = data.hours; done.value = true; operation = null; }
  } catch {
    if (run === generation) error.value = t("cardReports.saveSlaFailed");
  } finally { saving.value = false; }
}
</script>

<template>
  <form class="panel report-settings" @submit.prevent="save">
    <h2>{{ t("cardReports.sla") }}</h2>
    <p class="subtle">{{ t("cardReports.slaHint") }}</p>
    <label v-for="key in ['minor', 'other'] as const" :key="key">
      {{ t(key === 'minor' ? "cardReports.priority" : "cardReports.otherSla") }}
      <span><input v-model="hours[key]" class="input" type="number" min="1" max="720" step="1" :disabled="!editable || saving" required /> {{ t("cardReports.hours") }}</span>
    </label>
    <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>
    <p v-if="done" class="notice" role="status">{{ t("cardReports.savedSla") }}</p>
    <button v-if="editable" class="btn btn--primary" type="submit" :disabled="saving">{{ t("cardReports.saveSla") }}</button>
  </form>
</template>

<style scoped>
.report-settings { display: grid; gap: var(--s-2); padding: var(--s-4); }
.report-settings h2, .report-settings p { margin: 0; }
.report-settings label { display: grid; gap: var(--s-1); }
.report-settings input { width: 6rem; }
.report-settings button { justify-self: start; }
</style>
