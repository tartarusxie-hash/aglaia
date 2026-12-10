import { ApiError, getMe, initialAvatar, isLocalPreview, type User } from "./account-client";
import {
  addComment,
  createPost,
  getConversations,
  getFeedPage,
  getMessages,
  getPeoplePage,
  reportContent,
  toggleBlock,
  sendMessage,
  startConversation,
  toggleFollow,
  togglePostReaction,
  type CommunityProfile,
  type CommunityUser,
  type ConversationSummary,
  type Message,
  type Post,
} from "./community-client";

const en = document.documentElement.lang === "en";
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const nl2br = (value: string) => esc(value).replace(/\n/g, "<br />");
const icon = (name: "heart" | "bookmark" | "comment") => {
  const paths = {
    heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>',
    bookmark: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/>',
    comment: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.5 9.8 9.8 0 0 1-4-.9L3 21l1.9-4.4A8.4 8.4 0 1 1 21 11.5Z"/>',
  };
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
};
const text = {
  load: en ? "Loading community activity…" : "正在载入社区动态……",
  empty: en ? "Nothing here yet. Publish the first contribution." : "这里还没有内容，来发布第一条吧。",
  login: en ? "Please log in to continue." : "请先登录后继续。",
  published: en ? "Published. Your contribution is now in the community." : "发布成功，已经出现在社区动态中。",
  followed: en ? "Following this creator." : "已关注这位创作者。",
  unfollowed: en ? "No longer following this creator." : "已取消关注。",
  sent: en ? "Message sent." : "消息已发送。",
  failed: en ? "The action could not be completed. Please try again." : "操作未完成，请重试。",
  noWorks: en ? "No work has been uploaded yet." : "还没有人上传作品。",
  noPeople: en ? "No creators match your search." : "没有找到符合条件的创作者。",
  noConversations: en ? "No conversations yet. Find a creator and say hello." : "还没有会话。去「找人」认识一位创作者吧。",
  chooseFile: en ? "Choose an image or drop it here" : "选择图片，或拖到这里",
  selectFile: en ? "Please choose a work image." : "请选择要上传的作品图片。",
  rights: en ? "Please confirm you have the right to share this work." : "请确认你拥有发布该内容的权利。",
  official: en ? "Preview guide" : "预览向导",
  more: en ? "Load more" : "加载更多",
  report: en ? "Report" : "举报",
  reported: en ? "Report received. Thank you for helping keep the community useful." : "举报已提交，感谢你共同维护社区质量。",
  blocked: en ? "User blocked. Direct messages are now disabled in both directions." : "已拉黑该用户，双方私信已停用。",
  unblocked: en ? "User unblocked." : "已解除拉黑。",
};
// 只影响社区模块；沿用原版边框、圆角和颜色，不引入另一套视觉系统。
const style = document.createElement("style");
style.textContent = `
  .community-ui-primary { display:inline-flex; min-height:44px; align-items:center; justify-content:center; border-radius:6px; padding:8px 16px; background:var(--color-primary); color:var(--color-onprimary); font-size:14px; font-weight:600; }
  .community-ui-secondary { display:inline-flex; min-height:44px; align-items:center; justify-content:center; border:1px solid var(--color-linestrong); border-radius:6px; padding:8px 12px; background:var(--color-surface); font-size:14px; font-weight:500; }
  .community-ui-primary:hover { opacity:.9; } .community-ui-secondary:hover { background:var(--color-subtle); }
  .community-ui-primary:disabled, .community-ui-secondary:disabled { opacity:.5; }
  .community-ui-field { min-height:44px; width:100%; border:1px solid var(--color-linestrong); border-radius:6px; padding:9px 12px; background:var(--color-surface); font-size:15px; }
`;
document.head.appendChild(style);

let me: User | null = null;
let posts: Post[] = [];
let people: CommunityUser[] = [];
let conversations: ConversationSummary[] = [];
let activeConversation: string | null = null;
let activePeer: CommunityProfile | null = null;
let selectedFile: File | null = null;
let loadingMessages = false;
let feedPage = 1;
let feedTotal = 0;
let peoplePage = 1;
let peopleTotal = 0;
const PAGE_SIZE = 20;
const openComments = new Set<string>();
const blockedUsers = new Set<string>();

