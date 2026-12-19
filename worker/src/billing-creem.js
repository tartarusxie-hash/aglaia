// Creem 对接：checkout 创建 + webhook 验签/去重/入账。
// 密钥只从 env 读；webhook 原始 body 做 HMAC-SHA256 hex 验签。
// 未知事件宽容处理（记录后 200），重复事件按 id 去重，可重放。
import {
  PLANS, PRODUCT_TO_PLAN, addMonths, ensureProGrants, grantCredits,
  revokeUnusedCredits, unlockExistingDownloads,
} from "./billing.js";

const nowSeconds = () => Math.floor(Date.now() / 1000);
const CREEM_API = "https://api.creem.io/v1";

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyWebhookSignature(rawBody, signature, secret) {
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)),
  );
  const expected = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(expected, String(signature).trim().toLowerCase());
}

// POST /api/billing/checkout（登录态）：plan → Creem checkout_url。
export async function handleCheckout(request, env, session, { json, err, readJsonBody }) {
  const body = await readJsonBody(request);
  const plan = body?.plan;
  if (!PLANS[plan]) return err("validation_error", "套餐无效", 400, "plan");
  if (!env.CREEM_API_KEY) return err("billing_unavailable", "支付服务尚未配置", 503);
  const lang = body?.lang === "en" ? "en" : "zh";
  const origin = new URL(request.url).origin;
  const requestId = `ord_${crypto.randomUUID()}`;
  const now = nowSeconds();
  await env.DB.prepare(
    "INSERT INTO checkout_orders (id, user_id, plan, product_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'created', ?, ?)",
  ).bind(requestId, session.userId, plan, PLANS[plan].productId, now, now).run();
  const fetchFn = env.CREEM_FETCH || fetch;
  let response;
  try {
    response = await fetchFn(`${CREEM_API}/checkouts`, {
      method: "POST",
      headers: { "x-api-key": env.CREEM_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        product_id: PLANS[plan].productId,
        request_id: requestId,
        customer: { email: session.user.email },
        success_url: `${origin}${lang === "en" ? "/en/account/" : "/account/"}?checkout=success`,
        metadata: { user_id: session.userId, plan, request_id: requestId },
      }),
    });
  } catch {
    return err("billing_unavailable", "支付服务暂时不可用，请稍后再试", 502);
  }
  const data = await response.json().catch(() => null);
  const checkoutUrl = data?.checkout_url || data?.url;
  if (!response.ok || !checkoutUrl) {
    return err("billing_unavailable", "支付服务暂时不可用，请稍后再试", 502);
  }
  await env.DB.prepare(
    "UPDATE checkout_orders SET creem_checkout_id = ?, status = 'pending', updated_at = ? WHERE id = ?",
  ).bind(data.id || null, nowSeconds(), requestId).run();
  return json({ checkout_url: checkoutUrl, request_id: requestId });
}

// ---- webhook 字段提取（宽容多形态）----

const asObject = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
const firstString = (...values) => values.find((value) => typeof value === "string" && value) || null;

function parseEpoch(value) {
  if (typeof value === "number" && value > 0) return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return null;
}

function eventFields(event) {
  const object = asObject(event.object || event.data);
  const product = asObject(object.product);
  const customer = asObject(object.customer);
  const subscription = asObject(object.subscription);
  const metadata = { ...asObject(object.metadata), ...asObject(subscription.metadata) };
  return {
    object,
    metadata,
    productId: firstString(product.id, object.product_id, asObject(subscription.product).id),
    customerId: firstString(customer.id, object.customer_id),
    customerEmail: firstString(customer.email, object.customer_email),
    subscriptionId: firstString(subscription.id, object.subscription_id,
      typeof object.subscription === "string" ? object.subscription : null),
    checkoutId: firstString(object.checkout_id, object.id),
    requestId: firstString(metadata.request_id, object.request_id),
    userId: firstString(metadata.user_id),
    periodStart: parseEpoch(object.current_period_start_date || object.current_period_start
      || subscription.current_period_start_date || subscription.current_period_start),
    periodEnd: parseEpoch(object.current_period_end_date || object.current_period_end
      || subscription.current_period_end_date || subscription.current_period_end),
    status: firstString(object.status, subscription.status),
  };
}

