<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { wrapTab } from "@/lib/focus-trap";
import { REPORT_REASONS, reportComponent, type ComponentReportReason } from "@/lib/games";
import { loginPath } from "@/lib/login-return";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";

/**
 * 檢舉組件（社群源與其他源才有）。四個原因對應文案槽 r1–r4；補充說明選填。
 * 沒登入的人按「送出」改去登入，登入後回到這一頁。送出成功顯示「已收到」，由頁面把按鈕改成「已檢舉」。
 */
const props = defineProps<{ component: string; source: string; version: string }>();
const emit = defineEmits<{ sent: []; close: [] }>();
const SLOT: Record<ComponentReportReason, string> = { rating: "r1", malicious: "r2", copyright: "r3", other: "r4" };

const session = useSession();
const route = useRoute();
const router = useRouter();
const { lp } = useLocalePath();
const reason = ref<ComponentReportReason | null>(null);
const note = ref("");
const busy = ref(false);
const done = ref(false);
const error = ref("");
const box = ref<HTMLElement | null>(null);
const doneClose = ref<HTMLButtonElement | null>(null);
let opener: HTMLElement | null = null;
const canSend = computed(() => !!reason.value && !busy.value);

async function send() {
  if (!reason.value || busy.value) return;
  if (!session.me) { emit("close"); void router.push(lp(loginPath(route.fullPath))); return; }
  busy.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) return;
    await reportComponent({ component: props.component, source: props.source, version: props.version, reason: reason.value, note: note.value.trim() || undefined }, token);
    done.value = true;
    emit("sent");
    // 送出鈕跟著表單一起換掉：焦點移到「關閉」，不然掉到 body，Esc 與 Tab 循環都失效
    await nextTick();
    doneClose.value?.focus();
  } catch (err) {
    error.value = err instanceof Error ? err.message : "";
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  if (document.activeElement instanceof HTMLElement) opener = document.activeElement;
  box.value?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
});
onBeforeUnmount(() => opener?.focus());
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @click.self="emit('close')">
      <section ref="box" class="modal panel" role="dialog" aria-modal="true" aria-labelledby="creport-title"
        @keydown.esc.prevent.stop="emit('close')" @keydown.tab="wrapTab($event, box)">
        <h2 id="creport-title" class="modal__title">{{ $t("games.cp.report.title") }}</h2>
        <template v-if="done">
          <p class="creport__done" role="status">{{ $t("games.cp.report.done") }}</p>
          <div class="modal__actions"><button ref="doneClose" type="button" class="btn btn--primary" @click="emit('close')">{{ $t("dialog.close") }}</button></div>
        </template>
        <template v-else>
          <div class="visibility-options" role="radiogroup" :aria-labelledby="'creport-title'">
            <label v-for="r in REPORT_REASONS" :key="r" class="visibility-option" :class="{ 'visibility-option--selected': reason === r }">
              <input v-model="reason" type="radio" name="creport-reason" :value="r" />
              <span class="visibility-option__body"><span class="visibility-option__title">{{ $t(`games.cp.report.${SLOT[r]}`) }}</span></span>
            </label>
          </div>
          <textarea v-model="note" autocomplete="off" class="input" rows="3" maxlength="500" :placeholder="$t('games.cp.report.note')" :aria-label="$t('games.cp.report.note')" />
          <p v-if="error" class="creport__err" role="alert">{{ error }}</p>
          <div class="modal__actions">
            <button type="button" class="btn" @click="emit('close')">{{ $t("games.cp.report.cancel") }}</button>
            <button type="button" class="btn btn--primary" :disabled="!canSend" :aria-busy="busy || undefined" @click="send">{{ $t("games.cp.report.submit") }}</button>
          </div>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.modal__title { margin: 0; overflow-wrap: anywhere; }
.creport__done { margin: 0; font-size: 14px; color: var(--text-2); }
.creport__err { margin: 0; font-size: 13px; color: var(--danger); overflow-wrap: anywhere; }
</style>
