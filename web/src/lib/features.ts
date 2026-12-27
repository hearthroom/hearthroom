/**
 * 伺服器說這個人開了哪些功能（/v1/me/features，test-group-design.md）。
 *
 * 遊戲專區打包時就在（FEATURES.games），卡片賽事也是；由伺服器依測試分組決定這個人看不看得到。
 * 聯機房間（rooms）也一樣。一次請求同時決定，問不到就都當關；各自判斷，遊戲關著或遊戲文案載不到都不影響賽事。
 * 未登入也問（不帶身分）：模式 on 時訪客看得到，group 時伺服器回 {}。換帳號、登出都重新判斷。
 * 狀態是 null 時表示還在問：入口先不畫、/games 與 /events 先不決定，免得非成員閃一下入口或成員閃一下找不到頁。
 * 遊戲開之前先把遊戲文案載好，畫面不會先冒出一排鍵名；賽事的文案在主文案檔裡，不必等。
 */
import { computed, ref, watch, type Ref } from "vue";
import { communityRequest } from "./community";
import { i18n, loadGamesMessages } from "./i18n";
import { can } from "./provider";
import { useSession } from "./session";

const games = ref<boolean | null>(null);
const events = ref<boolean | null>(null);
const rooms = ref<boolean | null>(null);
const roomAi = ref(false);
const microphone = ref<boolean | null>(null);

/** 遊戲專區對這個人開著（已確定）。 */
export const gamesOpen = computed(() => games.value === true);
/** 還沒問完。 */
export const gamesPending = computed(() => games.value === null);
/** 卡片賽事對這個人開著（已確定）。 */
export const eventsOpen = computed(() => events.value === true);
export const eventsPending = computed(() => events.value === null);
/** 聯機房間對這個人開著（已確定）。文案由用到的元件自己載（useRoomsMessages）。 */
export const roomsOpen = computed(() => rooms.value === true);
/** 這個站接了房間共同 AI。 */
export const roomAiOpen = computed(() => rooms.value === true && roomAi.value);
export const roomsPending = computed(() => rooms.value === null);

/** 卡片使用麥克風對這個人開著。還在問、問不到都是關：入口晚一點出現，比先出現再消失好。 */
export const microphoneOpen = computed(() => microphone.value === true);
/** 同一個開關，分得出「還沒問到」（null）與「確定關著」（false）。 */
export const microphoneAnswer = computed(() => microphone.value);

let generation = 0;
let started = false;

/** 在 App 掛載時呼叫一次：跟著登入狀態重新判斷。 */
export function watchFeatures(): void {
  if (started) return;
  started = true;
  const session = useSession();
  watch(() => [session.ready, session.me?.accountNumId ?? null] as const, async ([ready, account]) => {
    const id = ++generation;
    const gamesBuilt = can("games");
    games.value = gamesBuilt ? null : false;
    events.value = null;
    rooms.value = null;
    microphone.value = null;
    if (!ready) return;
    let on: { games?: boolean; events?: boolean; rooms?: boolean; roomAi?: boolean; microphone?: boolean } = {};
    try {
      const token = account === null ? null : await session.accessToken();
      on = await communityRequest<typeof on>("/me/features", token);
    } catch { /* 問不到：全部當關 */ }
    if (id !== generation) return;
    events.value = on.events === true;
    roomAi.value = on.roomAi === true;
    rooms.value = on.rooms === true;
    microphone.value = on.microphone === true;
    if (!gamesBuilt) return;
    let open = on.games === true;
    if (open) await loadGamesMessages(String(i18n.global.locale.value)).catch(() => { open = false; });
    if (id === generation) games.value = open;
  }, { immediate: true });
  // 換語言時把這個語言的遊戲文案也補上
  watch(() => i18n.global.locale.value, (code) => { if (games.value) void loadGamesMessages(String(code)).catch(() => {}); });
}

function decided(state: Ref<boolean | null>): Promise<boolean> {
  if (state.value !== null) return Promise.resolve(state.value);
  return new Promise((resolve) => {
    const stop = watch(state, (value) => { if (value !== null) { stop(); resolve(value); } });
  });
}
/** 等到有答案為止（路由守衛、/games 與 /events 頁用）。 */
export const gamesDecided = (): Promise<boolean> => decided(games);
export const eventsDecided = (): Promise<boolean> => decided(events);
export const roomsDecided = (): Promise<boolean> => decided(rooms);

/** 測試用。 */
export function setGamesForTest(value: boolean | null): void { games.value = value; }
export function setEventsForTest(value: boolean | null): void { events.value = value; }
export function setRoomsForTest(value: boolean | null, ai = false): void { roomAi.value = ai; rooms.value = value; }
export function setMicrophoneForTest(value: boolean | null): void { microphone.value = value; }
