<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { introductionKeys, readmeMedia, type Introduction } from "../../../shared/review-introduction";
import { reviewDiffFieldLabel } from "@/lib/review-diff-labels";
import ReadmeView from "./ReadmeView.vue";

const props = defineProps<{ doc: Introduction }>();
const { t, te } = useI18n();
const fields = computed(() => introductionKeys.flatMap(key => {
  const text = props.doc[key];
  if (!text?.trim()) return [];
  const markdown = key.startsWith("roleReadme");
  return [{ key, text, markdown, links: markdown ? readmeMedia(text).externalLinks : [] }];
}));
</script>

<template>
  <div v-for="field in fields" :key="field.key" class="field" :data-introduction="field.key">
    <label>{{ reviewDiffFieldLabel(field.key, t, te) }}</label>
    <template v-if="field.markdown">
      <ReadmeView :source="field.text" />
      <ul v-if="field.links.length" class="subtle">
        <li v-for="link in field.links" :key="link">{{ link }}</li>
      </ul>
    </template>
    <pre v-else>{{ field.text }}</pre>
  </div>
</template>

<style scoped>
.field { min-width: 0; overflow-wrap: anywhere; }
pre { margin: 0; padding: var(--s-3); border-radius: var(--r-sm); background: var(--surface-2); font-size: 14px; line-height: 1.7; white-space: pre-wrap; }
ul { padding-inline-start: var(--s-4); }
</style>
