// 内存版 D1 mock：实现 worker 用到的 prepare/bind/first/all/run/exec
// 子集，按 SQL 前缀分发到内存 Map。只覆盖 worker 实际发出的查询形状
// （见 src/index.js 与 src/db.js）；新增查询时这里要同步加分支，
// 否则测试会抛 "unsupported SQL"——这是故意的，防止静默假通过。
//
// 注意：迁移 DDL 走 prepare().run() 逐条执行（真实 D1 的 exec() 会按行
// 切分，多行 CREATE TABLE 会失败，见 src/db.js 的注释）。mock 的 exec()
// 保留但 worker 不再用它跑迁移——不要把 exec 当成迁移的验证手段。
//
// 用法：const db = new MockD1(); const env = { DB: db };
// 测试可直接读写 db.users / db.sessions 做断言与状态操纵
// （例如把会话改过期）。

function normalize(sql) {
  return sql.replace(/\s+/g, " ").trim().toLowerCase();
}

// 计费表走真实 SQLite（node:sqlite）：账本 SQL 形状多且语义关键
// （唯一键、批次分配、过期回收），用真实引擎验证比手写分支更可信。
// 其余表仍走内存 Map 分支。
import { DatabaseSync } from "node:sqlite";
const BILLING_TABLES = [
  "credit_lots", "credit_ledger", "generation_charges", "charge_allocations",
  "subscriptions", "billing_customers", "checkout_orders", "webhook_events",
  "download_entitlements", "api_tokens",
];
const BILLING_RE = new RegExp(`\\b(${BILLING_TABLES.join("|")})\\b`);

export class MockD1 {
  constructor() {
    this.users = new Map(); // id -> row
    this.usersByEmail = new Map(); // email -> id
    this.sessions = new Map(); // id -> row
    this.rateLimits = new Map(); // id -> { count, expires_at }
    this.posts = new Map();
    this.reactions = new Map(); // `${post_id}:${user_id}:${kind}` -> row
    this.comments = new Map();
    this.follows = new Map(); // `${follower_id}:${following_id}` -> row
    this.conversations = new Map();
    this.conversationMembers = new Map(); // `${conversation_id}:${user_id}` -> row
    this.messages = new Map();
    this.messageReads = new Map(); // `${message_id}:${user_id}` -> row
    this.blocks = new Map(); // `${blocker_id}:${blocked_id}` -> row
    this.reports = new Map();
    this.siteSettings = new Map();
    this.generationRuns = new Map();
    this.studioAssets = new Map();
    this.generationAssets = new Map(); // `${generation_id}:${asset_id}` -> row
    this.studioDrafts = new Map();
    this.draftAssets = new Map(); // `${draft_id}:${asset_id}` -> row
    this.generationDownloads = new Map();
    this.modelUsage = new Map();
    this.authTokens = new Map();
    this.userColumns = new Set(["id", "nickname", "email", "password_hash", "avatar_type", "avatar_preset_id", "avatar_url", "bio", "role", "created_at"]);
    this.schemaMigrations = new Map();
    this.generationRunColumns = new Set(["id", "user_id", "status", "input_json", "html", "model", "prompt_tokens", "completion_tokens", "error_message", "created_at", "completed_at"]);
    this.execCalls = [];
    this.ddlCalls = []; // ensureDb 逐条跑的迁移 DDL（CREATE TABLE / CREATE INDEX）
    this.alterCalls = [];
    this.billingDb = new DatabaseSync(":memory:");
    // 计费 DDL 有 REFERENCES users(id)；真实 D1 中 users 已存在，
    // mock 的计费库里建同名桩表满足外键定义。
    this.billingDb.exec("PRAGMA foreign_keys = OFF; CREATE TABLE users (id TEXT PRIMARY KEY)");
  }

  _isBilling(q) {
    return BILLING_RE.test(q);
  }

  _billingFirst(q, p) {
    const row = this.billingDb.prepare(q).get(...p);
    return row ? { ...row } : null;
  }

  _billingAll(q, p) {
    return this.billingDb.prepare(q).all(...p).map((row) => ({ ...row }));
  }

  _billingRun(q, p) {
    if (q.startsWith("create table if not exists") || q.startsWith("create index if not exists")
      || q.startsWith("create unique index if not exists")) {
      this.ddlCalls.push(q);
    }
    const result = this.billingDb.prepare(q).run(...p);
    return { success: true, meta: { changes: Number(result.changes) || 0 } };
  }

  async exec(sql) {
    this.execCalls.push(sql);
    return { success: true };
  }

  prepare(sql) {
    const q = normalize(sql);
    const db = this;
    // 真实 D1 的 PreparedStatement 本身就有 first/all/run（无参查询
    // 不必先 bind），mock 保持同一形状。
    const stmt = {
      bind(...params) {
        return {
          async first() {
            return db._first(q, params);
          },
          async all() {
            return { results: db._all(q, params) };
          },
          async run() {
            return db._run(q, params);
          },
        };
      },
      async first() {
        return db._first(q, []);
      },
      async all() {
        return { results: db._all(q, []) };
      },
      async run() {
        return db._run(q, []);
      },
    };
    return stmt;
  }

  async batch(statements) {
    // 测试中由 MockD1 单线程执行；任一语句失败立即抛错，不吞掉半失败状态。
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }

  _userById(id) {
    const row = this.users.get(id);
    return row ? { ...row } : null;
  }

  _userByEmail(email) {
    const id = this.usersByEmail.get(email);
    return id ? this._userById(id) : null;
  }

