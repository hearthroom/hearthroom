<script setup lang="ts">
import { CARD_PIN_LIMIT } from "../../../shared/card-comment-pin";
import CommunityAvatar from "@/components/CommunityAvatar.vue";
import CommunityName from "@/components/CommunityName.vue";
import NameCard from "@/components/NameCard.vue";
import ReportCommentDialog from "@/components/ReportCommentDialog.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import { ApiError, setCardCommentPin, createComment, deleteComment, fetchCommentCount, fetchComments, fetchReplies, likeComment, type Comment, type CommentOn, type CommentSort } from "@/lib/api";
import { dateTime, hueFrom, relativeTime } from "@/lib/format";
import { useLocalePath } from "@/lib/use-locale";
import { useSession } from "@/lib/session";
import { confirmDialog } from "@/lib/confirm";
import { track } from "@/lib/track";
import { loginPath } from "@/lib/login-return";
import { useReviewer } from "@/lib/review";
import { setPostState } from "@/lib/blog";
import { lastShown } from "@/lib/mine-memory";
import { useNotifications } from "@/lib/notifications";
import { getActivePinia } from "pinia";

/**
 * 卡片：本站的卡 id（留言掛在本站的卡上，不看這張卡住在哪一家供應商），roleId 只給埋點用。
 * 卡片頁照舊傳 cardId／roleId；文章頁傳 target。文章多了熱門／最新、官方徽章、置頂留言與關閉留言。
 */
export type CommentTarget = { kind: "card"; cardId: string; roleId: string } | { kind: "post"; postId: string; commentsClosed?: boolean } | { kind: "workshop"; workshopId: string };
const props = defineProps<{ cardId?: string; roleId?: string; target?: CommentTarget; myScore?: number | null }>();
const emit = defineEmits<{ count: [n: number] }>();

const session = useSession();
const route = useRoute();
const { locale, lp } = useLocalePath();
const { t } = useI18n();
const reviewer = useReviewer();
const rejected = ref(false);
const loginRequired = computed(() => !session.me || session.authExpired || rejected.value);
const commentLogin = computed(() => {
  const path = loginPath(`${route.fullPath.split("#", 1)[0]}#comments`);
  return lp(session.me ? `${path}&reauth=1` : path);
});

onMounted(async () => {
  if (route.hash !== "#comments") return;
  await nextTick();
  document.getElementById("comments")?.scrollIntoView({ block: "start" });
});

const comments = ref<Comment[]>([]);
// 點留言者的頭像或名字開名片卡；同一時間只開一張
const card = ref<{ handle: string; name: string; src: string; anchor: HTMLElement } | null>(null);
function openCard(c: Comment, e: Event) {
  if (c.handle) card.value = { handle: c.handle, name: c.accountNickName, src: c.accountAvatar, anchor: e.currentTarget as HTMLElement };
}
const total = ref(0);
const page = ref(1);
const loading = ref(true);
const error = ref("");
const draft = ref("");
const sending = ref(false);
/** 送出、檢舉之後的一句提示：說完就走 */
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function say(text: string) { toast.value = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.value = ""; }, 4000); }
onBeforeUnmount(() => clearTimeout(toastTimer));
/** 正在檢舉哪一則 */
const reporting = ref<Comment | null>(null);
/** 正在回覆哪一則（根評論或它底下的回覆）。 */
const replyTo = ref<{ root: Comment; target: Comment } | null>(null);
const replyDraft = ref("");
/** 展開的回覆串：一頁一頁往下接，不是整包覆蓋 */
const expanded = ref<Record<string, { replies: Comment[]; page: number; hasMore: boolean }>>({});

const MAX = 500;

