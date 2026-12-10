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
    this.execCalls = [];
    this.ddlCalls = []; // ensureDb 逐条跑的迁移 DDL（CREATE TABLE / CREATE INDEX）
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
    if (q.startsWith("select nickname, bio from users where id = ?")) {
      const u = this._userById(p[0]);
      return u ? { nickname: u.nickname, bio: u.bio } : null;
    }
    if (q.startsWith("select password_hash from users where id = ?")) {
      const u = this._userById(p[0]);
      return u ? { password_hash: u.password_hash } : null;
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
    throw new Error(`MockD1: unsupported SELECT: ${q}`);
  }

  _all(q, p) {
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
    throw new Error(`MockD1: unsupported SELECT (all): ${q}`);
  }

  _run(q, p) {
    // 迁移 DDL：CREATE TABLE / CREATE INDEX（mock 不建真实表，只记调用）
    if (q.startsWith("create table if not exists") || q.startsWith("create index if not exists")) {
      this.ddlCalls.push(q);
      return { success: true, meta: { changes: 0 } };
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
