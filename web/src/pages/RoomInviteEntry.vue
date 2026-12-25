<script setup lang="ts">
/** /r/:code：把主站的房間入口接給邀請頁；進得去就換到遊玩頁。 */
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { roomInviteSource } from "@/lib/room-invite";
import { useSession } from "@/lib/session";
import { useLocalePath } from "@/lib/use-locale";
import RoomInvitePage from "./RoomInvitePage.vue";

const route = useRoute();
const router = useRouter();
const session = useSession();
const { lp } = useLocalePath();
const code = computed(() => String(route.params.code).toUpperCase());
// replace：從遊戲按上一頁不會又回到邀請頁
const source = roomInviteSource({
  token: () => session.accessToken(),
  go: (pass) => router.replace({ path: lp(`/play/${pass.card}`), query: { room: pass.code }, state: { roomInvite: pass.code } }),
});
</script>

<template>
  <RoomInvitePage :code="code" :source="source" />
</template>