const on = computed<CommentTarget>(() => props.target ?? { kind: "card", cardId: props.cardId ?? "", roleId: props.roleId ?? "" });
const isPost = computed(() => on.value.kind === "post");
// 擴充的評論掛在擴充自己身上（不是原卡），同卡的兩個擴充也各一串；沒有星等、沒有排序切換，跟卡片評論一樣
const where = computed<CommentOn>(() => (on.value.kind === "post" ? { postId: on.value.postId } : on.value.kind === "workshop" ? { workshopId: on.value.workshopId } : on.value.cardId));
/** 埋點的對象：卡片是 roleId，文章是文章 id */
const subject = computed(() => (on.value.kind === "post" ? on.value.postId : on.value.kind === "workshop" ? on.value.workshopId : on.value.roleId));
// ponytail: 文章預設看熱門（讀者先看到大家按讚的），要改預設只動這裡
const sort = ref<CommentSort>("hot");
const SORTS: CommentSort[] = ["hot", "new"];
const pinnedId = ref<string | null>(null);
/** 送出時才知道文章剛被關了留言：跟一開始就關著一樣收起發表區 */
const closedLate = ref(false);
const closed = computed(() => on.value.kind === "post" && (!!on.value.commentsClosed || closedLate.value));
/** 讀者被禁言時，伺服器在列表上帶到期時間（null＝永久）；沒被禁言就是 undefined */
const mutedUntil = ref<number | null | undefined>(undefined);
const mutedText = computed(() => mutedUntil.value === null ? t("comment.error.mutedPermanent") : t("comment.error.mutedUntil", { date: dateTime(mutedUntil.value ?? 0) }));
/** 不能發表也不能回覆：文章關了留言，或讀者被禁言 */
const blocked = computed(() => closed.value || mutedUntil.value !== undefined);
/** 能寫部落格的人（應用 owner／admin）能把一則公開的頂層留言置頂；伺服器會再擋一次 */
const canPin = computed(() => isPost.value && reviewer.blogWriter);
const pinning = ref(false);
async function togglePin(c: Comment) {
  if (pinning.value) return;
  if (on.value.kind === "card") {
    if (!c.canPin) return;
    const pin = !c.isPinned;
    if (pin && comments.value.filter(item => item.isPinned).length >= CARD_PIN_LIMIT) {
      say(t('comment.pinLimit', {limit:CARD_PIN_LIMIT}));
      return;
    }
    pinning.value = true;
    try {
      const token = await session.accessToken();
      if (!token) throw new Error(t('auth.expired'));
      await setCardCommentPin(on.value.cardId,c.commentId,pin,token);
      c.isPinned = pin;
      if (pin) {
        const rest = comments.value.filter(item => item.commentId !== c.commentId);
        const firstNormal = rest.findIndex(item => !item.isPinned);
        rest.splice(firstNormal < 0 ? rest.length : firstNormal,0,c);
        comments.value = rest;
      } else if (hasMore.value) {
        // The unpinned comment may belong beyond the loaded prefix. Reset offsets.
        await load(true);
      } else {
        comments.value.sort((a,b) => Number(!!b.isPinned)-Number(!!a.isPinned) || (a.isPinned && b.isPinned ? 0 : Date.parse(b.createTime)-Date.parse(a.createTime) || b.commentId.localeCompare(a.commentId)));
      }
      say(t(pin ? 'comment.pinSuccess' : 'comment.unpinSuccess'));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'comment_pin_limit') {
        say(t('comment.pinLimit', {limit:CARD_PIN_LIMIT}));
        await load(true);
      } else say(t('comment.pinFailed'));
    } finally { pinning.value = false; }
    return;
  }
  if (on.value.kind !== "post") return;
  pinning.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    await setPostState(token, on.value.postId, { pinnedCommentId: pinnedId.value === c.commentId ? null : c.commentId }, crypto.randomUUID());
    // 置頂的那則排在第一頁最上面：重讀一次讓順序跟讀者看到的一樣
    await load(true);
  } catch (err) {
    error.value = err instanceof Error ? err.message : t("state.actionFailed");
  } finally {
    pinning.value = false;
  }
}
function sortBy(next: CommentSort) {
  if (sort.value === next) return;
  sort.value = next;
  void load(true);
}

// 自己剛改了星數：自己那幾則留言上的星數跟著換，不必重讀整串
watch(() => props.myScore, (score) => {
  if (score === undefined) return;
  for (const c of comments.value) if (c.isOwner) c.score = score;
});

let readVersion = 0;
function readFailed(err: unknown) {
  if (err instanceof ApiError && err.status === 401) {
    rejected.value = true;
    return;
  }
  error.value = err instanceof Error ? err.message : t("state.loadFailed");
}

