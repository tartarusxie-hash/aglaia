// 商业化阶段 1+2 测试：账本、Creem checkout/webhook、MCP 执行型工具。
// 计费表在 MockD1 中走真实 SQLite（见 mock-d1.mjs），账本语义按真 SQL 验证。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

import worker from "../src/index.js";
import queueConsumer from "../src/queue-consumer.js";
import { __resetMigrationForTests } from "../src/db.js";
import {
  addMonths, billingSummary, creditBalance, deductCharge, freezeForGeneration,
  grantCredits, releaseCharge,
} from "../src/billing.js";
import { MockD1 } from "./mock-d1.mjs";

let ipCounter = 0;
class MockQueue {
  constructor() { this.messages = []; }
  async send(body) { this.messages.push(body); }
}

function freshEnv() {
  __resetMigrationForTests();
  return {
    DB: new MockD1(),
    GENERATION_QUEUE: new MockQueue(),
    LLM_CONFIG_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
CREEM_API_KEY: "creem_test_key",
    CREEM_WEBHOOK_SECRET: "whsec_test_secret",
  };
}

async function call(env, method, path, opts = {}) {
  const headers = { "CF-Connecting-IP": `10.210.0.${++ipCounter}`, ...(opts.headers || {}) };
  let body;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.raw !== undefined) {
    body = opts.raw;
    headers["Content-Type"] = headers["Content-Type"] || "application/json";
  }
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await worker.fetch(new Request(`https://aglaia.design${path}`, { method, headers, body }), env);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, data, text, headers: res.headers };
}

const cookieOf = (res) => (res.headers.get("Set-Cookie") || "").split(";")[0];

async function register(env, overrides = {}) {
  const n = ++ipCounter;
  return call(env, "POST", "/api/auth/register", {
    json: {
      nickname: "计费用户", email: `billing${n}@example.com`,
password: "password123",
      password_confirm: "password123", ...overrides,
    },
  });
}

async function ownerSession(env) {
  const registered = await register(env, { email: "tartarusxie@gmail.com", nickname: "站长" });
  env.DB.users.get(registered.data.user.id).role = "admin";
  return { cookie: cookieOf(registered), user: registered.data.user };
}

const GENERATION_INPUT = {
  brand: "Northstar", industry: "SaaS/生产力", audience: "独立开发者",
  language: "中文", style: "minimalism", color: "#5e6ad2",
  need: "制作一个产品官网。", content: "Northstar 帮助独立开发者整理发布计划。",
};

function modelOk() {
  return new Response(JSON.stringify({
    choices: [{ message: { content: "<!doctype html><html><body><main>Northstar</main></body></html>" } }],
    usage: { prompt_tokens: 120, completion_tokens: 80 },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
}

async function configureModel(env, owner) {
  await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie,
    json: { provider: "deepseek", model: "deepseek-flash", api_key: "billing-secret", enabled: true },
  });
  env.LLM_FETCH = async () => modelOk();
}

async function drainQueue(env) {
  while (env.GENERATION_QUEUE.messages.length) {
    const messages = env.GENERATION_QUEUE.messages.splice(0).map((body) => ({
      body, ack() {}, retry() { env.GENERATION_QUEUE.messages.push(body); },
    }));
    await queueConsumer.queue({ messages }, env);
    if (env.GENERATION_QUEUE.messages.length) break;
  }
}

function signWebhook(env, payload) {
  const raw = JSON.stringify(payload);
  const signature = createHmac("sha256", env.CREEM_WEBHOOK_SECRET).update(raw).digest("hex");
  return call(env, "POST", "/api/billing/webhook", {
    raw, headers: { "creem-signature": signature },
  });
}

test("账本：Free 5 冻结→扣减，余额与流水一致，重复扣减幂等", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const userId = reg.data.user.id;
  assert.equal((await creditBalance(env, userId)).balance, 5);
  await freezeForGeneration(env, { userId, generationId: "gen_a", version: 1, amount: 5 });
  let summary = await creditBalance(env, userId);
  assert.equal(summary.balance, 0);
  assert.equal(summary.frozen, 5);
  await deductCharge(env, "gen_a");
  await deductCharge(env, "gen_a");
  summary = await creditBalance(env, userId);
  assert.equal(summary.balance, 0);
  assert.equal(summary.frozen, 0);
  const billing = await billingSummary(env, userId);
  assert.deepEqual(billing.ledger.map((row) => row.kind), ["deduct", "freeze", "grant"]);
});

