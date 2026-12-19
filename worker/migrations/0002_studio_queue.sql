-- 工作台 v2：异步队列、草稿、版本与下载记录。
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
