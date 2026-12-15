<script setup lang="ts">
import { RouterLink } from "vue-router";
import { useLocalePath } from "@/lib/use-locale";
import AccountIcon from "./AccountIcon.vue";
defineProps<{ href: string }>();
const { lp } = useLocalePath();
</script>
<template>
  <a v-if="href.startsWith('https://')" :href="href" target="_blank" rel="noopener noreferrer"
    ><slot /> <AccountIcon name="external" class="external" /><span class="sr-only">{{ $t("card.opensNew") }}</span>
  </a>
  <RouterLink v-else :to="lp(href)"><slot /></RouterLink>
</template>
<style scoped>
.external {
  width: 16px;
  height: 16px;
  vertical-align: middle;
  margin-inline-start: var(--s-1);
}
</style>