test("账本：余额不足冻结抛错；释放后可重新冻结（重试轮次）", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const userId = reg.data.user.id;
  await assert.rejects(
    freezeForGeneration(env, { userId, generationId: "gen_big", version: 1, amount: 6 }),
    /insufficient_credits/,
  );
  await freezeForGeneration(env, { userId, generationId: "gen_b", version: 1, amount: 5 });
  await releaseCharge(env, "gen_b");
  assert.equal((await creditBalance(env, userId)).balance, 5);
  const charge = await freezeForGeneration(env, { userId, generationId: "gen_b", version: 1, amount: 5 });
  assert.equal(charge.state, "frozen");
  assert.equal(charge.cycles, 2);
  await releaseCharge(env, "gen_b");
  assert.equal((await creditBalance(env, userId)).balance, 5);
});

test("账本：最早到期先扣，过期批次回收未冻结部分", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const userId = reg.data.user.id;
  const now = Math.floor(Date.now() / 1000);
  await grantCredits(env, {
    userId, amount: 10, source: "starter", reference: "starter:test1",
    expiresAt: now + 86400, now,
  });
  await grantCredits(env, {
    userId, amount: 10, source: "starter", reference: "starter:test2",
    expiresAt: now + 86400 * 30, now,
  });
  // Free 先扣（5），其余从最早到期的 starter 批次扣
  await freezeForGeneration(env, { userId, generationId: "gen_c", version: 1, amount: 8, now });
  const lots = env.DB.billingDb.prepare(
    "SELECT source, remaining, frozen, expires_at FROM credit_lots WHERE user_id = ? ORDER BY created_at",
  ).all(userId);
  assert.equal(lots.find((lot) => lot.source === "free").frozen, 5);
  assert.equal(lots.filter((lot) => lot.source === "starter")[0].frozen, 3);
  assert.equal(lots.filter((lot) => lot.source === "starter")[1].frozen, 0);
  // 第一批到期：未冻结 7 回收，冻结 3 保留到结算
  const later = await creditBalance(env, userId, now + 86400 * 2);
  assert.equal(later.balance, 10);
  assert.equal(later.frozen, 8);
});

test("账本：Pro 按月发放、年付按月补发、余额上限 60、结转过期", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const userId = reg.data.user.id;
  const now = Math.floor(Date.now() / 1000);
  const anchor = addMonths(now, -2);
  env.DB.billingDb.prepare(
    "INSERT INTO subscriptions (id, user_id, plan, status, anchor_at, current_period_end, created_at, updated_at) VALUES (?, ?, 'pro_yearly', 'active', ?, ?, ?, ?)",
  ).run("sub_year", userId, anchor, addMonths(anchor, 12), anchor, anchor);
  // 锚点 2 个月前：应补发 3 期（0/1/2），但第 0 期批次已过期（+2 月），
  // 余额 = Free 5 + 第 1 期 30（未过期）+ 第 2 期受上限约束
  const summary = await creditBalance(env, userId, now);
  assert.ok(summary.balance <= 60, `balance ${summary.balance} 应受上限 60 约束`);
  assert.ok(summary.balance >= 35);
  // 惰性补发幂等：再查一次余额不变
  assert.equal((await creditBalance(env, userId, now)).balance, summary.balance);
  const proLots = env.DB.billingDb.prepare(
    "SELECT reference, amount FROM credit_lots WHERE user_id = ? AND source = 'pro' ORDER BY reference",
  ).all(userId);
  assert.equal(proLots.length, 3);
});

test("生成扣费：Free 预览扣 5 且下载锁，余额不足 402，站长豁免", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await configureModel(env, owner);
  const reg = await register(env);
  const cookie = cookieOf(reg);

  const created = await call(env, "POST", "/api/studio/generations", { cookie, json: GENERATION_INPUT });
  assert.equal(created.status, 202, created.text);
  await drainQueue(env);
  const id = created.data.generation.id;
  const fetched = await call(env, "GET", `/api/studio/generations/${id}`, { cookie });
  assert.equal(fetched.data.generation.status, "succeeded");
  const me = await call(env, "GET", "/api/billing/me", { cookie });
  assert.equal(me.data.billing.balance, 0);
  assert.equal(me.data.billing.plan, "free");
  const download = await call(env, "GET", `/api/studio/generations/${id}/download?format=html`, { cookie });
  assert.equal(download.status, 402);
  assert.equal(download.data.error, "download_locked");
  // 余额为 0，再生成 402 且不建任务
  const blocked = await call(env, "POST", "/api/studio/generations", { cookie, json: GENERATION_INPUT });
  assert.equal(blocked.status, 402);
  assert.equal(blocked.data.error, "insufficient_credits");
  // 站长不受限制
  const ownerCreated = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  assert.equal(ownerCreated.status, 202, ownerCreated.text);
  await drainQueue(env);
  const ownerDownload = await call(env, "GET", `/api/studio/generations/${ownerCreated.data.generation.id}/download?format=html`, { cookie: owner.cookie });
  assert.equal(ownerDownload.status, 200);
});

