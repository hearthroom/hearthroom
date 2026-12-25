import { ref, watch, type Ref } from "vue";
import { i18n, loadComponentsMessages, loadGamesMessages, loadRoomModerationMessages, loadRoomsMessages } from "./i18n";

/**
 * 遊戲文案平常只對測試分組成員載入（lib/features）；審核員不受測試分組限制（owner 12/14），
 * 審核端的遊戲畫面（頁籤、待確認遊戲、遊戲確認）自己載。ready 之前不要畫用到 games.* 的字。
 */
export const useGamesMessages = (): Ref<boolean> => useMessagePack(loadGamesMessages);

/** 組件庫的字：組件庫各頁由路由先載好；卡片頁「使用的組件」自己載，ready 之前不畫。 */
export const useComponentsMessages = (): Ref<boolean> => useMessagePack(loadComponentsMessages);

/** 聯機房間的字：平台面板與房間檢舉、封鎖名單自己載，ready 之前不畫。 */
export const useRoomsMessages = (): Ref<boolean> => useMessagePack(loadRoomsMessages);

/** 審核員處理房間檢舉的字：工作台的分頁列與那一頁自己載，ready 之前不畫。 */
export const useRoomModerationMessages = (): Ref<boolean> => useMessagePack(loadRoomModerationMessages);

function useMessagePack(load: (code: string) => Promise<void>): Ref<boolean> {
  const ready = ref(false);
  watch(() => String(i18n.global.locale.value), (code) => {
    void load(code).then(() => { if (String(i18n.global.locale.value) === code) ready.value = true; }, () => {});
  }, { immediate: true });
  return ready;
}
