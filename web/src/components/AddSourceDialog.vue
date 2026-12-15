<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { ApiError } from "@/lib/api";
import { wrapTab } from "@/lib/focus-trap";
import { ADD_SOURCE_ERRORS, addSource, parseSourceInput, type OtherSource } from "@/lib/games";
import { loginPath } from "@/lib/login-return";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";

/**
 * 新增源（ui.md §3.4）：一格填 GitHub 倉庫（github:擁有者/倉庫、倉庫網址或站上源頁的網址都收），按「加入」才寫入帳號設定。
 * 錯誤留在欄位下面、輸入不清掉，改一下就能再送。沒登入時只說明並給指令，不給輸入框。
 */
const ADD_CMD = "hearthroom component source add github:<owner>/<repo>";
const emit = defineEmits<{ close: []; added: [source: OtherSource] }>();
const session = useSession();
const route = useRoute();
const { lp } = useLocalePath();
const text = ref("");
const error = ref("");
const checking = ref(false);
const box = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
let opener: HTMLElement | null = null;
onMounted(() => {
  if (document.activeElement instanceof HTMLElement) opener = document.activeElement;
  (input.value ?? box.value?.querySelector<HTMLElement>("button"))?.focus();
});
onBeforeUnmount(() => opener?.focus());

async function submit() {
  if (checking.value) return;
  const parsed = parseSourceInput(text.value);
  if (!parsed) { error.value = "games.src.add.err.invalid"; input.value?.focus(); return; }
  checking.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("signed_out");
    const source = await addSource(`github:${parsed.owner}/${parsed.repo}`, token);
    emit("added", source);
  } catch (e) {
    error.value = (e instanceof ApiError && ADD_SOURCE_ERRORS[e.code]) || "games.src.add.err.unreachable";
    input.value?.focus();
  } finally {
    checking.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @click.self="emit('close')">
      <section ref="box" class="modal panel" role="dialog" aria-modal="true" aria-labelledby="addsrc-title"
        @keydown.esc.prevent.stop="emit('close')" @keydown.tab="wrapTab($event, box)">
        <h2 id="addsrc-title" class="modal__title">{{ $t("games.src.add.title") }}</h2>
        <template v-if="session.me">
          <form class="addsrc" novalidate @submit.prevent="submit">
            <label class="addsrc__label" for="addsrc-input">{{ $t("games.src.add.field") }}</label>
            <span class="addsrc__row">
              <input id="addsrc-input" ref="input" v-model="text" class="input" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false"
                placeholder="github:owner/repo" :aria-invalid="!!error || undefined" :aria-describedby="error ? 'addsrc-err addsrc-hint' : 'addsrc-hint'" @input="error = ''" />
              <button type="submit" class="btn btn--primary" :disabled="checking" :aria-busy="checking || undefined">{{ $t(checking ? "games.src.add.checking" : "games.src.add.submit") }}</button>
            </span>
            <p v-if="error" id="addsrc-err" class="addsrc__err" role="alert">{{ $t(error) }}</p>
            <p id="addsrc-hint" class="addsrc__hint">{{ $t("games.src.add.hint") }}</p>
          </form>
        </template>
        <template v-else>
          <p class="addsrc__hint">{{ $t("games.src.add.login") }}</p>
          <RouterLink class="btn btn--primary" :to="lp(loginPath(route.fullPath))" @click="emit('close')">{{ $t("nav.login") }}</RouterLink>
        </template>
        <div class="gsec">
          <h3>{{ $t("games.src.add.cli") }}</h3>
          <code class="gcmd">{{ ADD_CMD }}</code>
        </div>
        <div class="modal__actions">
          <button type="button" class="btn" @click="emit('close')">{{ $t("games.cp.report.cancel") }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.modal__title { margin: 0; }
.addsrc { display: grid; gap: var(--s-2); }
.addsrc__label { font-size: 14px; font-weight: 600; }
.addsrc__row { display: flex; gap: var(--s-2); }
.addsrc__row .input { flex: 1; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
.addsrc__row .btn { flex: none; }
.addsrc__err { margin: 0; font-size: 13px; color: var(--danger); overflow-wrap: anywhere; }
.addsrc__hint { margin: 0; font-size: 13px; line-height: 1.6; color: var(--text-2); overflow-wrap: anywhere; }
.gsec { display: grid; gap: var(--s-1); }
.gsec h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--text-2); }
.gcmd {
  display: block; padding: var(--s-2) 10px; border-radius: var(--r-sm); background: var(--surface-2);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere;
}
:lang(ko) .addsrc__hint, :lang(ko) .addsrc__err { word-break: keep-all; }
:lang(ja) .addsrc__hint, :lang(ja) .addsrc__err { word-break: auto-phrase; }
</style>