test("生成失败自动退：永久失败释放冻结", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await configureModel(env, owner);
  env.LLM_FETCH = async () => new Response("denied", { status: 401 });
  const reg = await register(env);
  const cookie = cookieOf(reg);
  const created = await call(env, "POST", "/api/studio/generations", { cookie, json: GENERATION_INPUT });
  assert.equal(created.status, 202, created.text);
  await drainQueue(env);
  const me = await call(env, "GET", "/api/billing/me", { cookie });
  assert.equal(me.data.billing.balance, 5);
  assert.equal(me.data.billing.frozen, 0);
});

test("checkout：mock Creem 返回 checkout_url，metadata 带 user_id，未配置密钥 503", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);
  let seen = null;
  env.CREEM_FETCH = async (url, init) => {
    seen = { url, headers: init.headers, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ id: "chk_1", checkout_url: "https://creem.io/checkout/chk_1" }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  };
  const res = await call(env, "POST", "/api/billing/checkout", { cookie, json: { plan: "starter" } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.checkout_url, "https://creem.io/checkout/chk_1");
  assert.equal(seen.url, "https://api.creem.io/v1/checkouts");
  assert.equal(seen.headers["x-api-key"], "creem_test_key");
  assert.equal(seen.body.product_id, "prod_wvt9XmWv13dyuCNXgbizl");
  assert.equal(seen.body.metadata.user_id, reg.data.user.id);
  assert.match(seen.body.success_url, /\/account\/\?checkout=success$/);
  const bad = await call(env, "POST", "/api/billing/checkout", { cookie, json: { plan: "studio" } });
  assert.equal(bad.status, 400);
  delete env.CREEM_API_KEY;
  const unconfigured = await call(env, "POST", "/api/billing/checkout", { cookie, json: { plan: "starter" } });
  assert.equal(unconfigured.status, 503);
  assert.equal((await call(env, "POST", "/api/billing/checkout", { json: { plan: "starter" } })).status, 401);
});

test("webhook：验签失败 401；checkout.completed 发 Starter 并解锁预览；重复事件去重", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await configureModel(env, owner);
  const reg = await register(env);
  const cookie = cookieOf(reg);
  const userId = reg.data.user.id;
  // 先用 Free 生成一个预览
  const created = await call(env, "POST", "/api/studio/generations", { cookie, json: GENERATION_INPUT });
  await drainQueue(env);
  const generationId = created.data.generation.id;
  assert.equal((await call(env, "GET", `/api/studio/generations/${generationId}/download?format=html`, { cookie })).status, 402);

  const payload = {
    id: "evt_checkout_1", eventType: "checkout.completed",
    object: {
      id: "chk_1", product: { id: "prod_wvt9XmWv13dyuCNXgbizl" },
      customer: { id: "cust_1", email: reg.data.user.email },
      metadata: { user_id: userId, plan: "starter", request_id: "ord_test1" },
    },
  };
  const badSig = await call(env, "POST", "/api/billing/webhook", {
    raw: JSON.stringify(payload), headers: { "creem-signature": "deadbeef" },
  });
  assert.equal(badSig.status, 401);
  const ok = await signWebhook(env, payload);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.data.status, "processed");
  const me = await call(env, "GET", "/api/billing/me", { cookie });
  assert.equal(me.data.billing.balance, 10);
  assert.equal(me.data.billing.plan, "starter");
  // 首付解锁此前预览，重复下载不扣费
  assert.equal((await call(env, "GET", `/api/studio/generations/${generationId}/download?format=html`, { cookie })).status, 200);
  assert.equal((await call(env, "GET", `/api/studio/generations/${generationId}/download?format=zip`, { cookie })).status, 200);
  assert.equal((await call(env, "GET", "/api/billing/me", { cookie })).data.billing.balance, 10);
  // 重复事件不重复发放
  const duplicate = await signWebhook(env, payload);
  assert.equal(duplicate.data.duplicate, true);
  assert.equal((await call(env, "GET", "/api/billing/me", { cookie })).data.billing.balance, 10);
});

