<script setup lang="ts">
/**
 * 裝置權限（任務 2026-12-22-sandbox-microphone，ui.md §1）：作者宣告這張卡要用麥克風。
 * 只有沙箱聊天頁有效；傳統聊天頁保留宣告但停用開關，換回來就恢復。
 */
import { useId } from "vue";
import MicrophoneIcon from "@/components/MicrophoneIcon.vue";
defineProps<{ classic: boolean; disabled?: boolean }>();
const on = defineModel<boolean>({ required: true });
const id = useId();
</script>

<template>
  <div class="panel perms" data-device-permissions>
    <div class="perms__head">
      <h3>{{ $t("editor.permissions.title") }}</h3>
      <span class="chip" :class="{ 'chip--accent': on && !classic }">{{ $t(on && !classic ? "editor.permissions.on" : "editor.permissions.off") }}</span>
    </div>
    <div class="perms__row">
      <div class="perms__info">
        <span :id="`${id}-name`" class="perms__name"><MicrophoneIcon />{{ $t("editor.permissions.microphone") }}</span>
        <p :id="`${id}-hint`" class="perms__hint">{{ $t(classic ? "editor.permissions.classic" : "editor.permissions.hint") }}</p>
      </div>
      <button type="button" class="ws-switch" role="switch" :aria-checked="on && !classic" :aria-labelledby="`${id}-name`" :aria-describedby="`${id}-hint`"
              :disabled="disabled || classic" @click="on = !on" />
    </div>
  </div>
</template>

<style scoped>
.perms { display: grid; gap: var(--s-3); }
.perms__head { display: flex; align-items: center; gap: var(--s-2); flex-wrap: wrap; }
.perms__head h3 { margin: 0; font-size: 15px; }
.perms__row { display: flex; align-items: center; justify-content: space-between; gap: var(--s-4); padding: var(--s-3); border-radius: var(--r-md); background: var(--surface-2); }
.perms__info { display: grid; gap: var(--s-1); min-width: 0; overflow-wrap: anywhere; }
.perms__name { display: inline-flex; align-items: center; gap: var(--s-2); font-size: 14px; font-weight: 600; }
.perms__hint { margin: 0; font-size: 13px; line-height: 1.55; color: var(--text-2); }
.perms .ws-switch { flex: none; position: relative; }
/* 手機上手指按得到：可按範圍補到 44px 高 */
.perms .ws-switch::before { inset: -12px -4px; }
</style>
