import { UPSTREAM_API } from "./config";
import { i18n } from "./i18n";
import { preloadStage } from "./stage-preload";

/**
 * 知道 roleId 就先讀畫布一掛上必讀的兩份（作者資產、角色細節），跟授權檢查並行；畫布掛上時接這一份。
 * 內容留在舞台套件裡，授權沒過、畫布沒掛就不會畫出來。讀不到不處理：畫布會照原本的方式再讀。
 */
export function prefetchOpening(roleId: string, token: string | null): void {
  void preloadStage()
    .then(stage => stage.prefetchOpeningReads({ apiBase: UPSTREAM_API, roleId, token, locale: String(i18n.global.locale.value) }))
    .catch(() => {});
}