test("webhook：subscription.paid 开通 Pro 发 30，取消标记，退款扣回未用", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);
  const userId = reg.data.user.id;
  const now = Math.floor(Date.now() / 1000);
  const paid = {
    id: "evt_sub_paid_1", eventType: "subscription.paid",
    object: {
      id: "sub_1", product: { id: "prod_5d0Y6iVT3Ic5HXtwqq7hf0" },
      customer: { id: "cust_2", email: reg.data.user.email },
      metadata: { user_id: userId, plan: "pro_monthly" },
      current_period_start_date: new Date(now * 1000).toISOString(),
      current_period_end_date: new Date(addMonths(now, 1) * 1000).toISOString(),
    },
  };
  // subscription.paid 的 object.id 是订阅 id（fields.subscriptionId 需 subscription 字段或 subscription_id）
  paid.object.subscription_id = "sub_1";
  const ok = await signWebhook(env, paid);
  assert.equal(ok.data.status, "processed", ok.text);
  let me = await call(env, "GET", "/api/billing/me", { cookie });
  assert.equal(me.data.billing.plan, "pro_monthly");
  assert.equal(me.data.billing.balance, 35); // Free 5 + Pro 30

  const canceled = {
    id: "evt_sub_cancel_1", eventType: "subscription.canceled",
    object: {
      subscription_id: "sub_1",
      current_period_end_date: new Date(addMonths(now, 1) * 1000).toISOString(),
    },
  };
  assert.equal((await signWebhook(env, canceled)).data.status, "processed");
  me = await call(env, "GET", "/api/billing/me", { cookie });
  assert.equal(me.data.billing.subscription.cancel_at_period_end, true);
  assert.equal(me.data.billing.balance, 35); // 周期内权益保留

  const refund = {
    id: "evt_refund_1", eventType: "refund.created",
    object: {
      product: { id: "prod_5d0Y6iVT3Ic5HXtwqq7hf0" },
      customer: { id: "cust_2", email: reg.data.user.email },
      metadata: { user_id: userId, plan: "pro_monthly" },
    },
  };
  assert.equal((await signWebhook(env, refund)).data.status, "processed");
  me = await call(env, "GET", "/api/billing/me", { cookie });
  assert.equal(me.data.billing.balance, 5); // Pro 未用 30 扣回，Free 保留
  // 未知事件宽容 200
  const unknown = await signWebhook(env, { id: "evt_unknown", eventType: "something.else", object: {} });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.data.status, "ignored");
});

async function mcpCall(env, name, args, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return call(env, "POST", "/mcp", {
    headers,
    json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
}

test("MCP 执行型工具：无 Token 明确报错；Token 生成扣费、下载、吊销后失效", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await configureModel(env, owner);
  const reg = await register(env);
  const cookie = cookieOf(reg);

  const anon = await mcpCall(env, "generate_website", { brand: "B", industry: "I", need: "N" });
  assert.equal(anon.data.result.isError, true);
  assert.match(anon.data.result.content[0].text, /personal Aglaia token/);
  // 只读工具匿名仍可用
  const facets = await mcpCall(env, "list_facets", {});
  assert.equal(facets.data.result.isError, false);

  const createdToken = await call(env, "POST", "/api/account/tokens", { cookie, json: { name: "claude-code" } });
  assert.equal(createdToken.status, 201, createdToken.text);
  const token = createdToken.data.token.token;
  assert.match(token, /^aglaia_[0-9a-f]{64}$/);
  const listed = await call(env, "GET", "/api/account/tokens", { cookie });
  assert.equal(listed.data.tokens.length, 1);
  assert.ok(!JSON.stringify(listed.data).includes(token), "列表不得回显 Token 明文");

  const generated = await mcpCall(env, "generate_website", {
    brand: "Northstar", industry: "SaaS", need: "产品官网", idempotency_key: "mcp-gen-1",
  }, token);
  assert.equal(generated.data.result.isError, false, generated.text);
  const generationId = generated.data.result.structuredContent.generation.id;
  // 幂等重提不重复扣费
  const duplicate = await mcpCall(env, "generate_website", {
    brand: "Northstar", industry: "SaaS", need: "产品官网", idempotency_key: "mcp-gen-1",
  }, token);
  assert.equal(duplicate.data.result.structuredContent.generation.id, generationId);
  await drainQueue(env);
  const fetched = await mcpCall(env, "get_generation", { generation_id: generationId }, token);
  assert.equal(fetched.data.result.structuredContent.generation.status, "succeeded");
  assert.match(fetched.data.result.structuredContent.generation.html, /Northstar/);
  const me = await call(env, "GET", "/api/billing/me", { cookie });
  assert.equal(me.data.billing.balance, 0); // Free 5 已扣
  // Free 预览下载锁定，经 MCP 同样校验
  const locked = await mcpCall(env, "download_website", { generation_id: generationId }, token);
  assert.equal(locked.data.result.isError, true);
  assert.match(locked.data.result.content[0].text, /download_locked/);
  // 历史可见
  const history = await mcpCall(env, "list_history", { filter: "completed" }, token);
  assert.equal(history.data.result.isError, false);
  assert.ok(history.data.result.structuredContent.items.some((item) => item.id === generationId));
  // 吊销后失效
  const tokenId = createdToken.data.token.id;
  assert.equal((await call(env, "DELETE", `/api/account/tokens/${tokenId}`, { cookie })).status, 200);
  const afterRevoke = await mcpCall(env, "list_history", {}, token);
  assert.equal(afterRevoke.data.result.isError, true);
});
