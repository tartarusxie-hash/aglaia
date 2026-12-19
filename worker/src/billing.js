// 商业化阶段 1+2：credits 账本（D1 真源）、Creem checkout/webhook、个人 Token。
//
// 规则（规格 2026-12-19）：Free 注册 5 credits 预览、下载锁；新站 5、
// 编辑 1、重复下载 0；生成前冻结、成功扣、永久失败释放、重试不重复
// 冻结/扣；免费批次先扣，其余最早到期先扣；Starter 12 个月过期；
// Pro 每月 30、结转一周期、余额上限 60、年付也按月发（订阅锚点 +
// 惰性补发，批次 reference 唯一防重复发）；首次付费解锁此前预览下载；
// 付费版本永久可下载。站长账号不受 credits 限制（调用方判定）。
// 密钥只从 env 读（CREEM_API_KEY / CREEM_WEBHOOK_SECRET），不进日志。

export const PLANS = {
  starter: { productId: "prod_wvt9XmWv13dyuCNXgbizl", credits: 10, kind: "one_time" },
  pro_monthly: { productId: "prod_5d0Y6iVT3Ic5HXtwqq7hf0", credits: 30, kind: "subscription" },
  pro_yearly: { productId: "prod_7EfGx9jfbLI1tCtAqNYxkv", credits: 30, kind: "subscription" },
};
export const PRODUCT_TO_PLAN = Object.fromEntries(
  Object.entries(PLANS).map(([plan, item]) => [item.productId, plan]),
);
export const COST_NEW_SITE = 5;
export const COST_EDIT = 1;
export const FREE_CREDITS = 5;
export const PRO_MONTHLY_CREDITS = 30;
export const PRO_BALANCE_CAP = 60;

const nowSeconds = () => Math.floor(Date.now() / 1000);
const newId = (prefix) => `${prefix}_${crypto.randomUUID()}`;

export async function sha256Hex(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// 按月加减（UTC，月末钳制）：Pro 按月发放与批次过期都以锚点月份计。
export function addMonths(epochSeconds, months) {
  const date = new Date(epochSeconds * 1000);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return Math.floor(date.getTime() / 1000);
}

function monthsElapsed(anchor, now) {
  let months = 0;
  while (addMonths(anchor, months + 1) <= now) months += 1;
  return months;
}

async function ledger(env, { userId, kind, amount, lotId = null, generationId = null, reference, now }) {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_ledger (id, user_id, kind, amount, lot_id, generation_id, reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(newId("led"), userId, kind, amount, lotId, generationId, reference, now).run();
}

// 发放一批 credits。reference 唯一：重复调用（webhook 重放/惰性补发）
// 不重复入账。返回是否新建。
export async function grantCredits(env, { userId, amount, source, reference, expiresAt = null, now = nowSeconds() }) {
  const lotId = newId("lot");
  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO credit_lots (id, user_id, amount, remaining, frozen, source, reference, expires_at, created_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)",
  ).bind(lotId, userId, amount, amount, source, reference, expiresAt, now).run();
  const created = Number(inserted?.meta?.changes) > 0;
  if (created) {
    await ledger(env, { userId, kind: "grant", amount, lotId, reference: `grant:${reference}`, now });
  }
  return created;
}

// Free 5 credits：注册时发，存量用户在首次查余额/冻结时惰性补发。
export async function ensureFreeGrant(env, userId, now = nowSeconds()) {
  return grantCredits(env, {
    userId, amount: FREE_CREDITS, source: "free",
    reference: `free:${userId}`, expiresAt: null, now,
  });
}

// 过期回收：只回收未冻结部分；冻结中的过期批次在释放时再回收。
export async function expireLots(env, userId, now = nowSeconds()) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM credit_lots WHERE user_id = ? AND expires_at IS NOT NULL AND expires_at <= ? AND remaining > frozen",
  ).bind(userId, now).all();
  for (const lot of results || []) {
    const amount = lot.remaining - lot.frozen;
    if (amount <= 0) continue;
    await env.DB.prepare("UPDATE credit_lots SET remaining = frozen WHERE id = ?").bind(lot.id).run();
    await ledger(env, {
      userId, kind: "expire", amount, lotId: lot.id,
      reference: `expire:${lot.id}:${lot.remaining}`, now,
    });
  }
}

