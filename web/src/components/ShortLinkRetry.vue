<script setup lang="ts">
defineEmits<{ retry: [] }>();
</script>

<template>
  <div class="short-link-retry" data-short-link-retry role="alert">
    <span>{{ $t("state.loadFailed") }}</span>
    <button type="button" class="btn btn--sm" @click="$emit('retry')">{{ $t("referral.retry") }}</button>
  </div>
</template>

<style scoped>
.short-link-retry {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  color: var(--danger);
}
</style>
