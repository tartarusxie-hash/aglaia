-- 商业化阶段 1+2：credits 账本、订阅、webhook 去重、下载权益、个人 Token。
-- D1 为权益账本真源；Creem 只做支付与订阅（见商业化规格 2026-12-19）。
-- 本文件只保留可重复执行的 CREATE 语句，懒迁移逐条 prepare().run()。

CREATE TABLE IF NOT EXISTS credit_lots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  remaining INTEGER NOT NULL,
  frozen INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('free', 'starter', 'pro', 'compensation')),
  reference TEXT NOT NULL UNIQUE,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credit_lots_user ON credit_lots (user_id, expires_at, created_at);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('grant', 'freeze', 'deduct', 'release', 'expire', 'refund')),
  amount INTEGER NOT NULL,
  lot_id TEXT,
  generation_id TEXT,
  reference TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_user ON credit_ledger (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS generation_charges (
  generation_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('frozen', 'deducted', 'released')),
  paid_source INTEGER NOT NULL DEFAULT 0,
  cycles INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (generation_id, version)
);
CREATE INDEX IF NOT EXISTS idx_generation_charges_user ON generation_charges (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS charge_allocations (
  generation_id TEXT NOT NULL,
  lot_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  PRIMARY KEY (generation_id, lot_id)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK (plan IN ('pro_monthly', 'pro_yearly')),
  status TEXT NOT NULL DEFAULT 'active',
  anchor_at INTEGER NOT NULL,
  current_period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions (user_id, status);

CREATE TABLE IF NOT EXISTS billing_customers (
  user_id TEXT PRIMARY KEY,
  creem_customer_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_billing_customers_creem ON billing_customers (creem_customer_id);

CREATE TABLE IF NOT EXISTS checkout_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('starter', 'pro_monthly', 'pro_yearly')),
  product_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'created',
  creem_checkout_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checkout_orders_user ON checkout_orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_checkout_orders_creem ON checkout_orders (creem_checkout_id);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processed',
  created_at INTEGER NOT NULL,
  processed_at INTEGER
);

CREATE TABLE IF NOT EXISTS download_entitlements (
  user_id TEXT NOT NULL,
  generation_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'paid_generation',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, generation_id)
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens (user_id, created_at DESC);
