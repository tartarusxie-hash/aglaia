// Aglaia 社区 API：作品、讨论、互动、关注与私信。
// 与 src/lib/community-client.ts 共用契约；所有写操作都依赖已验证会话。
import { publicUser } from "./db.js";
import { rateLimited } from "./security.js";
import { storeImage } from "./media.js";

const MAX_WORK_IMAGE_BYTES = 5 * 1024 * 1024;
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
function err(code, message, status, field) {
  return json({ error: code, message, ...(field ? { field } : {}) }, status);
}
const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";
const now = () => Math.floor(Date.now() / 1000);
const newId = (prefix) => `${prefix}_${crypto.randomUUID()}`;
// 社区公开资料不暴露注册邮箱；邮箱只在账号自身的 /api/auth/* 响应中返回。
const communityProfile = (row) => {
  const user = publicUser(row);
  if (!user) return null;
  const { email, ...profile } = user;
  return profile;
};

async function userById(env, id) {
  const row = await env.DB.prepare("SELECT id, nickname, email, avatar_type, avatar_preset_id, avatar_url, bio, role, created_at FROM users WHERE id = ?").bind(id).first();
  return communityProfile(row);
}
function pagination(url, defaultLimit = 20, maxLimit = 50) {
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(url.searchParams.get("limit") || String(defaultLimit), 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

// 列表页固定四次批量查询，避免每条动态、每位作者和每条评论都单独查库。
async function decoratePosts(env, rows, viewerId) {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const marks = ids.map(() => "?").join(",");
  const [authorsResult, countsResult, commentsResult, viewerReactions] = await Promise.all([
    env.DB.prepare(`SELECT id, nickname, email, avatar_type, avatar_preset_id, avatar_url, bio, role, created_at FROM users WHERE id IN (${[...new Set(rows.map((row) => row.author_id))].map(() => "?").join(",")})`).bind(...new Set(rows.map((row) => row.author_id))).all(),
    env.DB.prepare(`SELECT post_id, kind, COUNT(*) AS count FROM post_reactions WHERE post_id IN (${marks}) GROUP BY post_id, kind`).bind(...ids).all(),
    env.DB.prepare(`SELECT id, post_id, author_id, body, created_at FROM (SELECT id, post_id, author_id, body, created_at, ROW_NUMBER() OVER (PARTITION BY post_id ORDER BY created_at DESC, id DESC) AS row_num FROM comments WHERE post_id IN (${marks})) WHERE row_num <= 50 ORDER BY created_at ASC`).bind(...ids).all(),
    viewerId
      ? env.DB.prepare(`SELECT post_id, kind FROM post_reactions WHERE user_id = ? AND post_id IN (${marks})`).bind(viewerId, ...ids).all()
      : Promise.resolve({ results: [] }),
  ]);
  const users = new Map((authorsResult.results || []).map((row) => [row.id, communityProfile(row)]));
  const commentAuthors = [...new Set((commentsResult.results || []).map((row) => row.author_id).filter((id) => !users.has(id)))];
  if (commentAuthors.length) {
    const extra = await env.DB.prepare(`SELECT id, nickname, email, avatar_type, avatar_preset_id, avatar_url, bio, role, created_at FROM users WHERE id IN (${commentAuthors.map(() => "?").join(",")})`).bind(...commentAuthors).all();
    for (const row of extra.results || []) users.set(row.id, communityProfile(row));
  }
  const counts = new Map();
  for (const row of countsResult.results || []) counts.set(`${row.post_id}:${row.kind}`, row.count);
  const reactions = new Set((viewerReactions.results || []).map((row) => `${row.post_id}:${row.kind}`));
  const comments = new Map(ids.map((id) => [id, []]));
  for (const comment of commentsResult.results || []) {
    comments.get(comment.post_id)?.push({ ...comment, created_at: new Date(comment.created_at * 1000).toISOString(), author: users.get(comment.author_id) || null });
  }
  return rows.map((row) => {
    let tags = [];
    try { tags = JSON.parse(row.tags_json || "[]"); } catch { tags = []; }
    return {
      id: row.id, author_id: row.author_id, kind: row.kind, title: row.title, body: row.body,
      image_url: row.image_url || "", tags, created_at: new Date(row.created_at * 1000).toISOString(),
      like_count: counts.get(`${row.id}:like`) || 0,
      favorite_count: counts.get(`${row.id}:favorite`) || 0,
      liked: reactions.has(`${row.id}:like`), favorited: reactions.has(`${row.id}:favorite`),
      author: users.get(row.author_id) || null, comments: comments.get(row.id) || [],
    };
  });
}
async function postById(env, id, viewerId) {
  const row = await env.DB.prepare("SELECT id, author_id, kind, title, body, image_url, tags_json, created_at FROM posts WHERE id = ?").bind(id).first();
  return row ? (await decoratePosts(env, [row], viewerId))[0] : null;
}
async function listPosts(env, viewerId, mode = "all", userId = null, pageInfo = { page: 1, limit: 50, offset: 0 }) {
  const fields = "id, author_id, kind, title, body, image_url, tags_json, created_at";
  let query = `SELECT ${fields} FROM posts ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  let countQuery = "SELECT COUNT(*) AS total FROM posts";
  let params = [pageInfo.limit, pageInfo.offset];
  let countParams = [];
  if (mode === "own") {
    query = `SELECT ${fields} FROM posts WHERE author_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`;
    countQuery = "SELECT COUNT(*) AS total FROM posts WHERE author_id = ?";
    params = [userId, ...params]; countParams = [userId];
  } else if (mode === "like" || mode === "favorite") {
    query = `SELECT p.id, p.author_id, p.kind, p.title, p.body, p.image_url, p.tags_json, p.created_at FROM posts p JOIN post_reactions r ON r.post_id = p.id WHERE r.user_id = ? AND r.kind = ? ORDER BY r.created_at DESC LIMIT ? OFFSET ?`;
    countQuery = "SELECT COUNT(*) AS total FROM post_reactions WHERE user_id = ? AND kind = ?";
    params = [userId, mode, ...params]; countParams = [userId, mode];
  } else if (mode === "work" || mode === "discussion") {
    query = `SELECT ${fields} FROM posts WHERE kind = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`;
    countQuery = "SELECT COUNT(*) AS total FROM posts WHERE kind = ?";
    params = [mode, ...params]; countParams = [mode];
  }
  const [rows, count] = await Promise.all([
    env.DB.prepare(query).bind(...params).all(),
    env.DB.prepare(countQuery).bind(...countParams).first(),
  ]);
  return { posts: await decoratePosts(env, rows.results || [], viewerId), total: count?.total || 0, page: pageInfo.page, limit: pageInfo.limit };
}
async function decoratePeople(env, rows, viewerId) {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const marks = ids.map(() => "?").join(",");
  const [posts, followers, following, viewerFollows] = await Promise.all([
    env.DB.prepare(`SELECT author_id, COUNT(*) AS count FROM posts WHERE author_id IN (${marks}) GROUP BY author_id`).bind(...ids).all(),
    env.DB.prepare(`SELECT following_id AS user_id, COUNT(*) AS count FROM follows WHERE following_id IN (${marks}) GROUP BY following_id`).bind(...ids).all(),
    env.DB.prepare(`SELECT follower_id AS user_id, COUNT(*) AS count FROM follows WHERE follower_id IN (${marks}) GROUP BY follower_id`).bind(...ids).all(),
    viewerId ? env.DB.prepare(`SELECT following_id FROM follows WHERE follower_id = ? AND following_id IN (${marks})`).bind(viewerId, ...ids).all() : Promise.resolve({ results: [] }),
  ]);
  const counts = (result) => new Map((result.results || []).map((row) => [row.author_id || row.user_id, row.count]));
  const postCounts = counts(posts); const followerCounts = counts(followers); const followingCounts = counts(following);
  const followed = new Set((viewerFollows.results || []).map((row) => row.following_id));
  return rows.map((row) => ({
    ...communityProfile(row), post_count: postCounts.get(row.id) || 0,
    follower_count: followerCounts.get(row.id) || 0, following_count: followingCounts.get(row.id) || 0,
    is_self: row.id === viewerId, is_following: followed.has(row.id),
  }));
}
async function listPeople(env, viewerId, pageInfo) {
  const [rows, count] = await Promise.all([
    env.DB.prepare("SELECT id, nickname, email, avatar_type, avatar_preset_id, avatar_url, bio, role, created_at FROM users ORDER BY created_at ASC LIMIT ? OFFSET ?").bind(pageInfo.limit, pageInfo.offset).all(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM users").first(),
  ]);
  return { people: await decoratePeople(env, rows.results || [], viewerId), total: count?.total || 0, page: pageInfo.page, limit: pageInfo.limit };
}
async function listFollowPeople(env, userId, direction) {
  const sql = direction === "following"
    ? "SELECT u.id, u.nickname, u.email, u.avatar_type, u.avatar_preset_id, u.avatar_url, u.bio, u.role, u.created_at FROM follows f JOIN users u ON u.id = f.following_id WHERE f.follower_id = ? ORDER BY f.created_at DESC LIMIT 100"
    : "SELECT u.id, u.nickname, u.email, u.avatar_type, u.avatar_preset_id, u.avatar_url, u.bio, u.role, u.created_at FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.following_id = ? ORDER BY f.created_at DESC LIMIT 100";
  const { results } = await env.DB.prepare(sql).bind(userId).all();
  return decoratePeople(env, results || [], userId);
}

function detectImageType(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}
async function createPost(request, env, session) {
  if (await rateLimited(env, "post", session.userId, 30, 3600_000)) return err("too_many_requests", "发布过于频繁，请稍后再试", 429);
  let form;
  try { form = await request.formData(); } catch { return err("bad_request", "请使用 multipart 表单发布内容", 400); }
  const kind = form.get("kind");
  const title = text(form.get("title"), 80);
  const body = text(form.get("body"), 4000);
  if (kind !== "work" && kind !== "discussion") return err("validation_error", "请选择发布类型", 400, "kind");
  if ([...title].length < 2) return err("validation_error", "标题至少需要 2 个字", 400, "title");
  if ([...body].length < 5) return err("validation_error", "正文至少需要 5 个字", 400, "body");
  let imageUrl = "";
  const file = form.get("file");
  if (file && typeof file !== "string" && file.size > 0) {
    if (file.size > MAX_WORK_IMAGE_BYTES) return err("payload_too_large", "作品图片不能超过 5 MB", 413, "file");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = detectImageType(bytes);
    if (!mime) return err("invalid_image", "仅支持 JPG / PNG / WebP 图片", 400, "file");
    imageUrl = await storeImage(env, "works", bytes, mime);
  }
  if (kind === "work" && !imageUrl) return err("validation_error", "上传作品时需要选择图片", 400, "file");
  const tags = text(form.get("tags"), 120).split(/[,，]/).map((tag) => tag.trim()).filter(Boolean).slice(0, 5);
  const id = newId("post");
  const createdAt = now();
  await env.DB.prepare("INSERT INTO posts (id, author_id, kind, title, body, image_url, tags_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, session.userId, kind, title, body, imageUrl, JSON.stringify(tags), createdAt).run();
  return json({ post: await postById(env, id, session.userId) }, 201);
}
async function reactToPost(env, session, postId, kind) {
  if (await rateLimited(env, "reaction", session.userId, 300, 600_000)) return err("too_many_requests", "操作过于频繁，请稍后再试", 429);
  const exists = await env.DB.prepare("SELECT id FROM posts WHERE id = ?").bind(postId).first();
  if (!exists) return err("not_found", "这条内容不存在", 404);
  const reaction = await env.DB.prepare("SELECT kind FROM post_reactions WHERE post_id = ? AND user_id = ? AND kind = ?").bind(postId, session.userId, kind).first();
  if (reaction) await env.DB.prepare("DELETE FROM post_reactions WHERE post_id = ? AND user_id = ? AND kind = ?").bind(postId, session.userId, kind).run();
  else await env.DB.prepare("INSERT INTO post_reactions (post_id, user_id, kind, created_at) VALUES (?, ?, ?, ?)").bind(postId, session.userId, kind, now()).run();
  return json({ post: await postById(env, postId, session.userId) });
}
async function commentOnPost(request, env, session, postId) {
  if (await rateLimited(env, "comment", session.userId, 60, 600_000)) return err("too_many_requests", "评论过于频繁，请稍后再试", 429);
  const exists = await env.DB.prepare("SELECT id FROM posts WHERE id = ?").bind(postId).first();
  if (!exists) return err("not_found", "这条内容不存在", 404);
  let data;
  try { data = await request.json(); } catch { return err("bad_request", "请求体不是合法 JSON", 400); }
  const body = text(data.body, 600);
  if (!body) return err("validation_error", "评论不能为空", 400, "body");
  const id = newId("comment");
  await env.DB.prepare("INSERT INTO comments (id, post_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, postId, session.userId, body, now()).run();
  return json({ post: await postById(env, postId, session.userId) }, 201);
}
async function followUser(env, session, targetId) {
  if (targetId === session.userId || !(await userById(env, targetId))) return err("validation_error", "无法关注这个账号", 400);
  const existing = await env.DB.prepare("SELECT follower_id FROM follows WHERE follower_id = ? AND following_id = ?").bind(session.userId, targetId).first();
  if (existing) await env.DB.prepare("DELETE FROM follows WHERE follower_id = ? AND following_id = ?").bind(session.userId, targetId).run();
  else await env.DB.prepare("INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)").bind(session.userId, targetId, now()).run();
  const target = await env.DB.prepare("SELECT id, nickname, email, avatar_type, avatar_preset_id, avatar_url, bio, role, created_at FROM users WHERE id = ?").bind(targetId).first();
  return json({ following: !existing, person: (await decoratePeople(env, [target], session.userId))[0] });
}
async function conversationSummary(env, conversationId, userId) {
  const other = await env.DB.prepare("SELECT u.id, u.nickname, u.email, u.avatar_type, u.avatar_preset_id, u.avatar_url, u.bio, u.role, u.created_at FROM conversation_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? AND m.user_id != ?").bind(conversationId, userId).first();
  const last = await env.DB.prepare("SELECT id, sender_id, body, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(conversationId).first();
  const unread = await env.DB.prepare("SELECT COUNT(*) AS total FROM messages m LEFT JOIN message_reads r ON r.message_id = m.id AND r.user_id = ? WHERE m.conversation_id = ? AND m.sender_id != ? AND r.message_id IS NULL").bind(userId, conversationId, userId).first();
  return {
    id: conversationId,
    other_user: communityProfile(other),
    last_message: last ? { ...last, created_at: new Date(last.created_at * 1000).toISOString(), read_at: null } : null,
    unread_count: unread?.total || 0,
    updated_at: new Date((last?.created_at || now()) * 1000).toISOString(),
  };
}
async function requireMembership(env, conversationId, userId) {
  return env.DB.prepare("SELECT conversation_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?").bind(conversationId, userId).first();
}
async function conversationMessages(env, conversationId, userId, pageInfo) {
  const membership = await requireMembership(env, conversationId, userId);
  if (!membership) return null;
  await env.DB.prepare("INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at) SELECT id, ?, ? FROM messages WHERE conversation_id = ? AND sender_id != ?").bind(userId, now(), conversationId, userId).run();
  const [rows, count] = await Promise.all([
    env.DB.prepare("SELECT id, sender_id, body, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?").bind(conversationId, pageInfo.limit, pageInfo.offset).all(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE conversation_id = ?").bind(conversationId).first(),
  ]);
  const summary = await conversationSummary(env, conversationId, userId);
  return {
    conversation: { id: conversationId, other_user: summary.other_user },
    messages: (rows.results || []).reverse().map((message) => ({ ...message, created_at: new Date(message.created_at * 1000).toISOString(), read_at: message.sender_id === userId ? null : new Date().toISOString() })),
    total: count?.total || 0, page: pageInfo.page, limit: pageInfo.limit,
  };
}
async function isBlocked(env, userA, userB) {
  return Boolean(await env.DB.prepare("SELECT blocker_id FROM user_blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)").bind(userA, userB, userB, userA).first());
}
async function toggleBlock(env, session, targetId) {
  if (targetId === session.userId || !(await userById(env, targetId))) return err("validation_error", "无法拉黑这个账号", 400);
  const existing = await env.DB.prepare("SELECT blocker_id FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?").bind(session.userId, targetId).first();
  if (existing) await env.DB.prepare("DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?").bind(session.userId, targetId).run();
  else await env.DB.prepare("INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)").bind(session.userId, targetId, now()).run();
  return json({ ok: true, blocked: !existing });
}
async function createReport(request, env, session) {
  if (await rateLimited(env, "report", session.userId, 20, 3600_000)) return err("too_many_requests", "举报提交过于频繁，请稍后再试", 429);
  let data;
  try { data = await request.json(); } catch { return err("bad_request", "请求体不是合法 JSON", 400); }
  const targetType = data.target_type;
  const targetId = text(data.target_id, 120);
  const reason = text(data.reason, 500);
  if (!["post", "user"].includes(targetType) || !targetId) return err("validation_error", "举报目标不正确", 400, "target_id");
  if ([...reason].length < 2) return err("validation_error", "请填写至少 2 个字的举报理由", 400, "reason");
  const target = targetType === "post"
    ? await env.DB.prepare("SELECT id FROM posts WHERE id = ?").bind(targetId).first()
    : await userById(env, targetId);
  if (!target) return err("not_found", "举报目标不存在", 404);
  if (targetType === "user" && targetId === session.userId) return err("validation_error", "不能举报自己的账号", 400, "target_id");
  await env.DB.prepare("INSERT INTO reports (id, reporter_id, target_type, target_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(newId("report"), session.userId, targetType, targetId, reason, now()).run();
  return json({ ok: true }, 201);
}

export async function handleCommunity(request, env, session) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const viewerId = session?.userId || null;

  if (path === "/api/community/feed" && method === "GET") {
    const kind = url.searchParams.get("kind") || "all";
    if (!["all", "work", "discussion"].includes(kind)) return err("validation_error", "未知动态类型", 400);
    return json(await listPosts(env, viewerId, kind, null, pagination(url)));
  }
  if (path === "/api/community/people" && method === "GET") {
    return json(await listPeople(env, viewerId, pagination(url)));
  }
  if (!session) return err("unauthorized", "请先登录后继续", 401);
  if (path === "/api/community/posts" && method === "POST") return createPost(request, env, session);
  if (path === "/api/community/reports" && method === "POST") return createReport(request, env, session);
  if (path === "/api/account/activity" && method === "GET") {
    const [posts, likes, favorites, following, followers] = await Promise.all([
      listPosts(env, viewerId, "own", viewerId),
      listPosts(env, viewerId, "like", viewerId),
      listPosts(env, viewerId, "favorite", viewerId),
      listFollowPeople(env, viewerId, "following"),
      listFollowPeople(env, viewerId, "followers"),
    ]);
    return json({ posts: posts.posts, likes: likes.posts, favorites: favorites.posts, following, followers });
  }
  const reaction = path.match(/^\/api\/community\/posts\/([^/]+)\/(like|favorite)$/);
  if (reaction && method === "POST") return reactToPost(env, session, reaction[1], reaction[2]);
  const comments = path.match(/^\/api\/community\/posts\/([^/]+)\/comments$/);
  if (comments && method === "POST") return commentOnPost(request, env, session, comments[1]);
  const follow = path.match(/^\/api\/community\/users\/([^/]+)\/follow$/);
  if (follow && method === "POST") return followUser(env, session, follow[1]);
  const block = path.match(/^\/api\/community\/users\/([^/]+)\/block$/);
  if (block && method === "POST") return toggleBlock(env, session, block[1]);
  if (path === "/api/community/conversations" && method === "GET") {
    const { results } = await env.DB.prepare("SELECT conversation_id FROM conversation_members WHERE user_id = ? LIMIT 100").bind(session.userId).all();
    const conversations = [];
    for (const row of results || []) conversations.push(await conversationSummary(env, row.conversation_id, session.userId));
    conversations.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return json({ conversations });
  }
  if (path === "/api/community/conversations" && method === "POST") {
    let data;
    try { data = await request.json(); } catch { return err("bad_request", "请求体不是合法 JSON", 400); }
    const otherId = text(data.user_id, 100);
    if (otherId === session.userId || !(await userById(env, otherId))) return err("validation_error", "无法与该账号发起会话", 400);
    if (await isBlocked(env, session.userId, otherId)) return err("forbidden", "当前无法与该账号私信", 403);
    const existing = await env.DB.prepare("SELECT a.conversation_id FROM conversation_members a JOIN conversation_members b ON b.conversation_id = a.conversation_id WHERE a.user_id = ? AND b.user_id = ?").bind(session.userId, otherId).first();
    let conversationId = existing?.conversation_id;
    if (!conversationId) {
      conversationId = newId("conv");
      const createdAt = now();
      await env.DB.prepare("INSERT INTO conversations (id, created_at) VALUES (?, ?)").bind(conversationId, createdAt).run();
      await env.DB.prepare("INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?), (?, ?)").bind(conversationId, session.userId, conversationId, otherId).run();
    }
    const summary = await conversationSummary(env, conversationId, session.userId);
    return json({ conversation: { id: conversationId, other_user: summary.other_user } }, 201);
  }
  const messages = path.match(/^\/api\/community\/conversations\/([^/]+)\/messages$/);
  if (messages && method === "GET") {
    const result = await conversationMessages(env, messages[1], session.userId, pagination(url, 50, 100));
    return result ? json(result) : err("not_found", "会话不存在或无权访问", 404);
  }
  if (messages && method === "POST") {
    if (await rateLimited(env, "message", session.userId, 120, 600_000)) return err("too_many_requests", "消息发送过于频繁，请稍后再试", 429);
    if (!(await requireMembership(env, messages[1], session.userId))) return err("not_found", "会话不存在或无权访问", 404);
    const other = await env.DB.prepare("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?").bind(messages[1], session.userId).first();
    if (other && await isBlocked(env, session.userId, other.user_id)) return err("forbidden", "当前无法与该账号私信", 403);
    let data;
    try { data = await request.json(); } catch { return err("bad_request", "请求体不是合法 JSON", 400); }
    const body = text(data.body, 2000);
    if (!body) return err("validation_error", "消息不能为空", 400, "body");
    await env.DB.prepare("INSERT INTO messages (id, conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)").bind(newId("msg"), messages[1], session.userId, body, now()).run();
    return json(await conversationMessages(env, messages[1], session.userId, pagination(url, 50, 100)), 201);
  }
  return err("not_found", "接口不存在", 404);
}
