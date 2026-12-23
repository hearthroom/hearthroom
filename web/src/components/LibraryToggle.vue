<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useSession } from '@/lib/session';
import { useLocalePath } from '@/lib/use-locale';
import { libraryRequest } from '@/lib/library';
import { loginPath } from '@/lib/login-return';
import { useI18n } from 'vue-i18n';
import { suki } from '@/pet/events';
const props = withDefaults(defineProps<{ kind: 'favorites' | 'following'; target: string; initialActive?: boolean }>(), { initialActive: undefined });
const emit = defineEmits<{ count: [value: number]; changed: [active: boolean] }>();
const session = useSession();
const { lp } = useLocalePath();
const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const active = ref(false), busy = ref(false), ready = ref(false), unread = ref(false), error = ref('');
let sequence = 0;
type State = { active: boolean; count?: number };
const path = () => `${props.kind}/${encodeURIComponent(props.target)}`;
/** 這顆按鈕現在是「誰」的「哪一個對象」：登入更新會換掉 session.me 物件，但人沒變就不算換 */
const subject = () => `${path()}#${session.me?.accountNumId ?? ''}`;
async function load() {
  const seq = ++sequence;
  active.value = false; ready.value = false; unread.value = false; error.value = '';
  if (!session.me) { ready.value = true; return; }
  if (props.initialActive !== undefined) { active.value=props.initialActive; ready.value=true; return; }
  try {
    const token = await session.accessToken();
    if (!token) { if (seq === sequence) unread.value = true; return; }
    const result = await libraryRequest<State>(path(), token);
    if (seq === sequence) { active.value = result.active; ready.value = true; if (result.count !== undefined) emit('count', result.count); }
    // 讀不到現況不影響玩：不出錯誤，按鈕照常可按，按下時再讀一次（見 toggle）
  } catch { if (seq === sequence) unread.value = true; }
}
async function toggle() {
  if (!session.me) { await router.push(lp(loginPath(route.fullPath))); return; }
  busy.value = true;
  if (!ready.value) {
    error.value = '';
    const asked = subject();
    let state: State | null = null;
    try {
      const token = await session.accessToken();
      if (token) state = await libraryRequest<State>(path(), token);
    } catch { /* 下面一併當作沒存成功 */ }
    // 換了人或換了對象就不接著寫，新的那份由 load() 自己讀
    if (asked !== subject()) { busy.value = false; return; }
    if (!state) { busy.value = false; unread.value = true; error.value = t('library.saveFailed'); return; }
    // 還在路上的 load() 作廢，免得舊答案蓋掉接下來寫的結果
    sequence++; active.value = state.active; ready.value = true;
    if (state.count !== undefined) emit('count', state.count);
    if (state.active) { busy.value = false; return; }
  }
  error.value = '';
  const seq = sequence, was = active.value;
  try {
    const token = await session.accessToken();
    if (!token) { await router.push(lp(loginPath(route.fullPath))); return; }
    const result = await libraryRequest<State>(path(), token, active.value ? 'DELETE' : 'PUT');
    // 關注數記在登入者的資料上，首頁「關注」分頁靠它分辨「還沒關注」與「關注了但沒動態」；資料只在登入時讀一次，這裡跟著加減
    if (props.kind === 'following' && session.profile?.following !== undefined && result.active !== was) session.profile.following = Math.max(0, session.profile.following + (result.active ? 1 : -1));
    // 作者頁的粉絲數跟著加減，不必整頁重讀
    if (result.active !== was) emit('changed', result.active);
    if (seq === sequence) { active.value = result.active; if (result.count !== undefined) emit('count', result.count); }
    if (result.active && props.kind === 'favorites') suki({ type: 'favorite' });
  } catch { if (seq === sequence) error.value = t('library.saveFailed'); }
  finally { busy.value = false; }
}
watch([() => props.target, () => props.kind, () => props.initialActive, () => session.me], load, { immediate: true });
</script>
<template>
  <div class="library-toggle">
    <button type="button" class="btn" :class="{ 'library-toggle--on': active }" :aria-pressed="active" :title="active ? $t(kind === 'favorites' ? 'library.unsave' : 'library.unfollow') : undefined" :aria-label="active ? $t(kind === 'favorites' ? 'library.unsave' : 'library.unfollow') : undefined" :aria-busy="busy || (!ready && !unread) || undefined" :disabled="busy || (!ready && !unread && !!session.me)" @click="toggle">
      {{ $t(kind === 'favorites' ? (active ? 'library.saved' : 'library.save') : (active ? 'library.followed' : 'library.follow')) }}
    </button>
    <p v-if="error" role="alert" class="library-toggle__error">{{ error }}</p>
  </div>
</template>
<style scoped>
.library-toggle { display: grid; gap: var(--s-2); }
.library-toggle .btn { min-height: 44px; min-width: 7rem; }
.library-toggle--on { color: var(--accent-text); background: var(--accent-tint); border-color: var(--accent); }
.library-toggle__error { color: var(--danger); font-size: .875rem; max-width: 22rem; }
</style>