async function load(reset = false) {
  const version = ++readVersion;
  if (reset) { page.value = 1; comments.value = []; }
  loading.value = true;
  error.value = "";
  if (!session.ready) return;
  if (loginRequired.value) {
    if (!isPost.value) {
      try {
        const { count } = await fetchCommentCount(where.value);
        if (version === readVersion) emit("count", count);
      } catch { /* 計數讀不到仍可顯示登入提示。 */ }
    }
    return;
  }
  try {
    const token = await session.accessToken();
    if (version !== readVersion) return;
    if (!token) { rejected.value = true; return; }
    const res = await fetchComments(where.value, page.value, token, isPost.value ? sort.value : undefined);
    if (version !== readVersion) return;
    // 回應形狀不對（代理回了別的東西）就當成沒有留言，不讓整個面板崩掉
    const got = Array.isArray(res.comments) ? res.comments : [];
    comments.value = reset || page.value === 1 ? got : [...comments.value, ...got];
    total.value = Number(res.total) || 0;
    pinnedId.value = res.pinnedCommentId ?? null;
    mutedUntil.value = res.mutedUntil;
    if (!isPost.value && res.isRoleCreator && on.value.kind === "card") {
      lastShown.clearCardNewComments(on.value.cardId);
      if (getActivePinia()) {
        const notices = useNotifications();
        if (notices.loaded) {
          const now = Date.now();
          for (const n of notices.items) {
            if (n.kind === "card_comments" && !n.read_at && (String(n.card?.id ?? "") === String(on.value.cardId) || n.path === `/cards/${on.value.cardId}#comments`)) {
              n.read_at = now;
              notices.unread = Math.max(0, notices.unread - 1);
            }
          }
        }
        void notices.refresh(locale.value);
      }
    }
    emit("count", total.value);
  } catch (err) {
    if (version === readVersion) readFailed(err);
  } finally {
    if (version === readVersion) loading.value = false;
  }
}
const hasMore = computed(() => comments.value.length < total.value);
function more() { page.value += 1; load(); }

async function submit(root?: Comment, target?: Comment) {
  const text = (root ? replyDraft.value : draft.value).trim();
  if (!text || sending.value) return;
  sending.value = true;
  error.value = "";
  try {
    const token = await session.accessToken();
    if (!token) throw new Error(t("auth.expired"));
    const created = await createComment(where.value, { content: text, parentId: target?.commentId, rootId: root?.commentId }, token);
    if (root) { replyDraft.value = ""; replyTo.value = null; delete expanded.value[root.commentId]; } else draft.value = "";
    await load(true);
    // 列表裡的回覆預覽只放讚數前幾則；新回覆零讚擠不進去，翻回覆串本身把它找出來，留在原位
    const fresh = root && comments.value.find((c) => c.commentId === root.commentId);
    if (fresh && !fresh.replies?.some((r) => r.commentId === created.commentId)) {
      while (await showAllReplies(fresh)) {
        if (repliesOf(fresh).some((r) => r.commentId === created.commentId) || !expanded.value[fresh.commentId]?.hasMore) break;
      }
    }
    track("comment_post", { detail: root ? "comment_reply" : "comment_root", subject: subject.value, ok: true });
  } catch (err) {
    track("comment_post", { detail: root ? "comment_reply" : "comment_root", subject: subject.value, ok: false });
    if (err instanceof ApiError && err.code === "blog_comments_closed") { closedLate.value = true; replyTo.value = null; return; }
    // 寫到一半被禁言：重讀一次拿到期時間，發表區跟著收起來
    if (err instanceof ApiError && err.code === "comment_muted") { replyTo.value = null; await load(true); return; }
    error.value = err instanceof Error ? err.message : t("state.actionFailed");
  } finally {
    sending.value = false;
  }
}

async function toggleLike(c: Comment) {
  let token: string | null;
  try { token = await session.accessToken(); }
  catch (err) { error.value = err instanceof Error ? err.message : t("state.actionFailed"); return; }
  if (!token) return;
  // 樂觀更新：失敗再翻回來
  c.isLiked = !c.isLiked;
  c.likeCount += c.isLiked ? 1 : -1;
  try {
    await likeComment(c.commentId, c.isLiked, token);
    track("comment_like", { detail: c.isLiked ? "like_on" : "like_off", subject: subject.value });
  } catch { c.isLiked = !c.isLiked; c.likeCount += c.isLiked ? 1 : -1; }
}

