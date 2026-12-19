import { verifyPassword } from "./crypto.js";
import { getObjectStore } from "./object-storage.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});
const err = (code, message, status, field) => json({ error: code, message, ...(field ? { field } : {}) }, status);

export async function handleAccountExport(env, session) {
  const [posts, comments, reactions, follows, messages, blocks, reports, drafts, generations, assets, downloads, creditLedger, subscriptions] = await Promise.all([
    env.DB.prepare("SELECT id, kind, title, body, image_url, tags_json, created_at FROM posts WHERE author_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT id, post_id, body, created_at FROM comments WHERE author_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT post_id, kind, created_at FROM post_reactions WHERE user_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT follower_id, following_id, created_at FROM follows WHERE follower_id = ? OR following_id = ? ORDER BY created_at DESC").bind(session.userId, session.userId).all(),
    env.DB.prepare("SELECT m.id, m.conversation_id, m.sender_id, m.body, m.created_at FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id WHERE cm.user_id = ? ORDER BY m.created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT blocker_id, blocked_id, created_at FROM user_blocks WHERE blocker_id = ? OR blocked_id = ?").bind(session.userId, session.userId).all(),
    env.DB.prepare("SELECT id, target_type, target_id, reason, created_at FROM reports WHERE reporter_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    // 工作台数据：草稿、生成版本（不含 HTML 正文，正文经下载取得）、素材清单、下载记录
    env.DB.prepare("SELECT id, title, input_json, direction_json, parent_generation_id, submitted_generation_id, created_at, updated_at FROM studio_drafts WHERE user_id = ? ORDER BY updated_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT id, status, model, prompt_tokens, completion_tokens, error_message, created_at, completed_at FROM generation_runs WHERE user_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT id, kind, filename, extension, mime, size_bytes, status, parse_status, text_chars, page_count, note, purpose, created_at FROM studio_assets WHERE user_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT id, generation_id, created_at FROM generation_downloads WHERE user_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT kind, amount, generation_id, created_at FROM credit_ledger WHERE user_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
    env.DB.prepare("SELECT plan, status, current_period_end, created_at FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC").bind(session.userId).all(),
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
    studio_drafts: drafts.results || [],
    generations: generations.results || [],
    studio_assets: assets.results || [],
    generation_downloads: downloads.results || [],
    credit_ledger: creditLedger.results || [],
    subscriptions: subscriptions.results || [],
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
  // 先收集素材对象键，删库后尽力删对象存储；对象删除失败不阻塞删号（过期清理回收孤儿）
  const assetRows = await env.DB.prepare(
    "SELECT r2_key, preview_key, text_key FROM studio_assets WHERE user_id = ?",
  ).bind(session.userId).all();
  const objectKeys = (assetRows.results || [])
    .flatMap((asset) => [asset.r2_key, asset.preview_key, asset.text_key])
    .filter((key) => typeof key === "string" && key);
  const statements = [
    ["DELETE FROM generation_downloads WHERE user_id = ?", [session.userId]],
    ["DELETE FROM generation_assets WHERE generation_id IN (SELECT id FROM generation_runs WHERE user_id = ?) OR asset_id IN (SELECT id FROM studio_assets WHERE user_id = ?)", [session.userId, session.userId]],
    ["DELETE FROM draft_assets WHERE draft_id IN (SELECT id FROM studio_drafts WHERE user_id = ?) OR asset_id IN (SELECT id FROM studio_assets WHERE user_id = ?)", [session.userId, session.userId]],
    ["DELETE FROM studio_assets WHERE user_id = ?", [session.userId]],
    ["DELETE FROM studio_drafts WHERE user_id = ?", [session.userId]],
    ["DELETE FROM generation_runs WHERE user_id = ?", [session.userId]],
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
    ["DELETE FROM api_tokens WHERE user_id = ?", [session.userId]],
    ["DELETE FROM download_entitlements WHERE user_id = ?", [session.userId]],
    ["DELETE FROM charge_allocations WHERE generation_id IN (SELECT generation_id FROM generation_charges WHERE user_id = ?)", [session.userId]],
    ["DELETE FROM generation_charges WHERE user_id = ?", [session.userId]],
    ["DELETE FROM credit_ledger WHERE user_id = ?", [session.userId]],
    ["DELETE FROM credit_lots WHERE user_id = ?", [session.userId]],
    ["DELETE FROM subscriptions WHERE user_id = ?", [session.userId]],
    ["DELETE FROM billing_customers WHERE user_id = ?", [session.userId]],
    ["DELETE FROM checkout_orders WHERE user_id = ?", [session.userId]],
    ["DELETE FROM sessions WHERE user_id = ?", [session.userId]],
    ["DELETE FROM users WHERE id = ?", [session.userId]],
  ].map(([sql, params]) => env.DB.prepare(sql).bind(...params));
  await env.DB.batch(statements);
  const store = getObjectStore(env);
  if (store && objectKeys.length) {
    await Promise.allSettled(objectKeys.map((key) => store.delete(key)));
  }
  return json({ ok: true });
}
