<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import GameTagPicker from "@/components/GameTagPicker.vue";
import { ApiError } from "@/lib/api";
import { GAMES_PATH, voteGameTag } from "@/lib/games";
import { useGameTags } from "@/lib/game-tags";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import type { GameTagVote, GameVoteState } from "@/lib/types";
import { GAME_TAGS_VOTE_MAX, gameTagIndex, gameTagName, type GameTagLocale } from "../../../shared/game-tags";

/**
 * 遊戲卡卡片頁的「遊戲類型」一列（ui.md §4.2）：作者選的算起始票，玩家再投；
 * 列上放票數達 3（或作者選的）前 5 個，自己投過的加一圈邊。點標籤到遊戲榜篩那個類型。
 * 「為類型投票」開選擇彈層（GameTagPicker vote）：勾選即送出，伺服器回最新的票數整份換掉。
 * 沒登入、沒玩過這張卡的人也能打開看，但整組不能按，原因寫在標題下。
 */
const SHOWN = 5;
const THRESHOLD = 3;
const props = defineProps<{ cardId: string; votes: GameTagVote[]; state: GameVoteState | null; adult: boolean }>();
const { locale } = useI18n();
const { lp } = useLocalePath();
const session = useSession();
const catalog = useGameTags();

const list = ref<GameTagVote[]>(props.votes);
const vote = ref<GameVoteState | null>(props.state);
watch(() => [props.votes, props.state] as const, ([v, s]) => { list.value = v; vote.value = s; });

const index = computed(() => catalog.value ? gameTagIndex(catalog.value) : null);
const lang = computed(() => locale.value as GameTagLocale);
const shown = computed(() => {
  const idx = index.value;
  if (!idx) return [];
  return list.value
    .filter((v) => (v.author || v.votes >= THRESHOLD) && idx.get(v.id) && (props.adult || !idx.get(v.id)!.adult))
    .sort((a, b) => b.votes - a.votes || Number(b.author) - Number(a.author))
    .slice(0, SHOWN)
    .map((v) => ({ ...v, name: gameTagName(idx.get(v.id)!, lang.value) }));
});
const mine = computed(() => list.value.filter((v) => v.mine).map((v) => v.id));
const counts = computed(() => Object.fromEntries(list.value.map((v) => [v.id, v.votes])));
const blocked = computed<"login" | "played" | null>(() => !session.me ? "login" : vote.value && !vote.value.canVote ? (vote.value.reason ?? "played") : null);

const open = ref(false);
const busy = ref<number | null>(null);
const failed = ref(false);
async function toggle(id: number) {
  if (busy.value !== null || blocked.value) return;
  const on = !mine.value.includes(id);
  const card = props.cardId;
  busy.value = id;
  failed.value = false;
  try {
    const token = await session.accessToken();
    if (!token) throw new Error("signed_out");
    const got = await voteGameTag(card, id, on, token);
    // 投票途中換了一張卡：這份結果屬於上一張，不寫進現在這張的列表
    if (card !== props.cardId) return;
    list.value = got.gameTagVotes;
    vote.value = got.gameVote;
  } catch (e) {
    if (card !== props.cardId) return;
    if (e instanceof ApiError && e.code === "game_vote_not_played") vote.value = { canVote: false, reason: "played", limit: vote.value?.limit ?? GAME_TAGS_VOTE_MAX };
    else failed.value = true;
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div class="genres">
    <span class="genres__lab">{{ $t("games.genre.title") }}</span>
    <ul v-if="shown.length" class="genres__chips">
      <li v-for="g in shown" :key="g.id">
        <RouterLink class="genres__chip" :class="{ 'genres__chip--mine': g.mine }" :to="{ path: lp(GAMES_PATH), query: { gtag: String(g.id) } }">{{ g.name }}</RouterLink>
      </li>
    </ul>
    <span v-else-if="catalog" class="genres__none">{{ $t("games.genre.empty") }}</span>
    <button type="button" class="btn btn--ghost btn--sm" aria-haspopup="dialog" @click="open = true">{{ $t("games.genre.edit") }}</button>
    <p v-if="failed" class="genres__err" role="alert">{{ $t("games.genre.voteFail") }}</p>
    <GameTagPicker
      v-if="open"
      mode="vote"
      :selected="mine"
      :votes="counts"
      :limit="vote?.limit ?? GAME_TAGS_VOTE_MAX"
      :blocked="blocked"
      :adult="adult"
      :busy="busy"
      @toggle="toggle"
      @close="open = false"
    />
  </div>
</template>

<style scoped>
.genres { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2); }
.genres__lab { font-size: 12px; color: var(--text-3); }
.genres__chips { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; margin: 0; padding: 0; list-style: none; }
.genres__chip {
  display: inline-flex; align-items: center; min-height: 26px; padding: 3px 10px; border-radius: var(--r-pill);
  background: var(--surface-2); color: var(--text-2); font-size: 12px; line-height: 1.3; text-decoration: none; overflow-wrap: anywhere;
  transition: background var(--dur) var(--ease), color var(--dur) var(--ease);
}
.genres__chip:hover { color: var(--text); background: var(--border); }
.genres__chip--mine { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 50%, transparent); }
.genres__none { font-size: 12px; color: var(--text-3); }
.genres__err { flex-basis: 100%; margin: 0; font-size: 12px; color: var(--danger); }
:lang(ko) .genres__chip { word-break: keep-all; }
</style>
