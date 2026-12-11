import { computed } from "vue";
import { useRoute } from "vue-router";
import { LANDING_AT_ROOT } from "../../../shared/landing-switch";
import { BOARD_PATH } from "./board-path";
import { useLocalePath } from "./use-locale";
import { useRootView } from "./use-root-view";

/**
 * 現在這一頁是不是榜單：`/discover`，以及根網址分流打開後會員、App 看到的 `/`（lib/root-view.ts）。
 * 頁首、新手導覽等「在榜單上才出現」的東西共用這一個判斷；只比對 BOARD_PATH 會漏掉會員的 `/`。
 */
export function useOnBoardPage() {
  const route = useRoute();
  const { lp } = useLocalePath();
  const rootShows = useRootView(computed(() => route.query));
  return computed(() => {
    const here = route.path.replace(/\/+$/, "");
    if (here === lp(BOARD_PATH).replace(/\/+$/, "")) return true;
    return LANDING_AT_ROOT && here === lp("/").replace(/\/+$/, "") && rootShows.value === "board";
  });
}
