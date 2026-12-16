import { ref, watch, type Ref } from "vue";
import { i18n, loadGamesMessages } from "./i18n";

/**
 * 遊戲文案平常只對測試分組成員載入（lib/features）；審核員不受測試分組限制（owner 12/14），
 * 審核端的遊戲畫面（頁籤、待確認遊戲、遊戲確認）自己載。ready 之前不要畫用到 games.* 的字。
 */
export function useGamesMessages(): Ref<boolean> {
  const ready = ref(false);
  watch(() => String(i18n.global.locale.value), (code) => {
    void loadGamesMessages(code).then(() => { if (String(i18n.global.locale.value) === code) ready.value = true; }, () => {});
  }, { immediate: true });
  return ready;
}
