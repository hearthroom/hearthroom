<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import { adultTagsVisible, needsAdultConsent, saveAdult } from "@/lib/adult-consent";
import { adultIntentAt, forgetAdultIntent } from "@/lib/adult-intent";
import { adultUnavailable } from "@/lib/country-region";
import { safeReturnTo } from "@/lib/login-return";
import { useSession } from "@/lib/session";
import AdultConsentDialog from "./AdultConsentDialog.vue";

const route = useRoute();
const session = useSession();
const { t } = useI18n();
const asking = ref(false);
const notice = ref("");
const failed = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;

function toast(message: string, isError = false) {
  failed.value = isError;
  notice.value = message;
  clearTimeout(timer);
  timer = setTimeout(() => { notice.value = ""; }, 6000);
}
onBeforeUnmount(() => clearTimeout(timer));

function close() {
  asking.value = false;
  forgetAdultIntent();
}
function done() {
  close();
  toast(t("adultLogin.enabled"));
}

watch(() => [route.fullPath, session.ready, session.me?.accountNumId, session.profile] as const, async ([path, ready, account, profile], previous) => {
  if (previous && (previous[0] !== path || previous[2] !== account)) asking.value = false;
  if (!route.matched.length) return;
  const intent = adultIntentAt(path, Date.now(), {
    ...(route.meta.adultLogin === "login" ? { loginReturn: safeReturnTo(route.query.returnTo) } : {}),
    callback: route.meta.adultLogin === "callback",
  });
  if (intent !== "return" || !ready || session.restoreError || (account !== undefined && !profile)) return;
  if (account === undefined || adultUnavailable(profile) || adultTagsVisible(session)) {
    forgetAdultIntent();
    return;
  }
  if (needsAdultConsent(profile)) {
    asking.value = true;
    return;
  }
  forgetAdultIntent();
  try {
    await saveAdult(session, { showNsfw: true });
    if (route.fullPath === path && session.me?.accountNumId === account) toast(t("adultLogin.enabled"));
  } catch (err) {
    if (route.fullPath === path && session.me?.accountNumId === account) toast(err instanceof Error ? err.message : t("state.saveFailed"), true);
  }
}, { immediate: true });
</script>

<template>
  <AdultConsentDialog v-if="asking" @close="close" @submit="forgetAdultIntent" @done="done" />
  <Teleport to="body"><p v-if="notice" class="toast" :role="failed ? 'alert' : 'status'">{{ notice }}</p></Teleport>
</template>