  _first(q, p) {
    if (this._isBilling(q)) return this._billingFirst(q, p);
    if (q.startsWith("update generation_runs set stage = 'preparing'") && q.includes("returning id")) return this._run(q, p);
    if (q.startsWith("insert into rate_limits") && q.includes("returning count")) {
      const current = this.rateLimits.get(p[0]);
      const row = current && current.expires_at > Math.floor(Date.now() / 1000)
        ? { ...current, count: current.count + 1 }
        : { count: 1, expires_at: p[1] };
      this.rateLimits.set(p[0], row);
      return { count: row.count };
    }
    if (q.startsWith("select id from users where email = ?")) {
      const u = this._userByEmail(p[0]);
      return u ? { id: u.id } : null;
    }
    if (q.startsWith("select id, nickname, email, password_hash") && q.includes("where email = ?")) {
      return this._userByEmail(p[0]);
    }
    if (q.startsWith("select id, nickname, email, avatar_type") && q.includes("where id = ?")) {
      return this._userById(p[0]);
    }
    if (q.startsWith("select id, user_id, expires_at, used_at from auth_tokens where token_hash = ? and kind = ?")) {
      const row = [...this.authTokens.values()].find((r) => r.token_hash === p[0] && r.kind === p[1]);
      return row ? { ...row } : null;
    }
    if (q.startsWith("select id, nickname, email, email_verified_at from users where id = ?")) {
      const row = this.users.get(p[0]);
      return row ? { id: row.id, nickname: row.nickname, email: row.email, email_verified_at: row.email_verified_at || null } : null;
    }
    if (q.startsWith("select id, nickname, email from users where email = ?")) {
      const id = this.usersByEmail.get(p[0]);
      const row = id ? this.users.get(id) : null;
      return row ? { id: row.id, nickname: row.nickname, email: row.email } : null;
    }
    if (q.startsWith("select nickname, bio from users where id = ?")) {
      const u = this._userById(p[0]);
      return u ? { nickname: u.nickname, bio: u.bio } : null;
    }
    if (q.startsWith("select password_hash from users where id = ?")) {
      const u = this._userById(p[0]);
      return u ? { password_hash: u.password_hash } : null;
    }
    if (q.startsWith("select value_json from site_settings where key = 'llm'")) {
      const row = this.siteSettings.get("llm");
      return row ? { value_json: row.value_json } : null;
    }
    if (q.startsWith("select value_json from site_settings where key = 'generation_queue'")) {
      const row = this.siteSettings.get("generation_queue");
      return row ? { value_json: row.value_json } : null;
    }
    if (q.startsWith("select id, kind, filename, mime, r2_key, preview_key from studio_assets where id = ?")) {
      const row = this.studioAssets.get(p[0]);
      return row ? { id: row.id, kind: row.kind, filename: row.filename, mime: row.mime, r2_key: row.r2_key, preview_key: row.preview_key } : null;
    }
    if (q.startsWith("select * from studio_assets where id = ? and user_id = ?")) {
      const row = this.studioAssets.get(p[0]);
      return row && row.user_id === p[1] ? { ...row } : null;
    }
    if (q.startsWith("select a.* from studio_assets a join generation_assets g") && q.includes("and a.id = ?")) {
      const linked = [...this.generationAssets.values()].some((row) => row.generation_id === p[0] && row.asset_id === p[1]);
      const row = linked ? this.studioAssets.get(p[1]) : null;
      return row && row.kind === "image" ? { ...row } : null;
    }
    if (q.startsWith("select * from studio_assets where id = ?")) {
      const row = this.studioAssets.get(p[0]);
      return row ? { ...row } : null;
    }
    if (q.startsWith("select count(*) as total from generation_assets where asset_id = ?")) {
      return { total: [...this.generationAssets.values()].filter((row) => row.asset_id === p[0]).length };
    }
    if (q.startsWith("select id, user_id, status, stage from generation_runs where id = ?")) {
      const row = this.generationRuns.get(p[0]);
      return row ? { id: row.id, user_id: row.user_id, status: row.status, stage: row.stage } : null;
    }
    if (q.startsWith("select id, user_id from generation_runs where id = ?")) {
      const row = this.generationRuns.get(p[0]);
      return row ? { id: row.id, user_id: row.user_id } : null;
    }
    if (q.startsWith("select count(*) as total, coalesce(sum(size_bytes), 0) as bytes")) {
      const rows = [...this.studioAssets.values()];
      return {
        total: rows.length,
        bytes: rows.reduce((sum, row) => sum + Number(row.size_bytes || 0), 0),
        parsed: rows.filter((row) => ["parsed", "partial"].includes(row.parse_status)).length,
        issues: rows.filter((row) => ["failed", "unsupported"].includes(row.parse_status)).length,
      };
    }
    if (q.startsWith("select id from studio_assets where id = ? and user_id = ?")) {
      const row = this.studioAssets.get(p[0]);
      return row && row.user_id === p[1] ? { id: row.id } : null;
    }
    if (q.startsWith("select id from studio_drafts where id = ? and user_id = ?")) {
      const row = this.studioDrafts.get(p[0]);
      return row && row.user_id === p[1] ? { id: row.id } : null;
    }
    if (q.startsWith("select * from studio_drafts where id = ? and user_id = ?")) {
      const row = this.studioDrafts.get(p[0]);
      return row && row.user_id === p[1] ? { ...row } : null;
    }
    if (q.startsWith("select (select count(*) from generation_assets where asset_id = ?)")) {
      return {
        generations: [...this.generationAssets.values()].filter((row) => row.asset_id === p[0]).length,
        drafts: [...this.draftAssets.values()].filter((row) => row.asset_id === p[1]).length,
      };
    }
    if (q.startsWith("select * from generation_runs where id = ? and user_id = ?")) {
      const row = this.generationRuns.get(p[0]);
      return row && row.user_id === p[1] ? { ...row } : null;
    }
    if (q.startsWith("select * from generation_runs where user_id = ? and idempotency_key_hash = ?")) {
      const row = [...this.generationRuns.values()].find((item) => item.user_id === p[0] && item.idempotency_key_hash === p[1]);
      return row ? { ...row } : null;
    }
    if (q.startsWith("select sum(case when stage = 'queued'")) {
      const rows = [...this.generationRuns.values()].filter((row) => row.user_id === p[0] && row.status === "pending");
      return { queued: rows.filter((row) => row.stage === "queued").length, running: rows.filter((row) => row.stage !== "queued").length };
    }
    if (q.startsWith("select coalesce(max(version), 0) as version from generation_runs")) {
      const rows = [...this.generationRuns.values()].filter((row) => row.root_id === p[0] && row.user_id === p[1]);
      return { version: rows.reduce((max, row) => Math.max(max, Number(row.version) || 0), 0) };
    }
    if (q.startsWith("select * from generation_runs where id = ?")) {
      const row = this.generationRuns.get(p[0]);
      return row ? { ...row } : null;
    }
    if (q.startsWith("select count(*) as total, sum(case when status = 'pending' and stage = 'queued'")) {
      const rows = [...this.generationRuns.values()];
      const durations = (rows, start, end) => rows.filter((row) => row[start] != null && row[end] != null).map((row) => row[end] - row[start]);
      const waits = durations(rows, "queued_at", "started_at");
      const generations = durations(rows, "started_at", "completed_at");
      return {
        total: rows.length,
        queued: rows.filter((row) => row.status === "pending" && row.stage === "queued").length,
        running: rows.filter((row) => row.status === "pending" && row.stage !== "queued").length,
        failed: rows.filter((row) => row.status === "failed").length,
        succeeded: rows.filter((row) => row.status === "succeeded").length,
        average_wait_seconds: waits.length ? waits.reduce((sum, value) => sum + value, 0) / waits.length : null,
        average_generation_seconds: generations.length ? generations.reduce((sum, value) => sum + value, 0) / generations.length : null,
        rate_limit_errors: rows.filter((row) => String(row.error_message || "").includes("频繁")).length,
        timeout_errors: rows.filter((row) => String(row.error_message || "").includes("超时")).length,
        truncation_errors: rows.filter((row) => String(row.error_message || "").includes("长度上限")).length,
      };
    }
    if (q.startsWith("select count(*) as total, sum(case when status = 'succeeded'")) {
      const rows = [...this.generationRuns.values()];
      return {
        total: rows.length,
        succeeded: rows.filter((row) => row.status === "succeeded").length,
        failed: rows.filter((row) => row.status === "failed").length,
        prompt_tokens: rows.reduce((sum, row) => sum + row.prompt_tokens, 0),
        completion_tokens: rows.reduce((sum, row) => sum + row.completion_tokens, 0),
      };
    }
    if (q.startsWith("select user_id, expires_at from sessions where id = ?")) {
      const s = this.sessions.get(p[0]);
      return s ? { user_id: s.user_id, expires_at: s.expires_at } : null;
    }
    if (q.startsWith("select count(*) as total from users")) {
      return { total: this.users.size };
    }
    if (q.startsWith("select id, author_id, kind, title, body, image_url, tags_json, created_at from posts where id = ?")) {
      const row = this.posts.get(p[0]);
      return row ? { ...row } : null;
    }
    if (q.startsWith("select id from posts where id = ?")) {
      const row = this.posts.get(p[0]);
      return row ? { id: row.id } : null;
    }
    if (q.startsWith("select (select count(*) from post_reactions where post_id = ? and kind = 'like')")) {
      const rows = [...this.reactions.values()].filter((r) => r.post_id === p[0]);
      return {
        like_count: rows.filter((r) => r.kind === "like").length,
        favorite_count: rows.filter((r) => r.kind === "favorite").length,
      };
    }
    if (q.startsWith("select kind from post_reactions where post_id = ? and user_id = ? and kind = ?")) {
      const row = this.reactions.get(`${p[0]}:${p[1]}:${p[2]}`);
      return row ? { kind: row.kind } : null;
    }
    if (q.startsWith("select (select count(*) from posts where author_id = ?)")) {
      return {
        post_count: [...this.posts.values()].filter((post) => post.author_id === p[0]).length,
        follower_count: [...this.follows.values()].filter((f) => f.following_id === p[1]).length,
        following_count: [...this.follows.values()].filter((f) => f.follower_id === p[2]).length,
      };
    }
    if (q.startsWith("select follower_id from follows where follower_id = ? and following_id = ?")) {
      const row = this.follows.get(`${p[0]}:${p[1]}`);
      return row ? { follower_id: row.follower_id } : null;
    }
    if (q.startsWith("select u.id, u.nickname") && q.includes("from conversation_members m join users u")) {
      const member = [...this.conversationMembers.values()].find((m) => m.conversation_id === p[0] && m.user_id !== p[1]);
      return member ? this._userById(member.user_id) : null;
    }
    if (q.startsWith("select id, sender_id, body, created_at from messages where conversation_id = ? order by created_at desc") && q.includes("limit 1")) {
      const row = [...this.messages.values()].map((m, index) => ({ m, index })).filter(({ m }) => m.conversation_id === p[0]).sort((a, b) => b.m.created_at - a.m.created_at || b.index - a.index)[0]?.m;
      return row ? { id: row.id, sender_id: row.sender_id, body: row.body, created_at: row.created_at } : null;
    }
    if (q.startsWith("select count(*) as total from messages m left join message_reads r")) {
      const total = [...this.messages.values()].filter((m) => m.conversation_id === p[1] && m.sender_id !== p[2] && !this.messageReads.has(`${m.id}:${p[0]}`)).length;
      return { total };
    }
    if (q.startsWith("select a.conversation_id from conversation_members a join conversation_members b")) {
      const row = [...this.conversationMembers.values()].find((m) => m.user_id === p[0] && this.conversationMembers.has(`${m.conversation_id}:${p[1]}`));
      return row ? { conversation_id: row.conversation_id } : null;
    }
    if (q.startsWith("select conversation_id from conversation_members where conversation_id = ? and user_id = ?")) {
      const row = this.conversationMembers.get(`${p[0]}:${p[1]}`);
      return row ? { conversation_id: row.conversation_id } : null;
    }
    if (q.startsWith("select count(*) as total from posts where author_id = ?")) {
      return { total: [...this.posts.values()].filter((row) => row.author_id === p[0]).length };
    }
    if (q.startsWith("select count(*) as total from posts where kind = ?")) {
      return { total: [...this.posts.values()].filter((row) => row.kind === p[0]).length };
    }
    if (q.startsWith("select count(*) as total from posts")) {
      return { total: this.posts.size };
    }
    if (q.startsWith("select count(*) as total from post_reactions where user_id = ? and kind = ?")) {
      return { total: [...this.reactions.values()].filter((row) => row.user_id === p[0] && row.kind === p[1]).length };
    }
    if (q.startsWith("select count(*) as total from messages where conversation_id = ?")) {
      return { total: [...this.messages.values()].filter((row) => row.conversation_id === p[0]).length };
    }
    if (q.startsWith("select blocker_id from user_blocks where blocker_id = ? and blocked_id = ?")) {
      const row = this.blocks.get(`${p[0]}:${p[1]}`);
      return row ? { blocker_id: row.blocker_id } : null;
    }
    if (q.startsWith("select blocker_id from user_blocks where (blocker_id = ?")) {
      const row = this.blocks.get(`${p[0]}:${p[1]}`) || this.blocks.get(`${p[2]}:${p[3]}`);
      return row ? { blocker_id: row.blocker_id } : null;
    }
    if (q.startsWith("select user_id from conversation_members where conversation_id = ? and user_id != ?")) {
      const row = [...this.conversationMembers.values()].find((m) => m.conversation_id === p[0] && m.user_id !== p[1]);
      return row ? { user_id: row.user_id } : null;
    }
    if (q.includes("from model_usage")) {
      const rows = [...this.modelUsage.values()];
      const sum = (kind) => rows.filter((r) => !kind || r.kind === kind).reduce((acc, r) => acc + (r.prompt_tokens || 0) + (r.completion_tokens || 0), 0);
      return { brief_tokens: sum("brief"), website_tokens: sum("website"), total_tokens: sum(null), model_calls: rows.length };
    }
    throw new Error(`MockD1: unsupported SELECT: ${q}`);
  }

