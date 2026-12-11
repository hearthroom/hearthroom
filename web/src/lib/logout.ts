/**
 * 「登出」按鈕。這個瀏覽器有經換線帶過去、還登入著的其他線路時，先問一句要不要一起登出
 * （預設勾：共用裝置上登出的人通常想全部登出，PM 2026-10-22）；沒有就跟以前一樣一鍵登出。
 * 範圍只是這個瀏覽器，不是所有裝置；字也照實說，不承諾「立刻全部登出」。
 */
import { isHandoffRouteOrigin } from "../../../shared/site-hosts";
import { confirmCheck } from "./confirm";
import { i18n } from "./i18n";
import { currentLine, lineByOrigin } from "./route-lines";
import type { useSession } from "./session";
import { track } from "./track";

export async function logoutWithRoutes(session: ReturnType<typeof useSession>): Promise<void> {
  const t = i18n.global.t;
  const here = currentLine();
  const others = session.otherLines.filter(origin => {
    if (!isHandoffRouteOrigin(origin) || origin === location.origin) return false;
    const line = lineByOrigin(origin);
    return !line || line.n !== here?.n;
  });
  if (!others.length) {
    track("logout");
    await session.logout();
    return;
  }
  const names = others.map(lineByOrigin).filter(line => line !== undefined)
    .sort((a, b) => a.n - b.n).map(line => t(`routes.name.${line.n}`));
  const answer = await confirmCheck({
    title: t("routes.logout.title"),
    message: t("routes.logout.body"),
    confirmText: t("nav.logout"),
    cancelText: t("routes.logout.keep"),
    focusCancel: true,
    check: {
      label: t("routes.logout.all"),
      hint: [t("routes.logout.scope"), names.join(t("routes.listSeparator"))].filter(Boolean).join("\n"),
      initial: true,
    },
  });
  if (!answer) return;
  track("logout");
  await session.logout({ allRoutes: answer.checked });
}
