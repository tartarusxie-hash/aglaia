const MAX_REQUEST_BYTES = 6 * 1024 * 1024;

// 返回可映射为 HTTP 响应的错误对象；null 表示请求可以继续。
export function rejectUnsafeRequest(request) {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;

  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      if (new URL(origin).host !== new URL(request.url).host) {
        return { code: "forbidden_origin", message: "请求来源不受信任", status: 403 };
      }
    } catch {
      return { code: "forbidden_origin", message: "请求来源不受信任", status: 403 };
    }
  }

  const declared = Number(request.headers.get("Content-Length") || 0);
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    return { code: "payload_too_large", message: "请求内容不能超过 6 MB", status: 413 };
  }
  return null;
}

async function rateKey(kind, key, bucket) {
  const bytes = new TextEncoder().encode(`${kind}:${key}:${bucket}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// D1 原子 UPSERT 保证同一固定窗口内跨 isolate 共享计数。
// 失败会向上抛出，由全局错误处理返回 503/500，绝不静默退回内存限流。
export async function rateLimited(env, kind, key, limit, windowMs) {
  const now = Math.floor(Date.now() / 1000);
  const windowSeconds = Math.max(1, Math.floor(windowMs / 1000));
  const bucket = Math.floor(now / windowSeconds);
  const id = await rateKey(kind, key, bucket);
  const expiresAt = (bucket + 1) * windowSeconds + 300;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (id, count, expires_at)
     VALUES (?, 1, ?)
     ON CONFLICT(id) DO UPDATE SET count = count + 1
     RETURNING count`,
  ).bind(id, expiresAt).first();
  return !row || Number(row.count) > limit;
}