  _all(q, p) {
    if (this._isBilling(q)) return this._billingAll(q, p);
    if (q.startsWith("select id, title, input_json, direction_json, parent_generation_id, submitted_generation_id, created_at, updated_at from studio_drafts where user_id = ?")) {
      return [...this.studioDrafts.values()].filter((row) => row.user_id === p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select id, status, model, prompt_tokens, completion_tokens, error_message, created_at, completed_at from generation_runs where user_id = ?")) {
      return [...this.generationRuns.values()].filter((row) => row.user_id === p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select id, kind, filename, extension, mime, size_bytes, status, parse_status, text_chars, page_count, note, purpose, created_at from studio_assets where user_id = ?")) {
      return [...this.studioAssets.values()].filter((row) => row.user_id === p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select id, generation_id, created_at from generation_downloads where user_id = ?")) {
      return [...this.generationDownloads.values()].filter((row) => row.user_id === p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select r2_key, preview_key, text_key from studio_assets where user_id = ?")) {
      return [...this.studioAssets.values()].filter((row) => row.user_id === p[0]).map((row) => ({ r2_key: row.r2_key, preview_key: row.preview_key, text_key: row.text_key }));
    }
    if (q.startsWith("pragma table_info(users)")) {
      return [...this.userColumns].map((name) => ({ name }));
    }
    if (q.startsWith("pragma table_info(generation_runs)")) {
      return [...this.generationRunColumns].map((name) => ({ name }));
    }
    if (q.startsWith("select * from studio_drafts where user_id = ? order by updated_at desc")) {
      return [...this.studioDrafts.values()].filter((row) => row.user_id === p[0]).sort((a, b) => b.updated_at - a.updated_at).slice(0, 100).map((row) => ({ ...row }));
    }
    if (q.startsWith("select * from generation_runs where user_id = ? order by updated_at desc")) {
      return [...this.generationRuns.values()].filter((row) => row.user_id === p[0]).sort((a, b) => (b.updated_at || b.created_at) - (a.updated_at || a.created_at)).slice(0, 100).map((row) => ({ ...row }));
    }
    if (q.startsWith("select a.* from studio_assets a join draft_assets d")) {
      const ids = [...this.draftAssets.values()].filter((row) => row.draft_id === p[0]).map((row) => row.asset_id);
      return ids.map((id) => this.studioAssets.get(id)).filter(Boolean).map((row) => ({ ...row }));
    }
    if (q.startsWith("select * from studio_assets where user_id = ? and in_draft = 1 order by")) {
      return [...this.studioAssets.values()].filter((row) => row.user_id === p[0] && row.in_draft === 1).sort((a, b) => a.position - b.position || a.created_at - b.created_at).map((row) => ({ ...row }));
    }
    if (q.startsWith("select kind, size_bytes from studio_assets where user_id = ? and in_draft = 1")) {
      return [...this.studioAssets.values()].filter((row) => row.user_id === p[0] && row.in_draft === 1).map((row) => ({ kind: row.kind, size_bytes: row.size_bytes }));
    }
    if (q.startsWith("select a.* from studio_assets a join generation_assets g")) {
      const ids = [...this.generationAssets.values()].filter((row) => row.generation_id === p[0]).map((row) => row.asset_id);
      return ids.map((id) => this.studioAssets.get(id)).filter(Boolean).sort((a, b) => a.position - b.position || a.created_at - b.created_at).map((row) => ({ ...row }));
    }
    if (q.startsWith("select asset_id from generation_assets where generation_id = ?")) {
      return [...this.generationAssets.values()].filter((row) => row.generation_id === p[0]).map((row) => ({ asset_id: row.asset_id }));
    }
    if (q.startsWith("select * from studio_assets where (in_draft = 1") || q.startsWith("select * from studio_assets where ((in_draft = 1")) {
      return [...this.studioAssets.values()].filter((row) => {
        const expired = row.in_draft === 1 && row.expires_at > 0 && row.expires_at < p[0];
        const orphan = row.in_draft === 0 && ![...this.generationAssets.values()].some((reference) => reference.asset_id === row.id);
        const draftReferenced = [...this.draftAssets.values()].some((reference) => reference.asset_id === row.id);
        return (expired || orphan) && !draftReferenced;
      }).map((row) => ({ ...row }));
    }
    if ((q.startsWith("select g.id, g.user_id, g.status, g.input_json") || q.startsWith("select g.*, u.email")) && q.includes("from generation_runs g join users u")) {
      return [...this.generationRuns.values()].sort((a, b) => b.created_at - a.created_at).slice(0, 12).map((row) => ({
        ...row,
        email: this.users.get(row.user_id)?.email,
        nickname: this.users.get(row.user_id)?.nickname,
      }));
    }
    if (q.startsWith("select id, nickname, email, avatar_type") && q.includes("order by created_at desc")) {
      const [limit, offset] = p;
      const rows = [...this.users.values()]
        .sort((a, b) => b.created_at - a.created_at)
        .slice(offset, offset + limit)
        .map((u) => ({ ...u }));
      return rows;
    }
    if (q.startsWith("select id, post_id, author_id, body, created_at from comments where post_id = ?")) {
      return [...this.comments.values()].filter((c) => c.post_id === p[0]).sort((a, b) => a.created_at - b.created_at).map((c) => ({ ...c }));
    }
    if (q.startsWith("select kind from post_reactions where post_id = ? and user_id = ?")) {
      return [...this.reactions.values()].filter((r) => r.post_id === p[0] && r.user_id === p[1]).map((r) => ({ kind: r.kind }));
    }
    if (q.startsWith("select u.id, u.nickname") && q.includes("from follows f join users u")) {
      const following = q.includes("u.id = f.following_id");
      const rows = [...this.follows.values()].filter((f) => following ? f.follower_id === p[0] : f.following_id === p[0]).sort((a, b) => b.created_at - a.created_at);
      return rows.map((f) => this._userById(following ? f.following_id : f.follower_id)).filter(Boolean);
    }
    if (q.startsWith("select conversation_id from conversation_members where user_id = ?")) {
      return [...this.conversationMembers.values()].filter((m) => m.user_id === p[0]).map((m) => ({ conversation_id: m.conversation_id }));
    }
    if (q.startsWith("select id, sender_id, body, created_at from messages where conversation_id = ? order by created_at asc")) {
      return [...this.messages.values()].filter((m) => m.conversation_id === p[0]).sort((a, b) => a.created_at - b.created_at).map((m) => ({ id: m.id, sender_id: m.sender_id, body: m.body, created_at: m.created_at }));
    }
    if (q.startsWith("select id, author_id, kind, title, body, image_url, tags_json, created_at from posts where author_id = ?") && q.includes("limit ? offset ?")) {
      return [...this.posts.values()].filter((post) => post.author_id === p[0]).sort((a, b) => b.created_at - a.created_at).slice(p[2], p[2] + p[1]).map((post) => ({ ...post }));
    }
    if (q.startsWith("select id, author_id, kind, title, body, image_url, tags_json, created_at from posts where kind = ?") && q.includes("limit ? offset ?")) {
      return [...this.posts.values()].filter((post) => post.kind === p[0]).sort((a, b) => b.created_at - a.created_at).slice(p[2], p[2] + p[1]).map((post) => ({ ...post }));
    }
    if (q.startsWith("select id, author_id, kind, title, body, image_url, tags_json, created_at from posts order by created_at desc") && q.includes("limit ? offset ?")) {
      return [...this.posts.values()].sort((a, b) => b.created_at - a.created_at).slice(p[1], p[1] + p[0]).map((post) => ({ ...post }));
    }
    if (q.startsWith("select p.id, p.author_id") && q.includes("limit ? offset ?")) {
      const ids = [...this.reactions.values()].filter((r) => r.user_id === p[0] && r.kind === p[1]).sort((a, b) => b.created_at - a.created_at).slice(p[3], p[3] + p[2]).map((r) => r.post_id);
      return ids.map((id) => ({ ...this.posts.get(id) })).filter((post) => post.id);
    }
    if (q.startsWith("select id, nickname, email, avatar_type") && q.includes("where id in (")) {
      return p.map((id) => this._userById(id)).filter(Boolean);
    }
    if (q.startsWith("select post_id, kind, count(*) as count from post_reactions where post_id in (")) {
      const counts = new Map();
      for (const row of this.reactions.values()) if (p.includes(row.post_id)) {
        const key = `${row.post_id}:${row.kind}`;
        const value = counts.get(key) || { post_id: row.post_id, kind: row.kind, count: 0 };
        value.count++; counts.set(key, value);
      }
      return [...counts.values()];
    }
    if (q.startsWith("select id, post_id, author_id, body, created_at from (select id, post_id")) {
      return [...this.comments.values()].filter((row) => p.includes(row.post_id)).sort((a, b) => a.created_at - b.created_at).slice(0, p.length * 50).map((row) => ({ ...row }));
    }
    if (q.startsWith("select post_id, kind from post_reactions where user_id = ? and post_id in (")) {
      return [...this.reactions.values()].filter((row) => row.user_id === p[0] && p.slice(1).includes(row.post_id)).map((row) => ({ post_id: row.post_id, kind: row.kind }));
    }
    if (q.startsWith("select author_id, count(*) as count from posts where author_id in (")) {
      return p.map((id) => ({ author_id: id, count: [...this.posts.values()].filter((row) => row.author_id === id).length })).filter((row) => row.count);
    }
    if (q.startsWith("select following_id as user_id, count(*) as count from follows where following_id in (")) {
      return p.map((id) => ({ user_id: id, count: [...this.follows.values()].filter((row) => row.following_id === id).length })).filter((row) => row.count);
    }
    if (q.startsWith("select follower_id as user_id, count(*) as count from follows where follower_id in (")) {
      return p.map((id) => ({ user_id: id, count: [...this.follows.values()].filter((row) => row.follower_id === id).length })).filter((row) => row.count);
    }
    if (q.startsWith("select following_id from follows where follower_id = ? and following_id in (")) {
      return [...this.follows.values()].filter((row) => row.follower_id === p[0] && p.slice(1).includes(row.following_id)).map((row) => ({ following_id: row.following_id }));
    }
    if (q.startsWith("select id, nickname, email, avatar_type") && q.includes("order by created_at asc limit ? offset ?")) {
      return [...this.users.values()].sort((a, b) => a.created_at - b.created_at).slice(p[1], p[1] + p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select id, sender_id, body, created_at from messages where conversation_id = ? order by created_at desc") && q.includes("limit ? offset ?")) {
      return [...this.messages.values()].map((row, index) => ({ row, index })).filter(({ row }) => row.conversation_id === p[0]).sort((a, b) => b.row.created_at - a.row.created_at || b.index - a.index).slice(p[2], p[2] + p[1]).map(({ row }) => ({ ...row }));
    }
    if (q.startsWith("select id, kind, title, body, image_url, tags_json, created_at from posts where author_id = ?")) {
      return [...this.posts.values()].filter((row) => row.author_id === p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select id, post_id, body, created_at from comments where author_id = ?")) {
      return [...this.comments.values()].filter((row) => row.author_id === p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select post_id, kind, created_at from post_reactions where user_id = ?")) {
      return [...this.reactions.values()].filter((row) => row.user_id === p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select follower_id, following_id, created_at from follows where follower_id = ?")) {
      return [...this.follows.values()].filter((row) => row.follower_id === p[0] || row.following_id === p[1]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select m.id, m.conversation_id, m.sender_id, m.body, m.created_at from messages m join conversation_members")) {
      const ids = new Set([...this.conversationMembers.values()].filter((row) => row.user_id === p[0]).map((row) => row.conversation_id));
      return [...this.messages.values()].filter((row) => ids.has(row.conversation_id)).map((row) => ({ ...row }));
    }
    if (q.startsWith("select blocker_id, blocked_id, created_at from user_blocks where blocker_id = ?")) {
      return [...this.blocks.values()].filter((row) => row.blocker_id === p[0] || row.blocked_id === p[1]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select id, target_type, target_id, reason, created_at from reports where reporter_id = ?")) {
      return [...this.reports.values()].filter((row) => row.reporter_id === p[0]).map((row) => ({ ...row }));
    }
    if (q.startsWith("select id from generation_runs where user_id = ? and status = 'succeeded'")) {
      return [...this.generationRuns.values()]
        .filter((row) => row.user_id === p[0] && row.status === "succeeded")
        .map((row) => ({ id: row.id }));
    }
    throw new Error(`MockD1: unsupported SELECT (all): ${q}`);
  }

  _run(q, p) {
    if (this._isBilling(q)) return this._billingRun(q, p);
    if (q.startsWith("alter table users add column ")) {
      const match = q.match(/^alter table users add column ([a-z_]+)/);
      if (!match) throw new Error(`Unsupported ALTER: ${q}`);
      if (this.userColumns.has(match[1])) throw new Error(`duplicate column: ${match[1]}`);
      this.userColumns.add(match[1]);
      this.alterCalls.push(q);
      return { success: true, meta: { changes: 0 } };
    }
    if (q.startsWith("insert into auth_tokens")) {
      const [id, userId, kind, tokenHash, expiresAt, createdAt] = p;
      this.authTokens.set(id, { id, user_id: userId, kind, token_hash: tokenHash, expires_at: expiresAt, used_at: null, created_at: createdAt });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from auth_tokens where user_id = ? and kind = ?")) {
      let changes = 0;
      for (const [key, row] of this.authTokens) if (row.user_id === p[0] && row.kind === p[1] && !row.used_at) { this.authTokens.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("update auth_tokens set used_at = ? where id = ?")) {
      const row = this.authTokens.get(p[1]);
      if (row) row.used_at = p[0];
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update users set email_verified_at = ? where id = ?")) {
      const row = this.users.get(p[1]);
      if (row) row.email_verified_at = p[0];
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update users set password_hash = ? where id = ?")) {
      const row = this.users.get(p[1]);
      if (row) row.password_hash = p[0];
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("alter table generation_runs add column ")) {
      const match = q.match(/^alter table generation_runs add column ([a-z_]+)/);
      if (!match) throw new Error(`Unsupported ALTER: ${q}`);
      if (this.generationRunColumns.has(match[1])) throw new Error(`duplicate column: ${match[1]}`);
      this.generationRunColumns.add(match[1]);
      this.alterCalls.push(q);
      return { success: true, meta: { changes: 0 } };
    }
    if (q.startsWith("update generation_runs set root_id = id")) {
      for (const row of this.generationRuns.values()) if (!row.root_id) row.root_id = row.id;
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("update generation_runs set queued_at = coalesce")) {
      for (const row of this.generationRuns.values()) {
        if (!row.queued_at) row.queued_at = row.created_at;
        if (!row.updated_at) row.updated_at = row.created_at;
        if (!row.version) row.version = 1;
        row.stage = row.status === "pending" ? (row.stage || "queued") : "completed";
      }
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("update generation_runs set status = 'queued' where status = 'pending'")) {
      for (const row of this.generationRuns.values()) if (row.status === "pending") row.status = "queued";
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("insert into model_usage")) {
      const [id, userId, generationId, kind, provider, model, promptTokens, completionTokens, cachedTokens, attempt, status, createdAt] = p;
      this.modelUsage.set(id, { id, user_id: userId, generation_id: generationId, kind, provider, model, prompt_tokens: promptTokens, completion_tokens: completionTokens, cached_tokens: cachedTokens, attempt, status, created_at: createdAt });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from generation_downloads where user_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.generationDownloads) if (row.user_id === p[0]) { this.generationDownloads.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from generation_assets where generation_id in")) {
      let changes = 0;
      for (const [key, row] of this.generationAssets) if (this.generationRuns.get(row.generation_id)?.user_id === p[0] || this.studioAssets.get(row.asset_id)?.user_id === p[1]) { this.generationAssets.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from draft_assets where draft_id in")) {
      let changes = 0;
      for (const [key, row] of this.draftAssets) if (this.studioDrafts.get(row.draft_id)?.user_id === p[0] || this.studioAssets.get(row.asset_id)?.user_id === p[1]) { this.draftAssets.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from studio_assets where user_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.studioAssets) if (row.user_id === p[0]) { this.studioAssets.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from studio_drafts where user_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.studioDrafts) if (row.user_id === p[0]) { this.studioDrafts.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from generation_runs where user_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.generationRuns) if (row.user_id === p[0]) { this.generationRuns.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("insert into schema_migrations")) {
      this.schemaMigrations.set(p[0], { version: p[0], applied_at: p[1] });
      return { success: true, meta: { changes: 1 } };
    }
    // 迁移 DDL：CREATE TABLE / CREATE INDEX（mock 不建真实表，只记调用）
    if (q.startsWith("create table if not exists") || q.startsWith("create index if not exists") || q.startsWith("create unique index if not exists")) {
      this.ddlCalls.push(q);
      return { success: true, meta: { changes: 0 } };
    }
    if (q.startsWith("insert into site_settings")) {
      const key = q.includes("values ('generation_queue'") ? "generation_queue" : "llm";
      this.siteSettings.set(key, { key, value_json: p[0], updated_at: p[1] });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("insert into studio_assets")) {
      const fields = ["id", "user_id", "kind", "filename", "extension", "mime", "size_bytes", "r2_key", "preview_key", "status", "parse_status", "text_key", "text_chars", "page_count", "note", "purpose", "position", "in_draft", "error_message", "created_at", "expires_at"];
      const row = Object.fromEntries(fields.map((field, index) => [field, p[index]]));
      this.studioAssets.set(row.id, row);
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("update studio_assets set mime = ?, status = ?, parse_status = ?")) {
      const row = this.studioAssets.get(p[7]);
      if (row) Object.assign(row, { mime: p[0], status: p[1], parse_status: p[2], text_key: p[3], text_chars: p[4], page_count: p[5], error_message: p[6] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update studio_assets set note = ?, purpose = ?, position = ?")) {
      const row = this.studioAssets.get(p[3]);
      if (row) Object.assign(row, { note: p[0], purpose: p[1], position: p[2] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update studio_assets set status = 'processing'")) {
      const row = this.studioAssets.get(p[0]);
      if (row) Object.assign(row, { status: "processing", parse_status: "pending", text_key: "", text_chars: 0, page_count: 0, error_message: "" });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update studio_assets set status = 'ready', parse_status = ?")) {
      const row = this.studioAssets.get(p[5]);
      if (row) Object.assign(row, { status: "ready", parse_status: p[0], text_key: p[1], text_chars: p[2], page_count: p[3], error_message: p[4] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update studio_assets set in_draft = case when exists")) {
      const row = this.studioAssets.get(p[1]);
      const referenced = [...this.draftAssets.values()].some((reference) => reference.asset_id === p[0]);
      if (row) Object.assign(row, { in_draft: referenced ? 1 : 0, expires_at: 0 });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update studio_assets set in_draft = 1, expires_at = 0")) {
      const row = this.studioAssets.get(p[0]);
      if (row && row.user_id === p[1]) Object.assign(row, { in_draft: 1, expires_at: 0 });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update studio_assets set in_draft = 0, expires_at = 0")) {
      const row = this.studioAssets.get(p[0]);
      if (row) Object.assign(row, { in_draft: 0, expires_at: 0 });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("insert into generation_assets")) {
      const row = { generation_id: p[0], asset_id: p[1] };
      this.generationAssets.set(`${p[0]}:${p[1]}`, row);
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from generation_assets where asset_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.generationAssets) if (row.asset_id === p[0]) { this.generationAssets.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from generation_assets where generation_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.generationAssets) if (row.generation_id === p[0]) { this.generationAssets.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from studio_assets where id = ?")) {
      const deleted = this.studioAssets.delete(p[0]);
      return { success: true, meta: { changes: deleted ? 1 : 0 } };
    }
    if (q.startsWith("delete from generation_runs where id = ?")) {
      const deleted = this.generationRuns.delete(p[0]);
      return { success: true, meta: { changes: deleted ? 1 : 0 } };
    }
    if (q.startsWith("insert into studio_drafts")) {
      const fields = ["id", "user_id", "title", "input_json", "direction_json", "parent_generation_id", "created_at", "updated_at"];
      const row = Object.fromEntries(fields.map((field, index) => [field, p[index]]));
      row.submitted_generation_id = null;
      this.studioDrafts.set(row.id, row);
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("update studio_drafts set title = ?")) {
      const row = this.studioDrafts.get(p[5]);
      if (row && row.user_id === p[6]) Object.assign(row, { title: p[0], input_json: p[1], direction_json: p[2], parent_generation_id: p[3], updated_at: p[4] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update studio_drafts set submitted_generation_id = ?")) {
      const row = this.studioDrafts.get(p[2]);
      if (row && row.user_id === p[3]) { row.submitted_generation_id = p[0]; row.updated_at = p[1]; }
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("insert into draft_assets")) {
      const row = { draft_id: p[0], asset_id: p[1] };
      this.draftAssets.set(`${p[0]}:${p[1]}`, row);
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from draft_assets where draft_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.draftAssets) if (row.draft_id === p[0]) { this.draftAssets.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from draft_assets where asset_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.draftAssets) if (row.asset_id === p[0]) { this.draftAssets.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from studio_drafts where id = ?")) {
      const row = this.studioDrafts.get(p[0]);
      const deleted = row && row.user_id === p[1] ? this.studioDrafts.delete(p[0]) : false;
      return { success: true, meta: { changes: deleted ? 1 : 0 } };
    }
    if (q.startsWith("insert into generation_downloads")) {
      const row = { id: p[0], generation_id: p[1], user_id: p[2], created_at: p[3] };
      this.generationDownloads.set(row.id, row);
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("insert into generation_runs")) {
      if (q.includes("idempotency_key_hash")) {
        const fields = ["id", "user_id", "input_json", "model", "created_at", "parent_id", "root_id", "version", "revision_instruction", "direction_json", "idempotency_key_hash", "draft_id", "queued_at", "updated_at"];
        const row = Object.fromEntries(fields.map((field, index) => [field, p[index]]));
        Object.assign(row, { status: "pending", html: "", prompt_tokens: 0, completion_tokens: 0, error_message: "", completed_at: null, stage: "queued", attempts: 0, started_at: null });
        if (row.idempotency_key_hash && [...this.generationRuns.values()].some((item) => item.user_id === row.user_id && item.idempotency_key_hash === row.idempotency_key_hash)) throw new Error("UNIQUE constraint failed: generation_runs.idempotency_key_hash");
        this.generationRuns.set(row.id, row);
      } else {
        const [id, userId, inputJson, model, createdAt] = p;
        this.generationRuns.set(id, { id, user_id: userId, status: "pending", input_json: inputJson, html: "", model, prompt_tokens: 0, completion_tokens: 0, error_message: "", created_at: createdAt, completed_at: null, stage: "queued", version: 1, attempts: 0, root_id: id, direction_json: "{}", revision_instruction: "" });
      }
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("update generation_runs set stage = 'preparing'") && q.includes("returning id")) {
      const row = this.generationRuns.get(p[2]);
      if (!row || row.status !== "pending" || row.stage !== "queued") return null;
      const running = [...this.generationRuns.values()].filter((item) => item.status === "pending" && item.stage !== "queued");
      if (running.length >= p[3]) return null;
      if (running.some((item) => item.user_id === p[4] && item.id !== p[5])) return null;
      if (!row.started_at) row.started_at = p[0];
      row.updated_at = p[1]; row.stage = "preparing"; row.attempts = Number(row.attempts || 0) + 1;
      return { id: row.id };
    }
    if (q.startsWith("update generation_runs set status = 'pending', stage = 'queued', error_message = ''")) {
      const row = this.generationRuns.get(p[2]);
      if (row?.status === "failed") Object.assign(row, { status: "pending", stage: "queued", error_message: "", completed_at: null, started_at: null, queued_at: p[0], updated_at: p[1], attempts: 0 });
      return { success: true, meta: { changes: row?.status === "pending" ? 1 : 0 } };
    }
    if (q.startsWith("update generation_runs set stage = ?, updated_at = ?")) {
      const row = this.generationRuns.get(p[2]);
      if (row && row.status === "pending") { row.stage = p[0]; row.updated_at = p[1]; }
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update generation_runs set stage = 'queued', started_at = null")) {
      const row = this.generationRuns.get(p[2]);
      if (row && row.status === "pending") Object.assign(row, { stage: "queued", started_at: null, error_message: p[0], updated_at: p[1] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update generation_runs set status = 'failed', stage = 'completed', error_message = '任务入队失败")) {
      const row = this.generationRuns.get(p[2]);
      if (row) Object.assign(row, { status: "failed", stage: "completed", error_message: "任务入队失败，请重新提交", completed_at: p[0], updated_at: p[1] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update generation_runs set status = 'succeeded', stage = 'completed'")) {
      const row = this.generationRuns.get(p[6]);
      if (row) Object.assign(row, { status: "succeeded", stage: "completed", html: p[0], pages_json: p[1], prompt_tokens: p[2], completion_tokens: p[3], error_message: "", completed_at: p[4], updated_at: p[5] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update generation_runs set status = 'failed', stage = 'completed'")) {
      const row = this.generationRuns.get(p[5]);
      if (row) Object.assign(row, { status: "failed", stage: "completed", error_message: p[0], prompt_tokens: p[1], completion_tokens: p[2], completed_at: p[3], updated_at: p[4] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update generation_runs set status = 'succeeded'")) {
      const row = this.generationRuns.get(p[4]);
      if (row) Object.assign(row, { status: "succeeded", html: p[0], prompt_tokens: p[1], completion_tokens: p[2], completed_at: p[3] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (q.startsWith("update generation_runs set status = 'failed'")) {
      const row = this.generationRuns.get(p[4]);
      if (row) Object.assign(row, { status: "failed", error_message: p[0], prompt_tokens: p[1], completion_tokens: p[2], completed_at: p[3] });
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    // 官方账号种子：INSERT ... SELECT ... WHERE NOT EXISTS
    if (q.startsWith("insert into users") && q.includes("where not exists")) {
      const [id, nickname, email, passwordHash, presetId, now, emailCheck] = p;
      if (!this.usersByEmail.has(emailCheck)) {
        const row = {
          id, nickname, email, password_hash: passwordHash,
          avatar_type: "preset", avatar_preset_id: presetId, avatar_url: null,
          bio: "", role: "official", created_at: now,
        };
        this.users.set(id, row);
        this.usersByEmail.set(email, id);
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    }
    if (q.startsWith("insert into users")) {
      const [id, nickname, email, passwordHash, avatarType, presetId, avatarUrl, bio, role, createdAt] = p;
      const row = {
        id, nickname, email, password_hash: passwordHash,
        avatar_type: avatarType, avatar_preset_id: presetId, avatar_url: avatarUrl,
        bio, role, created_at: createdAt,
      };
      this.users.set(id, row);
      this.usersByEmail.set(email, id);
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("insert into sessions")) {
      const [id, userId, expiresAt, createdAt] = p;
      this.sessions.set(id, { id, user_id: userId, expires_at: expiresAt, created_at: createdAt });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from sessions where id = ?")) {
      const deleted = this.sessions.delete(p[0]);
      return { success: true, meta: { changes: deleted ? 1 : 0 } };
    }
    if (q.startsWith("delete from sessions where user_id = ? and expires_at < ?")) {
      let n = 0;
      for (const [id, s] of this.sessions) {
        if (s.user_id === p[0] && s.expires_at < p[1]) {
          this.sessions.delete(id);
          n++;
        }
      }
      return { success: true, meta: { changes: n } };
    }
    if (q.startsWith("delete from sessions where user_id = ? and id != ?")) {
      let n = 0;
      for (const [id, s] of this.sessions) {
        if (s.user_id === p[0] && id !== p[1]) {
          this.sessions.delete(id);
          n++;
        }
      }
      return { success: true, meta: { changes: n } };
    }
    if (q.startsWith("update users set nickname = ?, bio = ? where id = ?")) {
      const u = this.users.get(p[2]);
      if (u) {
        u.nickname = p[0];
        u.bio = p[1];
      }
      return { success: true, meta: { changes: u ? 1 : 0 } };
    }
    if (q.startsWith("update users set avatar_type = ?, avatar_preset_id = ?, avatar_url = ? where id = ?")) {
      const u = this.users.get(p[3]);
      if (u) {
        u.avatar_type = p[0];
        u.avatar_preset_id = p[1];
        u.avatar_url = p[2];
      }
      return { success: true, meta: { changes: u ? 1 : 0 } };
    }
    if (q.startsWith("update users set password_hash = ? where id = ?")) {
      const u = this.users.get(p[1]);
      if (u) u.password_hash = p[0];
      return { success: true, meta: { changes: u ? 1 : 0 } };
    }
    if (q.startsWith("insert into posts")) {
      const [id, authorId, kind, title, body, imageUrl, tagsJson, createdAt] = p;
      this.posts.set(id, { id, author_id: authorId, kind, title, body, image_url: imageUrl, tags_json: tagsJson, created_at: createdAt });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("insert into post_reactions")) {
      const [postId, userId, kind, createdAt] = p;
      this.reactions.set(`${postId}:${userId}:${kind}`, { post_id: postId, user_id: userId, kind, created_at: createdAt });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from post_reactions where user_id = ? or post_id in")) {
      let changes = 0;
      for (const [key, row] of this.reactions) if (row.user_id === p[0] || this.posts.get(row.post_id)?.author_id === p[1]) { this.reactions.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from post_reactions")) {
      const deleted = this.reactions.delete(`${p[0]}:${p[1]}:${p[2]}`);
      return { success: true, meta: { changes: deleted ? 1 : 0 } };
    }
    if (q.startsWith("insert into comments")) {
      const [id, postId, authorId, body, createdAt] = p;
      this.comments.set(id, { id, post_id: postId, author_id: authorId, body, created_at: createdAt });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("insert into follows")) {
      const [followerId, followingId, createdAt] = p;
      this.follows.set(`${followerId}:${followingId}`, { follower_id: followerId, following_id: followingId, created_at: createdAt });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from follows where follower_id = ? or following_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.follows) if (row.follower_id === p[0] || row.following_id === p[1]) { this.follows.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from follows")) {
      const deleted = this.follows.delete(`${p[0]}:${p[1]}`);
      return { success: true, meta: { changes: deleted ? 1 : 0 } };
    }
    if (q.startsWith("insert into conversations")) {
      this.conversations.set(p[0], { id: p[0], created_at: p[1] });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("insert into conversation_members")) {
      const [conversationA, userA, conversationB, userB] = p;
      this.conversationMembers.set(`${conversationA}:${userA}`, { conversation_id: conversationA, user_id: userA });
      this.conversationMembers.set(`${conversationB}:${userB}`, { conversation_id: conversationB, user_id: userB });
      return { success: true, meta: { changes: 2 } };
    }
    if (q.startsWith("insert into messages")) {
      const [id, conversationId, senderId, body, createdAt] = p;
      this.messages.set(id, { id, conversation_id: conversationId, sender_id: senderId, body, created_at: createdAt });
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("insert or ignore into message_reads")) {
      const [userId, readAt, conversationId, senderId] = p;
      let changes = 0;
      for (const message of this.messages.values()) {
        const key = `${message.id}:${userId}`;
        if (message.conversation_id === conversationId && message.sender_id !== senderId && !this.messageReads.has(key)) {
          this.messageReads.set(key, { message_id: message.id, user_id: userId, read_at: readAt });
          changes++;
        }
      }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("insert into user_blocks")) {
      const row = { blocker_id: p[0], blocked_id: p[1], created_at: p[2] };
      this.blocks.set(`${p[0]}:${p[1]}`, row);
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from user_blocks where blocker_id = ? and blocked_id = ?")) {
      const deleted = this.blocks.delete(`${p[0]}:${p[1]}`);
      return { success: true, meta: { changes: deleted ? 1 : 0 } };
    }
    if (q.startsWith("insert into reports")) {
      const row = { id: p[0], reporter_id: p[1], target_type: p[2], target_id: p[3], reason: p[4], created_at: p[5] };
      this.reports.set(row.id, row);
      return { success: true, meta: { changes: 1 } };
    }
    if (q.startsWith("delete from message_reads where user_id = ? or message_id in")) {
      let changes = 0;
      for (const [key, row] of this.messageReads) if (row.user_id === p[0] || this.messages.get(row.message_id)?.sender_id === p[1]) { this.messageReads.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from messages where sender_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.messages) if (row.sender_id === p[0]) { this.messages.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from conversation_members where user_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.conversationMembers) if (row.user_id === p[0]) { this.conversationMembers.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from conversations where id not in")) {
      const memberIds = new Set([...this.conversationMembers.values()].map((row) => row.conversation_id));
      let changes = 0;
      for (const id of this.conversations.keys()) if (!memberIds.has(id)) { this.conversations.delete(id); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from comments where author_id = ? or post_id in")) {
      let changes = 0;
      for (const [key, row] of this.comments) if (row.author_id === p[0] || this.posts.get(row.post_id)?.author_id === p[1]) { this.comments.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from user_blocks where blocker_id = ? or blocked_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.blocks) if (row.blocker_id === p[0] || row.blocked_id === p[1]) { this.blocks.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from reports where reporter_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.reports) if (row.reporter_id === p[0]) { this.reports.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from posts where author_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.posts) if (row.author_id === p[0]) { this.posts.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from sessions where user_id = ?")) {
      let changes = 0;
      for (const [key, row] of this.sessions) if (row.user_id === p[0]) { this.sessions.delete(key); changes++; }
      return { success: true, meta: { changes } };
    }
    if (q.startsWith("delete from users where id = ?")) {
      const row = this.users.get(p[0]);
      if (row) this.usersByEmail.delete(row.email);
      const deleted = this.users.delete(p[0]);
      return { success: true, meta: { changes: deleted ? 1 : 0 } };
    }
    throw new Error(`MockD1: unsupported statement: ${q}`);
  }
}
