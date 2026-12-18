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
