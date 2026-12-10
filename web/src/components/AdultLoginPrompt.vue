<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { rememberAdultIntent } from "@/lib/adult-intent";
import { wrapTab } from "@/lib/focus-trap";
import { loginPath } from "@/lib/login-return";
import { useLocalePath } from "@/lib/use-locale";

const emit = defineEmits<{ close: [] }>();
const route = useRoute();
const router = useRouter();
const { lp } = useLocalePath();
const box = ref<HTMLElement | null>(null);
const primary = ref<HTMLButtonElement | null>(null);
let opener: HTMLElement | null = null;

onMounted(() => {
  if (document.activeElement instanceof HTMLElement) opener = document.activeElement;
  primary.value?.focus();
});
onBeforeUnmount(() => opener?.focus());

function signIn() {
  const to = route.fullPath;
  rememberAdultIntent(to);
  emit("close");
  void router.push(lp(loginPath(to)));
}
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop dlg-backdrop" @click.self="emit('close')">
      <section ref="box" class="modal dlg panel" role="dialog" aria-modal="true" aria-labelledby="adult-login-title" aria-describedby="adult-login-description"
        @keydown.esc.prevent.stop="emit('close')" @keydown.tab="wrapTab($event, box)">
        <h2 id="adult-login-title" class="modal__title">{{ $t("adultLogin.title") }}</h2>
        <p id="adult-login-description" class="muted">{{ $t("adultLogin.body") }}</p>
        <div class="modal__actions">
          <button type="button" class="btn" @click="emit('close')">{{ $t("dialog.cancel") }}</button>
          <button ref="primary" type="button" class="btn btn--primary" @click="signIn">{{ $t("adultLogin.continue") }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.modal__title, .muted { margin: 0; overflow-wrap: anywhere; }
</style>