function toast(message: string) {
  const region = $("toast-region");
  if (!region) return;
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = message;
  region.appendChild(item);
  requestAnimationFrame(() => item.classList.add("is-visible"));
  setTimeout(() => {
    item.classList.remove("is-visible");
    setTimeout(() => item.remove(), 220);
  }, 3200);
}
function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : text.failed;
}
function showAlert(message: string) {
  const alert = $("community-alert");
  if (!alert) return;
  alert.textContent = message;
  alert.classList.toggle("hidden", !message);
}
function avatar(user: User | null, className = "h-10 w-10") {
  const name = user?.nickname || "?";
  return `<img src="${esc(user?.avatar_url || initialAvatar(name))}" alt="" width="40" height="40" class="${className} shrink-0 rounded-full border border-line object-cover" loading="lazy" />`;
}
function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(en ? "en-US" : "zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}
function loadingBlock() {
  return `<div class="space-y-4" aria-label="${text.load}"><div class="community-skeleton h-40"></div><div class="community-skeleton h-40"></div></div>`;
}
function emptyBlock(message: string, action = false) {
  return `<div class="border-y border-line py-12 text-center"><p class="text-ink2">${esc(message)}</p>${action ? `<button type="button" class="community-ui-secondary mt-5" data-open-composer>${en ? "Create a post" : "发布内容"}</button>` : ""}</div>`;
}

function postCard(post: Post) {
  const role = post.author?.role === "official" ? `<span class="ml-2 border border-line px-1.5 py-0.5 text-[10px] text-muted">${text.official}</span>` : "";
  const tags = post.tags.map((tag) => `<span class="border border-line px-2 py-1 text-[11px] text-ink2"># ${esc(tag)}</span>`).join("");
  const comments = post.comments.slice(-3).map((comment) => `<div class="mt-3 flex gap-2.5">${avatar(comment.author, "h-7 w-7")}<div class="min-w-0 text-sm"><p><strong>${esc(comment.author?.nickname)}</strong><span class="ml-2 text-xs text-muted">${formatDate(comment.created_at)}</span></p><p class="mt-1 whitespace-pre-wrap leading-relaxed text-ink2">${nl2br(comment.body)}</p></div></div>`).join("");
  return `<article id="post-${esc(post.id)}" class="community-post scroll-mt-32" data-post-id="${esc(post.id)}">
    <header class="flex items-center gap-3">${avatar(post.author)}<div class="min-w-0 flex-1"><p class="flex flex-wrap items-center font-semibold">${esc(post.author?.nickname)}${role}</p><p class="mt-0.5 text-xs text-muted">${formatDate(post.created_at)} · ${post.kind === "work" ? (en ? "Work" : "作品") : (en ? "Discussion" : "讨论")}</p></div></header>
    <h3 class="mt-5 text-xl font-semibold leading-snug">${esc(post.title)}</h3>
    <p class="mt-3 whitespace-pre-wrap text-[15px] leading-relaxed text-ink2">${nl2br(post.body)}</p>
    ${post.image_url ? `<img src="${esc(post.image_url)}" alt="${esc(post.title)}" width="1200" height="900" class="mt-5 aspect-[4/3] max-h-[620px] w-full rounded-md border border-line bg-subtle object-contain" loading="lazy" decoding="async" />` : ""}
    ${tags ? `<div class="mt-4 flex flex-wrap gap-2">${tags}</div>` : ""}
    <footer class="mt-5 flex flex-wrap items-center gap-1 border-t border-line pt-3">
      <button type="button" data-action="like" class="community-action" aria-pressed="${post.liked}">${icon("heart")}${en ? "Like" : "喜欢"} <span>${post.like_count}</span></button>
      <button type="button" data-action="favorite" class="community-action" aria-pressed="${post.favorited}">${icon("bookmark")}${en ? "Save" : "收藏"} <span>${post.favorite_count}</span></button>
      <button type="button" data-action="comment" class="community-action" aria-expanded="${openComments.has(post.id)}">${icon("comment")}${en ? "Comments" : "评论"} <span>${post.comments.length}</span></button>
      <button type="button" data-message-user="${esc(post.author_id)}" class="community-action ml-auto">${en ? "Message" : "私信"} ↗</button>
      <button type="button" data-report-type="post" data-report-id="${esc(post.id)}" class="community-action" aria-label="${text.report}">${text.report}</button>
    </footer>
    <div class="comment-area ${openComments.has(post.id) ? "" : "hidden"} border-t border-line pt-4" data-comments>
      <div>${comments || `<p class="text-sm text-muted">${en ? "No comments yet." : "还没有评论。"}</p>`}</div>
      <form class="comment-form mt-4 flex items-end gap-2" data-comment-form><label class="sr-only" for="comment-${esc(post.id)}">${en ? "Add a comment" : "添加评论"}</label><textarea id="comment-${esc(post.id)}" rows="1" maxlength="600" class="community-ui-field min-h-11 flex-1" placeholder="${en ? "Add something useful…" : "写下有帮助的评论……"}"></textarea><button class="community-ui-secondary shrink-0" type="submit">${en ? "Reply" : "评论"}</button></form>
    </div>
  </article>`;
}
function workCard(post: Post) {
  return `<article class="group rounded-lg border border-line bg-surface p-4" data-post-id="${esc(post.id)}"><div class="overflow-hidden rounded-md bg-subtle"><img src="${esc(post.image_url)}" alt="${esc(post.title)}" class="aspect-[4/3] w-full object-cover transition-transform duration-200 group-hover:scale-[1.015]" loading="lazy" /></div><div class="mt-4 flex items-start justify-between gap-3"><h3 class="text-lg font-semibold leading-snug">${esc(post.title)}</h3><button type="button" data-action="like" class="community-action shrink-0 !px-1" aria-pressed="${post.liked}" aria-label="${en ? "Like" : "喜欢"}">${icon("heart")} ${post.like_count}</button></div><p class="mt-2 line-clamp-3 text-sm leading-relaxed text-ink2">${esc(post.body)}</p><div class="mt-4 flex items-center gap-2 border-t border-line pt-3">${avatar(post.author, "h-7 w-7")}<span class="text-sm font-medium">${esc(post.author?.nickname)}</span><button type="button" data-message-user="${esc(post.author_id)}" class="ml-auto min-h-11 text-sm text-ink2 hover:underline">${en ? "Message" : "私信"} ↗</button></div></article>`;
}

function renderFeed() {
  const filter = ($("feed-filter") as HTMLSelectElement | null)?.value || "all";
  const filtered = posts.filter((post) => filter === "all" || post.kind === filter);
  const list = $("feed-list");
  if (list) {
    list.setAttribute("aria-busy", "false");
    list.innerHTML = (filtered.length ? filtered.map(postCard).join("") : emptyBlock(text.empty, true)) + (posts.length < feedTotal ? `<div class="mt-6 text-center"><button type="button" data-load-more="feed" class="community-ui-secondary">${text.more} · ${posts.length}/${feedTotal}</button></div>` : "");
  }
  const works = $("works-list");
  const workPosts = posts.filter((post) => post.kind === "work");
  if (works) works.innerHTML = (workPosts.length ? workPosts.map(workCard).join("") : emptyBlock(text.noWorks, true)) + (posts.length < feedTotal ? `<div class="mt-6 sm:col-span-2 lg:col-span-3 text-center"><button type="button" data-load-more="feed" class="community-ui-secondary">${text.more}</button></div>` : "");
  const count = document.querySelector("[data-tab-count='feed']");
  if (count) count.textContent = String(feedTotal).padStart(2, "0");
  const workCount = document.querySelector("[data-tab-count='works']");
  if (workCount) workCount.textContent = String(workPosts.length).padStart(2, "0");
  if (location.hash.startsWith("#post-")) {
    let id = "";
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { id = ""; }
    const target = id ? document.getElementById(id) : null;
    if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
  }
}
function renderPeople() {
  const query = (($("people-search") as HTMLInputElement | null)?.value || "").trim().toLowerCase();
  const filtered = people.filter((person) => `${person.nickname} ${person.bio}`.toLowerCase().includes(query));
  const list = $("people-list");
  if (!list) return;
  list.innerHTML = filtered.length ? filtered.map((person) => `<article class="flex flex-col rounded-lg border border-line bg-surface p-5"><div class="flex items-center gap-3">${avatar(person, "h-12 w-12")}<div class="min-w-0"><h3 class="truncate font-semibold">${esc(person.nickname)}</h3><p class="mt-1 text-xs text-muted">${person.post_count} ${en ? "posts" : "条内容"} · ${person.follower_count} ${en ? "followers" : "位关注者"}</p></div></div><p class="mt-4 min-h-12 text-sm leading-relaxed text-ink2">${esc(person.bio || (en ? "This creator has not added a bio yet." : "这位创作者还没有填写简介。"))}</p><div class="mt-auto flex gap-2 pt-5">${person.is_self ? `<a href="${en ? "/en/account" : "/account"}" class="community-ui-secondary flex-1">${en ? "Your profile" : "我的主页"}</a>` : `<button type="button" class="community-ui-secondary flex-1" data-follow-user="${esc(person.id)}" aria-pressed="${person.is_following}">${person.is_following ? (en ? "Following" : "已关注") : (en ? "Follow" : "关注")}</button><button type="button" class="community-ui-primary flex-1" data-message-user="${esc(person.id)}">${en ? "Message" : "私信"}</button>`}</div>${person.is_self ? "" : `<div class="mt-2 flex justify-end gap-4"><button type="button" class="min-h-11 text-xs text-ink2 hover:underline" data-report-type="user" data-report-id="${esc(person.id)}">${text.report}</button><button type="button" class="min-h-11 text-xs text-ink2 hover:underline" data-block-user="${esc(person.id)}" aria-pressed="${blockedUsers.has(person.id)}">${blockedUsers.has(person.id) ? (en ? "Unblock" : "解除拉黑") : (en ? "Block" : "拉黑")}</button></div>`}</article>`).join("") : `<div class="rounded-lg border border-line bg-surface p-8 sm:col-span-2 lg:col-span-3">${emptyBlock(text.noPeople)}</div>`;
  if (people.length < peopleTotal) list.insertAdjacentHTML("beforeend", `<div class="sm:col-span-2 lg:col-span-3 text-center"><button type="button" data-load-more="people" class="community-ui-secondary">${text.more} · ${people.length}/${peopleTotal}</button></div>`);
  const count = document.querySelector("[data-tab-count='people']");
  if (count) count.textContent = String(peopleTotal).padStart(2, "0");
}
function renderConversations() {
  const list = $("conversation-list");
  if (!list) return;
  list.innerHTML = conversations.length ? conversations.map((conversation) => `<button type="button" data-conversation="${esc(conversation.id)}" class="flex w-full items-center gap-3 border-b border-line p-4 text-left transition-colors hover:bg-subtle ${activeConversation === conversation.id ? "bg-accent" : ""}">${avatar(conversation.other_user)}<span class="min-w-0 flex-1"><span class="flex items-center justify-between gap-2"><strong class="truncate text-sm">${esc(conversation.other_user?.nickname)}</strong>${conversation.unread_count ? `<span class="rounded-full bg-ink px-1.5 text-xs text-bg">${conversation.unread_count}</span>` : ""}</span><span class="mt-1 block truncate text-xs text-muted">${esc(conversation.last_message?.body || (en ? "New conversation" : "新会话"))}</span></span></button>`).join("") : `<p class="p-5 text-sm leading-relaxed text-muted">${text.noConversations}</p>`;
  const count = document.querySelector("[data-tab-count='messages']");
  const unread = conversations.reduce((sum, c) => sum + c.unread_count, 0);
  if (count) count.textContent = unread ? String(unread) : "";
}
function messageBubble(message: Message) {
  const mine = message.sender_id === me?.id;
  return `<div class="flex ${mine ? "justify-end" : "justify-start"}"><div class="max-w-[85%] sm:max-w-[70%]"><div class="message-bubble ${mine ? "is-mine" : ""}">${nl2br(message.body)}</div><p class="mt-1 text-[11px] text-muted ${mine ? "text-right" : ""}">${formatDate(message.created_at)}</p></div></div>`;
}
function renderMessages(messages: Message[]) {
  const list = $("message-list");
  if (list) {
    list.innerHTML = messages.length ? messages.map(messageBubble).join("") : `<p class="py-12 text-center text-sm text-muted">${en ? "No messages yet. Write the first one below." : "还没有消息，在下方写下第一句吧。"}</p>`;
    list.scrollTop = list.scrollHeight;
  }
  if (activePeer) {
    const peer = $("message-peer");
    if (peer) peer.innerHTML = `${avatar(activePeer)}<div><p class="font-semibold">${esc(activePeer.nickname)}</p><p class="text-xs text-muted">${en ? "Direct conversation" : "一对一私信"}</p></div>`;
  }
  $("message-empty")?.classList.add("hidden");
  const thread = $("message-thread");
  thread?.classList.remove("hidden");
  thread?.classList.add("flex");
}

async function loadFeed(append = false) {
  const list = $("feed-list");
  if (list && !append) list.innerHTML = loadingBlock();
  try {
    const result = await getFeedPage("all", append ? feedPage + 1 : 1, PAGE_SIZE);
    feedPage = result.page; feedTotal = result.total;
    posts = append ? [...posts, ...result.posts] : result.posts;
    renderFeed();
  } catch (error) { if (list && !append) list.innerHTML = emptyBlock(errorMessage(error)); else toast(errorMessage(error)); }
}
async function loadPeople(append = false) {
  try {
    const result = await getPeoplePage(append ? peoplePage + 1 : 1, PAGE_SIZE);
    peoplePage = result.page; peopleTotal = result.total;
    people = append ? [...people, ...result.people] : result.people;
    renderPeople();
  } catch (error) { const list = $("people-list"); if (list && !append) list.innerHTML = emptyBlock(errorMessage(error)); else toast(errorMessage(error)); }
}
async function loadConversations() {
  const signedOut = $("messages-signed-out");
  const shell = $("messages-shell");
  if (!me) {
    signedOut?.classList.remove("hidden");
    shell?.classList.add("hidden");
    return;
  }
  signedOut?.classList.add("hidden");
  shell?.classList.remove("hidden");
  try { conversations = await getConversations(); renderConversations(); }
  catch (error) { showAlert(errorMessage(error)); }
}
async function openConversation(conversationId: string) {
  if (loadingMessages) return;
  loadingMessages = true;
  activeConversation = conversationId;
  renderConversations();
  try {
    const result = await getMessages(conversationId);
    activePeer = result.conversation.other_user;
    renderMessages(result.messages);
    conversations = conversations.map((c) => c.id === conversationId ? { ...c, unread_count: 0 } : c);
    renderConversations();
  } catch (error) { toast(errorMessage(error)); }
  finally { loadingMessages = false; }
}
function requireAuth(): boolean {
  if (me) return true;
  toast(text.login);
  const account = `${en ? "/en/account" : "/account"}?tab=login`;
  setTimeout(() => { location.href = account; }, 450);
  return false;
}
function switchTab(key: string, updateUrl = true) {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[role='tab'][data-community-tab]"));
  tabs.forEach((tab) => {
    const active = tab.dataset.communityTab === key;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll<HTMLElement>("[data-community-panel]").forEach((panel) => panel.classList.toggle("hidden", panel.dataset.communityPanel !== key));
  if (updateUrl) {
    const url = new URL(location.href);
    if (key === "feed") url.searchParams.delete("tab"); else url.searchParams.set("tab", key);
    history.replaceState(null, "", url);
  }
  if (key === "messages") loadConversations();
}

let reportDialog: HTMLDialogElement | null = null;
function openReport(type: "post" | "user", id: string) {
  if (!requireAuth()) return;
  if (!reportDialog) {
    reportDialog = document.createElement("dialog");
    reportDialog.className = "w-[min(32rem,calc(100%-2rem))] rounded-xl border border-line bg-surface p-6 text-ink shadow-2xl backdrop:bg-black/40";
    reportDialog.innerHTML = `<form id="report-form"><h2 class="text-xl font-semibold">${en ? "Report to moderators" : "提交社区举报"}</h2><p class="mt-2 text-sm leading-relaxed text-ink2">${en ? "Reports are private. Describe the issue so moderators can review it." : "举报内容不会公开。请说明具体问题，便于社区管理员审核。"}</p><label for="report-reason" class="mt-5 block text-sm font-medium">${en ? "Reason" : "举报理由"}</label><textarea id="report-reason" rows="4" minlength="2" maxlength="500" required class="community-ui-field mt-2 resize-y" placeholder="${en ? "Spam, harassment, rights issue…" : "垃圾信息、骚扰、侵权或其他问题……"}"></textarea><p id="report-error" class="mt-2 hidden text-sm text-red-700" role="alert"></p><div class="mt-6 flex justify-end gap-3"><button type="button" data-report-close class="community-ui-secondary">${en ? "Cancel" : "取消"}</button><button type="submit" class="community-ui-primary">${en ? "Submit report" : "提交举报"}</button></div></form>`;
    document.body.appendChild(reportDialog);
    reportDialog.querySelector("[data-report-close]")?.addEventListener("click", () => reportDialog?.close());
    reportDialog.querySelector("form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget as HTMLFormElement;
      const reason = (reportDialog!.querySelector("textarea") as HTMLTextAreaElement).value.trim();
      const error = reportDialog!.querySelector("#report-error") as HTMLElement;
      if (reason.length < 2) { error.textContent = en ? "Please add a short reason." : "请填写至少 2 个字的举报理由。"; error.classList.remove("hidden"); return; }
      const button = form.querySelector("button[type='submit']") as HTMLButtonElement;
      button.disabled = true;
      try {
        await reportContent(form.dataset.targetType as "post" | "user", form.dataset.targetId!, reason);
        reportDialog!.close(); toast(text.reported);
      } catch (err) { error.textContent = errorMessage(err); error.classList.remove("hidden"); }
      finally { button.disabled = false; }
    });
  }
  const form = reportDialog.querySelector("form") as HTMLFormElement;
  form.dataset.targetType = type; form.dataset.targetId = id;
  (reportDialog.querySelector("textarea") as HTMLTextAreaElement).value = "";
  reportDialog.querySelector("#report-error")?.classList.add("hidden");
  reportDialog.showModal();
  setTimeout(() => reportDialog?.querySelector("textarea")?.focus(), 0);
}

const composer = $("composer-dialog") as HTMLDialogElement | null;
function updateComposerKind() {
  const kind = document.querySelector<HTMLInputElement>("input[name='kind']:checked")?.value;
  $("compose-file-wrap")?.classList.toggle("hidden", kind !== "work");
}
function openComposer(kind?: string) {
  if (!requireAuth()) return;
  if (kind) {
    const radio = document.querySelector<HTMLInputElement>(`input[name='kind'][value='${kind}']`);
    if (radio) radio.checked = true;
  }
  updateComposerKind();
  composer?.showModal();
  setTimeout(() => ($("compose-title") as HTMLInputElement | null)?.focus(), 0);
}
function closeComposer() { composer?.close(); }
function resetComposer() {
  ($("composer-form") as HTMLFormElement | null)?.reset();
  selectedFile = null;
  ($("compose-preview") as HTMLImageElement | null)?.classList.add("hidden");
  if ($("compose-preview")) ($("compose-preview") as HTMLImageElement).src = "";
  if ($("compose-file-text")) $("compose-file-text")!.textContent = text.chooseFile;
  if ($("compose-count")) $("compose-count")!.textContent = "0";
  $("composer-error")?.classList.add("hidden");
  updateComposerKind();
}
function selectFile(file?: File) {
  if (!file) return;
  if (!file.type.match(/^image\/(jpeg|png|webp)$/) || file.size > 5 * 1024 * 1024) {
    const error = $("composer-error");
    if (error) { error.textContent = en ? "Choose a JPG, PNG or WebP image up to 5 MB." : "请选择不超过 5 MB 的 JPG、PNG 或 WebP 图片。"; error.classList.remove("hidden"); }
    return;
  }
  selectedFile = file;
  if ($("compose-file-text")) $("compose-file-text")!.textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MB`;
  const preview = $("compose-preview") as HTMLImageElement | null;
  if (preview) { preview.src = URL.createObjectURL(file); preview.classList.remove("hidden"); }
  $("composer-error")?.classList.add("hidden");
}
async function optimizedImage(file: File): Promise<File> {
  if (file.size < 700 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.84));
    return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, ".webp"), { type: "image/webp" }) : file;
  } catch { return file; }
}

async function handlePostAction(target: HTMLElement) {
  const article = target.closest<HTMLElement>("[data-post-id]");
  const postId = article?.dataset.postId;
  if (!postId) return;
  const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
  if (action === "comment") {
    const area = article!.querySelector("[data-comments]");
    const hidden = area?.classList.toggle("hidden");
    if (hidden) openComments.delete(postId); else openComments.add(postId);
    target.setAttribute("aria-expanded", String(!hidden));
    if (!hidden) area?.querySelector("textarea")?.focus();
    return;
  }
  if (action === "like" || action === "favorite") {
    if (!requireAuth()) return;
    target.setAttribute("disabled", "");
    try {
      const updated = await togglePostReaction(postId, action);
      posts = posts.map((post) => post.id === postId ? updated : post);
      renderFeed();
    } catch (error) { toast(errorMessage(error)); target.removeAttribute("disabled"); }
  }
}

document.addEventListener("click", async (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>("button, [data-open-composer]");
  if (!target) return;
  if (target.hasAttribute("data-open-composer")) { openComposer(target.dataset.composeKind); return; }
  if (target.dataset.communityTab) { switchTab(target.dataset.communityTab); return; }
  if (target.closest("[data-post-id]")) await handlePostAction(target);
  if (target.dataset.loadMore === "feed") { target.setAttribute("disabled", ""); await loadFeed(true); return; }
  if (target.dataset.loadMore === "people") { target.setAttribute("disabled", ""); await loadPeople(true); return; }
  if (target.dataset.reportType && target.dataset.reportId) { openReport(target.dataset.reportType as "post" | "user", target.dataset.reportId); return; }
  if (target.dataset.blockUser && requireAuth()) {
    const userId = target.dataset.blockUser;
    target.setAttribute("disabled", "");
    try {
      const result = await toggleBlock(userId);
      if (result.blocked) blockedUsers.add(userId); else blockedUsers.delete(userId);
      renderPeople(); toast(result.blocked ? text.blocked : text.unblocked);
    } catch (error) { toast(errorMessage(error)); target.removeAttribute("disabled"); }
    return;
  }
  const followId = target.dataset.followUser;
  if (followId && requireAuth()) {
    target.setAttribute("disabled", "");
    try {
      const result = await toggleFollow(followId);
      people = people.map((person) => person.id === followId ? result.person : person);
      renderPeople();
      toast(result.following ? text.followed : text.unfollowed);
    } catch (error) { toast(errorMessage(error)); target.removeAttribute("disabled"); }
  }
  const messageUser = target.dataset.messageUser;
  if (messageUser) {
    if (messageUser === me?.id) { switchTab("feed"); return; }
    if (!requireAuth()) return;
    target.setAttribute("disabled", "");
    try {
      const conversation = await startConversation(messageUser);
      activePeer = conversation.other_user;
      await loadConversations();
      switchTab("messages");
      await openConversation(conversation.id);
    } catch (error) { toast(errorMessage(error)); }
    finally { target.removeAttribute("disabled"); }
  }
  const conversationId = target.dataset.conversation;
  if (conversationId) await openConversation(conversationId);
});

document.addEventListener("submit", async (event) => {
  const form = event.target as HTMLFormElement;
  if (form.matches("[data-comment-form]")) {
    event.preventDefault();
    if (!requireAuth()) return;
    const postId = form.closest<HTMLElement>("[data-post-id]")?.dataset.postId;
    const textarea = form.querySelector("textarea")!;
    if (!postId || !textarea.value.trim()) return;
    const button = form.querySelector("button")!;
    button.disabled = true;
    try {
      const updated = await addComment(postId, textarea.value.trim());
      openComments.add(postId);
      posts = posts.map((post) => post.id === postId ? updated : post);
      renderFeed();
    } catch (error) { toast(errorMessage(error)); }
    finally { button.disabled = false; }
  }
});

$("feed-filter")?.addEventListener("change", renderFeed);
$("people-search")?.addEventListener("input", renderPeople);
$("composer-close")?.addEventListener("click", closeComposer);
composer?.addEventListener("close", resetComposer);
composer?.addEventListener("click", (event) => { if (event.target === composer) closeComposer(); });
document.querySelectorAll("input[name='kind']").forEach((radio) => radio.addEventListener("change", updateComposerKind));
$("compose-body")?.addEventListener("input", (event) => { if ($("compose-count")) $("compose-count")!.textContent = String((event.target as HTMLTextAreaElement).value.length); });
$("compose-file")?.addEventListener("change", (event) => selectFile((event.target as HTMLInputElement).files?.[0]));
const dropzone = $("compose-dropzone");
dropzone?.addEventListener("dragover", (event) => { event.preventDefault(); dropzone.classList.add("is-dragging"); });
dropzone?.addEventListener("dragleave", () => dropzone.classList.remove("is-dragging"));
dropzone?.addEventListener("drop", (event) => { event.preventDefault(); dropzone.classList.remove("is-dragging"); selectFile(event.dataTransfer?.files[0]); });

$("composer-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!requireAuth()) return;
  const kind = document.querySelector<HTMLInputElement>("input[name='kind']:checked")?.value as "work" | "discussion";
  const title = ($("compose-title") as HTMLInputElement).value.trim();
  const body = ($("compose-body") as HTMLTextAreaElement).value.trim();
  const tags = ($("compose-tags") as HTMLInputElement).value;
  const error = $("composer-error")!;
  let message = "";
  if (title.length < 2) message = en ? "The title needs at least 2 characters." : "标题至少需要 2 个字。";
  else if (body.length < 5) message = en ? "Please add a little more context." : "请再补充一些背景或方法说明。";
  else if (kind === "work" && !selectedFile) message = text.selectFile;
  else if (!($("compose-rights") as HTMLInputElement).checked) message = text.rights;
  if (message) { error.textContent = message; error.classList.remove("hidden"); return; }
  error.classList.add("hidden");
  const button = $("composer-submit") as HTMLButtonElement;
  button.disabled = true;
  button.textContent = en ? "Publishing…" : "正在发布……";
  try {
    const file = selectedFile ? await optimizedImage(selectedFile) : null;
    await createPost({ kind, title, body, tags, file });
    closeComposer();
    await Promise.all([loadFeed(), loadPeople()]);
    switchTab(kind === "work" ? "works" : "feed");
    toast(text.published);
  } catch (err) { error.textContent = errorMessage(err); error.classList.remove("hidden"); }
  finally { button.disabled = false; button.textContent = en ? "Publish" : "确认发布"; }
});

$("message-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeConversation || !requireAuth()) return;
  const input = $("message-input") as HTMLTextAreaElement;
  const body = input.value.trim();
  if (!body) return;
  const button = $("message-send") as HTMLButtonElement;
  button.disabled = true;
  try {
    const result = await sendMessage(activeConversation, body);
    input.value = "";
    renderMessages(result.messages);
    await loadConversations();
    toast(text.sent);
  } catch (error) { toast(errorMessage(error)); }
  finally { button.disabled = false; input.focus(); }
});
$("message-input")?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !(event as KeyboardEvent).isComposing) {
    event.preventDefault();
    ($("message-form") as HTMLFormElement).requestSubmit();
  }
});

const tabList = document.querySelector("[role='tablist']");
tabList?.addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[role='tab'][data-community-tab]"));
  const current = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
  const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  switchTab(tabs[next].dataset.communityTab!);
  tabs[next].focus();
});

window.addEventListener("storage", (event) => {
  if (event.key?.startsWith("aglaia.community.preview")) {
    loadFeed();
    loadPeople();
    if (me) loadConversations();
  }
});

// 停留在会话时低频拉取新消息；后台标签页不请求，避免无意义轮询。
window.setInterval(async () => {
  if (!me || document.hidden || new URLSearchParams(location.search).get("tab") !== "messages") return;
  try {
    await loadConversations();
    if (activeConversation && !loadingMessages) {
      const result = await getMessages(activeConversation);
      activePeer = result.conversation.other_user;
      renderMessages(result.messages);
    }
  } catch { showAlert(text.failed); }
}, 15000);

if (isLocalPreview) $("community-preview-note")?.classList.remove("hidden");
const requestedTab = new URLSearchParams(location.search).get("tab") || "feed";
switchTab(["feed", "works", "people", "messages"].includes(requestedTab) ? requestedTab : "feed", false);
$("feed-list")!.innerHTML = loadingBlock();
try { me = await getMe(); } catch (error) { if (!(error instanceof ApiError && error.status === 401)) showAlert(errorMessage(error)); }
await Promise.all([loadFeed(), loadPeople(), loadConversations()]);
