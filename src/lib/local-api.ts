// 仅用于 localhost 的可操作预览：同一套 API 契约，数据保存在当前浏览器。
// 这不是多用户线上后端；正式域名始终使用 Cloudflare Worker / D1。
const STORAGE_KEY = "aglaia.community.preview.v2";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type LocalUser = {
  id: string;
  nickname: string;
  email: string;
  password_hash: string;
  avatar_url: string;
  bio: string;
  role: string;
  created_at: string;
};
type Comment = { id: string; author_id: string; body: string; created_at: string };
type Post = {
  id: string;
  author_id: string;
  kind: "work" | "discussion";
  title: string;
  body: string;
  image_url: string;
  tags: string[];
  created_at: string;
  liked_by: string[];
  favorited_by: string[];
  comments: Comment[];
};
type Follow = { follower_id: string; following_id: string; created_at: string };
type Message = { id: string; sender_id: string; body: string; created_at: string; read_at: string | null };
type Conversation = { id: string; member_ids: string[]; created_at: string; messages: Message[] };
type Block = { blocker_id: string; blocked_id: string; created_at: string };
type Report = { id: string; reporter_id: string; target_type: "post" | "user"; target_id: string; reason: string; created_at: string };
type State = {
  users: LocalUser[];
  posts: Post[];
  follows: Follow[];
  conversations: Conversation[];
  blocks: Block[];
  reports: Report[];
  session_user_id: string | null;
};

const iso = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

function seedState(): State {
  const official: LocalUser = {
    id: "usr_official",
    nickname: "阿格莱亚·向导",
    email: "official@aglaia.design",
    password_hash: "preview-seed-no-login",
    avatar_url: "/brand/avatars/official.webp",
    bio: "站内向导。这里的内容用于演示社区交互，不代表真实用户动态。",
    role: "official",
    created_at: "2026-12-01T08:00:00.000Z",
  };
  return {
    users: [official],
    posts: [
      {
        id: "post_welcome_work",
        author_id: official.id,
        kind: "work",
        title: "示例作品｜把组件档案变成可操作的界面",
        body: "这是一件站内示例作品：沿用档案馆的图片素材，把视觉参考、参数和提示词组织在同一个工作流里。你可以上传自己的作品，替换这条示例。",
        image_url: "/brand/sections/components-bg.webp",
        tags: ["UI/UX", "组件", "示例"],
        created_at: "2026-12-08T08:00:00.000Z",
        liked_by: [],
        favorited_by: [],
        comments: [],
      },
      {
        id: "post_welcome_discussion",
        author_id: official.id,
        kind: "discussion",
        title: "示例话题｜你如何判断一次动效是否必要？",
        body: "欢迎从信息反馈、操作连续性和性能成本三个角度讨论。发布新话题后，其他预览账号可以评论、喜欢与收藏。",
        image_url: "",
        tags: ["交互", "动效", "示例"],
        created_at: "2026-12-07T08:00:00.000Z",
        liked_by: [],
        favorited_by: [],
        comments: [],
      },
    ],
    follows: [],
    conversations: [],
    blocks: [],
    reports: [],
    session_user_id: null,
  };
}

function readState(): State {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const fresh = seedState();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
      return fresh;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.users) || !Array.isArray(parsed.posts)) throw new Error("invalid");
    return { conversations: [], follows: [], blocks: [], reports: [], session_user_id: null, ...parsed };
  } catch {
    return seedState();
  }
}

function writeState(state: State) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    throw new RequestFailure(413, "storage_full", "浏览器预览存储空间不足，请压缩图片或清理旧作品后重试");
  }
}

class RequestFailure extends Error {
  status: number;
  code: string;
  field?: string;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}