async function resolveUserId(env, fields) {
  if (fields.userId) return fields.userId;
  if (fields.requestId) {
    const order = await env.DB.prepare(
      "SELECT user_id FROM checkout_orders WHERE id = ?",
    ).bind(fields.requestId).first();
    if (order) return order.user_id;
  }
  if (fields.subscriptionId) {
    const sub = await env.DB.prepare(
      "SELECT user_id FROM subscriptions WHERE id = ?",
    ).bind(fields.subscriptionId).first();
    if (sub) return sub.user_id;
  }
  if (fields.customerId) {
    const customer = await env.DB.prepare(
      "SELECT user_id FROM billing_customers WHERE creem_customer_id = ?",
    ).bind(fields.customerId).first();
    if (customer) return customer.user_id;
  }
  if (fields.checkoutId) {
    const order = await env.DB.prepare(
      "SELECT user_id FROM checkout_orders WHERE creem_checkout_id = ?",
    ).bind(fields.checkoutId).first();
    if (order) return order.user_id;
  }
  if (fields.customerEmail) {
    const user = await env.DB.prepare(
      "SELECT id FROM users WHERE email = ?",
    ).bind(fields.customerEmail.trim().toLowerCase()).first();
    if (user) return user.id;
  }
  return null;
}

async function rememberCustomer(env, userId, customerId, now) {
  if (!userId || !customerId) return;
  await env.DB.prepare(
    `INSERT INTO billing_customers (user_id, creem_customer_id, created_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET creem_customer_id = excluded.creem_customer_id`,
  ).bind(userId, customerId, now).run();
}