function report(c: Comment) {
  reporting.value = c;
}
function reported() {
  reporting.value = null;
  say(t("comment.reportThanks"));
}
/** 別人的公開留言才能檢舉 */
const reportable = (c: Comment) => !c.isOwner && c.status === "visible";

async function remove(c: Comment) {
  if (!(await confirmDialog({ message: t("comment.confirmDelete"), confirmText: t("dialog.delete"), danger: true }))) return;
  try {
    const token = await session.accessToken();
    if (!token) return;
    await deleteComment(c.commentId, token);
    track("comment_delete", { subject: subject.value });
    await load(true);
  } catch (err) {
    track("comment_delete", { subject: subject.value, ok: false });
    error.value = err instanceof Error ? err.message : t("state.actionFailed");
  }
}

async function showAllReplies(root: Comment) {
  const cur = expanded.value[root.commentId];
  const page = cur ? cur.page + 1 : 1;
  const version = readVersion;
  try {
    const token = await session.accessToken();
    if (version !== readVersion) return false;
    if (!token) { rejected.value = true; return false; }
    const res = await fetchReplies(where.value, root.commentId, page, token);
    if (version !== readVersion) return false;
    const got = Array.isArray(res.replies) ? res.replies : [];
    const replies = cur ? [...cur.replies, ...got] : got;
    expanded.value[root.commentId] = { replies, page, hasMore: replies.length < root.replyCount && got.length > 0 };
    return true;
  } catch (err) {
    if (version === readVersion) readFailed(err);
    return false;
  }
}
const repliesOf = (root: Comment) => expanded.value[root.commentId]?.replies ?? root.replies ?? [];
const moreReplies = (root: Comment) => (expanded.value[root.commentId] ? expanded.value[root.commentId]!.hasMore : root.replyCount > repliesOf(root).length);

const targetKey = computed(() => (on.value.kind === "post" ? `post:${on.value.postId}` : on.value.kind === "workshop" ? `workshop:${on.value.workshopId}` : `card:${on.value.cardId}`));
watch([targetKey, () => session.ready, () => session.me?.accountNumId, () => session.authExpired], () => {
  rejected.value = false;
  closedLate.value = false;
  mutedUntil.value = undefined;
  expanded.value = {};
  reporting.value = null;
  replyTo.value = null;
  void load(true);
}, { immediate: true });
</script>

