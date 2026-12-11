<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useSession } from '@/lib/session';
import { useLocalePath } from '@/lib/use-locale';
import { loginPath } from '@/lib/login-return';
import { currentProvider } from '@/lib/provider';

const session = useSession();
const route = useRoute();
const router = useRouter();
const { lp } = useLocalePath();
const retrying = ref(false);
const blocked = computed(() => route.meta.auth && !session.me && (session.restoreError || retrying.value));
// 本站還記得這個人，卻換不到供應商授權（授權失效）：頁面照常顯示，上面提示重新登入；
// 不然每個要登入的功能都只會說「暫時無法完成」。自己有重新登入面板的頁面（meta.ownAuthNotice）不重複提示。
const expired = computed(() => !!session.me && session.authExpired && !route.meta.ownAuthNotice);
const signingIn = ref(false);
async function signIn() {
  if (signingIn.value) return;
  signingIn.value = true;
  try { await session.login(route.fullPath, { provider: currentProvider() }); } finally { signingIn.value = false; }
}
async function retry() {
  if (retrying.value) return;
  const destination = route.fullPath;
  retrying.value = true;
  try {
    await session.retryRestore();
    // Only a confirmed signed-out result starts login; outages keep the URL.
    if (!session.restoreError && !session.me && route.fullPath === destination) {
      await router.replace(lp(loginPath(destination)));
    }
  } finally { retrying.value = false; }
}
</script>

<template>
  <div v-if="blocked" class="notice notice--error" role="alert">
    <span>{{ $t('state.serverBusy') }}</span>
    <button type="button" class="btn btn--lg" :disabled="retrying" :aria-busy="retrying" @click="retry">{{ $t('linked.retry') }}</button>
  </div>
  <template v-else>
    <div v-if="expired" class="session-expired">
      <div class="notice notice--error" role="alert">
        <span>{{ $t('auth.expired') }}</span>
        <button type="button" class="btn btn--primary btn--sm" :disabled="signingIn" :aria-busy="signingIn" @click="signIn">{{ $t('auth.retry') }}</button>
      </div>
    </div>
    <slot />
  </template>
</template>

<style scoped>
.session-expired { max-width: var(--page); margin: 0 auto; padding: var(--s-4) var(--s-5) 0; }
.session-expired .notice { display: flex; align-items: center; justify-content: space-between; gap: var(--s-3); flex-wrap: wrap; }
</style>
