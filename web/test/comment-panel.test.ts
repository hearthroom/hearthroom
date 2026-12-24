/**
 * 留言面板的審核狀態：自己被攔下的留言留在原位標「審核中」；被移除的頂層只留一行說明、回覆照常；
 * 別人的公開留言可以檢舉。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, ref, type App } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { i18n } from "../src/lib/i18n";
import { confirmState, settleConfirm } from "../src/lib/confirm";

const base = { parentId: "", rootId: "", replyToNickName: "", likeCount: 0, replyCount: 0, createTime: new Date().toISOString(), accountAvatar: "", isLiked: false, isCreator: false, score: null };
const comment = (id: string, extra: Record<string, unknown> = {}) => ({ ...base, commentId: id, content: `text ${id}`, accountNickName: `name ${id}`, handle: `h${id}`, isOwner: false, canDelete: false, status: "visible", removed: false, ...extra });

const api = vi.hoisted(() => ({
  setCardCommentPin: vi.fn(async () => ({isPinned:true})),
  list: [] as unknown[],
  fetchComments: vi.fn(),
  fetchCommentCount: vi.fn(async () => ({ count: 1 })),
  fetchReplies: vi.fn(async () => ({ total: 0, replies: [] })),
  createComment: vi.fn(),
  deleteComment: vi.fn(),
  likeComment: vi.fn(),
  reportComment: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../src/lib/api", async (original) => ({ ...(await original<object>()), ...api, fetchComments: (...a: unknown[]) => api.fetchComments(...a) }));
const tokenFixture = vi.hoisted(() => ({ accessToken: vi.fn(async () => "synthetic") }));
vi.mock("../src/lib/session", async () => {
  const { reactive } = await import("vue");
  const session = reactive({ me: { accountNumId: 7, avatar: "" }, ready: true, authExpired: false, accessToken: tokenFixture.accessToken });
  return { useSession: () => session };
});
vi.mock("../src/lib/community-appearance", async (original) => ({ ...(await original<object>()), usePublicAppearance: () => ref(null) }));
vi.mock("../src/lib/track", () => ({ track: () => {}, currentSurface: () => "web" }));
const staff = vi.hoisted(() => ({ reviewer: false as boolean | null, role: "reviewer" as string, blogWriter: false, setPostState: vi.fn(async () => ({})) }));
vi.mock("../src/lib/review", () => ({ useReviewer: () => staff }));
vi.mock("../src/lib/blog", async (original) => ({ ...(await original<object>()), setPostState: (...a: unknown[]) => staff.setPostState(...a) }));

import { ApiError } from "../src/lib/api";
import { useSession } from "../src/lib/session";
import CommentPanel from "../src/components/CommentPanel.vue";

let app: App, host: HTMLElement;
beforeEach(async () => {
  i18n.global.locale.value = "zh-Hant";
  Object.assign(staff, { reviewer: false, role: "reviewer", blogWriter: false });
  Object.assign(useSession(), { me: { accountNumId: 7, avatar: "" }, ready: true, authExpired: false });
  tokenFixture.accessToken.mockReset().mockResolvedValue("synthetic");
  api.list = [];
  api.deleteComment.mockReset();
  api.fetchComments.mockReset().mockImplementation(async () => ({ total: api.list.length, comments: api.list, isRoleCreator: false }));
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(() => { app?.unmount(); host.remove(); document.body.innerHTML = ""; vi.clearAllMocks(); vi.unstubAllGlobals(); settleConfirm(false); });

async function mount(props: Record<string, unknown> = { cardId: "1", roleId: "r1" }, waitForRead = true) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/:p(.*)*", component: { render: () => null } }] });
  await router.push("/cards/1");
  app = createApp(CommentPanel, props).use(router).use(i18n);
  app.mount(host);
  if (waitForRead) await vi.waitFor(() => expect(api.fetchComments).toHaveBeenCalled());
  await nextTick();
}
const t = (k: string) => i18n.global.t(k);
const buttons = (root: ParentNode, text: string) => [...root.querySelectorAll("button")].filter((b) => b.textContent?.trim() === text);

it.each([
  { cardId: "1", roleId: "r1" },
  { target: { kind: "post", postId: "p1", commentsClosed: true } },
  { target: { kind: "workshop", workshopId: "w1" } },
])("keeps comment reads behind the pending session and guest gate", async props => {
  Object.assign(useSession(), { ready: false, me: null });
  await mount(props, false);
  expect(host.querySelectorAll(".cmt__ghosts .ghost")).toHaveLength(4);
  expect(host.querySelector(".cmt__gate")).toBeNull();
  expect(api.fetchComments).not.toHaveBeenCalled();

  Object.assign(useSession(), { ready: true });
  await nextTick();
  expect(host.querySelector(".cmt__gate a")?.getAttribute("href")).toBe("/login?returnTo=%2Fcards%2F1%23comments");
  expect(host.textContent).toContain("登入後查看留言");
  expect(host.querySelector(".cmt__composer, .cmt__empty, .cmt__list, .cmt__sort")).toBeNull();
  expect(api.fetchComments).not.toHaveBeenCalled();
  expect(api.fetchReplies).not.toHaveBeenCalled();

  api.list = [comment("signed-in")];
  Object.assign(useSession(), { me: { accountNumId: 7, avatar: "" } });
  await vi.waitFor(() => expect(host.textContent).toContain("text signed-in"));
  expect(host.querySelector(".cmt__gate")).toBeNull();
});

it("opens interactive sign-in when the comments API rejects the current identity", async () => {
  api.fetchComments.mockRejectedValueOnce(new ApiError(401, "Expired"));
  await mount();
  await vi.waitFor(() => expect(host.querySelector(".cmt__gate a")).not.toBeNull());
  expect(new URL(host.querySelector<HTMLAnchorElement>(".cmt__gate a")!.href).searchParams.get("reauth")).toBe("1");
  expect(host.querySelector("[role=alert], .cmt__composer, .cmt__list")).toBeNull();
});

it("refreshes after the real delete client receives 204 and immediately frees the deleted pin slot", async () => {
  api.list = [comment('p1',{isPinned:true,canPin:true,canDelete:true}),comment('p2',{isPinned:true,canPin:true}),comment('p3',{isPinned:true,canPin:true}),comment('fourth',{canPin:true})];
  const real = await vi.importActual<typeof import('../src/lib/api')>('../src/lib/api');
  const fetcher=vi.fn(async()=>new Response(null,{status:204}));
  vi.stubGlobal('fetch',fetcher);
  api.deleteComment.mockImplementationOnce(async(id:string,token:string)=>{
    await real.deleteComment(id,token);
    api.list=api.list.filter(c=>(c as {commentId:string}).commentId!==id);
  });
  await mount();
  const reads=api.fetchComments.mock.calls.length;
  buttons(host,t('comment.delete'))[0]!.click();
  await vi.waitFor(()=>expect(confirmState.current?.danger).toBe(true));
  settleConfirm(true);
  await vi.waitFor(()=>expect(api.fetchComments).toHaveBeenCalledTimes(reads+1));
  await vi.waitFor(()=>expect(host.querySelectorAll('.cmt__item--pinned')).toHaveLength(2));
  expect(host.textContent).not.toContain('text p1');
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/comments/p1'),expect.objectContaining({method:'DELETE'}));
  buttons(host,t('comment.pin'))[0]!.click();
  await vi.waitFor(()=>expect(api.setCardCommentPin).toHaveBeenLastCalledWith('1','fourth',true,'synthetic'));
  expect(host.querySelector('.notice--error')).toBeNull();
});

it("keeps the existing pins and does not refresh or free a slot when the real delete client gets 403", async () => {
  api.list = [comment('p1',{isPinned:true,canPin:true,canDelete:true}),comment('p2',{isPinned:true,canPin:true}),comment('p3',{isPinned:true,canPin:true}),comment('fourth',{canPin:true})];
  const real = await vi.importActual<typeof import('../src/lib/api')>('../src/lib/api');
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:'forbidden'}),{status:403,headers:{'Content-Type':'application/json'}})));
  api.deleteComment.mockImplementationOnce(real.deleteComment);
  await mount();
  const reads=api.fetchComments.mock.calls.length,pins=api.setCardCommentPin.mock.calls.length;
  buttons(host,t('comment.delete'))[0]!.click();
  await vi.waitFor(()=>expect(confirmState.current?.danger).toBe(true));settleConfirm(true);
  await vi.waitFor(()=>expect(host.querySelector('.notice--error')).not.toBeNull());
  expect(api.fetchComments).toHaveBeenCalledTimes(reads);
  expect(host.querySelectorAll('.cmt__item--pinned')).toHaveLength(3);
  buttons(host,t('comment.pin'))[0]!.click();await nextTick();
  expect(api.setCardCommentPin).toHaveBeenCalledTimes(pins);
  expect(host.querySelector('[role=status]')?.textContent).toBe(i18n.global.t('comment.pinLimit',{limit:3}));
});

it.each([
  ["like", false, "PUT", "1"],
  ["taking a like back", true, "DELETE", ""],
])("keeps %s after the real client receives 204", async (_what, isLiked, method, count) => {
  api.list = [comment("c1", { isLiked, likeCount: isLiked ? 1 : 0 })];
  const real = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetcher);
  let settled = false;
  api.likeComment.mockImplementationOnce((...a: Parameters<typeof real.likeComment>) => real.likeComment(...a).finally(() => { settled = true; }));
  await mount();
  const like = () => host.querySelector<HTMLButtonElement>(`[aria-label="${t("comment.like")}"]`)!;
  await vi.waitFor(() => expect(like()).not.toBeNull());
  like().click();
  await vi.waitFor(() => expect(settled).toBe(true));
  await nextTick();
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/comments/c1/like"), expect.objectContaining({ method }));
  expect(like().getAttribute("aria-pressed")).toBe(String(!isLiked));
  expect(like().textContent!.trim()).toBe(count);
});

it("puts the like back when the server refuses it", async () => {
  api.list = [comment("c1", { isLiked: false, likeCount: 0 })];
  const real = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  let refuse!: (r: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { refuse = resolve; })));
  api.likeComment.mockImplementationOnce(real.likeComment);
  await mount();
  const like = () => host.querySelector<HTMLButtonElement>(`[aria-label="${t("comment.like")}"]`)!;
  await vi.waitFor(() => expect(like()).not.toBeNull());
  like().click();
  await vi.waitFor(() => expect(like().getAttribute("aria-pressed")).toBe("true"));
  expect(like().textContent!.trim()).toBe("1");
  await vi.waitFor(() => expect(refuse).toBeTypeOf("function"));
  refuse(Response.json({ error: "forbidden" }, { status: 403 }));
  await vi.waitFor(() => expect(like().getAttribute("aria-pressed")).toBe("false"));
  expect(like().textContent!.trim()).toBe("");
});

it("pins an authorized card comment in place and preserves the composer", async () => {
  api.list=[comment('first'),comment('older',{canPin:true})];
  await mount();
  expect(buttons(host,t('comment.pin'))).toHaveLength(1);
  const requests=api.fetchComments.mock.calls.length;
  const draft=host.querySelector<HTMLTextAreaElement>('.cmt__composer textarea')!;
  draft.value='keep draft';draft.dispatchEvent(new Event('input'));await nextTick();
  buttons(host,t('comment.pin'))[0]!.click();
  await vi.waitFor(()=>expect(api.setCardCommentPin).toHaveBeenCalledWith('1','older',true,'synthetic'));
  await vi.waitFor(()=>expect(host.querySelector('.cmt__item .cmt__text')?.textContent).toBe('text older'));
  expect(api.fetchComments).toHaveBeenCalledTimes(requests);
  expect(draft.value).toBe('keep draft');
  expect(host.querySelector('.cmt__item--pinned')?.textContent).toContain(t('comment.authorPinned'));
  expect(host.querySelector('[role=status]')?.textContent).toBe(t('comment.pinSuccess'));
  buttons(host,t('comment.unpin'))[0]!.click();
  await vi.waitFor(()=>expect(api.setCardCommentPin).toHaveBeenLastCalledWith('1','older',false,'synthetic'));
  await vi.waitFor(()=>expect(host.querySelector('.cmt__item--pinned')).toBeNull());
});

it("explains the pin cap without disabling the button or sending a request", async () => {
  api.list=[comment('p1',{isPinned:true,canPin:true}),comment('p2',{isPinned:true,canPin:true}),comment('p3',{isPinned:true,canPin:true}),comment('fourth',{canPin:true})];
  await mount();
  const n=api.setCardCommentPin.mock.calls.length;
  const b=buttons(host,t('comment.pin'))[0]!;
  expect(b.disabled).toBe(false);b.click();await nextTick();
  expect(api.setCardCommentPin).toHaveBeenCalledTimes(n);
  expect(host.querySelector('[role=status]')?.textContent).toBe(i18n.global.t('comment.pinLimit',{limit:3}));
});

it("keeps the list unchanged and shows a status message when pinning fails", async () => {
  api.list=[comment('first'),comment('other',{canPin:true})];
  api.setCardCommentPin.mockRejectedValueOnce(new Error('network'));
  await mount();buttons(host,t('comment.pin'))[0]!.click();
  await vi.waitFor(()=>expect(host.querySelector('[role=status]')?.textContent).toBe(t('comment.pinFailed')));
  expect(host.querySelector('.cmt__item .cmt__text')?.textContent).toBe('text first');
  expect(host.querySelector('.notice--error')).toBeNull();
});

it("shows a new comment right away with the usual actions and no review badge (rules only flag it for moderators)", async () => {
  await mount();
  api.createComment.mockImplementation(async () => { api.list = [comment("new", { isOwner: true, canDelete: true, content: "hello" })]; return { commentId: "new", status: "visible" }; });
  const box = host.querySelector<HTMLTextAreaElement>(".cmt__composer textarea")!;
  box.value = "hello"; box.dispatchEvent(new Event("input")); await nextTick();
  buttons(host, t("comment.submit"))[0]!.click();
  await vi.waitFor(() => expect(host.querySelector(".cmt__item .cmt__text")?.textContent).toBe("hello"));
  const item = host.querySelector(".cmt__item")!;
  expect(host.querySelector<HTMLTextAreaElement>(".cmt__composer textarea")!.value).toBe("");
  expect(item.querySelectorAll(".cmt__badge")).toHaveLength(0);
  expect(buttons(item, t("comment.reply"))).toHaveLength(1);
  expect(item.querySelector(`[aria-label="${t("comment.like")}"]`)).not.toBeNull();
});

it("shows a removed top-level comment as one line without its author or actions, and keeps its replies", async () => {
  api.list = [comment("gone", { removed: true, status: "removed", content: "", canDelete: false, replyCount: 1, replies: [comment("child", { rootId: "gone", parentId: "gone" })] })];
  await mount();
  const item = host.querySelector(".cmt__item")!;
  expect(item.textContent).toContain(t("comment.removed"));
  expect(item.textContent).not.toContain("name gone");
  expect(item.textContent).toContain("text child");
  const top = item.querySelector(":scope > .cmt__body > .cmt__actions");
  expect(top).toBeNull();
  // 底下那則回覆照常能檢舉；被移除的那則沒有自己的檢舉鍵
  expect(buttons(item, t("comment.report"))).toHaveLength(1);
  expect(buttons(item, t("comment.delete"))).toHaveLength(0);
});

it("opens the author's name card from the comment name or avatar, and closes it with Escape", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(String(url).endsWith("/badges") ? { items: [], featured: [] } : { members: {} }), { status: 200, headers: { "Content-Type": "application/json" } })));
  api.list = [comment("a"), comment("anon", { handle: "" })];
  await mount();
  expect(host.querySelectorAll(".cmt__who")).toHaveLength(1);
  host.querySelector<HTMLButtonElement>(".cmt__who")!.click();
  await vi.waitFor(() => expect(document.querySelector(".name-card")?.getAttribute("aria-label")).toBe("name a 的名片"));
  expect(document.querySelector(".name-card a")?.getAttribute("href")).toBe("/authors/ha");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await nextTick();
  expect(document.querySelector(".name-card")).toBeNull();
  host.querySelector<HTMLElement>(".cmt__face")!.click();
  await vi.waitFor(() => expect(document.querySelector(".name-card")).not.toBeNull());
});

it("reports someone else's comment with the chosen reason", async () => {
  api.list = [comment("c1"), comment("mine", { isOwner: true, canDelete: true })];
  await mount();
  expect(buttons(host.querySelectorAll(".cmt__item")[1]!, t("comment.report"))).toHaveLength(0);
  buttons(host.querySelector(".cmt__item")!, t("comment.report"))[0]!.click();
  await nextTick();
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.textContent).toContain(t("comment.reportTitle"));
  const spam = dialog.querySelector<HTMLInputElement>("input[value=spam]")!;
  spam.checked = true; spam.dispatchEvent(new Event("change")); await nextTick();
  buttons(dialog, t("comment.reportSubmit"))[0]!.click();
  await vi.waitFor(() => expect(api.reportComment).toHaveBeenCalledWith("c1", { reason: "spam", note: "" }, "synthetic"));
  await vi.waitFor(() => expect(host.textContent).toContain(t("comment.reportThanks")));
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

it("keeps Tab inside the report dialog: the last control wraps to the first and back", async () => {
  api.list = [comment("c1")];
  await mount();
  buttons(host.querySelector(".cmt__item")!, t("comment.report"))[0]!.click();
  await nextTick(); await nextTick();
  const dialog = document.querySelector<HTMLElement>("[role=dialog]")!;
  const first = dialog.querySelector<HTMLInputElement>("input[value=spam]")!;
  const last = buttons(dialog, t("dialog.cancel"))[0]!; // 還沒選理由：送出鍵停用，不算在內
  const tab = (shiftKey: boolean) => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }));
  last.focus(); tab(false);
  expect(document.activeElement).toBe(first);
  tab(true);
  expect(document.activeElement).toBe(last);
});

it("offers reply only under a public top-level comment, not under a removed one", async () => {
  const child = (id: string, root: string) => comment(id, { rootId: root, parentId: root });
  api.list = [
    comment("gone", { removed: true, status: "removed", content: "", replyCount: 1, replies: [child("c1", "gone")] }),
    comment("open", { replyCount: 1, replies: [child("c3", "open")] }),
  ];
  await mount();
  const [gone, open] = [...host.querySelectorAll(".cmt__item")];
  expect(buttons(gone!, t("comment.reply"))).toHaveLength(0);
  expect(buttons(open!, t("comment.reply"))).toHaveLength(2);
});

it("reads card comments from the card, without a sort", async () => {
  await mount();
  expect(api.fetchComments).toHaveBeenCalledWith("1", 1, "synthetic", undefined);
  expect(host.querySelector(".cmt__sort")).toBeNull();
});

const postTarget = (extra: Record<string, unknown> = {}) => ({ target: { kind: "post", postId: "p1", ...extra } });

it("on a post, marks official commenters and the pinned comment, and switches between hot and new", async () => {
  api.list = [comment("pin", { official: true }), comment("c2")];
  api.fetchComments.mockImplementation(async () => ({ total: 2, comments: api.list, isRoleCreator: false, pinnedCommentId: "pin" }));
  await mount(postTarget());
  expect(api.fetchComments).toHaveBeenLastCalledWith({ postId: "p1" }, 1, "synthetic", "hot");
  const [pin, other] = [...host.querySelectorAll(".cmt__item")];
  expect(pin!.textContent).toContain(t("comment.official"));
  expect(pin!.textContent).toContain(t("comment.pinned"));
  expect(other!.textContent).not.toContain(t("comment.official"));
  expect(other!.textContent).not.toContain(t("comment.pinned"));
  buttons(host, t("comment.sortNew"))[0]!.click();
  await vi.waitFor(() => expect(api.fetchComments).toHaveBeenLastCalledWith({ postId: "p1" }, 1, "synthetic", "new"));
  expect(buttons(host, t("comment.sortNew"))[0]!.getAttribute("aria-pressed")).toBe("true");
});

it("on a post with comments closed, keeps the comments but offers no composer or reply", async () => {
  api.list = [comment("c1")];
  await mount(postTarget({ commentsClosed: true }));
  expect(host.textContent).toContain(t("comment.closed"));
  expect(host.querySelector(".cmt__composer")).toBeNull();
  expect(host.textContent).toContain("text c1");
  expect(buttons(host, t("comment.reply"))).toHaveLength(0);
});

it("closes the composer when the post is closed while someone is writing", async () => {
  await mount(postTarget());
  const { ApiError } = await import("../src/lib/api");
  api.createComment.mockRejectedValue(new ApiError(403, "closed", "blog_comments_closed"));
  const box = host.querySelector<HTMLTextAreaElement>(".cmt__composer textarea")!;
  box.value = "hello"; box.dispatchEvent(new Event("input")); await nextTick();
  buttons(host, t("comment.submit"))[0]!.click();
  await vi.waitFor(() => expect(host.textContent).toContain(t("comment.closed")));
  expect(api.createComment).toHaveBeenCalledWith({ postId: "p1" }, { content: "hello", parentId: undefined, rootId: undefined }, "synthetic");
  expect(host.querySelector(".cmt__composer")).toBeNull();
});

it("lets a blog writer pin a public comment on a post and unpin it again", async () => {
  Object.assign(staff, { reviewer: false, blogWriter: true });
  let pinned: string | null = null;
  api.list = [comment("c1"), comment("gone", { removed: true, status: "removed", content: "", replyCount: 1, replies: [comment("child", { rootId: "gone", parentId: "gone" })] })];
  api.fetchComments.mockImplementation(async () => ({ total: 2, comments: api.list, isRoleCreator: false, pinnedCommentId: pinned }));
  staff.setPostState.mockImplementation(async (_t: unknown, _id: unknown, change: { pinnedCommentId: string | null }) => { pinned = change.pinnedCommentId; return {}; });
  await mount(postTarget());
  const [first, gone] = [...host.querySelectorAll(".cmt__item")];
  expect(buttons(gone!, t("comment.pin"))).toHaveLength(0);
  buttons(first!, t("comment.pin"))[0]!.click();
  await vi.waitFor(() => expect(host.querySelector(".cmt__item .cmt__badge--pin")).not.toBeNull());
  expect(staff.setPostState).toHaveBeenLastCalledWith("synthetic", "p1", { pinnedCommentId: "c1" }, expect.any(String));
  buttons(host.querySelector(".cmt__item")!, t("comment.unpin"))[0]!.click();
  await vi.waitFor(() => expect(staff.setPostState).toHaveBeenLastCalledWith("synthetic", "p1", { pinnedCommentId: null }, expect.any(String)));
  await vi.waitFor(() => expect(host.querySelector(".cmt__badge--pin")).toBeNull());
});

it("offers no pin to readers, reviewers who cannot write the blog, or on card comments", async () => {
  api.list = [comment("c1")];
  await mount(postTarget());
  expect(buttons(host, t("comment.pin"))).toHaveLength(0);
  app.unmount(); host.innerHTML = "";
  Object.assign(staff, { reviewer: true, role: "owner", blogWriter: false });
  await mount(postTarget());
  expect(buttons(host, t("comment.pin"))).toHaveLength(0);
  app.unmount(); host.innerHTML = "";
  Object.assign(staff, { reviewer: true, role: "owner", blogWriter: true });
  await mount();
  expect(buttons(host, t("comment.pin"))).toHaveLength(0);
});

it("names the like button for screen readers and reports whether it is on", async () => {
  api.list = [comment("c1", { isLiked: true, likeCount: 2 })];
  await mount();
  const like = host.querySelector<HTMLButtonElement>(".cmt__item .cmt__act")!;
  expect(like.getAttribute("aria-label")).toBe(t("comment.like"));
  expect(like.getAttribute("aria-pressed")).toBe("true");
});

it("a muted viewer sees until when they can comment again, with no composer and no reply", async () => {
  const until = Date.UTC(2030, 0, 2, 3, 4);
  api.list = [comment("c1")];
  api.fetchComments.mockImplementation(async () => ({ total: 1, comments: api.list, isRoleCreator: false, mutedUntil: until }));
  await mount();
  const { dateTime } = await import("../src/lib/format");
  expect(host.textContent).toContain(i18n.global.t("comment.error.mutedUntil", { date: dateTime(until) }));
  expect(host.querySelector(".cmt__composer")).toBeNull();
  expect(buttons(host, t("comment.reply"))).toHaveLength(0);
  expect(host.textContent).toContain("text c1");
});

it("a permanent mute says so; a mute found on send folds the composer", async () => {
  api.list = [comment("c1")];
  await mount();
  const { ApiError } = await import("../src/lib/api");
  api.createComment.mockRejectedValue(new ApiError(403, "muted", "comment_muted"));
  api.fetchComments.mockImplementation(async () => ({ total: 1, comments: api.list, isRoleCreator: false, mutedUntil: null }));
  const box = host.querySelector<HTMLTextAreaElement>(".cmt__composer textarea")!;
  box.value = "hello"; box.dispatchEvent(new Event("input")); await nextTick();
  buttons(host, t("comment.submit"))[0]!.click();
  await vi.waitFor(() => expect(host.textContent).toContain(t("comment.error.mutedPermanent")));
  expect(host.querySelector(".cmt__composer")).toBeNull();
  expect(buttons(host, t("comment.reply"))).toHaveLength(0);
});

it("shows a temporary token failure without an unhandled like action or optimistic mutation", async () => {
  api.list = [comment("c1")];
  await mount();
  const errors: unknown[] = [];
  app.config.errorHandler = error => { errors.push(error); };
  const { AuthUnavailable } = await import("../src/lib/oauth");
  tokenFixture.accessToken.mockRejectedValue(new AuthUnavailable(t("state.serverBusy")));
  const like = host.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!;
  expect(like).not.toBeNull();
  like.click();
  await new Promise(resolve => setTimeout(resolve, 40));
  expect(errors).toEqual([]);
  expect(host.textContent).toContain(t("state.serverBusy"));
  expect(like.getAttribute('aria-pressed')).toBe('false');
});

it("clears cached newComments on /mine and marks the card's comment digest notice read when the author views the comments", async () => {
  const { createPinia, setActivePinia } = await import("pinia");
  const { lastShown } = await import("../src/lib/mine-memory");
  const { useNotifications } = await import("../src/lib/notifications");
  setActivePinia(createPinia());
  lastShown.set("mine:1", {
    rows: { arkolink: [{ num: 1, detailId: "1", roleId: "r1", zone: "zh-Hant", name: "月下獨酌", summary: "", avatarUrl: null, visibility: "public", talkNum: 0, registered: true, newComments: 3 }] },
    totals: { arkolink: 1 },
    quota: null,
  });
  const notices = useNotifications();
  notices.loaded = true;
  notices.unread = 1;
  notices.items = [{ id: "n1", kind: "card_comments", path: "/cards/1#comments", created_at: 1000, read_at: null, actor: null, card: { id: "1", name: "月下獨酌" }, extra: { count: 3 } }];
  api.fetchComments.mockImplementation(async () => ({ total: 2, comments: [comment("c1")], isRoleCreator: true }));
  await mount({ cardId: "1", roleId: "r1" });
  expect(lastShown.get("mine:1")?.rows.harbor?.[0]?.newComments).toBeUndefined();
  expect(notices.items[0]?.read_at).not.toBeNull();
  expect(notices.unread).toBe(0);

  const refreshSpy = vi.spyOn(notices, "refresh").mockResolvedValue();
  // 清單未載入，或上次展開時還沒有這筆通知，都要用摘要更新鈴鐺。
  for (const loaded of [false, true]) {
    app.unmount(); host.innerHTML = "";
    refreshSpy.mockClear();
    notices.loaded = loaded;
    notices.items = [];
    notices.unread = 1;
    await mount({ cardId: "1", roleId: "r1" });
    expect(refreshSpy).toHaveBeenCalledWith("zh-Hant");
  }
});
