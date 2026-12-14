/**
 * 伺服器說這個人開了哪些功能（/v1/me/features，test-group-design.md）。
 *
 * 遊戲專區先要打包時允許（FEATURES.games，VITE_GAMES_ZONE），再由伺服器依測試分組決定這個人看不看得到。
 * 未登入一律關、不發請求；問不到也當關。換帳號、登出都重新判斷。
 * 狀態是 null 時表示還在問：入口先不畫、/games 先不決定，免得非成員閃一下入口或成員閃一下找不到頁。
 * 開之前先把遊戲文案載好，畫面不會先冒出一排鍵名。
 */
import { computed, ref, watch } from "vue";
import { communityRequest } from "./community";
import { i18n, loadGamesMessages } from "./i18n";
import { can } from "./provider";
import { useSession } from "./session";

const games = ref<boolean | null>(null);

/** 遊戲專區對這個人開著（已確定）。 */
export const gamesOpen = computed(() => games.value === true);
/** 還沒問完。 */
export const gamesPending = computed(() => games.value === null);

let generation = 0;
let started = false;

/** 在 App 掛載時呼叫一次：跟著登入狀態重新判斷。 */
export function watchFeatures(): void {
  if (started) return;
  started = true;
  const session = useSession();
  watch(() => [session.ready, session.me?.accountNumId ?? null] as const, async ([ready, account]) => {
    const id = ++generation;
    if (!can("games")) { games.value = false; return; }
    if (!ready) { games.value = null; return; }
    if (account === null) { games.value = false; return; }
    games.value = null;
    let open = false;
    try {
      const token = await session.accessToken();
      if (token) open = (await communityRequest<{ games?: boolean }>("/me/features", token)).games === true;
      if (open) await loadGamesMessages(String(i18n.global.locale.value));
    } catch {
      open = false;
    }
    if (id === generation) games.value = open;
  }, { immediate: true });
  // 換語言時把這個語言的遊戲文案也補上
  watch(() => i18n.global.locale.value, (code) => { if (games.value) void loadGamesMessages(String(code)).catch(() => {}); });
}

/** 等到有答案為止（路由守衛、/games 頁用）。 */
export function gamesDecided(): Promise<boolean> {
  if (games.value !== null) return Promise.resolve(games.value);
  return new Promise((resolve) => {
    const stop = watch(games, (value) => { if (value !== null) { stop(); resolve(value); } });
  });
}

/** 測試用。 */
export function setGamesForTest(value: boolean | null): void { games.value = value; }
