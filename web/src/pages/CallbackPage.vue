<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRouter } from "vue-router";
import { connectionMessage } from "@/lib/connection-ui";
import { setProvider } from "@/lib/provider";
import { useProviderUpstream } from "@/lib/config";
import { completeLogin, isSilentMiss, pendingReturnTo, recoveredCallbackReturnTo } from "@/lib/oauth";
import { authRequest, ManagedCallbackStateInvalid } from "@/lib/managed-auth";
import { loginPath } from "@/lib/login-return";
import { useSession } from "@/lib/session";
import { track } from "@/lib/track";
import { recordGa4Login } from "@/lib/ga4";
import { useLocalePath } from "@/lib/use-locale";

const router = useRouter();
const session = useSession();
const { lp } = useLocalePath();
const { t } = useI18n();
const error = ref("");
// 失敗後「重新登入」回到原本要去的那頁；先記下來，成功的路徑會清掉這份記錄。
const pendingDestination = pendingReturnTo();
const retryTo = lp(loginPath(pendingDestination));
onMounted(async () => {
  const query = new URLSearchParams(location.search);
  try {
    const completed = await completeLogin(query);
    // 靜默登入沒登入成功（Harbor 沒登入，或還不是本站會員）：不是錯誤，回原頁照常顯示登入鈕
    if (isSilentMiss(completed)) { await router.replace(completed.returnTo); return; }
    const { token, returnTo, provider, linkFrom } = completed;
    if(linkFrom)throw new Error('auth_reauthorization_required');
    setProvider(provider); useProviderUpstream();
    await session.adoptFromCallback(token,completed.silent===true);
    track(completed.silent ? "login_silent" : "login_done");
    void recordGa4Login(() => session.accessToken());
    // 用 replace：回上一頁不該再回到帶著授權碼的網址。
    await router.replace(returnTo);
  } catch (err) {
    // 先由本站確認會話仍有效。舊回呼不能換到授權，也不用讓已登入的使用者再登一次。
    const state = query.get("state");
    if (err instanceof ManagedCallbackStateInvalid && state && query.get("code")) {
      const active = await authRequest<{ me?: { accountNumId: number } }>(
        "session", {}, AbortSignal.timeout(3000),
      ).catch(() => null);
      if (active?.me?.accountNumId) {
        const returnTo = await recoveredCallbackReturnTo(state, pendingDestination);
        const failed = await router.replace(returnTo).catch(() => true);
        if (!failed) {
          track("login_recovered", { detail: "oauth_state_after_session", ok: true });
          return;
        }
      }
    }
    const code = String((err as Error)?.message ?? "");
    track("login_fail", {
      detail: code === "oauth_denied" ? "oauth_denied" : code.includes("state") ? "oauth_state" : "oauth_exchange",
      ok: false,
    });
    error.value = code === "oauth_denied" ? t("auth.denied") : connectionMessage(err);
  }
});
</script>

<template>
  <div class="page page--narrow">
    <template v-if="error">
      <p class="notice notice--error" role="alert">{{ error }}</p>
      <RouterLink class="btn" :to="retryTo">{{ $t("auth.retry") }}</RouterLink>
    </template>
    <p v-else class="muted">{{ $t("auth.completing") }}</p>
  </div>
</template>