async function upsertSubscription(env, { subscriptionId, userId, plan, status, periodStart, periodEnd, now }) {
  const existing = await env.DB.prepare(
    "SELECT * FROM subscriptions WHERE id = ?",
  ).bind(subscriptionId).first();
  const anchor = existing?.anchor_at || periodStart || now;
  const end = periodEnd || addMonths(anchor, plan === "pro_yearly" ? 12 : 1);
  if (existing) {
    await env.DB.prepare(
      "UPDATE subscriptions SET status = ?, current_period_end = ?, updated_at = ? WHERE id = ?",
    ).bind(status, end, now, subscriptionId).run();
  } else {
    await env.DB.prepare(
      `INSERT INTO subscriptions (id, user_id, plan, status, anchor_at, current_period_end, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(subscriptionId, userId, plan, status, anchor, end, now, now).run();
  }
  return { anchor, end };
}

async function handleCheckoutCompleted(env, fields, now) {
  const userId = await resolveUserId(env, fields);
  const plan = PRODUCT_TO_PLAN[fields.productId] || fields.metadata.plan;
  if (!userId || !PLANS[plan]) return "ignored_unmapped";
  await rememberCustomer(env, userId, fields.customerId, now);
  if (fields.requestId) {
    await env.DB.prepare(
      "UPDATE checkout_orders SET status = 'completed', creem_checkout_id = COALESCE(creem_checkout_id, ?), updated_at = ? WHERE id = ?",
    ).bind(fields.checkoutId, now, fields.requestId).run();
  }
  if (plan === "starter") {
    await grantCredits(env, {
      userId, amount: PLANS.starter.credits, source: "starter",
      reference: `starter:${fields.requestId || fields.checkoutId}`,
      expiresAt: addMonths(now, 12), now,
    });
  } else if (fields.subscriptionId) {
    await upsertSubscription(env, {
      subscriptionId: fields.subscriptionId, userId, plan, status: "active",
      periodStart: fields.periodStart, periodEnd: fields.periodEnd, now,
    });
    await ensureProGrants(env, userId, now);
  }
  await unlockExistingDownloads(env, userId, now);
  return "processed";
}

async function handleSubscriptionPaid(env, fields, now) {
  const userId = await resolveUserId(env, fields);
  const plan = PRODUCT_TO_PLAN[fields.productId] || fields.metadata.plan;
  if (!userId || !fields.subscriptionId || !PLANS[plan] || plan === "starter") {
    return "ignored_unmapped";
  }
  await rememberCustomer(env, userId, fields.customerId, now);
  await upsertSubscription(env, {
    subscriptionId: fields.subscriptionId, userId, plan, status: "active",
    periodStart: fields.periodStart, periodEnd: fields.periodEnd, now,
  });
  await ensureProGrants(env, userId, now);
  await unlockExistingDownloads(env, userId, now);
  return "processed";
}

async function handleSubscriptionCanceled(env, fields, now) {
  if (!fields.subscriptionId) return "ignored_unmapped";
  const cancelAtEnd = fields.periodEnd && fields.periodEnd > now;
  await env.DB.prepare(
    "UPDATE subscriptions SET status = ?, cancel_at_period_end = ?, current_period_end = COALESCE(?, current_period_end), updated_at = ? WHERE id = ?",
  ).bind(cancelAtEnd ? "active" : "canceled", cancelAtEnd ? 1 : 0, fields.periodEnd, now, fields.subscriptionId).run();
  return "processed";
}

async function handleRefund(env, fields, eventId, now) {
  const userId = await resolveUserId(env, fields);
  if (!userId) return "ignored_unmapped";
  const plan = PRODUCT_TO_PLAN[fields.productId] || fields.metadata.plan;
  const maxAmount = PLANS[plan]?.credits || 30;
  await revokeUnusedCredits(env, {
    userId, maxAmount, reference: `creem:${eventId}`, now,
  });
  return "processed";
}

// POST /api/billing/webhook：验签 → 去重 → 入账。始终快速 200
// （验签失败 401 除外），避免 Creem 无限重试已处理事件。
export async function handleWebhook(request, env, { json, err }) {
  const rawBody = await request.text();
  const signature = request.headers.get("creem-signature") || "";
  if (!env.CREEM_WEBHOOK_SECRET) return err("billing_unavailable", "支付服务尚未配置", 503);
  if (!(await verifyWebhookSignature(rawBody, signature, env.CREEM_WEBHOOK_SECRET))) {
    return err("invalid_signature", "签名无效", 401);
  }
  let event;
  try { event = JSON.parse(rawBody); } catch { return err("bad_request", "请求体不是合法 JSON", 400); }
  const eventType = typeof event.eventType === "string" ? event.eventType : "unknown";
  const eventId = typeof event.id === "string" && event.id
    ? event.id : `evt_${await sha256Of(rawBody)}`;
  const now = nowSeconds();
  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO webhook_events (id, event_type, payload, status, created_at) VALUES (?, ?, ?, 'received', ?)",
  ).bind(eventId, eventType, rawBody, now).run();
  if (Number(inserted?.meta?.changes) === 0) {
    return json({ ok: true, duplicate: true });
  }
  let status = "ignored";
  try {
    const fields = eventFields(event);
    if (eventType === "checkout.completed") status = await handleCheckoutCompleted(env, fields, now);
    else if (eventType === "subscription.paid" || eventType === "subscription.active") {
      status = await handleSubscriptionPaid(env, fields, now);
    } else if (eventType === "subscription.canceled" || eventType === "subscription.cancelled"
      || eventType === "subscription.expired") {
      status = await handleSubscriptionCanceled(env, fields, now);
    } else if (eventType.startsWith("refund") || eventType.startsWith("dispute")
      || eventType === "checkout.refunded") {
      status = await handleRefund(env, fields, eventId, now);
    }
  } catch (error) {
    console.error("webhook processing failed", eventType, error?.message || error);
    status = "failed";
  }
  await env.DB.prepare(
    "UPDATE webhook_events SET status = ?, processed_at = ? WHERE id = ?",
  ).bind(status, nowSeconds(), eventId).run();
  return json({ ok: true, status });
}

async function sha256Of(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