<template>
  <section class="cmt" :class="{ 'cmt--card': on.kind === 'card' }">
    <div v-if="!session.ready" class="cmt__ghosts" aria-hidden="true"><div v-for="i in 4" :key="i" class="ghost" /></div>
    <div v-else-if="loginRequired" class="cmt__gate" role="region" :aria-label="$t('card.tab.comments')">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true">
        <path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Z" />
      </svg>
      <p>{{ $t("comment.gate.hint") }}</p>
      <RouterLink class="btn cmt__login" :to="commentLogin">{{ $t("nav.login") }}</RouterLink>
    </div>
    <template v-else>
      <p v-if="closed" class="notice cmt__closed">{{ $t("comment.closed") }}</p>
      <p v-else-if="mutedUntil !== undefined" class="notice cmt__closed" data-muted>{{ mutedText }}</p>
      <div v-else-if="session.me" class="cmt__composer">
        <img v-if="session.me.avatar" :src="session.me.avatar" alt="" class="cmt__face" />
        <div class="cmt__box">
          <textarea autocomplete="off" v-model="draft" class="input cmt__input" :maxlength="MAX" :placeholder="$t('comment.placeholder')" rows="2" />
          <div class="cmt__box-foot">
            <span class="subtle">{{ draft.length }}/{{ MAX }}<template v-if="myScore"> · {{ $t("score.attached", { n: myScore }) }}</template></span>
            <button class="btn btn--primary btn--sm" :disabled="sending || !draft.trim()" @click="submit()">{{ $t("comment.submit") }}</button>
          </div>
        </div>
      </div>

      <div v-if="isPost" class="seg cmt__sort" role="group" :aria-label="$t('comment.sortLabel')">
        <button v-for="s in SORTS" :key="s" type="button" class="seg__item" :class="{ 'seg__item--on': sort === s }" :aria-pressed="sort === s" @click="sortBy(s)">{{ $t(s === "hot" ? "comment.sortHot" : "comment.sortNew") }}</button>
      </div>

      <p v-if="error" class="notice notice--error" role="alert">{{ error }}</p>

      <div v-if="loading && !comments.length" class="cmt__ghosts"><div v-for="i in 4" :key="i" class="ghost" /></div>
      <p v-else-if="!comments.length" class="cmt__empty muted">{{ $t("comment.empty") }}</p>

      <ul v-else class="cmt__list">
        <li v-for="c in comments" :key="c.commentId" class="cmt__item" :class="{ 'cmt__item--pinned': on.kind === 'card' && c.isPinned }">
          <CommunityAvatar v-if="!c.removed" :handle="c.handle" :src="c.accountAvatar" :name="c.accountNickName" class="cmt__face" :class="{ 'cmt__card': c.handle }" @click="openCard(c, $event)" />
          <div class="cmt__body">
            <!-- 被移除的頂層只留一行說明；底下的回覆照常 -->
            <p v-if="c.removed" class="cmt__removed">{{ $t("comment.removed") }}</p>
            <template v-else>
            <div class="cmt__head">
              <button v-if="c.handle" type="button" class="cmt__who" aria-haspopup="dialog" @click="openCard(c, $event)"><CommunityName :handle="c.handle" :name="c.accountNickName" class="cmt__name" /></button>
              <CommunityName v-else :name="c.accountNickName" class="cmt__name" />
              <span v-if="c.isCreator" class="cmt__badge">{{ $t("comment.creator") }}</span>
              <span v-if="c.official" class="cmt__badge">{{ $t("comment.official") }}</span>
              <span v-if="on.kind === 'card' && c.isPinned" class="cmt__badge cmt__badge--author-pin"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m15 3 6 6-3 1-4 4v4l-2 2-3-5-5-3 2-2h4l4-4 1-3Z"/><path d="m8 16-5 5"/></svg>{{ $t("comment.authorPinned") }}</span>
              <span v-if="on.kind === 'post' && (c.isPinned || (pinnedId && c.commentId === pinnedId))" class="cmt__badge cmt__badge--pin">{{ $t("comment.pinned") }}</span>
              <span v-if="c.score" class="cmt__stars" role="img" :aria-label="$t('score.stars', { n: c.score })">{{ "★".repeat(c.score) }}<span class="cmt__stars-off">{{ "★".repeat(5 - c.score) }}</span></span>
              <span class="subtle">{{ relativeTime(Date.parse(c.createTime)) }}</span>
            </div>
            <p class="cmt__text">{{ c.content }}</p>
            <div class="cmt__actions">
              <button class="cmt__act" :class="{ 'is-on': c.isLiked }" :aria-label="$t('comment.like')" :aria-pressed="c.isLiked" @click="toggleLike(c)">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13.6S2.5 10.2 2.5 6.4A2.9 2.9 0 0 1 8 4.9a2.9 2.9 0 0 1 5.5 1.5c0 3.8-5.5 7.2-5.5 7.2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /></svg>
                {{ c.likeCount || "" }}
              </button>
              <button v-if="session.me && !blocked" class="cmt__act" @click="replyTo = { root: c, target: c }; replyDraft = ''">{{ $t("comment.reply") }}</button>
              <button v-if="canPin || (on.kind === 'card' && c.canPin)" class="cmt__act" :disabled="pinning" @click="togglePin(c)">{{ $t((on.kind === 'card' ? c.isPinned : pinnedId === c.commentId) ? "comment.unpin" : "comment.pin") }}</button>
              <button v-if="c.canDelete" class="cmt__act cmt__act--danger" @click="remove(c)">{{ $t("comment.delete") }}</button>
              <button v-if="reportable(c)" class="cmt__act cmt__act--report" @click="report(c)">{{ $t("comment.report") }}</button>
            </div>
            </template>

            <ul v-if="repliesOf(c).length" class="cmt__replies">
              <li v-for="r in repliesOf(c)" :key="r.commentId" class="cmt__reply">
                <CommunityAvatar :handle="r.handle" :src="r.accountAvatar" :name="r.accountNickName" class="cmt__face cmt__face--sm" :class="{ 'cmt__card': r.handle }" @click="openCard(r, $event)" />
                <div class="cmt__body">
                  <div class="cmt__head">
                    <button v-if="r.handle" type="button" class="cmt__who" aria-haspopup="dialog" @click="openCard(r, $event)"><CommunityName :handle="r.handle" :name="r.accountNickName" class="cmt__name" /></button>
                    <CommunityName v-else :name="r.accountNickName" class="cmt__name" />
                    <span v-if="r.isCreator" class="cmt__badge">{{ $t("comment.creator") }}</span>
                    <span v-if="r.official" class="cmt__badge">{{ $t("comment.official") }}</span>
                    <span class="subtle">{{ relativeTime(Date.parse(r.createTime)) }}</span>
                  </div>
                  <p class="cmt__text"><span v-if="r.replyToNickName && r.parentId !== c.commentId" class="cmt__to">@{{ r.replyToNickName }} </span>{{ r.content }}</p>
                  <div class="cmt__actions">
                    <button class="cmt__act" :class="{ 'is-on': r.isLiked }" :aria-label="$t('comment.like')" :aria-pressed="r.isLiked" @click="toggleLike(r)">
                      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13.6S2.5 10.2 2.5 6.4A2.9 2.9 0 0 1 8 4.9a2.9 2.9 0 0 1 5.5 1.5c0 3.8-5.5 7.2-5.5 7.2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /></svg>
                      {{ r.likeCount || "" }}
                    </button>
                    <!-- 只有公開的頂層收得到回覆：被移除的頂層底下不給回 -->
                    <button v-if="session.me && !blocked && c.status === 'visible'" class="cmt__act" @click="replyTo = { root: c, target: r }; replyDraft = ''">{{ $t("comment.reply") }}</button>
                    <button v-if="r.canDelete" class="cmt__act cmt__act--danger" @click="remove(r)">{{ $t("comment.delete") }}</button>
                    <button v-if="reportable(r)" class="cmt__act cmt__act--report" @click="report(r)">{{ $t("comment.report") }}</button>
                  </div>
                </div>
              </li>
            </ul>
            <button v-if="moreReplies(c)" class="cmt__more" @click="showAllReplies(c)">{{ expanded[c.commentId] ? $t("comment.loadMore") : $t("comment.viewReplies", { n: c.replyCount }) }}</button>

            <div v-if="!blocked && replyTo?.root.commentId === c.commentId" class="cmt__box cmt__box--reply">
              <textarea autocomplete="off" v-model="replyDraft" class="input cmt__input" :maxlength="MAX" :placeholder="$t('comment.replyTo', { name: replyTo!.target.accountNickName })" rows="2" autofocus />
              <div class="cmt__box-foot">
                <button class="btn btn--ghost btn--sm" @click="replyTo = null">{{ $t("comment.cancel") }}</button>
                <button class="btn btn--primary btn--sm" :disabled="sending || !replyDraft.trim()" @click="submit(replyTo!.root, replyTo!.target)">{{ $t("comment.submit") }}</button>
              </div>
            </div>
          </div>
        </li>
      </ul>

      <button v-if="hasMore && !loading" class="btn btn--sm cmt__load" @click="more()">{{ $t("comment.loadMore") }}</button>
      <NameCard v-if="card" :handle="card.handle" :name="card.name" :src="card.src" :anchor="card.anchor" @close="card = null" />
      <ReportCommentDialog v-if="reporting" :comment-id="reporting.commentId" @close="reporting = null" @reported="reported" />
      <div class="toast" role="status" :hidden="!toast">{{ toast }}</div>
    </template>
  </section>
