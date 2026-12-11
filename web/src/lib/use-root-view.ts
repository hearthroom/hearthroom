import { computed, type Ref } from "vue";
import type { LocationQuery } from "vue-router";
import { LANDING_AT_ROOT } from "../../../shared/landing-switch";
import { isStandalone } from "./pwa";
import { inAndroidApp } from "./route-lines";
import { rootView } from "./root-view";
import { useSession } from "./session";
import { signedInGuess } from "./signin-hint";

/** 根網址這次畫什麼（App.vue 的頁首頁尾、RootPage 共用同一個判斷） */
export function useRootView(query: Ref<LocationQuery>) {
  const session = useSession();
  return computed(() => rootView({
    on: LANDING_AT_ROOT,
    member: !!session.me || (!session.ready && signedInGuess()),
    app: isStandalone() || inAndroidApp(),
    query: query.value,
  }));
}
