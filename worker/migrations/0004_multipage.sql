-- 多页站：版本内多文件（index.html 仍存 generation_runs.html 兼容旧路径）。
-- pages_json 形如 {"files":{"index.html":"...","services.html":"...","styles.css":"..."},
-- "pages":[{"path":"index.html","title":"首页"}]}；旧单页版本为 NULL。
-- 列本身由 db.js 先查 PRAGMA 再幂等添加（与 0002 同法），本文件只留记录。
INSERT INTO schema_migrations (version, applied_at) VALUES ('multipage_v4', 0)
ON CONFLICT(version) DO NOTHING;
