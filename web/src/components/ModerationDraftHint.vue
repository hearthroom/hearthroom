<script setup lang="ts">
import {useI18n} from "vue-i18n";
defineProps<{restored:boolean; dirty:boolean; busy:boolean}>();
defineEmits<{clear:[]}>();
const {t}=useI18n();
</script>
<template>
  <div class="subtle">{{ t(restored?'moderation.draft.restored':'moderation.draft.hint') }}
    <button v-if="dirty" type="button" class="btn btn--ghost btn--sm" :disabled="busy" @click="$emit('clear')">{{ t('moderation.draft.clear') }}</button>
  </div>
</template>