</template>

<style scoped>
.cmt { display: grid; gap: var(--s-4); }
.cmt__composer { display: flex; gap: var(--s-3); }
.cmt__face { width: 36px; height: 36px; border-radius: 999px; object-fit: cover; flex: none; }
.cmt__face--sm { width: 28px; height: 28px; }
.cmt__face.mono { font-size: 14px; }
.cmt__face--sm.mono { font-size: 12px; }
.cmt__box { flex: 1; min-width: 0; display: grid; gap: var(--s-2); }
.cmt__box--reply { margin-top: var(--s-3); }
.cmt__input { resize: vertical; min-height: 64px; line-height: 1.6; padding: 10px 12px; }
.cmt__box-foot { display: flex; justify-content: flex-end; align-items: center; gap: var(--s-2); }
.cmt__box-foot .subtle { margin-right: auto; font-variant-numeric: tabular-nums; }
.cmt__gate { display: grid; justify-items: center; gap: var(--s-3); padding: var(--s-6) 0; text-align: center; }
.cmt__gate svg { color: var(--text-3); }
.cmt__gate p { margin: 0; color: var(--text-2); font-size: 14px; line-height: 1.6; }
.cmt__login { white-space: nowrap; }
.cmt__closed { margin: 0; }
.cmt__sort { justify-self: start; }
.cmt__ghosts { display: grid; gap: var(--s-3); }
.cmt__ghosts .ghost { height: 64px; }
.cmt__empty { padding: var(--s-6) 0; text-align: center; font-size: 13.5px; }

