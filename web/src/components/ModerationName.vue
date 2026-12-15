<script setup lang="ts">
import { computed } from "vue";
import { reviewerName } from "@/lib/moderation-v2";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
const session=useSession();
const {lp}=useLocalePath();
const name=computed(()=>reviewerName(session.profile?.displayName,session.profile?.handle));
</script>
<template>
  <details class="profile" :class="{notice:!name}" :open="!name">
    <summary>{{ name || $t("moderationV2.unset") }}</summary>
    <span class="chip">{{ $t("visibility.short.public") }}</span>
    <p>{{ $t("moderationV2.public") }}</p>
    <RouterLink class="btn" :to="{path:lp('/me'),query:{edit:'1'}}">{{ $t("moderationV2.name") }}</RouterLink>
  </details>
</template>
<style scoped>
.profile { overflow-wrap:anywhere; margin-bottom:var(--s-3); }
summary { cursor:pointer; min-height:var(--h-md); line-height:var(--h-md); color:var(--accent-text); }
.notice summary { color:var(--warning-text); }
</style>
