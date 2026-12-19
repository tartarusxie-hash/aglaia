// 邮箱验证与密码找回。发信走 Resend（env.RESEND_API_KEY + 可选 env.EMAIL_FROM）；
// 未配置密钥时相关接口返回 503 email_unavailable，注册/登录不受影响。
import { hashPassword } from "./crypto.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});
const err = (code, message, status, field) => json({ error: code, message, ...(field ? { field } : {}) }, status);

export function emailConfigured(env) {
  return typeof env.RESEND_API_KEY === "string" && env.RESEND_API_KEY.length > 0;
}

async function sendEmail(env, { to, subject, text }) {
  const fetcher = env.EMAIL_FETCH || fetch;
  const response = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: env.EMAIL_FROM || "Aglaia 阿格莱亚 <noreply@aglaia.design>",
      to: [to],
      subject,
      text,
    }),
  });
  if (!response.ok) throw new Error(`email_send_failed_${response.status}`);
}

async function sha256Hex(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function issueToken(env, userId, kind, ttlSeconds) {
  const token = newToken();
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND kind = ? AND used_at IS NULL")
    .bind(userId, kind).run();
  await env.DB.prepare(
    "INSERT INTO auth_tokens (id, user_id, kind, token_hash, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)",
  ).bind(crypto.randomUUID(), userId, kind, await sha256Hex(token), now + ttlSeconds, now).run();
  return token;
}

async function consumeToken(env, token, kind) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  const row = await env.DB.prepare(
    "SELECT id, user_id, expires_at, used_at FROM auth_tokens WHERE token_hash = ? AND kind = ?",
  ).bind(await sha256Hex(token), kind).first();
  if (!row || row.used_at || row.expires_at < Math.floor(Date.now() / 1000)) return null;
  await env.DB.prepare("UPDATE auth_tokens SET used_at = ? WHERE id = ?")
    .bind(Math.floor(Date.now() / 1000), row.id).run();
  return row.user_id;
}

export async function sendVerificationEmail(env, user) {
  if (!emailConfigured(env)) return false;
  const token = await issueToken(env, user.id, "verify", 24 * 3600);
  await sendEmail(env, {
    to: user.email,
    subject: "验证你的阿格莱亚邮箱 / Verify your Aglaia email",
    text: `你好 ${user.nickname}：\n\n点击下面的链接验证邮箱（24 小时内有效）：\nhttps://aglaia.design/api/auth/verify?token=${token}\n\n如果不是你注册的阿格莱亚账号，忽略这封邮件即可。\n\nHello ${user.nickname},\n\nVerify your email (valid for 24 hours):\nhttps://aglaia.design/api/auth/verify?token=${token}\n\nIf you did not create an Aglaia account, ignore this email.`,
  });
  return true;
}

export async function handleVerifyRequest(env, session) {
  if (!emailConfigured(env)) return err("email_unavailable", "邮件服务尚未配置", 503);
  const row = await env.DB.prepare("SELECT id, nickname, email, email_verified_at FROM users WHERE id = ?")
    .bind(session.userId).first();
  if (!row) return err("unauthorized", "未登录", 401);
  if (row.email_verified_at) return json({ ok: true, already_verified: true });
  try {
    await sendVerificationEmail(env, row);
  } catch {
    return err("email_send_failed", "验证邮件发送失败，请稍后再试", 502);
  }
  return json({ ok: true });
}

export async function handleVerify(env, url) {
  const userId = await consumeToken(env, url.searchParams.get("token") || "", "verify");
  if (!userId) return Response.redirect("https://aglaia.design/account/?verified=0", 302);
  await env.DB.prepare("UPDATE users SET email_verified_at = ? WHERE id = ?")
    .bind(Math.floor(Date.now() / 1000), userId).run();
  return Response.redirect("https://aglaia.design/account/?verified=1", 302);
}

export async function handlePasswordResetRequest(request, env, readJsonBody, validEmail, rateLimited, clientIp) {
  if (!emailConfigured(env)) return err("email_unavailable", "邮件服务尚未配置", 503);
  if (await rateLimited(env, "password-reset", clientIp(request), 5, 3600_000)) {
    return err("too_many_requests", "请求过于频繁，请一小时后再试", 429);
  }
  const body = await readJsonBody(request);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  // 不泄露邮箱是否注册：无论结果如何都返回 ok
  if (validEmail(email)) {
    const row = await env.DB.prepare("SELECT id, nickname, email FROM users WHERE email = ?").bind(email).first();
    if (row) {
      try {
        const token = await issueToken(env, row.id, "reset", 3600);
        await sendEmail(env, {
          to: row.email,
          subject: "重置你的阿格莱亚密码 / Reset your Aglaia password",
          text: `你好 ${row.nickname}：\n\n点击下面的链接设置新密码（1 小时内有效）：\nhttps://aglaia.design/account/?reset_token=${token}\n\n如果不是你本人操作，忽略这封邮件，你的密码不会改变。\n\nHello ${row.nickname},\n\nSet a new password (valid for 1 hour):\nhttps://aglaia.design/account/?reset_token=${token}\n\nIf this was not you, ignore this email; your password stays unchanged.`,
        });
      } catch {
        // 发送失败也不泄露账号存在与否
      }
    }
  }
  return json({ ok: true });
}

export async function handlePasswordReset(request, env, readJsonBody, validPassword) {
  const body = await readJsonBody(request);
  const password = body?.password;
  if (!validPassword(password)) return err("validation_error", "密码至少 8 位", 400, "password");
  const userId = await consumeToken(env, body?.token || "", "reset");
  if (!userId) return err("invalid_token", "链接已失效，请重新申请找回密码", 400, "token");
  await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
    .bind(await hashPassword(password), userId).run();
  // 重置后吊销全部旧会话
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
  return json({ ok: true });
}