.cmt__list, .cmt__replies { list-style: none; margin: 0; padding: 0; display: grid; }
.cmt__item { display: flex; gap: var(--s-3); padding: var(--s-4) 0; box-shadow: 0 -1px 0 var(--line); }
.cmt__item:first-child { box-shadow: none; padding-top: 0; }
.cmt__item.cmt__item--pinned { padding: var(--s-4); border-radius: var(--r-sm); background: var(--surface-2); box-shadow: none; margin-bottom: var(--s-2); }
.cmt__item--pinned .cmt__face { background: var(--surface); }
.cmt__badge--author-pin { display: inline-flex; align-items: center; gap: var(--s-1); white-space: nowrap; }
.cmt__badge--author-pin svg { width: 11px; height: 11px; flex: none; }
.cmt__body { flex: 1; min-width: 0; display: grid; gap: 4px; }
.cmt__head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.cmt__name { font-size: 13.5px; font-weight: 600; }
/* 名字是開名片卡的按鈕，外觀維持純文字 */
.cmt__who { display: inline-flex; min-width: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
.cmt__who:hover .cmt__name { text-decoration: underline; }
.cmt__card { cursor: pointer; }
a.cmt__name:hover { color: var(--accent-text); }
.cmt__badge { padding: 1px 6px; border-radius: 5px; font-size: 11px; font-weight: 600; background: var(--accent-tint); color: var(--accent-text); }
.cmt__badge--pin { background: var(--surface-2); color: var(--text-2); }
.cmt__removed { margin: 0; font-size: 13.5px; color: var(--text-3); }
.cmt__text { margin: 0; font-size: 14px; line-height: 1.65; white-space: pre-wrap; word-break: break-word; }
.cmt__to { color: var(--accent-text); }
.cmt__actions { display: flex; gap: var(--s-3); margin-top: 2px; }
.cmt--card .cmt__actions { flex-wrap: wrap; row-gap: 2px; }
.cmt--card .cmt__act { min-height: var(--h-sm); min-width: var(--h-sm); white-space: nowrap; }
.cmt--card > .toast { width: max-content; max-width: calc(100vw - var(--s-4) - var(--s-4)); }
.cmt__act { display: inline-flex; align-items: center; gap: 4px; padding: 2px 0; background: none; border: 0; font-size: 12.5px; color: var(--text-3); cursor: pointer; }
.cmt__act svg { width: 14px; height: 14px; }
.cmt__act:hover { color: var(--text); }
.cmt__act.is-on { color: var(--accent-text); }
.cmt__act.is-on svg path { fill: var(--accent-text); stroke: var(--accent-text); }
.cmt__act--danger:hover { color: var(--danger); }
/* 檢舉排在最後、靠右，跟讚與回覆分開，不會誤按 */
.cmt__act--report { margin-left: auto; }
.cmt__replies { margin-top: var(--s-2); gap: var(--s-3); }
.cmt__reply { display: flex; gap: var(--s-2); }
.cmt__more { width: fit-content; margin-top: 4px; padding: 0; background: none; border: 0; font-size: 12.5px; font-weight: 500; color: var(--accent-text); cursor: pointer; }
.cmt__load { justify-self: center; }
.cmt__stars { color: var(--gold); font-size: 12px; letter-spacing: 1px; line-height: 1; }
.cmt__stars-off { color: var(--border-strong); }
</style>
