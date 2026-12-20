<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, type Component } from "vue";
import { stageSite } from "@stage-site";
import { isChunkLoadError, reloadOnce } from "@/lib/chunk-reload";

// Commit the authenticated route before waiting for the editor. If the import
// rejects, the language switch still sees the card URL rather than START_LOCATION.
const editor = shallowRef<Component>();
const failed = ref(false);
const slow = ref(false);
const timer = setTimeout(() => { slow.value = true; }, 15_000);
let active = true;
onBeforeUnmount(() => { active = false; clearTimeout(timer); });

async function load() {
  try {
    const mod = await stageSite.loadEditor();
    if (!active) return;
    // Vite can return undefined when a preload error was prevented.
    if (mod?.default) editor.value = mod.default;
    else failed.value = true;
  } catch (error) {
    if (!active) return;
    failed.value = true;
    if (isChunkLoadError(error)) reloadOnce(window.location.href);
  } finally {
    clearTimeout(timer);
  }
}
void load();

// A failed module may stay in the browser's import cache until a full reload.
function retry() { window.location.reload(); }
</script>

<template>
  <component v-if="editor" :is="editor" />
  <div v-else class="editor-entry" :role="failed ? 'alert' : 'status'">
    <p>{{ $t(failed ? "state.loadFailed" : "state.loading") }}</p>
    <button v-if="failed || slow" class="btn btn--primary" type="button" @click="retry">{{ $t("editor.test.reload") }}</button>
  </div>
</template>

<style scoped>
.editor-entry { display: grid; justify-items: center; gap: 1rem; padding: 12vh 1rem; }
</style>
