<script setup lang="ts">
import type { AnnouncementCopy } from "../../../shared/announcements";
import AnnouncementLink from "./AnnouncementLink.vue";
defineProps<{ copy: AnnouncementCopy; short?: boolean }>();
defineEmits<{ follow: [] }>();
</script>
<template>
  <div class="article">
    <h2>{{ copy.title }}</h2>
    <img v-if="copy.cover" class="cover" :src="copy.cover.src" :alt="copy.cover.alt" referrerpolicy="no-referrer" />
    <template v-for="(part, i) in short ? copy.body.slice(0, 3) : copy.body" :key="i">
      <img v-if="part.type === 'image'" :src="part.src" :alt="part.alt" referrerpolicy="no-referrer" loading="lazy" />
      <h3 v-else-if="part.type === 'heading'">{{ part.text }}</h3>
      <p v-else-if="part.type === 'bullet'" class="bullet">{{ part.text }}</p>
      <p v-else-if="part.type === 'link'">
        <AnnouncementLink class="link" :href="part.href" @click="$emit('follow')">{{ part.text }}</AnnouncementLink>
      </p>
      <p v-else>{{ part.text }}</p>
    </template>
  </div>
</template>
<style scoped>
.article {
  overflow-wrap: anywhere;
  font-size: 15px;
  line-height: 1.8;
}
.article h2 {
  font-size: var(--announcement-title, 24px);
  line-height: 1.4;
  margin: var(--s-3) 0 var(--s-4);
}
.article h3 {
  font-size: 16px;
  margin: var(--s-5) 0 var(--s-2);
}
.article .link {
  color: var(--text);
  text-decoration: underline;
  text-decoration-color: var(--accent-text);
  text-underline-offset: 0.2em;
  display: inline-flex;
  align-items: center;
  min-height: var(--h-lg);
  max-width: 100%;
}
.article p {
  white-space: pre-wrap;
  margin: 0 0 var(--s-3);
}
.article img {
  width: 100%;
  display: block;
  border-radius: var(--r-md);
  margin-bottom: var(--s-4);
}
.article .cover {
  aspect-ratio: 16/9;
  object-fit: cover;
}
.article .bullet {
  display: list-item;
  list-style: disc;
  margin-inline-start: 1.4em;
}
</style>
