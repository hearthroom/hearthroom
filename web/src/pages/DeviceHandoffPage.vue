<script setup lang="ts">
/**
 * 帶著登入去 device. 的兩個過場頁（lib/device-page）。畫面就是對話頁的載入畫面，玩家看到的是卡片正在打開。
 * 哪一步不成都不停在這裡：回主站照玩，只是這次不能錄。
 */
import { onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import PlayLoading from "@/components/PlayLoading.vue";
import { deviceOrigin, doneGoing, goingToDevice, mainPath, stayOnMain } from "@/lib/device-page";
import { safeReturnTo } from "@/lib/login-return";
import { authRequest } from "@/lib/managed-auth";
import { packPath, unpackPath } from "@/lib/pack-path";
import { readPlayIntro } from "@/lib/play-intro";
import { communityHost } from "@/lib/site";
import { useSession } from "@/lib/session";
import { track } from "@/lib/track";

const STEP_MS = 8000;
const route = useRoute();
const router = useRouter();
const session = useSession();
const complete = route.meta.handoff === "complete";
const fragment = new URLSearchParams((route.hash || location.hash).replace(/^#/, ""));
history.replaceState(history.state, "", `${location.pathname}${location.search}`);
const going = complete ? null : goingToDevice();
const intro = going ? readPlayIntro(/^\/(\d+)/.exec(going.to)?.[1] ?? "") : null;
/** 回主站要去哪一張卡：伺服器不成功時不會說，所以主站接在 # 後面帶過來。 */
const wanted = safeReturnTo(unpackPath(fragment.get("to")));

async function issue() {
  const { url } = await authRequest<{ url: string }>("route-issue", { request: fragment.get("request") }, AbortSignal.timeout(STEP_MS));
  if (typeof url !== "string" || !url.startsWith(`${deviceOrigin()}/auth/route/complete#`)) throw new Error("route_target_invalid");
  location.replace(`${url}&${new URLSearchParams({ to: packPath(going!.to) })}`);
}
async function redeem() {
  const code = fragment.get("code");
  if (!code) throw new Error("route_code_missing");
  // 初次讀取 session 可能回寫原先的 Cookie。等它完成後再兌換，避免舊回應蓋掉新的登入。
  await session.restore();
  const done = await authRequest<{ returnTo: string }>("route-redeem", { code }, AbortSignal.timeout(STEP_MS));
  await session.retryRestore();
  await router.replace(safeReturnTo(done.returnTo, wanted));
}

onMounted(async () => {
  try {
    await (complete ? redeem() : issue());
  } catch {
    track("card_mic", { detail: "move_failed" });
    if (complete) { const to = new URL(wanted, location.origin); location.replace(`https://${communityHost()}${mainPath(to)}`); }
    else { stayOnMain(); await router.replace(going!.back); }
  } finally { doneGoing(); }
});
</script>

<template><PlayLoading :name="intro?.name" :art="intro?.art" :backdrop="intro?.backdrop" /></template>