const fail = (status: number, code: string, message: string, field?: string): never => {
  throw new RequestFailure(status, code, message, field);
};
const publicUser = (user: LocalUser | undefined) => user ? {
  id: user.id,
  nickname: user.nickname,
  email: user.email,
  avatar_url: user.avatar_url,
  bio: user.bio,
  role: user.role,
  created_at: user.created_at,
} : null;
const currentUser = (state: State, required = true) => {
  const user = state.users.find((item) => item.id === state.session_user_id);
  if (!user && required) fail(401, "unauthorized", "请先登录后继续");
  return user || null;
};
const cleanText = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
function pageInfo(url: URL, defaultLimit = 20, maxLimit = 50) {
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(url.searchParams.get("limit") || String(defaultLimit), 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}
const isBlocked = (state: State, userA: string, userB: string) => state.blocks.some((block) =>
  (block.blocker_id === userA && block.blocked_id === userB) || (block.blocker_id === userB && block.blocked_id === userA));

async function derivePassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 50000 },
    key,
    256,
  );
  return [...new Uint8Array(bits)].map((n) => n.toString(16).padStart(2, "0")).join("");
}
const hashPassword = async (password: string) => {
  const salt = crypto.randomUUID();
  return `pbkdf2$50000$${salt}$${await derivePassword(password, salt)}`;
};
async function verifyPassword(password: string, stored: string) {
  const [scheme, rounds, salt, expected] = stored.split("$");
  if (scheme !== "pbkdf2" || rounds !== "50000" || !salt || !expected) return false;
  return await derivePassword(password, salt) === expected;
}

function decoratePost(state: State, post: Post, viewerId?: string | null) {
  return {
    ...clone(post),
    author: publicUser(state.users.find((u) => u.id === post.author_id)),
    like_count: post.liked_by.length,
    favorite_count: post.favorited_by.length,
    liked: Boolean(viewerId && post.liked_by.includes(viewerId)),
    favorited: Boolean(viewerId && post.favorited_by.includes(viewerId)),
    comments: post.comments.map((comment) => ({
      ...comment,
      author: publicUser(state.users.find((u) => u.id === comment.author_id)),
    })),
  };
}

function decoratePerson(state: State, user: LocalUser, viewerId?: string | null) {
  return {
    ...publicUser(user),
    post_count: state.posts.filter((p) => p.author_id === user.id).length,
    follower_count: state.follows.filter((f) => f.following_id === user.id).length,
    following_count: state.follows.filter((f) => f.follower_id === user.id).length,
    is_self: user.id === viewerId,
    is_following: Boolean(viewerId && state.follows.some((f) => f.follower_id === viewerId && f.following_id === user.id)),
  };
}

async function fileData(file: FormDataEntryValue | null): Promise<string> {
  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") return "";
  if (file.size > MAX_IMAGE_BYTES) fail(413, "payload_too_large", "作品图片不能超过 5 MB", "file");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const webp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  if (!jpeg && !png && !webp) fail(400, "invalid_image", "仅支持 JPG、PNG 或 WebP 图片", "file");
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new RequestFailure(400, "invalid_image", "无法读取图片，请重新选择", "file"));
    reader.readAsDataURL(file as File);
  });
}

async function parseBody(init: RequestInit): Promise<{ data: any; form: FormData | null }> {
  if (init.body instanceof FormData) {
    const form = init.body;
    return { form, data: Object.fromEntries(form.entries()) };
  }
  if (typeof init.body === "string" && init.body) {
    try { return { data: JSON.parse(init.body), form: null }; }
    catch { fail(400, "bad_request", "请求体不是合法 JSON"); }
  }
  return { data: {}, form: null };
}

