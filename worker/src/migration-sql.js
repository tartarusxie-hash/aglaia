// 由 worker/scripts/build-worker.mjs 从 migrations 自动生成，请勿手改。
export const MIGRATION_SQL = `-- Aglaia 账号系统 v1：D1 初始化迁移（0001）
--
-- 来源：worker/src/db.js 的懒迁移在首次处理 API 请求时执行与此相同的内容
-- （CREATE TABLE IF NOT EXISTS，幂等）。本文件是备查的权威 DDL；
-- worker/scripts/build-worker.mjs 会在每次打包时把本文件内联进 worker，
-- 两边由单元测试钉住一致。
--
-- 官方账号（role=official）的种子插入不在这里——它的密码哈希以常量
-- 放在 worker/src/db.js 里，懒迁移时用参数化 INSERT … WHERE NOT EXISTS
-- 写入，避免哈希散落在两个地方。
--
-- 注意：D1 由用户在仪表盘手工建库（API 令牌无 D1 权限），建库后无需
-- 手动跑本文件；但如果想在 D1 控制台预先建表，直接粘贴本文件即可。

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  nickname TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  avatar_type TEXT NOT NULL DEFAULT 'preset' CHECK (avatar_type IN ('preset', 'custom')),
  avatar_preset_id TEXT,
  avatar_url TEXT,
  bio TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'official')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC);

-- 会话放 D1（v1 不用 KV，少一个用户要建的资源）。
-- id 是会话 token 的 SHA-256 hex 摘要（token 明文只存在 Cookie 里，
-- 数据库泄露也不会直接冒充会话）。
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

-- 跨 isolate 固定窗口限流；id 是限流键与窗口的 SHA-256，不直接存 IP。
CREATE TABLE IF NOT EXISTS rate_limits (
  id TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_expires_at ON rate_limits (expires_at);


-- 社区：作品与讨论共用 posts，图片沿用账号头像的 data URL 策略。
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('work', 'discussion')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  image_url TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_author_id ON posts (author_id, created_at DESC);

CREATE TABLE IF NOT EXISTS post_reactions (
  post_id TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('like', 'favorite')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_reactions_post_id ON post_reactions (post_id, kind);
CREATE INDEX IF NOT EXISTS idx_reactions_user_id ON post_reactions (user_id, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_post_id ON comments (post_id, created_at ASC);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  following_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, following_id),
  CHECK (follower_id != following_id)
);
CREATE INDEX IF NOT EXISTS idx_follows_follower_id ON follows (follower_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_follows_following_id ON follows (following_id, created_at DESC);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_conversation_members_user_id ON conversation_members (user_id);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages (conversation_id, created_at ASC);

CREATE TABLE IF NOT EXISTS message_reads (
  message_id TEXT NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);

-- 用户治理：拉黑对私信双向生效，举报仅供后台审核，不在社区公开。
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id != blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked_id ON user_blocks (blocked_id, blocker_id);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('post', 'user')),
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reports_created_at ON reports (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_target ON reports (target_type, target_id);

-- 工作台：模型配置只存服务端，api_key 为 AES-GCM 密文且永不下发。
CREATE TABLE IF NOT EXISTS site_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS generation_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  input_json TEXT NOT NULL,
  html TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  error_message TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_generation_runs_user ON generation_runs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_generation_runs_created ON generation_runs (created_at DESC);

-- 工作台私有素材：正文与大文件放私有对象存储，D1 只保存元数据与生成引用。
CREATE TABLE IF NOT EXISTS studio_assets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'document')),
  filename TEXT NOT NULL,
  extension TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  preview_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('processing', 'ready', 'failed')),
  parse_status TEXT NOT NULL CHECK (parse_status IN ('pending', 'parsed', 'partial', 'unsupported', 'failed')),
  text_key TEXT NOT NULL DEFAULT '',
  text_chars INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  in_draft INTEGER NOT NULL DEFAULT 1,
  error_message TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_studio_assets_user ON studio_assets (user_id, in_draft, position, created_at);
CREATE INDEX IF NOT EXISTS idx_studio_assets_expiry ON studio_assets (in_draft, expires_at);

CREATE TABLE IF NOT EXISTS generation_assets (
  generation_id TEXT NOT NULL REFERENCES generation_runs (id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES studio_assets (id) ON DELETE CASCADE,
  PRIMARY KEY (generation_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_generation_assets_asset ON generation_assets (asset_id);
`;
export const QUEUE_MIGRATION_SQL = `-- 工作台 v2：异步队列、草稿、版本与下载记录。
-- generation_runs 的新列由 db.js 先检查 PRAGMA table_info 再幂等添加，
-- 因此本文件只保留可重复执行的 CREATE 语句。

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS studio_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  input_json TEXT NOT NULL,
  direction_json TEXT NOT NULL DEFAULT '{}',
  parent_generation_id TEXT,
  submitted_generation_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS draft_assets (
  draft_id TEXT NOT NULL REFERENCES studio_drafts (id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES studio_assets (id) ON DELETE CASCADE,
  PRIMARY KEY (draft_id, asset_id)
);

CREATE TABLE IF NOT EXISTS generation_downloads (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL REFERENCES generation_runs (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_studio_drafts_user ON studio_drafts (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_draft_assets_asset ON draft_assets (asset_id);
CREATE INDEX IF NOT EXISTS idx_generation_downloads_user ON generation_downloads (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_generation_runs_queue ON generation_runs (status, stage, created_at);
CREATE INDEX IF NOT EXISTS idx_generation_runs_root ON generation_runs (root_id, version);
CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_runs_idempotency ON generation_runs (user_id, idempotency_key_hash) WHERE idempotency_key_hash IS NOT NULL;

-- 模型调用成本账：简报/整站分开，每次尝试一行（含失败与重试）
CREATE TABLE IF NOT EXISTS model_usage (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  generation_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('brief', 'website')),
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'succeeded',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_usage_kind ON model_usage (kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_model_usage_generation ON model_usage (generation_id);
CREATE INDEX IF NOT EXISTS idx_model_usage_user ON model_usage (user_id, created_at DESC);

-- 邮箱验证与密码找回令牌（只存哈希）
CREATE TABLE IF NOT EXISTS auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_hash ON auth_tokens (token_hash);
`;
export const BILLING_MIGRATION_SQL = `-- 商业化阶段 1+2：credits 账本、订阅、webhook 去重、下载权益、个人 Token。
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
`;
export const MULTIPAGE_MIGRATION_SQL = `-- 多页站：版本内多文件（index.html 仍存 generation_runs.html 兼容旧路径）。
-- pages_json 形如 {"files":{"index.html":"...","services.html":"...","styles.css":"..."},
-- "pages":[{"path":"index.html","title":"首页"}]}；旧单页版本为 NULL。
-- 列本身由 db.js 先查 PRAGMA 再幂等添加（与 0002 同法），本文件只留记录。
INSERT INTO schema_migrations (version, applied_at) VALUES ('multipage_v4', 0)
ON CONFLICT(version) DO NOTHING;
`;
