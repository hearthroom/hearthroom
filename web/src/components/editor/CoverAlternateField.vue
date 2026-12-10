<script setup lang="ts">
import { ref, useId } from 'vue';

defineProps<{ disabled?: boolean; preview: string; hasImage: boolean }>();
const enabled = defineModel<boolean>({ required: true });
const emit = defineEmits<{ choose: [file: File]; remove: [] }>();
const fileInput = ref<HTMLInputElement>();
const id = useId();

function choose(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) emit('choose',file);
  input.value = '';
}
</script>

<template>
  <div class="alternate-field">
    <button type="button" role="switch" class="ws-switch alternate-field__switch"
      :disabled="disabled" :aria-checked="enabled" :aria-labelledby="id" :aria-describedby="id + '-hint'"
      @click="enabled = !enabled" />
    <div class="alternate-field__body">
      <strong :id="id">{{ $t('coverAlternate.label') }}</strong>
      <p :id="id + '-hint'">{{ $t('coverAlternate.hint') }}</p>
      <template v-if="enabled">
        <input ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp" hidden @change="choose" />
        <img v-if="preview" class="alternate-field__preview" :src="preview" :alt="$t('coverAlternate.label')" />
        <div class="alternate-field__actions">
          <button type="button" class="btn btn--sm" :disabled="disabled" @click="fileInput?.click()">{{ $t('editor.image.pick') }}</button>
          <button v-if="hasImage" type="button" class="btn btn--sm btn--ghost" :disabled="disabled" @click="emit('remove')">{{ $t('editor.image.clear') }}</button>
        </div>
        <p>{{ $t('coverAlternate.reviewHint') }}</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.alternate-field { display: flex; align-items: flex-start; gap: var(--s-3); min-height: 48px; padding-block: var(--s-2); }
.alternate-field__switch { position: relative; flex: none; margin: var(--s-2) 2px; }
.alternate-field__switch::before { content: ""; position: absolute; inset: -10px -3px; }
.alternate-field__body { flex: 1; min-width: 0; padding-top: var(--s-1); overflow-wrap: anywhere; }
.alternate-field__body strong { font-size: 14px; }
.alternate-field__body p { margin: var(--s-1) 0 0; font-size: 12px; color: var(--text-2); }
.alternate-field__preview { display: block; width: 72px; height: 96px; margin-block-start: var(--s-2); border-radius: var(--r-sm); object-fit: cover; }
.alternate-field__actions { display: flex; flex-wrap: wrap; gap: var(--s-2); margin-block-start: var(--s-2); }
</style>