export async function localFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method || "GET").toUpperCase();
  const url = new URL(path, location.origin);
  const state = readState();
  try {
    const { data, form } = await parseBody(init);
    let result: unknown = { ok: true };
    let status = 200;

    if (url.pathname === "/api/auth/me" && method === "GET") {
      const user = currentUser(state);
      result = { user: publicUser(user) };
    } else if (url.pathname === "/api/auth/register" && method === "POST") {
      const nickname = cleanText(data.nickname, 40);
      const email = cleanText(data.email, 254).toLowerCase();
      const password = typeof data.password === "string" ? data.password : "";
      if (!nickname || [...nickname].length > 20) fail(400, "validation_error", "昵称需为 1–20 个字", "nickname");
      if (!EMAIL_RE.test(email)) fail(400, "validation_error", "邮箱格式不正确", "email");
      if (password.length < 8 || password.length > 128) fail(400, "validation_error", "密码需为 8–128 位", "password");
      if (password !== data.password_confirm) fail(400, "validation_error", "两次输入的密码不一致", "password_confirm");
      if (state.users.some((u) => u.email.toLowerCase() === email)) fail(409, "email_taken", "该邮箱已注册", "email");
      const preset = cleanText(data.avatar_preset_id, 80) || "original";
      if (!/^[a-z0-9-]+$/.test(preset)) fail(400, "validation_error", "头像预设不存在", "avatar_preset_id");
      const user: LocalUser = {
        id: id("usr"), nickname, email, password_hash: await hashPassword(password),
        avatar_url: `/brand/avatars/${preset}.webp`, bio: "", role: "user", created_at: iso(),
      };
      state.users.push(user);
      state.session_user_id = user.id;
      writeState(state);
      result = { user: publicUser(user) };
      status = 201;
    } else if (url.pathname === "/api/auth/login" && method === "POST") {
      const email = cleanText(data.email, 254).toLowerCase();
      const user = state.users.find((u) => u.email.toLowerCase() === email);
      if (!user || typeof data.password !== "string" || !(await verifyPassword(data.password, user.password_hash))) {
        fail(401, "invalid_credentials", "邮箱或密码不正确");
      }
      state.session_user_id = user.id;
      writeState(state);
      result = { user: publicUser(user) };
    } else if (url.pathname === "/api/auth/logout" && method === "POST") {
      state.session_user_id = null;
      writeState(state);
    } else if (url.pathname === "/api/account/export" && method === "GET") {
      const user = currentUser(state)!;
      const conversationIds = state.conversations.filter((item) => item.member_ids.includes(user.id)).map((item) => item.id);
      result = {
        exported_at: iso(), user: publicUser(user),
        posts: clone(state.posts.filter((item) => item.author_id === user.id)),
        comments: clone(state.posts.flatMap((post) => post.comments.filter((item) => item.author_id === user.id).map((item) => ({ ...item, post_id: post.id })))),
        reactions: state.posts.flatMap((post) => [
          ...(post.liked_by.includes(user.id) ? [{ post_id: post.id, kind: "like" }] : []),
          ...(post.favorited_by.includes(user.id) ? [{ post_id: post.id, kind: "favorite" }] : []),
        ]),
        follows: clone(state.follows.filter((item) => item.follower_id === user.id || item.following_id === user.id)),
        messages: clone(state.conversations.filter((item) => conversationIds.includes(item.id)).flatMap((item) => item.messages.map((message) => ({ ...message, conversation_id: item.id })))),
        blocks: clone(state.blocks.filter((item) => item.blocker_id === user.id || item.blocked_id === user.id)),
        reports: clone(state.reports.filter((item) => item.reporter_id === user.id)),
      };
    } else if (url.pathname === "/api/account/delete" && method === "POST") {
      const user = currentUser(state)!;
      if (typeof data.current_password !== "string" || !data.current_password) fail(400, "validation_error", "请输入当前密码确认删除", "current_password");
      if (!(await verifyPassword(data.current_password, user.password_hash))) fail(401, "invalid_credentials", "当前密码不正确", "current_password");
      state.posts = state.posts.filter((item) => item.author_id !== user.id);
      for (const post of state.posts) {
        post.comments = post.comments.filter((item) => item.author_id !== user.id);
        post.liked_by = post.liked_by.filter((id) => id !== user.id);
        post.favorited_by = post.favorited_by.filter((id) => id !== user.id);
      }
      state.follows = state.follows.filter((item) => item.follower_id !== user.id && item.following_id !== user.id);
      state.blocks = state.blocks.filter((item) => item.blocker_id !== user.id && item.blocked_id !== user.id);
      state.reports = state.reports.filter((item) => item.reporter_id !== user.id);
      state.conversations = state.conversations.filter((item) => !item.member_ids.includes(user.id));
      state.users = state.users.filter((item) => item.id !== user.id);
      state.session_user_id = null;
      writeState(state);
    } else if (url.pathname === "/api/account/profile" && method === "PATCH") {
      const user = currentUser(state)!;
      if (data.nickname !== undefined) {
        const nickname = cleanText(data.nickname, 40);
        if (!nickname || [...nickname].length > 20) fail(400, "validation_error", "昵称需为 1–20 个字", "nickname");
        user.nickname = nickname;
      }
      if (data.bio !== undefined) {
        if (typeof data.bio !== "string" || [...data.bio].length > 200) fail(400, "validation_error", "简介不能超过 200 个字", "bio");
        user.bio = data.bio.trim();
      }
      writeState(state);
      result = { user: publicUser(user) };
    } else if (url.pathname === "/api/account/password" && method === "POST") {
      const user = currentUser(state)!;
      if (!(await verifyPassword(String(data.current_password || ""), user.password_hash))) fail(401, "invalid_credentials", "当前密码不正确", "current_password");
      if (typeof data.new_password !== "string" || data.new_password.length < 8 || data.new_password.length > 128) fail(400, "validation_error", "新密码需为 8–128 位", "new_password");
      if (data.new_password !== data.new_password_confirm) fail(400, "validation_error", "两次输入的新密码不一致", "new_password_confirm");
      user.password_hash = await hashPassword(data.new_password);
      writeState(state);
    } else if (url.pathname === "/api/account/avatar" && method === "POST") {
      const user = currentUser(state)!;
      if (form) user.avatar_url = await fileData(form.get("file"));
      else {
        const preset = cleanText(data.avatar_preset_id, 80);
        if (!/^[a-z0-9-]+$/.test(preset)) fail(400, "validation_error", "头像预设不存在", "avatar_preset_id");
        user.avatar_url = `/brand/avatars/${preset}.webp`;
      }
      writeState(state);
      result = { user: publicUser(user) };
    } else if (url.pathname === "/api/community/feed" && method === "GET") {
      const kind = url.searchParams.get("kind") || "all";
      const { page, limit, offset } = pageInfo(url);
      const filtered = state.posts.filter((p) => kind === "all" || p.kind === kind).sort((a, b) => b.created_at.localeCompare(a.created_at));
      const posts = filtered.slice(offset, offset + limit).map((p) => decoratePost(state, p, state.session_user_id));
      result = { posts, total: filtered.length, page, limit };
    } else if (url.pathname === "/api/community/people" && method === "GET") {
      const { page, limit, offset } = pageInfo(url);
      const people = state.users.slice(offset, offset + limit).map((u) => decoratePerson(state, u, state.session_user_id));
      result = { people, total: state.users.length, page, limit };
    } else if (url.pathname === "/api/community/posts" && method === "POST") {
      const user = currentUser(state)!;
      const kind = data.kind === "work" ? "work" : data.kind === "discussion" ? "discussion" : null;
      const title = cleanText(data.title, 80);
      const body = cleanText(data.body, 4000);
      const imageUrl = form ? await fileData(form.get("file")) : "";
      if (!kind) fail(400, "validation_error", "请选择发布类型", "kind");
      if (title.length < 2) fail(400, "validation_error", "标题至少需要 2 个字", "title");
      if (body.length < 5) fail(400, "validation_error", "正文至少需要 5 个字", "body");
      if (kind === "work" && !imageUrl) fail(400, "validation_error", "上传作品时需要选择图片", "file");
      const tags = cleanText(data.tags, 120).split(/[,，]/).map((t) => t.trim()).filter(Boolean).slice(0, 5);
      const post: Post = {
        id: id("post"), author_id: user.id, kind, title, body, image_url: imageUrl,
        tags, created_at: iso(), liked_by: [], favorited_by: [], comments: [],
      };
      state.posts.push(post);
      writeState(state);
      result = { post: decoratePost(state, post, user.id) };
      status = 201;
    } else if (/^\/api\/community\/posts\/[^/]+\/(like|favorite)$/.test(url.pathname) && method === "POST") {
      const user = currentUser(state)!;
      const parts = url.pathname.split("/");
      const post = state.posts.find((p) => p.id === parts[4]);
      if (!post) fail(404, "not_found", "这条内容不存在");
      const action = parts[5];
      const key = action === "like" ? "liked_by" : "favorited_by";
      const list = post[key];
      const index = list.indexOf(user.id);
      if (index >= 0) list.splice(index, 1); else list.push(user.id);
      writeState(state);
      result = { post: decoratePost(state, post, user.id) };
    } else if (/^\/api\/community\/posts\/[^/]+\/comments$/.test(url.pathname) && method === "POST") {
      const user = currentUser(state)!;
      const post = state.posts.find((p) => p.id === url.pathname.split("/")[4]);
      if (!post) fail(404, "not_found", "这条内容不存在");
      const body = cleanText(data.body, 600);
      if (body.length < 1) fail(400, "validation_error", "评论不能为空", "body");
      const comment: Comment = { id: id("comment"), author_id: user.id, body, created_at: iso() };
      post.comments.push(comment);
      writeState(state);
      result = { post: decoratePost(state, post, user.id) };
      status = 201;
    } else if (/^\/api\/community\/users\/[^/]+\/follow$/.test(url.pathname) && method === "POST") {
      const user = currentUser(state)!;
      const targetId = url.pathname.split("/")[4];
      if (targetId === user.id || !state.users.some((u) => u.id === targetId)) fail(400, "validation_error", "无法关注这个账号");
      const index = state.follows.findIndex((f) => f.follower_id === user.id && f.following_id === targetId);
      if (index >= 0) state.follows.splice(index, 1);
      else state.follows.push({ follower_id: user.id, following_id: targetId, created_at: iso() });
      writeState(state);
      result = { following: index < 0, person: decoratePerson(state, state.users.find((u) => u.id === targetId)!, user.id) };
    } else if (/^\/api\/community\/users\/[^/]+\/block$/.test(url.pathname) && method === "POST") {
      const user = currentUser(state)!;
      const targetId = url.pathname.split("/")[4];
      if (targetId === user.id || !state.users.some((u) => u.id === targetId)) fail(400, "validation_error", "无法拉黑这个账号");
      const index = state.blocks.findIndex((item) => item.blocker_id === user.id && item.blocked_id === targetId);
      if (index >= 0) state.blocks.splice(index, 1);
      else state.blocks.push({ blocker_id: user.id, blocked_id: targetId, created_at: iso() });
      writeState(state);
      result = { ok: true, blocked: index < 0 };
    } else if (url.pathname === "/api/community/reports" && method === "POST") {
      const user = currentUser(state)!;
      const targetType = data.target_type === "post" ? "post" : data.target_type === "user" ? "user" : null;
      const targetId = cleanText(data.target_id, 120);
      const reason = cleanText(data.reason, 500);
      if (!targetType || !targetId) fail(400, "validation_error", "举报目标不正确", "target_id");
      if ([...reason].length < 2) fail(400, "validation_error", "请填写至少 2 个字的举报理由", "reason");
      const exists = targetType === "post" ? state.posts.some((item) => item.id === targetId) : state.users.some((item) => item.id === targetId);
      if (!exists) fail(404, "not_found", "举报目标不存在");
      if (targetType === "user" && targetId === user.id) fail(400, "validation_error", "不能举报自己的账号", "target_id");
      state.reports.push({ id: id("report"), reporter_id: user.id, target_type: targetType, target_id: targetId, reason, created_at: iso() });
      writeState(state);
      result = { ok: true }; status = 201;
    } else if (url.pathname === "/api/community/conversations" && method === "GET") {
      const user = currentUser(state)!;
      const conversations = state.conversations.filter((c) => c.member_ids.includes(user.id)).map((c) => {
        const otherId = c.member_ids.find((member) => member !== user.id)!;
        const messages = [...c.messages].sort((a, b) => a.created_at.localeCompare(b.created_at));
        return {
          id: c.id,
          other_user: publicUser(state.users.find((u) => u.id === otherId)),
          last_message: messages.at(-1) || null,
          unread_count: messages.filter((m) => m.sender_id !== user.id && !m.read_at).length,
          updated_at: messages.at(-1)?.created_at || c.created_at,
        };
      }).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      result = { conversations };
    } else if (url.pathname === "/api/community/conversations" && method === "POST") {
      const user = currentUser(state)!;
      const otherId = cleanText(data.user_id, 100);
      if (otherId === user.id || !state.users.some((u) => u.id === otherId)) fail(400, "validation_error", "无法与该账号发起会话");
      if (isBlocked(state, user.id, otherId)) fail(403, "forbidden", "当前无法与该账号私信");
      let conversation = state.conversations.find((c) => c.member_ids.includes(user.id) && c.member_ids.includes(otherId));
      if (!conversation) {
        conversation = { id: id("conv"), member_ids: [user.id, otherId], created_at: iso(), messages: [] };
        state.conversations.push(conversation);
        writeState(state);
      }
      result = { conversation: { id: conversation.id, other_user: publicUser(state.users.find((u) => u.id === otherId)) } };
      status = 201;
    } else if (/^\/api\/community\/conversations\/[^/]+\/messages$/.test(url.pathname) && (method === "GET" || method === "POST")) {
      const user = currentUser(state)!;
      const conversation = state.conversations.find((c) => c.id === url.pathname.split("/")[4]);
      if (!conversation || !conversation.member_ids.includes(user.id)) fail(404, "not_found", "会话不存在或无权访问");
      if (method === "POST") {
        const otherId = conversation.member_ids.find((member) => member !== user.id)!;
        if (isBlocked(state, user.id, otherId)) fail(403, "forbidden", "当前无法与该账号私信");
        const body = cleanText(data.body, 2000);
        if (!body) fail(400, "validation_error", "消息不能为空", "body");
        conversation.messages.push({ id: id("msg"), sender_id: user.id, body, created_at: iso(), read_at: null });
        status = 201;
      } else {
        conversation.messages.forEach((m) => { if (m.sender_id !== user.id) m.read_at ||= iso(); });
      }
      writeState(state);
      const { page, limit, offset } = pageInfo(url, 50, 100);
      const ordered = [...conversation.messages].sort((a, b) => b.created_at.localeCompare(a.created_at));
      result = {
        conversation: { id: conversation.id, other_user: publicUser(state.users.find((u) => u.id === conversation!.member_ids.find((m) => m !== user.id))) },
        messages: ordered.slice(offset, offset + limit).reverse(), total: ordered.length, page, limit,
      };
    } else if (url.pathname === "/api/account/activity" && method === "GET") {
      const user = currentUser(state)!;
      const own = state.posts.filter((p) => p.author_id === user.id);
      const liked = state.posts.filter((p) => p.liked_by.includes(user.id));
      const favorited = state.posts.filter((p) => p.favorited_by.includes(user.id));
      const following = state.follows.filter((f) => f.follower_id === user.id).map((f) => decoratePerson(state, state.users.find((u) => u.id === f.following_id)!, user.id));
      const followers = state.follows.filter((f) => f.following_id === user.id).map((f) => decoratePerson(state, state.users.find((u) => u.id === f.follower_id)!, user.id));
      const decorate = (posts: Post[]) => posts.sort((a, b) => b.created_at.localeCompare(a.created_at)).map((p) => decoratePost(state, p, user.id));
      result = { posts: decorate(own), likes: decorate(liked), favorites: decorate(favorited), following, followers };
    } else {
      fail(404, "not_found", "接口不存在");
    }
    return new Response(JSON.stringify(result), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
  } catch (error) {
    if (error instanceof RequestFailure) {
      return new Response(JSON.stringify({ error: error.code, message: error.message, field: error.field }), {
        status: error.status,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
    console.error("Local preview API error", error);
    return new Response(JSON.stringify({ error: "internal_error", message: "预览数据处理失败，请重试" }), { status: 500 });
  }
}