async function availableLots(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM credit_lots WHERE user_id = ? AND remaining > frozen
     ORDER BY (source = 'free') DESC,
       CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END, expires_at ASC, created_at ASC`,
  ).bind(userId).all();
  return results || [];
}

export async function creditBalance(env, userId, now = nowSeconds()) {
  await ensureFreeGrant(env, userId, now);
  await ensureProGrants(env, userId, now);
  await expireLots(env, userId, now);
  const { results } = await env.DB.prepare(
    "SELECT * FROM credit_lots WHERE user_id = ? ORDER BY created_at ASC",
  ).bind(userId).all();
  const lots = results || [];
  const balance = lots.reduce((sum, lot) => sum + Math.max(0, lot.remaining - lot.frozen), 0);
  const frozen = lots.reduce((sum, lot) => sum + lot.frozen, 0);
  return { balance, frozen, lots };
}

// Pro 按月发放：以订阅锚点逐月补发到当前周期；每期 reference 唯一，
// webhook 与惰性检查并发也不会重复发。发放量受余额上限 60 约束
// （结转一周期由批次过期实现：当期批次在下下个周期开始时过期）。
export async function ensureProGrants(env, userId, now = nowSeconds()) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('active', 'trialing')",
  ).bind(userId).all();
  for (const sub of results || []) {
    const periodEnd = sub.current_period_end || addMonths(sub.anchor_at, sub.plan === "pro_yearly" ? 12 : 1);
    const elapsed = monthsElapsed(sub.anchor_at, Math.min(now, periodEnd - 1));
    for (let period = 0; period <= elapsed; period += 1) {
      const periodStart = addMonths(sub.anchor_at, period);
      if (periodStart >= periodEnd) break;
      const reference = `pro:${sub.id}:${period}`;
      const existing = await env.DB.prepare(
        "SELECT id FROM credit_lots WHERE reference = ?",
      ).bind(reference).first();
      if (existing) continue;
      const totalRow = await env.DB.prepare(
        "SELECT COALESCE(SUM(remaining), 0) AS total FROM credit_lots WHERE user_id = ?",
      ).bind(userId).first();
      const total = Number(totalRow?.total) || 0;
      // 已过结转期的历史周期只记 reference 防重复检查，不再实际发放。
      const alreadyExpired = addMonths(periodStart, 2) <= now;
      const amount = alreadyExpired
        ? 0
        : Math.max(0, Math.min(PRO_MONTHLY_CREDITS, PRO_BALANCE_CAP - total));
      await grantCredits(env, {
        userId, amount, source: "pro", reference,
        expiresAt: addMonths(periodStart, 2), now,
      });
    }
  }
}

export class InsufficientCredits extends Error {
  constructor(balance, required) {
    super("insufficient_credits");
    this.code = "insufficient_credits";
    this.balance = balance;
    this.required = required;
  }
}

// 生成前冻结。同一 generation 重复调用幂等：已冻结/已扣直接返回；
// 已释放（失败后站长重试）则重新分配一轮（cycles+1，流水 reference
// 带轮次，不与上一轮冲突）。
export async function freezeForGeneration(env, { userId, generationId, version = 1, amount, now = nowSeconds() }) {
  await ensureFreeGrant(env, userId, now);
  await ensureProGrants(env, userId, now);
  await expireLots(env, userId, now);
  const existing = await env.DB.prepare(
    "SELECT * FROM generation_charges WHERE generation_id = ?",
  ).bind(generationId).first();
  if (existing && existing.state !== "released") return existing;

  const lots = await availableLots(env, userId);
  const available = lots.reduce((sum, lot) => sum + (lot.remaining - lot.frozen), 0);
  if (available < amount) throw new InsufficientCredits(available, amount);

  const cycles = existing ? existing.cycles + 1 : 1;
  if (existing) {
    await env.DB.prepare("DELETE FROM charge_allocations WHERE generation_id = ?").bind(generationId).run();
  }
  let left = amount;
  let paidSource = 0;
  for (const lot of lots) {
    if (left <= 0) break;
    const take = Math.min(left, lot.remaining - lot.frozen);
    if (take <= 0) continue;
    await env.DB.prepare("UPDATE credit_lots SET frozen = frozen + ? WHERE id = ?").bind(take, lot.id).run();
    await env.DB.prepare(
      "INSERT INTO charge_allocations (generation_id, lot_id, amount) VALUES (?, ?, ?)",
    ).bind(generationId, lot.id, take).run();
    if (lot.source !== "free") paidSource = 1;
    left -= take;
  }
  if (existing) {
    await env.DB.prepare(
      "UPDATE generation_charges SET state = 'frozen', amount = ?, paid_source = ?, cycles = ?, updated_at = ? WHERE generation_id = ?",
    ).bind(amount, paidSource, cycles, now, generationId).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO generation_charges (generation_id, user_id, version, amount, state, paid_source, cycles, created_at, updated_at) VALUES (?, ?, ?, ?, 'frozen', ?, ?, ?, ?)",
    ).bind(generationId, userId, version, amount, paidSource, cycles, now, now).run();
  }
  await ledger(env, {
    userId, kind: "freeze", amount, generationId,
    reference: `freeze:${generationId}:${cycles}`, now,
  });
  return env.DB.prepare("SELECT * FROM generation_charges WHERE generation_id = ?").bind(generationId).first();
}

async function chargeAllocations(env, generationId) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM charge_allocations WHERE generation_id = ?",
  ).bind(generationId).all();
  return results || [];
}

// 生成成功转扣减；付费来源版本同时获得永久下载权。幂等。
export async function deductCharge(env, generationId, now = nowSeconds()) {
  const charge = await env.DB.prepare(
    "SELECT * FROM generation_charges WHERE generation_id = ?",
  ).bind(generationId).first();
  if (!charge || charge.state !== "frozen") return charge || null;
  for (const alloc of await chargeAllocations(env, generationId)) {
    await env.DB.prepare(
      "UPDATE credit_lots SET remaining = remaining - ?, frozen = frozen - ? WHERE id = ?",
    ).bind(alloc.amount, alloc.amount, alloc.lot_id).run();
  }
  await env.DB.prepare(
    "UPDATE generation_charges SET state = 'deducted', updated_at = ? WHERE generation_id = ?",
  ).bind(now, generationId).run();
  await ledger(env, {
    userId: charge.user_id, kind: "deduct", amount: charge.amount, generationId,
    reference: `deduct:${generationId}:${charge.cycles}`, now,
  });
  if (charge.paid_source) {
    await grantDownloadEntitlement(env, charge.user_id, generationId, "paid_generation", now);
  }
  return { ...charge, state: "deducted" };
}

// 永久失败释放冻结。幂等；释放回已过期批次的部分立即回收。
export async function releaseCharge(env, generationId, now = nowSeconds()) {
  const charge = await env.DB.prepare(
    "SELECT * FROM generation_charges WHERE generation_id = ?",
  ).bind(generationId).first();
  if (!charge || charge.state !== "frozen") return charge || null;
  for (const alloc of await chargeAllocations(env, generationId)) {
    await env.DB.prepare(
      "UPDATE credit_lots SET frozen = frozen - ? WHERE id = ?",
    ).bind(alloc.amount, alloc.lot_id).run();
  }
  await env.DB.prepare(
    "UPDATE generation_charges SET state = 'released', updated_at = ? WHERE generation_id = ?",
  ).bind(now, generationId).run();
  await ledger(env, {
    userId: charge.user_id, kind: "release", amount: charge.amount, generationId,
    reference: `release:${generationId}:${charge.cycles}`, now,
  });
  await expireLots(env, charge.user_id, now);
  return { ...charge, state: "released" };
}

export async function grantDownloadEntitlement(env, userId, generationId, source, now = nowSeconds()) {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO download_entitlements (user_id, generation_id, source, created_at) VALUES (?, ?, ?, ?)",
  ).bind(userId, generationId, source, now).run();
}

export async function hasDownloadEntitlement(env, userId, generationId) {
  const row = await env.DB.prepare(
    "SELECT generation_id FROM download_entitlements WHERE user_id = ? AND generation_id = ?",
  ).bind(userId, generationId).first();
  return Boolean(row);
}

// 首次付费解锁此前全部已完成预览的下载（规格：首付解锁免费预览）。
export async function unlockExistingDownloads(env, userId, now = nowSeconds()) {
  const { results } = await env.DB.prepare(
    "SELECT id FROM generation_runs WHERE user_id = ? AND status = 'succeeded'",
  ).bind(userId).all();
  for (const row of results || []) {
    await grantDownloadEntitlement(env, userId, row.id, "first_payment_unlock", now);
  }
  return (results || []).length;
}

// 退款/拒付：扣回尚未使用的付费 credits（冻结中的不动，生成结算后
// 自然处理）。reference 幂等，同一退款事件重放不重复扣。
export async function revokeUnusedCredits(env, { userId, maxAmount, reference, now = nowSeconds() }) {
  const already = await env.DB.prepare(
    "SELECT id FROM credit_ledger WHERE reference = ?",
  ).bind(`refund:${reference}`).first();
  if (already) return 0;
  await expireLots(env, userId, now);
  const { results } = await env.DB.prepare(
    `SELECT * FROM credit_lots WHERE user_id = ? AND source != 'free' AND remaining > frozen
     ORDER BY created_at DESC`,
  ).bind(userId).all();
  let left = maxAmount;
  let revoked = 0;
  for (const lot of results || []) {
    if (left <= 0) break;
    const take = Math.min(left, lot.remaining - lot.frozen);
    if (take <= 0) continue;
    await env.DB.prepare("UPDATE credit_lots SET remaining = remaining - ? WHERE id = ?").bind(take, lot.id).run();
    left -= take;
    revoked += take;
  }
  await ledger(env, {
    userId, kind: "refund", amount: revoked, reference: `refund:${reference}`, now,
  });
  return revoked;
}

// ---- 个人 Token（MCP 执行型工具鉴权；只存哈希，可吊销）----

export async function createApiToken(env, userId, name, now = nowSeconds()) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const secret = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const token = `aglaia_${secret}`;
  const id = newId("tok");
  await env.DB.prepare(
    "INSERT INTO api_tokens (id, user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)",
  ).bind(id, userId, String(name || "").slice(0, 60), await sha256Hex(token), now).run();
  return { id, token, name: String(name || "").slice(0, 60), created_at: now };
}

export async function listApiTokens(env, userId) {
  const { results } = await env.DB.prepare(
    "SELECT id, name, created_at, last_used_at, revoked_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC",
  ).bind(userId).all();
  return results || [];
}

export async function revokeApiToken(env, userId, tokenId, now = nowSeconds()) {
  const result = await env.DB.prepare(
    "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
  ).bind(now, tokenId, userId).run();
  return Number(result?.meta?.changes) > 0;
}

// Bearer Token → user 行（与会话 user 同形，供 studio handler 复用）。
export async function userForApiToken(env, token, now = nowSeconds()) {
  if (!token || typeof token !== "string" || !token.startsWith("aglaia_")) return null;
  const row = await env.DB.prepare(
    "SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL",
  ).bind(await sha256Hex(token)).first();
  if (!row) return null;
  if (!row.last_used_at || now - row.last_used_at > 60) {
    await env.DB.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").bind(now, row.id).run();
  }
  const user = await env.DB.prepare(
    "SELECT id, nickname, email, avatar_type, avatar_preset_id, avatar_url, bio, role, email_verified_at, created_at FROM users WHERE id = ?",
  ).bind(row.user_id).first();
  return user || null;
}

// ---- 套餐状态 ----

export async function billingSummary(env, userId, now = nowSeconds()) {
  const { balance, frozen, lots } = await creditBalance(env, userId, now);
  const sub = await env.DB.prepare(
    "SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('active', 'trialing') ORDER BY created_at DESC",
  ).bind(userId).first();
  const everPaid = lots.some((lot) => lot.source === "starter" || lot.source === "pro");
  const { results: ledgerRows } = await env.DB.prepare(
    "SELECT kind, amount, generation_id, created_at FROM credit_ledger WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20",
  ).bind(userId).all();
  return {
    plan: sub ? sub.plan : everPaid ? "starter" : "free",
    balance,
    frozen,
    subscription: sub
      ? {
          plan: sub.plan,
          status: sub.status,
          current_period_end: sub.current_period_end
            ? new Date(sub.current_period_end * 1000).toISOString() : null,
          cancel_at_period_end: Boolean(sub.cancel_at_period_end),
        }
      : null,
    lots: lots
      .filter((lot) => lot.remaining > 0)
      .map((lot) => ({
        source: lot.source,
        remaining: lot.remaining - lot.frozen,
        frozen: lot.frozen,
        expires_at: lot.expires_at ? new Date(lot.expires_at * 1000).toISOString() : null,
      })),
    ledger: (ledgerRows || []).map((row) => ({
      kind: row.kind,
      amount: row.amount,
      generation_id: row.generation_id,
      created_at: new Date(row.created_at * 1000).toISOString(),
    })),
    costs: { new_site: COST_NEW_SITE, edit: COST_EDIT },
  };
}
