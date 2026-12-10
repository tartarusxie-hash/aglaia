import { verifyPassword } from "./crypto.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});
const err = (code, message, status, field) => json({ error: code, message, ...(field ? { field } : {}) }, status);

export async function handleAccountExport(env, session) {
  const [posts, comments, reactions, follows, messages, blocks, reports] = await Promise.all([
    env.DB.prepare("SELECT id, kind, title, body, image_url, tags_json, created_at FROM posts WHERE author_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT id, post_id, body, created_at FROM comments WHERE author_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT post_id, kind, created_at FROM post_reactions WHERE user_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT follower_id, following_id, created_at FROM follows WHERE follower_id = ? OR following_id = ? ORDER BY created_at DESC").bind(session.userId, session.userId).all(),
    env.DB.prepare("SELECT m.id, m.conversation_id, m.sender_id, m.body, m.created_at FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id WHERE cm.user_id = ? ORDER BY m.created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT blocker_id, blocked_id, created_at FROM user_blocks WHERE blocker_id = ? OR blocked_id = ?").bind(session.userId, session.userId).all(),
    env.DB.prepare("SELECT id, target_type, target_id, reason, created_at FROM reports WHERE reporter_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
  ]);
  return json({
    exported_at: new Date().toISOString(),
    user: session.user,
    posts: posts.results || [],
    comments: comments.results || [],
    reactions: reactions.results || [],
    follows: follows.results || [],
    messages: messages.results || [],
    blocks: blocks.results || [],
    reports: reports.results || [],
  });
}

export async function handleAccountDelete(request, env, session) {
  let body;
  try { body = await request.json(); } catch { return err("bad_request", "请求体不是合法 JSON", 400); }
  if (typeof body.current_password !== "string" || !body.current_password) {
    return err("validation_error", "请输入当前密码确认删除", 400, "current_password");
  }
  const row = await env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(session.userId).first();
  if (!row || !(await verifyPassword(body.current_password, row.password_hash))) {
    return err("invalid_credentials", "当前密码不正确", 401, "current_password");
  }
  const statements = [
    ["DELETE FROM message_reads WHERE user_id = ? OR message_id IN (SELECT id FROM messages WHERE sender_id = ?)", [session.userId, session.userId]],
    ["DELETE FROM messages WHERE sender_id = ?", [session.userId]],
    ["DELETE FROM conversation_members WHERE user_id = ?", [session.userId]],
    ["DELETE FROM conversations WHERE id NOT IN (SELECT conversation_id FROM conversation_members)", []],
    ["DELETE FROM post_reactions WHERE user_id = ? OR post_id IN (SELECT id FROM posts WHERE author_id = ?)", [session.userId, session.userId]],
    ["DELETE FROM comments WHERE author_id = ? OR post_id IN (SELECT id FROM posts WHERE author_id = ?)", [session.userId, session.userId]],
    ["DELETE FROM follows WHERE follower_id = ? OR following_id = ?", [session.userId, session.userId]],
    ["DELETE FROM user_blocks WHERE blocker_id = ? OR blocked_id = ?", [session.userId, session.userId]],
    ["DELETE FROM reports WHERE reporter_id = ?", [session.userId]],
    ["DELETE FROM posts WHERE author_id = ?", [session.userId]],
    ["DELETE FROM sessions WHERE user_id = ?", [session.userId]],
    ["DELETE FROM users WHERE id = ?", [session.userId]],
  ].map(([sql, params]) => env.DB.prepare(sql).bind(...params));
  await env.DB.batch(statements);
  return json({ ok: true });
}
