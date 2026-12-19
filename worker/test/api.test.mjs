// Aglaia 账号 worker 单元测试（node:test + 内存 mock D1）。
// 用法：node --test worker/test/api.test.mjs（仓库根目录）。
// 注意：worker 的速率限制与迁移状态是模块级内存；每个用例用
// __resetMigrationForTests() + 全新 MockD1 + 唯一 IP 隔离。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import worker from "../src/index.js";
import queueConsumer from "../src/queue-consumer.js";
import { executeGeneration } from "../src/studio-generation.js";
import { __resetMigrationForTests, OFFICIAL_EMAIL, OFFICIAL_PASSWORD_HASH, splitMigrationStatements } from "../src/db.js";
import { MIGRATION_SQL } from "../src/migration-sql.js";
import { verifyPassword } from "../src/crypto.js";
import { MockD1 } from "./mock-d1.mjs";
import { MockR2 } from "./mock-r2.mjs";
import { getObjectStore } from "../src/object-storage.js";
import { strToU8, zipSync, unzipSync, strFromU8 } from "fflate";
import { PALETTES, contrastRatio, validPalette } from "../src/design-catalog.js";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
let ipCounter = 0;

class MockQueue {
  constructor() { this.messages = []; }
  async send(body) { this.messages.push(body); }
}

async function drainQueue(env) {
  while (env.GENERATION_QUEUE.messages.length) {
    const messages = env.GENERATION_QUEUE.messages.splice(0).map((body) => ({
      body,
      acked: false,
      retried: false,
      ack() { this.acked = true; },
      retry(options) { this.retried = true; this.retryOptions = options; env.GENERATION_QUEUE.messages.push(body); },
    }));
    await queueConsumer.queue({ messages }, env);
    // 防止持续临时错误让测试辅助函数死循环；消费者本身的重试另有专项测试。
    if (messages.some((message) => message.retried)) break;
  }
}

async function settleGeneration(env, created, cookie) {
  assert.equal(created.status, 202, created.text);
  await drainQueue(env);
  return call(env, "GET", `/api/studio/generations/${created.data.generation.id}`, { cookie });
}

function freshEnv() {
  __resetMigrationForTests();
  return { DB: new MockD1(), GENERATION_QUEUE: new MockQueue(), LLM_CONFIG_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
}

// 默认每次调用换一个新 IP，避免速率限制在用例间串扰；
// 需要测限流的用例显式传 ip。
async function call(env, method, path, opts = {}) {
  const ip = opts.ip || `10.200.0.${++ipCounter}`;
  const headers = { "CF-Connecting-IP": ip, ...(opts.headers || {}) };
  let body;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form !== undefined) {
    body = opts.form; // FormData：fetch 会自己填 multipart Content-Type
  } else if (opts.raw !== undefined) {
    body = opts.raw;
    headers["Content-Type"] = headers["Content-Type"] || "application/octet-stream";
    headers["Content-Length"] = String(opts.raw.byteLength ?? opts.raw.size ?? Buffer.byteLength(opts.raw));
  }
  if (opts.cookie) headers.Cookie = opts.cookie;
  const req = new Request(`https://aglaia.design${path}`, { method, headers, body });
  const res = await worker.fetch(req, env);
  let data = null;
  const buffer = await res.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const text = new TextDecoder().decode(bytes);
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, data, text, bytes, headers: res.headers };
}

function cookieOf(res) {
  const setCookie = res.headers.get("Set-Cookie") || "";
  return setCookie.split(";")[0]; // "aglaia_session=..."
}

async function register(env, overrides = {}) {
  const n = ++ipCounter;
  return call(env, "POST", "/api/auth/register", {
    json: {
      nickname: "测试用户",
      email: `user${n}@example.com`,
      password: "password123",
      password_confirm: "password123",
      ...overrides,
    },
  });
}

test("迁移 SQL 文件与 worker 内联的 SQL 一致", () => {
  const fileSql = readFileSync(join(TEST_DIR, "..", "migrations", "0001_init.sql"), "utf8");
  assert.equal(MIGRATION_SQL, fileSql);
});

test("迁移拆分：基础 39 条 DDL 保持完整，队列新增 16 条可重复 DDL", async () => {
  const stmts = splitMigrationStatements(MIGRATION_SQL);
  assert.equal(stmts.length, 39);
  assert.ok(stmts.every((s) => !s.includes("--")), "拆出的语句里不得残留注释");
  assert.ok(stmts.filter((s) => s.toLowerCase().startsWith("create table")).length === 17);
  assert.ok(stmts.filter((s) => s.toLowerCase().startsWith("create index")).length === 22);
  // 关键回归：多行 CREATE TABLE 必须保持完整（真实 D1 的 exec() 按行
  // 切分会把它切碎，2026-11-19 曾因此 500；逐条 prepare().run() 才安全）
  assert.ok(stmts[0].includes("avatar_type") && stmts[0].includes("created_at"));
  const env = freshEnv();
  const res = await register(env);
  assert.equal(res.status, 201);
  assert.equal(env.DB.ddlCalls.length, 73); // 39 基础 + 16 队列 + 18 计费
  assert.equal(env.DB.ddlCalls.slice(0, 39).length, 39);
  assert.equal(env.DB.execCalls.length, 0);
});

test("工作台队列迁移：旧任务表可重复原地升级并保留历史数据", async () => {
  const env = freshEnv();
  const registered = await register(env);
  assert.equal(registered.status, 201);
  assert.ok(env.DB.alterCalls.some((sql) => sql.includes("add column stage")));
  assert.ok(env.DB.alterCalls.some((sql) => sql.includes("add column parent_id")));
  assert.ok(env.DB.ddlCalls.some((sql) => sql.includes("create table if not exists studio_drafts")));
  assert.ok(env.DB.ddlCalls.some((sql) => sql.includes("create table if not exists generation_downloads")));
  env.DB.generationRuns.set("gen_legacy", {
    id: "gen_legacy", user_id: registered.data.user.id, status: "pending", input_json: "{}", html: "",
    model: "", prompt_tokens: 0, completion_tokens: 0, error_message: "", created_at: 100, completed_at: null,
  });
  env.DB.generationRuns.set("gen_legacy_done", {
    id: "gen_legacy_done", user_id: registered.data.user.id, status: "succeeded", input_json: "{}", html: "<html><body>旧版本</body></html>",
    model: "deepseek-flash", prompt_tokens: 10, completion_tokens: 20, error_message: "", created_at: 90, completed_at: 99,
    // SQLite ALTER ADD COLUMN 会给既有行写入 DEFAULT 'queued'，终端状态必须被纠正。
    stage: "queued",
  });
  __resetMigrationForTests();
  const migrated = await call(env, "GET", "/api/auth/me", { cookie: cookieOf(registered) });
  assert.equal(migrated.status, 200);
  const legacy = env.DB.generationRuns.get("gen_legacy");
  assert.equal(legacy.status, "pending", "旧 CHECK 约束下数据库保留 pending");
  assert.equal(legacy.stage, "queued");
  assert.equal(legacy.root_id, "gen_legacy");
  assert.equal(legacy.version, 1);
  assert.equal(legacy.queued_at, 100);
  assert.equal(env.DB.generationRuns.get("gen_legacy_done").stage, "completed", "旧成功任务不得被默认值误标为排队");
  assert.equal(env.DB.generationRuns.get("gen_legacy_done").html, "<html><body>旧版本</body></html>");
  const alterCount = env.DB.alterCalls.length;
  __resetMigrationForTests();
  assert.equal((await call(env, "GET", "/api/auth/me", { cookie: cookieOf(registered) })).status, 200);
  assert.equal(env.DB.alterCalls.length, alterCount, "重复迁移不得再次 ALTER");
});

test("注册成功：201 + user 对象 + 会话 Cookie，且不含 password_hash", async () => {
  const env = freshEnv();
  const res = await register(env, { nickname: "阿甲", avatar_preset_id: "original" });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.nickname, "阿甲");
  assert.equal(res.data.user.email, res.data.user.email.toLowerCase());
  assert.equal(res.data.user.avatar_url, "/brand/avatars/original.webp");
  assert.equal(res.data.user.role, "user");
  assert.ok(res.data.user.id);
  assert.ok(res.data.user.created_at);
  assert.ok(!("password_hash" in res.data.user));
  assert.ok(!res.text.includes("password123"), "响应里不得出现密码");
  const setCookie = res.headers.get("Set-Cookie") || "";
  assert.match(setCookie, /^aglaia_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Max-Age=2592000/);

  const me = await call(env, "GET", "/api/auth/me", { cookie: cookieOf(res) });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.id, res.data.user.id);
});

test("注册校验：昵称/邮箱/密码/确认/预设各错一处都 400", async () => {
  const env = freshEnv();
  const cases = [
    [{ nickname: "" }, "nickname"],
    [{ nickname: "x".repeat(21) }, "nickname"],
    [{ email: "not-an-email" }, "email"],
    [{ password: "short", password_confirm: "short" }, "password"],
    [{ password_confirm: "different123" }, "password_confirm"],
    [{ avatar_preset_id: "bad id!" }, "avatar_preset_id"],
  ];
  for (const [overrides, field] of cases) {
    const res = await register(env, overrides);
    assert.equal(res.status, 400, JSON.stringify(res.data));
    assert.equal(res.data.error, "validation_error");
    assert.equal(res.data.field, field);
  }
});

test("注册重复邮箱：409", async () => {
  const env = freshEnv();
  const first = await register(env, { email: "dup@example.com" });
  assert.equal(first.status, 201);
  const second = await register(env, { email: "dup@example.com", nickname: "另一个" });
  assert.equal(second.status, 409);
  assert.equal(second.data.error, "email_taken");
});

test("登录：成功 200；密码错与邮箱不存在都是同一条 401", async () => {
  const env = freshEnv();
  await register(env, { email: "login@example.com" });
  const ok = await call(env, "POST", "/api/auth/login", {
    json: { email: "login@example.com", password: "password123" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.email, "login@example.com");
  assert.ok(cookieOf(ok).startsWith("aglaia_session="));

  const wrongPw = await call(env, "POST", "/api/auth/login", {
    json: { email: "login@example.com", password: "wrongpassword" },
  });
  const noUser = await call(env, "POST", "/api/auth/login", {
    json: { email: "ghost@example.com", password: "wrongpassword" },
  });
  assert.equal(wrongPw.status, 401);
  assert.equal(noUser.status, 401);
  assert.deepEqual(wrongPw.data, noUser.data, "两种失败的响应必须完全一致");
});

test("me：无 Cookie 401；伪造 token 401；过期会话 401 并被清理", async () => {
  const env = freshEnv();
  const noCookie = await call(env, "GET", "/api/auth/me");
  assert.equal(noCookie.status, 401);
  assert.equal(noCookie.data.error, "unauthorized");

  const bogus = await call(env, "GET", "/api/auth/me", { cookie: "aglaia_session=bogus" });
  assert.equal(bogus.status, 401);

  const reg = await register(env);
  const cookie = cookieOf(reg);
  assert.equal((await call(env, "GET", "/api/auth/me", { cookie })).status, 200);
  // 手动把会话改过期
  for (const s of env.DB.sessions.values()) s.expires_at = 1;
  const expired = await call(env, "GET", "/api/auth/me", { cookie });
  assert.equal(expired.status, 401);
  assert.equal(env.DB.sessions.size, 0, "过期会话应被删除");
});

test("登出：200 + 清 Cookie，会话失效", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);
  const out = await call(env, "POST", "/api/auth/logout", { cookie });
  assert.equal(out.status, 200);
  assert.match(out.headers.get("Set-Cookie") || "", /Max-Age=0/);
  assert.equal(env.DB.sessions.size, 0);
  assert.equal((await call(env, "GET", "/api/auth/me", { cookie })).status, 401);

  const noCookie = await call(env, "POST", "/api/auth/logout");
  assert.equal(noCookie.status, 200, "无 Cookie 登出也是幂等 200");
});

test("改资料：昵称与简介可改；超长昵称 400；未登录 401", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);
  const ok = await call(env, "PATCH", "/api/account/profile", {
    cookie,
    json: { nickname: "新名字", bio: "你好世界" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.nickname, "新名字");
  assert.equal(ok.data.user.bio, "你好世界");

  const bad = await call(env, "PATCH", "/api/account/profile", {
    cookie,
    json: { nickname: "x".repeat(21) },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.field, "nickname");

  const anon = await call(env, "PATCH", "/api/account/profile", {
    json: { nickname: "谁" },
  });
  assert.equal(anon.status, 401);
});

test("头像：JSON 选预设返回 /brand/avatars/<id>.webp；非法预设 400", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);
  const ok = await call(env, "POST", "/api/account/avatar", {
    cookie,
    json: { avatar_preset_id: "bauhaus" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.avatar_url, "/brand/avatars/bauhaus.webp");

  const bad = await call(env, "POST", "/api/account/avatar", {
    cookie,
    json: { avatar_preset_id: "../etc" },
  });
  assert.equal(bad.status, 400);
});

test("头像上传：PNG 魔数通过存 data URL；文本文件 400；超 2MB 413", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);

  // 1x1 PNG 的真实文件头（魔数 + 最小结构即可，worker 只验魔数）。
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const form = new FormData();
  form.append("file", new Blob([pngBytes], { type: "image/png" }), "avatar.png");
  const ok = await call(env, "POST", "/api/account/avatar", { cookie, form });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.user.avatar_url.startsWith("data:image/png;base64,"));

  // 扩展名是 .png 但内容是文本：魔数校验必须拦下。
  const fake = new FormData();
  fake.append("file", new Blob(["hello world, not an image"], { type: "image/png" }), "evil.png");
  const bad = await call(env, "POST", "/api/account/avatar", { cookie, form: fake });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, "invalid_image");

  const big = new FormData();
  big.append("file", new Blob([new Uint8Array(2 * 1024 * 1024 + 1)]), "big.png");
  const tooBig = await call(env, "POST", "/api/account/avatar", { cookie, form: big });
  assert.equal(tooBig.status, 413);
});

test("改密码：当前密码错 401；成功后旧密码失效、新密码可用、其他会话被吊销", async () => {
  const env = freshEnv();
  const reg = await register(env, { email: "pw@example.com" });
  const cookieA = cookieOf(reg);
  const loginB = await call(env, "POST", "/api/auth/login", {
    json: { email: "pw@example.com", password: "password123" },
  });
  const cookieB = cookieOf(loginB);
  assert.notEqual(cookieA, cookieB);

  const wrong = await call(env, "POST", "/api/account/password", {
    cookie: cookieA,
    json: {
      current_password: "nope-nope-nope",
      new_password: "newpassword123",
      new_password_confirm: "newpassword123",
    },
  });
  assert.equal(wrong.status, 401);

  const ok = await call(env, "POST", "/api/account/password", {
    cookie: cookieA,
    json: {
      current_password: "password123",
      new_password: "newpassword123",
      new_password_confirm: "newpassword123",
    },
  });
  assert.equal(ok.status, 200);

  // 当前会话保留，其他会话吊销
  assert.equal((await call(env, "GET", "/api/auth/me", { cookie: cookieA })).status, 200);
  assert.equal((await call(env, "GET", "/api/auth/me", { cookie: cookieB })).status, 401);

  const oldLogin = await call(env, "POST", "/api/auth/login", {
    json: { email: "pw@example.com", password: "password123" },
  });
  assert.equal(oldLogin.status, 401);
  const newLogin = await call(env, "POST", "/api/auth/login", {
    json: { email: "pw@example.com", password: "newpassword123" },
  });
  assert.equal(newLogin.status, 200);
});

test("管理员列表：未登录 401；普通用户 403；admin 200 且不含 password_hash", async () => {
  const env = freshEnv();
  const anon = await call(env, "GET", "/api/admin/users");
  assert.equal(anon.status, 401);

  const reg = await register(env);
  const userCookie = cookieOf(reg);
  const forbidden = await call(env, "GET", "/api/admin/users", { cookie: userCookie });
  assert.equal(forbidden.status, 403);

  // 直接把该用户提为 admin（模拟运维笔记里的 UPDATE 命令）
  const row = [...env.DB.users.values()].find((u) => u.id === reg.data.user.id);
  row.role = "admin";
  const ok = await call(env, "GET", "/api/admin/users?page=1&limit=20", { cookie: userCookie });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.total >= 2, "至少有官方账号 + 该用户");
  assert.ok(Array.isArray(ok.data.users));
  assert.ok(!ok.text.includes("password_hash"));
  assert.ok(!ok.text.includes("pbkdf2$"));
  const adminEntry = ok.data.users.find((u) => u.id === reg.data.user.id);
  assert.equal(adminEntry.role, "admin");
  assert.equal(adminEntry.email, reg.data.user.email);
});

test("官方账号：首次请求后自动种子入库，role=official，哈希格式正确", async () => {
  const env = freshEnv();
  assert.equal(env.DB.users.size, 0);
  await call(env, "GET", "/api/auth/me", { cookie: "aglaia_session=x" });
  const official = [...env.DB.users.values()].find((u) => u.email === OFFICIAL_EMAIL);
  assert.ok(official, "官方账号应由懒迁移种子插入");
  assert.equal(official.role, "official");
  assert.equal(official.nickname, "阿格莱亚");
  assert.equal(official.avatar_preset_id, "official");
  assert.match(official.password_hash, /^pbkdf2\$100000\$/);
  assert.equal(official.password_hash, OFFICIAL_PASSWORD_HASH);
  assert.equal(await verifyPassword("definitely-not-the-password", official.password_hash), false);

  // 第二次迁移不重复插入
  __resetMigrationForTests();
  await call(env, "GET", "/api/auth/me", { cookie: "aglaia_session=x" });
  const count = [...env.DB.users.values()].filter((u) => u.email === OFFICIAL_EMAIL).length;
  assert.equal(count, 1);
});

test("速率限制：同一 IP 第 11 次登录尝试返回 429", async () => {
  const env = freshEnv();
  const ip = "10.99.99.99";
  let last;
  for (let i = 0; i < 11; i++) {
    last = await call(env, "POST", "/api/auth/login", {
      ip,
      json: { email: "ghost@example.com", password: "x".repeat(8) },
    });
  }
  assert.equal(last.status, 429);
  assert.equal(last.data.error, "too_many_requests");
});

test("无 D1 绑定：注册/登录返回 503 db_unavailable；无 Cookie 的 me 仍是 401", async () => {
  __resetMigrationForTests();
  const env = {}; // 没有 DB 绑定
  const reg = await call(env, "POST", "/api/auth/register", {
    json: {
      nickname: "谁",
      email: "a@b.com",
      password: "password123",
      password_confirm: "password123",
    },
  });
  assert.equal(reg.status, 503);
  assert.equal(reg.data.error, "db_unavailable");

  const login = await call(env, "POST", "/api/auth/login", {
    json: { email: "a@b.com", password: "password123" },
  });
  assert.equal(login.status, 503);

  const meAnon = await call(env, "GET", "/api/auth/me");
  assert.equal(meAnon.status, 401, "无 Cookie 时无需查库即可判 401");

  const meWithCookie = await call(env, "GET", "/api/auth/me", {
    cookie: "aglaia_session=x",
  });
  assert.equal(meWithCookie.status, 503, "有 Cookie 但无库时只能报 503");
});

test("未知 API 路由 404；非 /api/* 路径无 ASSETS 时 404", async () => {
  const env = freshEnv();
  const unknown = await call(env, "GET", "/api/nope");
  assert.equal(unknown.status, 404);
  const page = await call(env, "GET", "/library");
  assert.equal(page.status, 404);
});

test("PBKDF2：同一密码每次哈希不同（salt 独立），验证往返正确", async () => {
  const { hashPassword } = await import("../src/crypto.js");
  const h1 = await hashPassword("same-password");
  const h2 = await hashPassword("same-password");
  assert.notEqual(h1, h2, "salt 不同，哈希必须不同");
  assert.equal(await verifyPassword("same-password", h1), true);
  assert.equal(await verifyPassword("same-password", h2), true);
  assert.equal(await verifyPassword("other-password", h1), false);
  assert.equal(await verifyPassword("same-password", "garbage"), false);
});


test("社区：两名用户可发布作品、讨论、互动、关注并通过私信往返", async () => {
  const env = freshEnv();
  const regA = await register(env, { nickname: "创作者甲", email: "creator-a@example.com" });
  const regB = await register(env, { nickname: "创作者乙", email: "creator-b@example.com" });
  const cookieA = cookieOf(regA);
  const cookieB = cookieOf(regB);
  const userA = regA.data.user.id;
  const userB = regB.data.user.id;

  const anonymousWrite = await call(env, "POST", "/api/community/posts", { form: new FormData() });
  assert.equal(anonymousWrite.status, 401);

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const workForm = new FormData();
  workForm.append("kind", "work");
  workForm.append("title", "层级动效实验");
  workForm.append("body", "记录页面之间的空间关系和交互参数。");
  workForm.append("tags", "动效, UI/UX");
  workForm.append("file", new Blob([pngBytes], { type: "image/png" }), "work.png");
  const work = await call(env, "POST", "/api/community/posts", { cookie: cookieA, form: workForm });
  assert.equal(work.status, 201, JSON.stringify(work.data));
  assert.equal(work.data.post.kind, "work");
  assert.equal(work.data.post.author?.id, userA, JSON.stringify(work.data));
  assert.equal(work.data.post.author.email, undefined, "社区公开作者资料不得泄露注册邮箱");
  assert.ok(work.data.post.image_url.startsWith("data:image/png;base64,"));
  assert.deepEqual(work.data.post.tags, ["动效", "UI/UX"]);
  const postId = work.data.post.id;

  const discussionForm = new FormData();
  discussionForm.append("kind", "discussion");
  discussionForm.append("title", "怎样评审 AI 界面？");
  discussionForm.append("body", "除了视觉效果，还应该看哪些交互指标？");
  const discussion = await call(env, "POST", "/api/community/posts", { cookie: cookieB, form: discussionForm });
  assert.equal(discussion.status, 201);
  assert.equal(discussion.data.post.image_url, "");

  const feed = await call(env, "GET", "/api/community/feed?kind=all");
  assert.equal(feed.status, 200);
  assert.equal(feed.data.total, 2);
  assert.equal(feed.data.posts[0].liked, false);
  const people = await call(env, "GET", "/api/community/people");
  assert.equal(people.status, 200);
  assert.ok(people.data.people.every((person) => person.email === undefined), "找人列表不得公开注册邮箱");

  const like = await call(env, "POST", `/api/community/posts/${postId}/like`, { cookie: cookieB });
  assert.equal(like.status, 200);
  assert.equal(like.data.post.like_count, 1);
  assert.equal(like.data.post.liked, true);
  const unlike = await call(env, "POST", `/api/community/posts/${postId}/like`, { cookie: cookieB });
  assert.equal(unlike.data.post.like_count, 0);
  const favorite = await call(env, "POST", `/api/community/posts/${postId}/favorite`, { cookie: cookieB });
  assert.equal(favorite.data.post.favorited, true);
  const comment = await call(env, "POST", `/api/community/posts/${postId}/comments`, { cookie: cookieB, json: { body: "这个方法很有帮助。" } });
  assert.equal(comment.status, 201);
  assert.equal(comment.data.post.comments[0].author.id, userB);

  const follow = await call(env, "POST", `/api/community/users/${userA}/follow`, { cookie: cookieB });
  assert.equal(follow.status, 200);
  assert.equal(follow.data.following, true);
  assert.equal(follow.data.person.follower_count, 1);
  const selfFollow = await call(env, "POST", `/api/community/users/${userA}/follow`, { cookie: cookieA });
  assert.equal(selfFollow.status, 400);

  const activityA = await call(env, "GET", "/api/account/activity", { cookie: cookieA });
  assert.equal(activityA.status, 200);
  assert.equal(activityA.data.posts.length, 1);
  assert.equal(activityA.data.followers[0].id, userB);
  const activityB = await call(env, "GET", "/api/account/activity", { cookie: cookieB });
  assert.equal(activityB.data.favorites.length, 1);
  assert.equal(activityB.data.following[0].id, userA);

  const opened = await call(env, "POST", "/api/community/conversations", { cookie: cookieA, json: { user_id: userB } });
  assert.equal(opened.status, 201);
  const conversationId = opened.data.conversation.id;
  assert.equal(opened.data.conversation.other_user.id, userB);
  assert.equal(opened.data.conversation.other_user.email, undefined, "私信对象公开资料不得泄露注册邮箱");
  const duplicate = await call(env, "POST", "/api/community/conversations", { cookie: cookieA, json: { user_id: userB } });
  assert.equal(duplicate.data.conversation.id, conversationId, "同一对用户应复用会话");

  const sent = await call(env, "POST", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieA, json: { body: "你好，想交流一下动效。" } });
  assert.equal(sent.status, 201);
  assert.equal(sent.data.messages.length, 1);
  const conversationsB = await call(env, "GET", "/api/community/conversations", { cookie: cookieB });
  assert.equal(conversationsB.data.conversations[0].unread_count, 1);
  const readB = await call(env, "GET", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieB });
  assert.equal(readB.status, 200);
  assert.equal(readB.data.messages[0].body, "你好，想交流一下动效。");
  const afterRead = await call(env, "GET", "/api/community/conversations", { cookie: cookieB });
  assert.equal(afterRead.data.conversations[0].unread_count, 0);
  const reply = await call(env, "POST", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieB, json: { body: "可以，我把制作方法发给你。" } });
  assert.equal(reply.status, 201);
  assert.equal(reply.data.messages.length, 2);
  const readA = await call(env, "GET", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieA });
  assert.equal(readA.data.messages[1].body, "可以，我把制作方法发给你。");

  const regC = await register(env, { nickname: "局外人", email: "creator-c@example.com" });
  const outsider = await call(env, "GET", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieOf(regC) });
  assert.equal(outsider.status, 404, "非会话成员不能读取私信");
  const outsiderSend = await call(env, "POST", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieOf(regC), json: { body: "越权消息" } });
  assert.equal(outsiderSend.status, 404);
  const anonymousMessages = await call(env, "GET", `/api/community/conversations/${conversationId}/messages`);
  assert.equal(anonymousMessages.status, 401);
});

test("跨源写请求被拒绝，同源与无 Origin 的服务端请求不受误伤", async () => {
  const env = freshEnv();
  const cross = await call(env, "POST", "/api/auth/login", {
    headers: { Origin: "https://evil.example" },
    json: { email: "ghost@example.com", password: "wrongpassword" },
  });
  assert.equal(cross.status, 403);
  assert.equal(cross.data.error, "forbidden_origin");

  const same = await call(env, "POST", "/api/auth/login", {
    headers: { Origin: "https://aglaia.design" },
    json: { email: "ghost@example.com", password: "wrongpassword" },
  });
  assert.equal(same.status, 401);
  const server = await call(env, "POST", "/api/auth/login", {
    json: { email: "ghost@example.com", password: "wrongpassword" },
  });
  assert.equal(server.status, 401);
});

test("声明超大的请求体在读取业务数据前返回 413", async () => {
  const env = freshEnv();
  const res = await call(env, "POST", "/api/auth/register", {
    headers: { "Content-Length": String(7 * 1024 * 1024) },
    json: {},
  });
  assert.equal(res.status, 413);
  assert.equal(res.data.error, "payload_too_large");
});

test("登录限流在新 Worker isolate 中仍然生效", async () => {
  const env = freshEnv();
  const ip = "10.88.77.66";
  for (let i = 0; i < 10; i++) {
    await call(env, "POST", "/api/auth/login", {
      ip,
      json: { email: "ghost@example.com", password: "wrongpassword" },
    });
  }
  const nextIsolate = (await import(`../src/index.js?isolate=${Date.now()}`)).default;
  const req = new Request("https://aglaia.design/api/auth/login", {
    method: "POST",
    headers: { "CF-Connecting-IP": ip, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "ghost@example.com", password: "wrongpassword" }),
  });
  const res = await nextIsolate.fetch(req, env);
  assert.equal(res.status, 429);
});

test("绑定 R2 后头像写对象存储而不是 D1 base64", async () => {
  const env = freshEnv();
  const writes = [];
  env.IMAGES = {
    async put(key, bytes, options) {
      writes.push({ key, bytes, options });
      return { key };
    },
  };
  const reg = await register(env);
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const form = new FormData();
  form.append("file", new Blob([pngBytes], { type: "image/png" }), "avatar.png");
  const res = await call(env, "POST", "/api/account/avatar", { cookie: cookieOf(reg), form });
  assert.equal(res.status, 200);
  assert.equal(writes.length, 1);
  assert.match(writes[0].key, /^avatars\//);
  assert.match(res.data.user.avatar_url, /^\/media\/avatars\//);
  assert.ok(!res.data.user.avatar_url.startsWith("data:"));
});

test("社区输入校验：缺图作品、伪造图片、空评论与空消息均被拒绝", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);
  const missing = new FormData();
  missing.append("kind", "work");
  missing.append("title", "缺少图片");
  missing.append("body", "这条作品没有附图。");
  const noImage = await call(env, "POST", "/api/community/posts", { cookie, form: missing });
  assert.equal(noImage.status, 400);
  assert.equal(noImage.data.field, "file");

  const fake = new FormData();
  fake.append("kind", "work");
  fake.append("title", "伪造图片");
  fake.append("body", "扩展名不能代替文件检查。");
  fake.append("file", new Blob(["not an image"], { type: "image/png" }), "fake.png");
  const badImage = await call(env, "POST", "/api/community/posts", { cookie, form: fake });
  assert.equal(badImage.status, 400);
  assert.equal(badImage.data.error, "invalid_image");

  const form = new FormData();
  form.append("kind", "discussion");
  form.append("title", "有效讨论");
  form.append("body", "用于检查空评论与空消息。");
  const post = await call(env, "POST", "/api/community/posts", { cookie, form });
  const emptyComment = await call(env, "POST", `/api/community/posts/${post.data.post.id}/comments`, { cookie, json: { body: "   " } });
  assert.equal(emptyComment.status, 400);
  const official = [...env.DB.users.values()].find((u) => u.role === "official");
  const conversation = await call(env, "POST", "/api/community/conversations", { cookie, json: { user_id: official.id } });
  const emptyMessage = await call(env, "POST", `/api/community/conversations/${conversation.data.conversation.id}/messages`, { cookie, json: { body: "" } });
  assert.equal(emptyMessage.status, 400);
});


test("社区分页：总数稳定，页大小有界，第二页可继续读取", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);
  for (let i = 1; i <= 3; i++) {
    const form = new FormData();
    form.append("kind", "discussion");
    form.append("title", `分页讨论 ${i}`);
    form.append("body", `第 ${i} 条用于验证分页。`);
    assert.equal((await call(env, "POST", "/api/community/posts", { cookie, form })).status, 201);
  }
  const first = await call(env, "GET", "/api/community/feed?page=1&limit=2");
  assert.equal(first.status, 200, first.text);
  assert.equal(first.data.total, 3);
  assert.equal(first.data.page, 1);
  assert.equal(first.data.limit, 2);
  assert.equal(first.data.posts.length, 2);
  const second = await call(env, "GET", "/api/community/feed?page=2&limit=2");
  assert.equal(second.data.posts.length, 1);
  assert.notEqual(first.data.posts[0].id, second.data.posts[0].id);
  const bounded = await call(env, "GET", "/api/community/feed?limit=999");
  assert.equal(bounded.data.limit, 50);
  const people = await call(env, "GET", "/api/community/people?page=1&limit=1");
  assert.equal(people.data.people.length, 1);
  assert.equal(people.data.limit, 1);
  assert.ok(people.data.total >= 2);
});

test("账号导出与注销：导出本人数据，密码确认后删除内容并吊销会话", async () => {
  const env = freshEnv();
  const reg = await register(env, { email: "delete-me@example.com" });
  const cookie = cookieOf(reg);
  const form = new FormData();
  form.append("kind", "discussion");
  form.append("title", "账号数据测试");
  form.append("body", "这条内容应出现在导出中，并在注销后删除。");
  const post = await call(env, "POST", "/api/community/posts", { cookie, form });
  const exported = await call(env, "GET", "/api/account/export", { cookie });
  assert.equal(exported.status, 200, exported.text);
  assert.equal(exported.data.user.id, reg.data.user.id);
  assert.equal(exported.data.posts.length, 1);
  assert.equal(exported.data.posts[0].id, post.data.post.id);
  assert.ok(!exported.text.includes("password_hash"));
  assert.ok(!exported.text.includes("password123"));
  const wrong = await call(env, "POST", "/api/account/delete", { cookie, json: { current_password: "wrong-password" } });
  assert.equal(wrong.status, 401);
  assert.equal(env.DB.users.has(reg.data.user.id), true);
  const deleted = await call(env, "POST", "/api/account/delete", { cookie, json: { current_password: "password123" } });
  assert.equal(deleted.status, 200, deleted.text);
  assert.match(deleted.headers.get("Set-Cookie") || "", /Max-Age=0/);
  assert.equal(env.DB.users.has(reg.data.user.id), false);
  assert.equal(env.DB.posts.has(post.data.post.id), false);
  assert.equal((await call(env, "GET", "/api/auth/me", { cookie })).status, 401);
});

test("社区举报：登录用户可举报帖子，目标与理由均校验", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const cookie = cookieOf(reg);
  const form = new FormData();
  form.append("kind", "discussion");
  form.append("title", "待举报内容");
  form.append("body", "用于验证社区治理入口。");
  const post = await call(env, "POST", "/api/community/posts", { cookie, form });
  const invalid = await call(env, "POST", "/api/community/reports", { cookie, json: { target_type: "post", target_id: post.data.post.id, reason: "x" } });
  assert.equal(invalid.status, 400);
  const anonymous = await call(env, "POST", "/api/community/reports", { json: { target_type: "post", target_id: post.data.post.id, reason: "垃圾信息与恶意提交" } });
  assert.equal(anonymous.status, 401);
  const reported = await call(env, "POST", "/api/community/reports", { cookie, json: { target_type: "post", target_id: post.data.post.id, reason: "垃圾信息与恶意提交" } });
  assert.equal(reported.status, 201, reported.text);
  assert.equal(reported.data.ok, true);
  assert.equal(env.DB.reports.size, 1);
});

test("双向拉黑：任一方拉黑后都不能新开会话或发送消息，解除后恢复", async () => {
  const env = freshEnv();
  const regA = await register(env, { email: "block-a@example.com" });
  const regB = await register(env, { email: "block-b@example.com" });
  const cookieA = cookieOf(regA);
  const cookieB = cookieOf(regB);
  const opened = await call(env, "POST", "/api/community/conversations", { cookie: cookieA, json: { user_id: regB.data.user.id } });
  const conversationId = opened.data.conversation.id;
  const blocked = await call(env, "POST", `/api/community/users/${regB.data.user.id}/block`, { cookie: cookieA });
  assert.equal(blocked.status, 200, blocked.text);
  assert.equal(blocked.data.blocked, true);
  const sendA = await call(env, "POST", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieA, json: { body: "不应送达" } });
  const sendB = await call(env, "POST", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieB, json: { body: "也不应送达" } });
  assert.equal(sendA.status, 403);
  assert.equal(sendB.status, 403);
  const reopened = await call(env, "POST", "/api/community/conversations", { cookie: cookieB, json: { user_id: regA.data.user.id } });
  assert.equal(reopened.status, 403);
  const unblocked = await call(env, "POST", `/api/community/users/${regB.data.user.id}/block`, { cookie: cookieA });
  assert.equal(unblocked.data.blocked, false);
  assert.equal((await call(env, "POST", `/api/community/conversations/${conversationId}/messages`, { cookie: cookieB, json: { body: "解除后可以交流" } })).status, 201);
});

test("私信分页：消息总数与页信息完整，单页数量受限", async () => {
  const env = freshEnv();
  const reg = await register(env);
  const official = [...env.DB.users.values()].find((u) => u.role === "official");
  const opened = await call(env, "POST", "/api/community/conversations", { cookie: cookieOf(reg), json: { user_id: official.id } });
  const id = opened.data.conversation.id;
  for (const body of ["第一条消息", "第二条消息"]) {
    assert.equal((await call(env, "POST", `/api/community/conversations/${id}/messages`, { cookie: cookieOf(reg), json: { body } })).status, 201);
  }
  const page = await call(env, "GET", `/api/community/conversations/${id}/messages?page=1&limit=1`, { cookie: cookieOf(reg) });
  assert.equal(page.status, 200, page.text);
  assert.equal(page.data.total, 2);
  assert.equal(page.data.page, 1);
  assert.equal(page.data.limit, 1);
  assert.equal(page.data.messages.length, 1);
});

test("生产 HTTP 请求以 308 跳转 HTTPS，API 响应带安全头", async () => {
  const env = freshEnv();
  const insecure = await worker.fetch(new Request("http://aglaia.design/pick?style=swiss-style"), env);
  assert.equal(insecure.status, 308);
  assert.equal(insecure.headers.get("Location"), "https://aglaia.design/pick?style=swiss-style");

  const local = await worker.fetch(new Request("http://localhost:7103/api/auth/me"), env);
  assert.equal(local.status, 401, "本地 HTTP 预览不应被跳转");
  assert.equal(local.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(local.headers.get("X-Frame-Options"), "DENY");
  assert.match(local.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.match(local.headers.get("Content-Security-Policy"), /script-src 'self' 'unsafe-inline' https:\/\/static\.cloudflareinsights\.com/);
  assert.match(local.headers.get("Content-Security-Policy"), /connect-src 'self'/);

  const secure = await call(env, "GET", "/api/auth/me");
  assert.equal(secure.headers.get("Strict-Transport-Security"), "max-age=31536000; includeSubDomains");
  assert.equal(secure.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
});

test("静态资源响应头不可变时仍返回页面并添加安全头", async () => {
  const env = freshEnv();
  const html = "<!doctype html><title>Aglaia</title>";
  const assetResponse = new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
  Object.defineProperty(assetResponse.headers, "set", {
    value() { throw new TypeError("Can't modify immutable headers."); },
  });
  env.ASSETS = { fetch: async () => assetResponse };

  const response = await worker.fetch(new Request("https://aglaia.design/"), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), html);
  assert.equal(response.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("X-Frame-Options"), "DENY");
});


const GENERATION_INPUT = {
  brand: "Northstar",
  industry: "SaaS/生产力",
  audience: "独立开发者",
  language: "中文",
  style: "minimalism",
  color: "#5e6ad2",
  need: "制作一个产品官网，包含功能介绍和注册入口。",
  content: "Northstar 帮助独立开发者整理发布计划。",
};

async function ownerSession(env) {
  const registered = await register(env, { email: "tartarusxie@gmail.com", nickname: "站长" });
  env.DB.users.get(registered.data.user.id).role = "admin";
  return { cookie: cookieOf(registered), user: registered.data.user };
}

const VALID_SITE = ["index.html", "services.html", "about.html", "contact.html"].map((path) =>
  `===FILE: ${path}===\n<!doctype html><html lang='zh-CN'><head><title>Northstar ${path}</title><style>a{transition:color 160ms ease}@media (prefers-reduced-motion: reduce){*{transition:none}}</style></head><body><nav><a href="index.html">首页</a><a href="services.html">服务</a><a href="about.html">关于</a><a href="contact.html">联系</a></nav><main><h1>Northstar</h1></main></body></html>`).join("\n");
function modelResponse(content = VALID_SITE) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 80 } }), {
    status: 200, headers: { "Content-Type": "application/json" },
  });
}

async function uploadAsset(env, cookie, filename, bytes, kind = "document") {
  return call(env, "POST", `/api/studio/assets/upload?kind=${kind}`, {
    cookie,
    raw: bytes,
    headers: { "X-Aglaia-Filename": encodeURIComponent(filename), "Content-Type": "application/octet-stream" },
  });
}

function configureOssDouble(env) {
  Object.assign(env, {
    OSS_ACCESS_KEY_ID: "oss-test-access-id",
    OSS_ACCESS_KEY_SECRET: "oss-test-access-secret",
    OSS_BUCKET: "aglaia-private-test",
    OSS_ENDPOINT: "oss-ap-southeast-1.aliyuncs.com",
  });
  const objects = new Map();
  const requests = [];
  env.OSS_FETCH = async (url, init = {}) => {
    const method = init.method || "GET";
    const key = decodeURIComponent(new URL(url).pathname.slice(1));
    const headers = new Headers(init.headers);
    requests.push({ url, method, key, headers });
    if (method === "PUT") {
      const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
      objects.set(key, { bytes, contentType: headers.get("Content-Type") || "application/octet-stream" });
      return new Response(null, { status: 200, headers: { ETag: `"${objects.size}"` } });
    }
    if (method === "GET") {
      const object = objects.get(key);
      if (!object) return new Response("NoSuchKey", { status: 404 });
      return new Response(object.bytes, { status: 200, headers: { "Content-Type": object.contentType, ETag: '"oss-test-etag"' } });
    }
    if (method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response("unexpected method", { status: 400 });
  };
  return { objects, requests };
}

function configureS3Double(env) {
  Object.assign(env, {
    S3_ACCESS_KEY_ID: "s3-test-access-id",
    S3_ACCESS_KEY_SECRET: "s3-test-access-secret",
    S3_BUCKET: "aglaia-private-test",
    S3_ENDPOINT: "https://storage.aglaia.example",
    S3_REGION: "garage",
  });
  const objects = new Map();
  const requests = [];
  env.S3_FETCH = async (url, init = {}) => {
    const method = init.method || "GET";
    const key = decodeURIComponent(new URL(url).pathname.slice("/aglaia-private-test/".length));
    const headers = new Headers(init.headers);
    requests.push({ url, method, key, headers });
    if (method === "PUT") {
      const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
      objects.set(key, { bytes, contentType: headers.get("Content-Type") || "application/octet-stream" });
      return new Response(null, { status: 200, headers: { ETag: '"s3-test-etag"' } });
    }
    if (method === "GET") {
      const object = objects.get(key);
      if (!object) return new Response("NoSuchKey", { status: 404 });
      return new Response(object.bytes, { status: 200, headers: { "Content-Type": object.contentType, ETag: '"s3-test-etag"' } });
    }
    if (method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response("unexpected method", { status: 400 });
  };
  return { objects, requests };
}

function tinyPdf(text = "Hello Aglaia") {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return strToU8(pdf);
}

test("工作台：匿名不可访问，未配置模型时明确不可用", async () => {
  const env = freshEnv();
  assert.equal((await call(env, "GET", "/api/studio/status")).status, 401);
  const reg = await register(env);
  const status = await call(env, "GET", "/api/studio/status", { cookie: cookieOf(reg) });
  assert.equal(status.status, 200, status.text);
  assert.equal(status.data.generation_available, false);
  assert.equal(status.data.storage_available, false);
  assert.equal(status.data.storage_provider, "none");
  assert.equal(status.data.owner, false);
  const created = await call(env, "POST", "/api/studio/generations", { cookie: cookieOf(reg), json: GENERATION_INPUT });
  assert.equal(created.status, 503);
  assert.equal(created.data.error, "generation_unavailable");
});

test("OSS 配置：缺项或非常规 Endpoint 不得启用存储", async () => {
  const partial = freshEnv();
  Object.assign(partial, { OSS_BUCKET: "aglaia-private-test", OSS_ACCESS_KEY_ID: "id-only" });
  const partialUser = await register(partial);
  const partialStatus = await call(partial, "GET", "/api/studio/status", { cookie: cookieOf(partialUser) });
  assert.equal(partialStatus.data.storage_available, false);
  assert.equal(partialStatus.data.storage_provider, "none");
  assert.equal((await uploadAsset(partial, cookieOf(partialUser), "facts.txt", strToU8("正文"))).status, 503);

  const unsafe = freshEnv();
  Object.assign(unsafe, {
    OSS_ACCESS_KEY_ID: "oss-test-access-id", OSS_ACCESS_KEY_SECRET: "oss-test-access-secret",
    OSS_BUCKET: "aglaia-private-test", OSS_ENDPOINT: "attacker.example.com",
  });
  const unsafeUser = await register(unsafe);
  const unsafeStatus = await call(unsafe, "GET", "/api/studio/status", { cookie: cookieOf(unsafeUser) });
  assert.equal(unsafeStatus.data.storage_available, false, "不得向任意 Endpoint 发送 OSS 密钥签名");

  const noSigningSecret = freshEnv();
  configureOssDouble(noSigningSecret);
  delete noSigningSecret.LLM_CONFIG_ENCRYPTION_KEY;
  const noSigningUser = await register(noSigningSecret);
  const noSigningStatus = await call(noSigningSecret, "GET", "/api/studio/status", { cookie: cookieOf(noSigningUser) });
  assert.equal(noSigningStatus.data.storage_available, false, "缺少图片签名密钥时不得误报素材可用");
  assert.equal((await uploadAsset(noSigningSecret, cookieOf(noSigningUser), "facts.txt", strToU8("正文"))).status, 503);
});

test("OSS 素材：私有加密上传、签名读取与删除无需 R2", async () => {
  const env = freshEnv();
  const oss = configureOssDouble(env);
  const owner = await ownerSession(env);
  const status = await call(env, "GET", "/api/studio/status", { cookie: owner.cookie });
  assert.equal(status.data.storage_available, true);
  assert.equal(status.data.storage_provider, "oss");
  assert.equal(env.IMAGES, undefined);

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(24)]);
  const uploaded = await uploadAsset(env, owner.cookie, "oss.png", png, "image");
  assert.equal(uploaded.status, 201, uploaded.text);
  assert.equal(oss.objects.size, 1);
  const put = oss.requests.find((request) => request.method === "PUT");
  assert.ok(put.url.startsWith("https://aglaia-private-test.oss-ap-southeast-1.aliyuncs.com/studio/"));
  assert.equal(put.headers.get("Content-Length"), String(png.byteLength));
  assert.equal(put.headers.get("x-oss-object-acl"), "private");
  assert.equal(put.headers.get("x-oss-server-side-encryption"), "AES256");
  assert.match(put.headers.get("Authorization"), /^OSS oss-test-access-id:/);
  assert.ok(!put.url.includes("oss-test-access-secret"));
  assert.ok(!uploaded.text.includes("oss-test-access-secret"));

  const signed = await call(env, "GET", uploaded.data.asset.url);
  assert.equal(signed.status, 200, signed.text);
  assert.equal(signed.headers.get("Content-Type"), "image/png");
  assert.equal(signed.headers.get("ETag"), '"oss-test-etag"');
  const removed = await call(env, "DELETE", `/api/studio/assets/${uploaded.data.asset.id}`, { cookie: owner.cookie });
  assert.equal(removed.status, 200, removed.text);
  assert.equal(oss.objects.size, 0);
});

test("S3 配置：缺项、HTTP 或嵌入凭据的 Endpoint 不得启用存储", async () => {
  for (const settings of [
    { S3_BUCKET: "aglaia-private-test", S3_ACCESS_KEY_ID: "id-only", S3_ENDPOINT: "https://storage.aglaia.example" },
    { S3_BUCKET: "aglaia-private-test", S3_ACCESS_KEY_ID: "id", S3_ACCESS_KEY_SECRET: "secret", S3_ENDPOINT: "http://storage.aglaia.example" },
    { S3_BUCKET: "aglaia-private-test", S3_ACCESS_KEY_ID: "id", S3_ACCESS_KEY_SECRET: "secret", S3_ENDPOINT: "https://user:pass@storage.aglaia.example" },
  ]) {
    const env = freshEnv();
    Object.assign(env, settings);
    const user = await register(env);
    const status = await call(env, "GET", "/api/studio/status", { cookie: cookieOf(user) });
    assert.equal(status.data.storage_available, false);
    assert.equal(status.data.storage_provider, "none");
    assert.equal((await uploadAsset(env, cookieOf(user), "facts.txt", strToU8("正文"))).status, 503);
  }
});

test("S3 默认 fetch 在 Workers 中保持合法的 globalThis 绑定", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async function () {
    if (this !== globalThis) throw new TypeError("Illegal invocation");
    called = true;
    return new Response(null, { status: 200, headers: { ETag: '"bound-fetch"' } });
  };
  try {
    const store = getObjectStore({
      S3_ACCESS_KEY_ID: "s3-test-access-id",
      S3_ACCESS_KEY_SECRET: "s3-test-access-secret",
      S3_BUCKET: "aglaia-private-test",
      S3_ENDPOINT: "https://storage.aglaia.example",
      S3_REGION: "garage",
    });
    const result = await store.put("studio/fetch-binding.txt", "binding", { httpMetadata: { contentType: "text/plain" } });
    assert.equal(result.etag, '"bound-fetch"');
    assert.equal(called, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("S3 素材：AWS4 私有上传、应用层签名读取与删除无需 R2", async () => {
  const env = freshEnv();
  const s3 = configureS3Double(env);
  const owner = await ownerSession(env);
  const status = await call(env, "GET", "/api/studio/status", { cookie: owner.cookie });
  assert.equal(status.data.storage_available, true);
  assert.equal(status.data.storage_provider, "s3");

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(24)]);
  const uploaded = await uploadAsset(env, owner.cookie, "s3.png", png, "image");
  assert.equal(uploaded.status, 201, uploaded.text);
  assert.equal(s3.objects.size, 1);
  const put = s3.requests.find((request) => request.method === "PUT");
  assert.ok(put.url.startsWith("https://storage.aglaia.example/aglaia-private-test/studio/"));
  assert.match(put.headers.get("Authorization"), /^AWS4-HMAC-SHA256 Credential=s3-test-access-id\/\d{8}\/garage\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/);
  assert.match(put.headers.get("x-amz-date"), /^\d{8}T\d{6}Z$/);
  assert.match(put.headers.get("x-amz-content-sha256"), /^[a-f0-9]{64}$/);
  assert.ok(!put.url.includes("s3-test-access-secret"));
  assert.ok(!uploaded.text.includes("s3-test-access-secret"));

  const signed = await call(env, "GET", uploaded.data.asset.url);
  assert.equal(signed.status, 200, signed.text);
  assert.equal(signed.headers.get("Content-Type"), "image/png");
  assert.equal(signed.headers.get("ETag"), '"s3-test-etag"');
  const removed = await call(env, "DELETE", `/api/studio/assets/${uploaded.data.asset.id}`, { cookie: owner.cookie });
  assert.equal(removed.status, 200, removed.text);
  assert.equal(s3.objects.size, 0);
});

test("站长权限：指定邮箱且 role=admin 才能读取或修改模型配置", async () => {
  const env = freshEnv();
  const regular = await register(env, { email: "regular@example.com" });
  const otherAdmin = await register(env, { email: "other-admin@example.com" });
  env.DB.users.get(otherAdmin.data.user.id).role = "admin";
  for (const cookie of [cookieOf(regular), cookieOf(otherAdmin)]) {
    assert.equal((await call(env, "GET", "/api/studio/admin/llm", { cookie })).status, 403);
    assert.equal((await call(env, "GET", "/api/studio/admin/overview", { cookie })).status, 403);
  }
  const owner = await ownerSession(env);
  const read = await call(env, "GET", "/api/studio/admin/llm", { cookie: owner.cookie });
  assert.equal(read.status, 200, read.text);
  assert.equal(read.data.settings.has_api_key, false);
  assert.equal(read.data.providers.length, 3);
  const saved = await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie,
    json: { provider: "openai", model: "gpt-4.1-mini", api_key: "sk-test-super-secret", enabled: true },
  });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.data.settings.enabled, true);
  assert.equal(saved.data.settings.has_api_key, true);
  assert.ok(!saved.text.includes("sk-test-super-secret"));
  const stored = JSON.parse(env.DB.siteSettings.get("llm").value_json);
  assert.ok(stored.api_key_encrypted.startsWith("v1."));
  assert.ok(!stored.api_key_encrypted.includes("sk-test-super-secret"));
  const retained = await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie, json: { provider: "openai", model: "gpt-4.1-mini", api_key: "", enabled: true },
  });
  assert.equal(retained.data.settings.has_api_key, true, "留空必须保留旧密钥");
});

test("DeepSeek 站长预设：使用当前官方默认模型并提供两个可选模型", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  const read = await call(env, "GET", "/api/studio/admin/llm", { cookie: owner.cookie });
  const deepseek = read.data.providers.find((item) => item.value === "deepseek");
  assert.equal(deepseek.base_url, "https://api.deepseek.com");
  assert.equal(deepseek.default_model, "deepseek-flash");
  assert.deepEqual(deepseek.models, ["deepseek-flash", "deepseek-v4-pro"]);
});

test("站长配置校验：无密钥不能启用，模型名与服务商必须合法", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  const noKey = await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "openai", model: "gpt-4.1-mini", enabled: true } });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.data.field, "api_key");
  const badProvider = await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "http://127.0.0.1", model: "x", api_key: "secret" } });
  assert.equal(badProvider.status, 400);
  assert.equal(badProvider.data.field, "provider");
  const badModel = await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "openai", model: "bad model", api_key: "secret" } });
  assert.equal(badModel.status, 400);
  assert.equal(badModel.data.field, "model");
});

test("智能简报：返回三个受控方向、完整五色角色和合法推荐 ID", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "brief-secret", enabled: true } });
  let payload;
  env.LLM_FETCH = async (_url, init) => {
    payload = JSON.parse(init.body);
    const directions = [
      ["direction-1", "冷静编辑", "minimalism", "linear-dark"],
      ["direction-2", "自然亲和", "mingei", "warm-natural"],
      ["direction-3", "年轻网格", "bauhaus", "young-pop"],
    ].map(([id, name, style, palette_id]) => ({ id, name, description: `${name}的版式说明`, reason: "符合品牌目标", style, palette_id }));
    return modelResponse(JSON.stringify({ brief: { industry: "宠物生活", audience: "年轻养猫人群", language: "中文", need: "制作宠物品牌官网" }, recommended_direction_id: "direction-2", directions }));
  };
  const response = await call(env, "POST", "/api/studio/briefs", { cookie: owner.cookie, json: { brand: "Mori", description: "为年轻养猫人群做一个天然猫粮品牌官网" } });
  assert.equal(response.status, 200, response.text);
  assert.equal(response.data.directions.length, 3);
  assert.equal(response.data.recommended_direction_id, "direction-2");
  assert.deepEqual(payload.response_format, { type: "json_object" });
  assert.deepEqual(payload.thinking, { type: "disabled" });
  for (const direction of response.data.directions) {
    assert.ok(STYLE_CATALOG_SAFE(direction.style));
    assert.ok(validPalette(direction.palette));
    assert.equal(direction.preview_type, "wireframe");
  }
  const direction = response.data.directions[1];
  const generated = await call(env, "POST", "/api/studio/generations", {
    cookie: owner.cookie,
    json: { ...response.data.brief, style: direction.style, color: direction.palette.accent, palette: direction.palette, palette_id: direction.palette_id, direction },
    headers: { "Idempotency-Key": "smart-direction-valid" },
  });
  assert.equal(generated.status, 202, generated.text);
  assert.equal(env.DB.generationRuns.get(generated.data.generation.id).input_json.includes("warm-natural"), true);
});

function STYLE_CATALOG_SAFE(style) {
  return ["minimalism", "mingei", "bauhaus"].includes(style);
}

test("智能简报：模型编造风格、任意 HEX 或非法推荐 ID 均被拒绝", async () => {
  for (const mutation of ["style", "palette", "recommendation"]) {
    const env = freshEnv();
    const owner = await ownerSession(env);
    await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "brief-secret", enabled: true } });
    env.LLM_FETCH = async () => {
      const directions = [1, 2, 3].map((n) => ({ id: `direction-${n}`, name: `方向${n}`, description: "完整说明", reason: "适配理由", style: "minimalism", palette_id: "warm-natural" }));
      const data = { brief: { industry: "宠物生活", audience: "年轻养猫人群", language: "中文", need: "品牌网站" }, recommended_direction_id: "direction-1", directions };
      if (mutation === "style") data.directions[0].style = "not-in-catalog";
      if (mutation === "palette") { delete data.directions[0].palette_id; data.directions[0].palette = { background: "#ffffff", text: "#ffffff" }; }
      if (mutation === "recommendation") data.recommended_direction_id = "direction-99";
      return modelResponse(JSON.stringify(data));
    };
    const response = await call(env, "POST", "/api/studio/briefs", { cookie: owner.cookie, json: { brand: "Mori", description: "天然猫粮品牌官网" } });
    assert.equal(response.status, 502, mutation);
    assert.equal(response.data.error, "brief_invalid");
  }
});

test("设计目录：全部正文与辅助文字达到 WCAG 对比度，伪造低对比组合不通过", () => {
  for (const palette of Object.values(PALETTES)) {
    assert.ok(contrastRatio(palette.background, palette.text) >= 4.5);
    assert.ok(contrastRatio(palette.background, palette.muted) >= 4.5);
  }
  assert.equal(validPalette({ background: "#ffffff", text: "#eeeeee", muted: "#dddddd", accent: "#ffffff", border: "#ffffff" }), false);
});

test("队列任务：连续提交返回 202、幂等去重且刷新后可读取", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "queue-secret", enabled: true } });
  const create = (key) => call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": key } });
  const first = await create("brief-submit-1");
  const duplicate = await create("brief-submit-1");
  const second = await create("brief-submit-2");
  assert.equal(first.status, 202, first.text);
  assert.equal(first.data.generation.status, "queued");
  assert.equal(duplicate.data.generation.id, first.data.generation.id);
  assert.equal(second.status, 202, second.text);
  assert.equal(env.GENERATION_QUEUE.messages.length, 2);
  assert.deepEqual(Object.keys(env.GENERATION_QUEUE.messages[0]).sort(), ["generation_id", "message_nonce"]);
  assert.ok(!JSON.stringify(env.GENERATION_QUEUE.messages).includes("Northstar"));
  const restored = await call(env, "GET", `/api/studio/generations/${first.data.generation.id}`, { cookie: owner.cookie });
  assert.equal(restored.data.generation.status, "queued");
  assert.equal(restored.data.generation.html, undefined);
});

test("生成引擎：真实阶段完成，修改提示包含父版本且不覆盖旧 HTML", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "engine-secret", enabled: true } });
  let generationObserved;
  env.LLM_FETCH = async (_url, init) => { generationObserved = JSON.parse(init.body); return modelResponse(); };
  const first = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "engine-parent" } });
  await drainQueue(env);
  const parent = env.DB.generationRuns.get(first.data.generation.id);
  assert.equal(parent.status, "succeeded");
  assert.equal(parent.stage, "completed");
  assert.match(generationObserved.messages[1].content, /完整、原创、可运行的多页网站/);
  assert.match(generationObserved.messages[1].content, /设计配方注入/);
  assert.match(generationObserved.messages[1].content, /动效必做清单/);
  assert.deepEqual(generationObserved.thinking, { type: "disabled" });
  const parentHtml = parent.html;
  let revisionObserved;
  env.LLM_FETCH = async (_url, init) => { revisionObserved = JSON.parse(init.body); return modelResponse(VALID_SITE.replace("</main>", "</main><footer>三列</footer>")); };
  const revision = await call(env, "POST", `/api/studio/generations/${parent.id}/revisions`, { cookie: owner.cookie, json: { instruction: "把页脚改成三列" }, headers: { "Idempotency-Key": "engine-revision" } });
  assert.equal(revision.status, 202, revision.text);
  await drainQueue(env);
  const child = env.DB.generationRuns.get(revision.data.generation.id);
  assert.match(revisionObserved.messages[1].content, /父版本全部文件/);
  assert.match(revisionObserved.messages[1].content, /把页脚改成三列/);
  assert.ok(revisionObserved.messages[1].content.includes(parentHtml));
  assert.equal(child.parent_id, parent.id);
  assert.equal(child.version, 2);
  assert.equal(env.DB.generationRuns.get(parent.id).html, parentHtml);
});

test("队列消费者：临时错误重试、永久错误 ack、重复消息不重复生成", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "consumer-secret", enabled: true } });
  env.LLM_FETCH = async () => new Response("busy", { status: 429 });
  const temporary = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "consumer-temp" } });
  const message = { body: env.GENERATION_QUEUE.messages.shift(), acked: false, retried: false, ack() { this.acked = true; }, retry() { this.retried = true; } };
  await queueConsumer.queue({ messages: [message] }, env);
  assert.equal(message.retried, true);
  assert.equal(env.DB.generationRuns.get(temporary.data.generation.id).stage, "queued");
  env.LLM_FETCH = async () => new Response("denied", { status: 401 });
  const permanent = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "consumer-permanent" } });
  const failedMessage = { body: env.GENERATION_QUEUE.messages.shift(), acked: false, retried: false, ack() { this.acked = true; }, retry() { this.retried = true; } };
  await queueConsumer.queue({ messages: [failedMessage] }, env);
  assert.equal(failedMessage.acked, true);
  assert.equal(failedMessage.retried, false);
  assert.equal(env.DB.generationRuns.get(permanent.data.generation.id).status, "failed");
  env.LLM_FETCH = async () => modelResponse();
  const succeeded = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "consumer-success" } });
  await drainQueue(env);
  let calls = 0;
  env.LLM_FETCH = async () => { calls++; return modelResponse(); };
  const duplicate = { body: { generation_id: succeeded.data.generation.id, message_nonce: "duplicate" }, acked: false, ack() { this.acked = true; }, retry() { throw new Error("不应重试"); } };
  await queueConsumer.queue({ messages: [duplicate] }, env);
  assert.equal(duplicate.acked, true);
  assert.equal(calls, 0);
});

test("远程队列执行：共享密钥调度、等待重试与永久失败确认", async () => {
  const originalFetch = globalThis.fetch;
  const observed = [];
  globalThis.fetch = async (_url, init) => {
    observed.push(init);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const env = { STUDIO_EXECUTION_URL: "https://aglaia.design/api/studio/internal/executions", STUDIO_EXECUTION_SECRET: "internal-test-secret" };
    const makeMessage = () => ({ body: { generation_id: "gen_remote-test" }, acked: false, retried: false, ack() { this.acked = true; }, retry() { this.retried = true; } });
    const success = makeMessage();
    await queueConsumer.queue({ messages: [success] }, env);
    assert.equal(success.acked, true);
    assert.equal(observed[0].headers.Authorization, "Bearer internal-test-secret");
    assert.equal(JSON.parse(observed[0].body).generation_id, "gen_remote-test");
    globalThis.fetch = async () => new Response(JSON.stringify({ deferred: true, attempts: 0 }), { status: 503 });
    const deferred = makeMessage();
    await queueConsumer.queue({ messages: [deferred] }, env);
    assert.equal(deferred.retried, true);
    assert.equal(deferred.acked, false);
    globalThis.fetch = async () => new Response(JSON.stringify({ permanent: true }), { status: 200 });
    const permanent = makeMessage();
    await queueConsumer.queue({ messages: [permanent] }, env);
    assert.equal(permanent.acked, true);
    assert.equal(permanent.retried, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("内部执行端点：拒绝匿名与错误密钥，合法调度可完成真实生成", async () => {
  const env = freshEnv();
  env.STUDIO_EXECUTION_SECRET = "pages-internal-secret";
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "internal-model-secret", enabled: true } });
  env.LLM_FETCH = async () => modelResponse();
  const created = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  env.GENERATION_QUEUE.messages.length = 0;
  const id = created.data.generation.id;
  assert.equal((await call(env, "POST", "/api/studio/internal/executions", { json: { generation_id: id } })).status, 401);
  assert.equal((await call(env, "POST", "/api/studio/internal/executions", { json: { generation_id: id }, headers: { Authorization: "Bearer wrong" } })).status, 401);
  const executed = await call(env, "POST", "/api/studio/internal/executions", { json: { generation_id: id }, headers: { Authorization: "Bearer pages-internal-secret" } });
  assert.equal(executed.status, 200, executed.text);
  assert.equal(executed.data.ok, true);
  assert.equal(env.DB.generationRuns.get(id).status, "succeeded");
  assert.ok(env.DB.generationRuns.get(id).html.includes("<html"));
  assert.ok(!executed.text.includes("internal-model-secret"));
});
test("站长队列：普通用户禁止、配置生效、暂停新任务且失败重试保留版本", async () => {
  const env = freshEnv();
  const regular = await register(env, { email: "queue-regular@example.com" });
  const denied = await call(env, "PUT", "/api/studio/admin/queue", { cookie: cookieOf(regular), json: { concurrency: 5, paused: false } });
  assert.equal(denied.status, 403);
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "queue-admin-secret", enabled: true } });
  const invalid = await call(env, "PUT", "/api/studio/admin/queue", { cookie: owner.cookie, json: { concurrency: 0, paused: false } });
  assert.equal(invalid.status, 400);
  const paused = await call(env, "PUT", "/api/studio/admin/queue", { cookie: owner.cookie, json: { concurrency: 5, paused: true } });
  assert.equal(paused.status, 200, paused.text);
  assert.deepEqual(paused.data.queue, { concurrency: 5, paused: true });
  const blocked = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  assert.equal(blocked.status, 503);
  assert.equal(blocked.data.error, "generation_queue_paused");
  await call(env, "PUT", "/api/studio/admin/queue", { cookie: owner.cookie, json: { concurrency: 5, paused: false } });
  env.LLM_FETCH = async () => new Response("denied", { status: 401 });
  const queued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "admin-retry-parent" } });
  const failed = await settleGeneration(env, queued, owner.cookie);
  const id = failed.data.generation.id;
  const version = failed.data.generation.version;
  assert.equal(failed.data.generation.status, "failed");
  assert.equal((await call(env, "POST", `/api/studio/admin/generations/${id}/retry`, { cookie: cookieOf(regular) })).status, 403);
  const retried = await call(env, "POST", `/api/studio/admin/generations/${id}/retry`, { cookie: owner.cookie });
  assert.equal(retried.status, 202, retried.text);
  assert.equal(retried.data.generation.id, id);
  assert.equal(retried.data.generation.version, version);
  assert.equal(retried.data.generation.status, "queued");
  const overview = await call(env, "GET", "/api/studio/admin/overview", { cookie: owner.cookie });
  assert.equal(overview.data.queue.concurrency, 5);
  assert.equal(overview.data.queue.paused, false);
  assert.equal(overview.data.queue.queued, 1);
  for (const metric of ["running", "failed", "succeeded", "average_wait_seconds", "average_generation_seconds", "rate_limit_errors", "timeout_errors", "truncation_errors"]) assert.ok(metric in overview.data.queue, metric);
  assert.ok(!overview.text.includes("queue-admin-secret"));
});

test("队列执行锁：同用户与全站并发都在原子认领处受限", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "queue-lock-secret", enabled: true } });
  await call(env, "PUT", "/api/studio/admin/queue", { cookie: owner.cookie, json: { concurrency: 1, paused: false } });
  const first = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "atomic-owner-1" } });
  const second = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "atomic-owner-2" } });
  const other = await register(env, { email: "atomic-other@example.com" });
  const third = await call(env, "POST", "/api/studio/generations", { cookie: cookieOf(other), json: GENERATION_INPUT, headers: { "Idempotency-Key": "atomic-other-1" } });
  let release;
  let calls = 0;
  env.LLM_FETCH = () => new Promise((resolve) => { calls++; release = () => resolve(modelResponse()); });
  const running = executeGeneration(env, first.data.generation.id);
  for (let i = 0; i < 50 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 1);
  await assert.rejects(executeGeneration(env, second.data.generation.id), (error) => error.message === "queue_deferred" && error.retryable === true);
  await assert.rejects(executeGeneration(env, third.data.generation.id), (error) => error.message === "queue_deferred" && error.retryable === true);
  assert.equal(calls, 1, "被锁拒绝的任务不得调用模型");
  assert.equal(env.DB.generationRuns.get(second.data.generation.id).stage, "queued");
  release();
  await running;
  env.LLM_FETCH = async () => modelResponse();
  await executeGeneration(env, second.data.generation.id);
  await executeGeneration(env, third.data.generation.id);
  assert.equal(env.DB.generationRuns.get(first.data.generation.id).status, "succeeded");
  assert.equal(env.DB.generationRuns.get(second.data.generation.id).status, "succeeded");
  assert.equal(env.DB.generationRuns.get(third.data.generation.id).status, "succeeded");
});

test("真实生成链路：Worker 携带密钥请求模型、提取完整 HTML、保存 token 用量", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "openai", model: "gpt-4.1-mini", api_key: "sk-server-only", enabled: true } });
  let observed;
  env.LLM_FETCH = async (url, init) => {
    observed = { url, init, payload: JSON.parse(init.body) };
    return modelResponse();
  };
  const queued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  const created = await settleGeneration(env, queued, owner.cookie);
  assert.equal(created.status, 200, created.text);
  assert.equal(created.data.generation.status, "succeeded");
  assert.match(created.data.generation.html, /^<!doctype html>/i);
  assert.ok(!created.data.generation.html.includes("```"));
  assert.equal(created.data.generation.usage.prompt_tokens, 120);
  assert.equal(created.data.generation.usage.completion_tokens, 80);
  assert.equal(observed.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(observed.init.headers.Authorization, "Bearer sk-server-only");
  assert.match(observed.payload.messages[1].content, /Northstar/);
  assert.ok(!created.text.includes("sk-server-only"));
  const fetched = await call(env, "GET", `/api/studio/generations/${created.data.generation.id}`, { cookie: owner.cookie });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.data.generation.html, created.data.generation.html);
  const testConnection = await call(env, "POST", "/api/studio/admin/llm/test", { cookie: owner.cookie });
  assert.equal(testConnection.status, 200, testConnection.text);
  assert.equal(testConnection.data.ok, true);
});

test("DeepSeek 网页生成：使用官方接口并关闭默认思考，避免正文被推理额度耗尽", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie,
    json: { provider: "deepseek", model: "deepseek-flash", api_key: "deepseek-server-only", enabled: true },
  });
  let observed;
  env.LLM_FETCH = async (url, init) => {
    observed = { url, payload: JSON.parse(init.body) };
    return modelResponse();
  };
  const queued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  const created = await settleGeneration(env, queued, owner.cookie);
  assert.equal(created.status, 200, created.text);
  assert.equal(observed.url, "https://api.deepseek.com/chat/completions");
  assert.equal(observed.payload.model, "deepseek-flash");
  assert.equal(observed.payload.max_tokens, 48_000); // 默认 4 页：16k + 8k×4，多页输出放宽
  assert.deepEqual(observed.payload.thinking, { type: "disabled" });
  assert.ok(!created.text.includes("deepseek-server-only"));
});

test("生成记录归属：其他用户不能读取，站长可读取并查看汇总", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "server-secret", enabled: true } });
  env.LLM_FETCH = async () => modelResponse();
  const author = await register(env, { email: "author@example.com" });
  const outsider = await register(env, { email: "outsider@example.com" });
  const queued = await call(env, "POST", "/api/studio/generations", { cookie: cookieOf(author), json: GENERATION_INPUT });
  const created = await settleGeneration(env, queued, cookieOf(author));
  assert.equal(created.status, 200, created.text);
  const id = created.data.generation.id;
  assert.equal((await call(env, "GET", `/api/studio/generations/${id}`, { cookie: cookieOf(author) })).status, 200);
  assert.equal((await call(env, "GET", `/api/studio/generations/${id}`, { cookie: cookieOf(outsider) })).status, 404);
  assert.equal((await call(env, "GET", `/api/studio/generations/${id}`, { cookie: owner.cookie })).status, 200);
  const overview = await call(env, "GET", "/api/studio/admin/overview", { cookie: owner.cookie });
  assert.equal(overview.status, 200, overview.text);
  assert.equal(overview.data.stats.generations, 1);
  assert.equal(overview.data.stats.succeeded, 1);
  assert.equal(overview.data.recent[0].email, "author@example.com");
  assert.equal(overview.data.recent[0].html, undefined);
  assert.ok(!overview.text.includes("server-secret"));
});

test("生成失败：无效 HTML 和上游错误均保存失败状态，不返回伪成功或密钥", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "openai", model: "gpt-4.1-mini", api_key: "never-expose-this", enabled: true } });
  env.LLM_FETCH = async () => modelResponse("这不是网页");
  const invalidQueued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  const invalid = await settleGeneration(env, invalidQueued, owner.cookie);
  assert.equal(invalid.status, 200);
  assert.equal(invalid.data.generation.status, "failed");
  assert.equal([...env.DB.generationRuns.values()][0].status, "failed");
  env.LLM_FETCH = async () => new Response("upstream secret detail", { status: 401 });
  const failedQueued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  const failed = await settleGeneration(env, failedQueued, owner.cookie);
  assert.equal(failed.status, 200);
  assert.equal(failed.data.generation.status, "failed");
  assert.ok(!failed.text.includes("never-expose-this"));
  assert.ok(!failed.text.includes("upstream secret detail"));
  assert.equal([...env.DB.generationRuns.values()][1].status, "failed");
  const overview = await call(env, "GET", "/api/studio/admin/overview", { cookie: owner.cookie });
  assert.equal(overview.data.stats.failed, 2);
});

test("生成失败：输出长度耗尽时给出明确原因并保留真实 Token 用量", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie,
    json: { provider: "deepseek", model: "deepseek-flash", api_key: "server-secret", enabled: true },
  });
  env.LLM_FETCH = async () => new Response(JSON.stringify({
    choices: [{ message: { content: "", reasoning_content: "不应写入生成记录" }, finish_reason: "length" }],
    usage: { prompt_tokens: 321, completion_tokens: 8000 },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  const failedQueued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  const failed = await settleGeneration(env, failedQueued, owner.cookie);
  assert.equal(failed.status, 200);
  assert.match(failed.data.generation.error, /输出长度上限/);
  const row = [...env.DB.generationRuns.values()][0];
  assert.equal(row.prompt_tokens, 321);
  assert.equal(row.completion_tokens, 8000);
  assert.ok(!row.error_message.includes("不应写入生成记录"));
});

test("生成失败：达到长度上限的部分 HTML 不得保存为成功网页", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie,
    json: { provider: "deepseek", model: "deepseek-flash", api_key: "server-secret", enabled: true },
  });
  env.LLM_FETCH = async () => new Response(JSON.stringify({
    choices: [{
      message: { content: "<!doctype html><html><head><title>截断页面</title></head><body><main><p>正文尚未完成" },
      finish_reason: "length",
    }],
    usage: { prompt_tokens: 363, completion_tokens: 8000 },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  const failedQueued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  const failed = await settleGeneration(env, failedQueued, owner.cookie);
  assert.equal(failed.status, 200);
  assert.match(failed.data.generation.error, /输出长度上限/);
  const row = [...env.DB.generationRuns.values()][0];
  assert.equal(row.status, "failed");
  assert.equal(row.html, "");
  assert.equal(row.prompt_tokens, 363);
  assert.equal(row.completion_tokens, 8000);
});

test("生成失败：缺少闭合标签的 HTML 不得标记为完整网页", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie,
    json: { provider: "deepseek", model: "deepseek-flash", api_key: "server-secret", enabled: true },
  });
  env.LLM_FETCH = async () => modelResponse("<!doctype html><html><head><title>截断页面</title></head><body><main><p>正文尚未完成");
  const failedQueued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT });
  const failed = await settleGeneration(env, failedQueued, owner.cookie);
  assert.equal(failed.status, 200);
  assert.match(failed.data.generation.error, /完整网页/);
  const row = [...env.DB.generationRuns.values()][0];
  assert.equal(row.status, "failed");
  assert.equal(row.html, "");
});

test("生成输入与队列容量：字段校验保留，取消旧小时限流并允许完成后继续", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "capacity-secret", enabled: true } });
  env.LLM_FETCH = async () => modelResponse();
  const missing = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: { ...GENERATION_INPUT, brand: "" } });
  assert.equal(missing.status, 400);
  assert.equal(missing.data.field, "brand");
  const badColor = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: { ...GENERATION_INPUT, color: "red" } });
  assert.equal(badColor.status, 400);
  assert.equal(badColor.data.field, "color");
  let last;
  for (let i = 0; i < 3; i++) last = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": `capacity-${i}` } });
  assert.equal(last.status, 429);
  assert.equal(last.data.error, "studio_capacity");
  await drainQueue(env);
  const afterCompletion = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "capacity-after-completion" } });
  assert.equal(afterCompletion.status, 202, "完成后可继续生成，不再受每小时 5 次限制");
});

test("服务端草稿：自动保存、归属隔离、素材保留与提交状态", async () => {
  const env = freshEnv(); env.IMAGES = new MockR2();
  const owner = await ownerSession(env);
  const uploaded = await uploadAsset(env, owner.cookie, "draft-facts.txt", strToU8("草稿中的真实品牌事实"));
  const assetId = uploaded.data.asset.id;
  const created = await call(env, "POST", "/api/studio/drafts", { cookie: owner.cookie, json: { input: { ...GENERATION_INPUT, asset_ids: [assetId] }, direction: { id: "direction-1" } } });
  assert.equal(created.status, 201, created.text);
  const id = created.data.draft.id;
  assert.equal(created.data.draft.title, "Northstar");
  const outsider = await register(env, { email: "draft-outsider@example.com" });
  assert.equal((await call(env, "GET", `/api/studio/drafts/${id}`, { cookie: cookieOf(outsider) })).status, 404);
  const assetRow = env.DB.studioAssets.get(assetId);
  assetRow.expires_at = Math.floor(Date.now() / 1000) - 10;
  assert.equal((await call(env, "POST", "/api/studio/admin/assets/cleanup", { cookie: owner.cookie })).status, 200);
  assert.equal(env.DB.studioAssets.has(assetId), true, "被草稿引用的素材不得按临时文件清理");
  const updated = await call(env, "PUT", `/api/studio/drafts/${id}`, { cookie: owner.cookie, json: { input: { ...GENERATION_INPUT, brand: "Northstar Draft 2", asset_ids: [assetId] }, direction: { id: "direction-2" } } });
  assert.equal(updated.data.draft.title, "Northstar Draft 2");
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "draft-secret", enabled: true } });
  const generation = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: { ...GENERATION_INPUT, asset_ids: [assetId], draft_id: id }, headers: { "Idempotency-Key": "draft-submit" } });
  assert.equal(generation.status, 202, generation.text);
  assert.equal(env.DB.studioDrafts.get(id).submitted_generation_id, generation.data.generation.id);
  const history = await call(env, "GET", "/api/studio/history?filter=draft", { cookie: owner.cookie });
  assert.equal(history.data.items.length, 0, "已提交草稿不再显示为未提交");
});

test("预览文档：独立 HTML 地址允许同站嵌入并保留权限隔离", async () => {
  const env = freshEnv();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "preview-secret", enabled: true } });
  env.LLM_FETCH = async () => modelResponse(`<!doctype html><html><head><style>body{color:#111}</style></head><body><a href="#target">查看目标</a><section id="target"><h1>Northstar</h1></section><script>document.body.dataset.ready="true"</script></body></html>`);
  const queued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: GENERATION_INPUT, headers: { "Idempotency-Key": "preview-document" } });
  const completed = await settleGeneration(env, queued, owner.cookie);
  const id = completed.data.generation.id;
  const preview = await call(env, "GET", `/api/studio/generations/${id}/preview`, { cookie: owner.cookie });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.match(preview.headers.get("Cache-Control") || "", /no-store/);
  assert.match(preview.headers.get("Cache-Control") || "", /no-transform/, "私有预览不得被 Cloudflare 注入统计脚本");
  assert.equal(preview.headers.get("X-Frame-Options"), null); // 沙箱 iframe 源不透明，嵌入只靠 CSP frame-ancestors
  const csp = preview.headers.get("Content-Security-Policy") || "";
  assert.match(csp, /frame-ancestors 'self'/);
  assert.match(csp, /script-src 'unsafe-inline' 'self'/, "允许 Cloudflare 同源邮件解码脚本，不开放第三方脚本");
  assert.match(csp, /style-src 'unsafe-inline' 'self'/); // 多页共享 styles.css 必须能加载，否则预览无样式
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.doesNotMatch(csp, /frame-ancestors 'none'/);
  assert.match(preview.text, /href="#target"/);
  assert.match(preview.text, /document\.body\.dataset\.ready/);
  const outsider = await register(env, { email: "preview-outsider@example.com" });
  assert.equal((await call(env, "GET", `/api/studio/generations/${id}/preview`, { cookie: cookieOf(outsider) })).status, 404);
  assert.equal((await call(env, "GET", `/api/studio/generations/${id}/preview`)).status, 401);
});

test("历史与下载：列表不含 HTML，HTML/ZIP 离线素材完整且权限隔离", async () => {
  const env = freshEnv(); env.IMAGES = new MockR2();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "deepseek", model: "deepseek-flash", api_key: "download-never-expose", enabled: true } });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(20)]);
  const image = (await uploadAsset(env, owner.cookie, "brand.png", png, "image")).data.asset;
  env.LLM_FETCH = async () => modelResponse(VALID_SITE.replace("<h1>Northstar</h1>", `<img src="asset://${image.id}" alt="品牌标志"><h1>Northstar</h1>`));
  const queued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: { ...GENERATION_INPUT, asset_ids: [image.id] }, headers: { "Idempotency-Key": "download-source" } });
  const completed = await settleGeneration(env, queued, owner.cookie);
  const id = completed.data.generation.id;
  const history = await call(env, "GET", "/api/studio/history?filter=completed", { cookie: owner.cookie });
  assert.equal(history.status, 200);
  assert.equal(history.data.items[0].generation.html, undefined);
  assert.ok(!history.text.includes("<!doctype html>"));
  const html = await call(env, "GET", `/api/studio/generations/${id}/download?format=html`, { cookie: owner.cookie });
  assert.equal(html.status, 200, html.text);
  assert.equal(html.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.match(html.headers.get("Content-Disposition"), /attachment/);
  assert.match(html.text, /data:image\/png;base64,/);
  assert.ok(!html.text.includes("asset://"));
  const archive = await call(env, "GET", `/api/studio/generations/${id}/download?format=zip`, { cookie: owner.cookie });
  assert.equal(archive.status, 200, archive.text);
  assert.equal(archive.headers.get("Content-Type"), "application/zip");
  const files = unzipSync(archive.bytes);
  assert.ok(files["index.html"]);
  assert.ok(files[`assets/${image.id}.png`]);
  assert.ok(files["brief.json"]);
  assert.ok(files["VERSION.txt"]);
  assert.match(strFromU8(files["index.html"]), new RegExp(`assets/${image.id}.png`));
  assert.ok(!strFromU8(files["brief.json"]).includes("download-never-expose"));
  assert.equal(env.DB.generationDownloads.size, 2);
  const outsider = await register(env, { email: "download-outsider@example.com" });
  assert.equal((await call(env, "GET", `/api/studio/generations/${id}/download?format=html`, { cookie: cookieOf(outsider) })).status, 404);
});

test("素材图片：私有上传、用途更新、短期签名读取与匿名防护", async () => {
  const env = freshEnv(); env.IMAGES = new MockR2();
  const owner = await ownerSession(env);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(24)]);
  const uploaded = await uploadAsset(env, owner.cookie, "产品 图片.png", png, "image");
  assert.equal(uploaded.status, 201, uploaded.text);
  const asset = uploaded.data.asset;
  assert.equal(asset.mime, "image/png");
  assert.equal(asset.status, "ready");
  assert.match(asset.url, /^\/studio-media\/ast_/);
  const patched = await call(env, "PATCH", `/api/studio/assets/${asset.id}`, { cookie: owner.cookie, json: { purpose: "product", note: "首页首屏产品图" } });
  assert.equal(patched.data.asset.purpose, "product");
  assert.equal(patched.data.asset.note, "首页首屏产品图");
  const signed = await call(env, "GET", asset.url);
  assert.equal(signed.status, 200, signed.text);
  assert.equal(signed.headers.get("Content-Type"), "image/png");
  assert.match(signed.headers.get("Content-Security-Policy"), /sandbox/);
  assert.equal((await call(env, "GET", asset.url.replace(/signature=[^&]+/, "signature=forged"))).status, 404);
  const stored = [...env.DB.studioAssets.values()][0];
  assert.equal((await call(env, "GET", `/media/${stored.r2_key}`)).status, 404, "公开媒体路由不得暴露私有前缀");
  const outsider = await register(env, { email: "asset-outsider@example.com" });
  assert.equal((await call(env, "DELETE", `/api/studio/assets/${asset.id}`, { cookie: cookieOf(outsider) })).status, 404);
  assert.equal((await call(env, "DELETE", `/api/studio/assets/${asset.id}`, { cookie: owner.cookie })).status, 200);
  assert.equal(env.IMAGES.objects.has(stored.r2_key), false);
});

test("文档解析：DOCX、PPTX、XLSX 与 PDF 提取真实内容", async () => {
  const env = freshEnv(); env.IMAGES = new MockR2();
  const owner = await ownerSession(env);
  const docx = zipSync({ "word/document.xml": strToU8("<w:document xmlns:w='w'><w:body><w:p><w:r><w:t>真实品牌文档</w:t></w:r></w:p><w:p><w:r><w:t>第二段事实</w:t></w:r></w:p></w:body></w:document>") });
  const pptx = zipSync({ "ppt/slides/slide1.xml": strToU8("<p:sld xmlns:a='a'><a:p><a:t>第一张幻灯片</a:t></a:p></p:sld>"), "ppt/slides/slide2.xml": strToU8("<p:sld xmlns:a='a'><a:p><a:t>第二张内容</a:t></a:p></p:sld>") });
  const xlsx = zipSync({ "xl/sharedStrings.xml": strToU8("<sst><si><t>产品名称</t></si><si><t>阿格莱亚</t></si></sst>"), "xl/worksheets/sheet1.xml": strToU8("<worksheet><sheetData><row><c t='s'><v>0</v></c><c t='s'><v>1</v></c></row></sheetData></worksheet>") });
  const files = [
    ["brief.docx", docx, "真实品牌文档", 0],
    ["deck.pptx", pptx, "第一张幻灯片", 2],
    ["data.xlsx", xlsx, "阿格莱亚", 1],
    ["sample.pdf", tinyPdf(), "Hello Aglaia", 1],
  ];
  for (const [filename, bytes, expected, pages] of files) {
    const uploaded = await uploadAsset(env, owner.cookie, filename, bytes);
    assert.equal(uploaded.status, 201, `${filename}: ${uploaded.text}`);
    assert.equal(uploaded.data.asset.parse_status, "parsed");
    assert.equal(uploaded.data.asset.page_count, pages);
    const content = await call(env, "GET", `/api/studio/assets/${uploaded.data.asset.id}/content`, { cookie: owner.cookie });
    assert.equal(content.status, 200, content.text);
    assert.match(content.data.text, new RegExp(expected));
  }
});

test("文档兼容：旧 Office 保留原件并明确未解析，伪装文件被拒绝", async () => {
  const env = freshEnv(); env.IMAGES = new MockR2();
  const owner = await ownerSession(env);
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Uint8Array(32)]);
  const legacy = await uploadAsset(env, owner.cookie, "legacy.doc", ole);
  assert.equal(legacy.status, 201, legacy.text);
  assert.equal(legacy.data.asset.parse_status, "unsupported");
  assert.match(legacy.data.asset.error, /未提取正文/);
  const fake = await uploadAsset(env, owner.cookie, "fake.pdf", strToU8("not a pdf"));
  assert.equal(fake.status, 422);
  assert.equal(fake.data.asset.status, "failed");
  const fakeImage = await uploadAsset(env, owner.cookie, "fake.png", strToU8("not an image"), "image");
  assert.equal(fakeImage.status, 422);
  assert.equal(fakeImage.data.asset.parse_status, "failed");
  const unsupported = await uploadAsset(env, owner.cookie, "payload.exe", strToU8("MZ"), "document");
  assert.equal(unsupported.status, 415);
});

test("素材生成：文档进入提示词，图片 asset 引用只在响应时换成签名地址", async () => {
  const env = freshEnv(); env.IMAGES = new MockR2();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "openai", model: "gpt-4.1-mini", api_key: "asset-server-key", enabled: true } });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(16)]);
  const image = (await uploadAsset(env, owner.cookie, "logo.png", png, "image")).data.asset;
  const document = (await uploadAsset(env, owner.cookie, "facts.txt", strToU8("Northstar 的真实服务事实。"))).data.asset;
  let prompt = "";
  env.LLM_FETCH = async (_url, init) => {
    const payload = JSON.parse(init.body); prompt = payload.messages[1].content;
    return modelResponse(VALID_SITE.replace("<h1>Northstar</h1>", `<img src="asset://${image.id}" alt="Northstar Logo"><h1>Northstar</h1>`));
  };
  const assetQueued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: { ...GENERATION_INPUT, asset_ids: [image.id, document.id] } });
  const created = await settleGeneration(env, assetQueued, owner.cookie);
  assert.equal(created.status, 200, created.text);
  assert.match(prompt, /Northstar 的真实服务事实/);
  assert.match(prompt, new RegExp(`asset://${image.id}`));
  assert.match(created.data.generation.html, /\/studio-media\//);
  assert.ok(!created.data.generation.html.includes("asset://"));
  assert.equal(created.data.generation.assets.length, 2);
  const stored = env.DB.generationRuns.get(created.data.generation.id);
  assert.match(stored.html, new RegExp(`asset://${image.id}`), "数据库保存可重复签名的原始引用");
  const imageUrl = created.data.generation.html.match(/src="([^"]+)"/)[1];
  assert.equal((await call(env, "GET", imageUrl)).status, 200);
  const outsider = await register(env, { email: "cannot-reuse@example.com" });
  const reused = await call(env, "POST", "/api/studio/generations", { cookie: cookieOf(outsider), json: { ...GENERATION_INPUT, asset_ids: [image.id] } });
  assert.equal(reused.status, 400);
  assert.equal(reused.data.error, "invalid_assets");
  const foreignQueued = await call(env, "POST", "/api/studio/generations", { cookie: cookieOf(outsider), json: GENERATION_INPUT });
  const foreignReference = await settleGeneration(env, foreignQueued, cookieOf(outsider));
  assert.equal(foreignReference.status, 200);
  assert.equal(foreignReference.data.generation.status, "failed", "模型不得把其他用户的素材编号物质化为签名 URL");
  assert.ok(!foreignReference.text.includes("/studio-media/"));
});

test("素材生命周期：失败素材阻止生成，删除记录清理未被引用的对象", async () => {
  const env = freshEnv(); env.IMAGES = new MockR2();
  const owner = await ownerSession(env);
  await call(env, "PUT", "/api/studio/admin/llm", { cookie: owner.cookie, json: { provider: "openai", model: "gpt-4.1-mini", api_key: "server-key", enabled: true } });
  const failed = (await uploadAsset(env, owner.cookie, "broken.pdf", strToU8("broken"))).data.asset;
  const blocked = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: { ...GENERATION_INPUT, asset_ids: [failed.id] } });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.data.error, "invalid_assets");
  const document = (await uploadAsset(env, owner.cookie, "delete-me.txt", strToU8("删除测试正文"))).data.asset;
  env.LLM_FETCH = async () => modelResponse();
  const lifecycleQueued = await call(env, "POST", "/api/studio/generations", { cookie: owner.cookie, json: { ...GENERATION_INPUT, asset_ids: [document.id] } });
  const created = await settleGeneration(env, lifecycleQueued, owner.cookie);
  assert.equal(created.status, 200, created.text);
  const storedAsset = env.DB.studioAssets.get(document.id);
  assert.equal(storedAsset.in_draft, 0);
  const originalKey = storedAsset.r2_key; const textKey = storedAsset.text_key;
  const inUse = await call(env, "DELETE", `/api/studio/assets/${document.id}`, { cookie: owner.cookie });
  assert.equal(inUse.status, 409);
  assert.equal(inUse.data.error, "asset_in_use");
  assert.equal(env.IMAGES.objects.has(originalKey), true, "被生成记录引用的原件不得直接删除");
  const removed = await call(env, "DELETE", `/api/studio/generations/${created.data.generation.id}`, { cookie: owner.cookie });
  assert.equal(removed.status, 200, removed.text);
  assert.equal(removed.data.deleted_assets, 1);
  assert.equal(env.IMAGES.objects.has(originalKey), false);
  assert.equal(env.IMAGES.objects.has(textKey), false);
});

test("素材清理与站长总览：过期草稿可清理，普通用户不可执行", async () => {
  const env = freshEnv(); env.IMAGES = new MockR2();
  const owner = await ownerSession(env);
  const uploaded = await uploadAsset(env, owner.cookie, "expired.txt", strToU8("临时正文"));
  const row = env.DB.studioAssets.get(uploaded.data.asset.id);
  row.expires_at = Math.floor(Date.now() / 1000) - 10;
  const regular = await register(env, { email: "cleanup-regular@example.com" });
  assert.equal((await call(env, "POST", "/api/studio/admin/assets/cleanup", { cookie: cookieOf(regular) })).status, 403);
  const cleaned = await call(env, "POST", "/api/studio/admin/assets/cleanup", { cookie: owner.cookie });
  assert.equal(cleaned.status, 200, cleaned.text);
  assert.equal(cleaned.data.deleted, 1);
  const overview = await call(env, "GET", "/api/studio/admin/overview", { cookie: owner.cookie });
  assert.equal(overview.data.stats.assets, 0);
  assert.equal(overview.data.stats.asset_bytes, 0);
});


// ---- 官方 MCP：公开只读、双协议时代的真实端点 ----
async function mcpCall(env, method, params = {}, options = {}) {
  const modern = options.modern === true;
  const version = options.version || (modern ? "2026-07-28" : "2025-06-18");
  const meta = modern ? {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientInfo": { name: "aglaia-tests", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  } : null;
  const body = {
    jsonrpc: "2.0",
    ...(options.id === null ? {} : { id: options.id ?? 1 }),
    method,
    params: { ...params, ...(meta ? { _meta: meta } : {}) },
  };
  const headers = {
    ...(options.omitVersionHeader ? {} : { "MCP-Protocol-Version": version }),
    ...(modern && !options.omitMethodHeader ? { "Mcp-Method": options.methodHeader || method } : {}),
    ...(modern && method === "tools/call" && !options.omitNameHeader ? { "Mcp-Name": options.nameHeader || params.name } : {}),
    ...(options.headers || {}),
  };
  return call(env, "POST", options.path || "/mcp", { json: body, headers, ip: options.ip });
}

test("MCP 旧版握手与三个只读工具返回真实策展配方", async () => {
  const env = freshEnv();
  const initialized = await mcpCall(env, "initialize", {
    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "legacy-test", version: "1" },
  });
  assert.equal(initialized.status, 200, initialized.text);
  assert.equal(initialized.data.result.protocolVersion, "2025-06-18");
  assert.equal(initialized.data.result.serverInfo.name, "aglaia");
  assert.ok(initialized.data.result.capabilities.tools);
  assert.equal(initialized.headers.has("Mcp-Session-Id"), false);

  const notice = await mcpCall(env, "notifications/initialized", {}, { id: null });
  assert.equal(notice.status, 202);
  assert.equal(notice.text, "");
  const listed = await mcpCall(env, "tools/list");
  assert.deepEqual(listed.data.result.tools.map((tool) => tool.name), ["list_facets", "search_recipes", "mix_recipes", "generate_website", "edit_website", "get_generation", "list_history", "download_website"]);
  for (const tool of listed.data.result.tools) {
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.readOnlyHint, !["generate_website", "edit_website"].includes(tool.name));
    assert.equal(tool.annotations.destructiveHint, false);
  }

  const facets = await mcpCall(env, "tools/call", { name: "list_facets", arguments: {} }, { id: 2 });
  assert.equal(facets.status, 200, facets.text);
  assert.ok(facets.data.result.structuredContent.industries.some((item) => item.id === "technology"));
  assert.ok(facets.data.result.structuredContent.styles.some((item) => item.id === "systematic"));
  assert.ok(facets.data.result.structuredContent.palettes.some((item) => item.id === "linear-dark"));
  assert.match(facets.data.result.content[0].text, /technology/);

  const searched = await mcpCall(env, "tools/call", { name: "search_recipes", arguments: {
    industry: "technology", style: "systematic", query: "SaaS product landing page", collection: "all", limit: 5,
  } }, { id: 3 });
  const searchData = searched.data.result.structuredContent;
  assert.ok(searchData.results.some((item) => item.id === "linear"), searched.text);
  assert.ok(searchData.results.length <= 5);
  assert.ok(searchData.results.every((item) => item.research_scope === "editorial_summary"));
  assert.ok(!searched.text.includes("305"));

  const mixed = await mcpCall(env, "tools/call", { name: "mix_recipes", arguments: {
    brand: "Northstar", primary_recipe_id: "linear", industry: "SaaS", audience: "small product teams",
    language: "English", style: "systematic", palette_id: "linear-dark",
    need: "A single-page product landing page with a clear demo CTA",
    content: "Product overview, three features, changelog, two testimonials marked as placeholders, final CTA",
  } }, { id: 4 });
  const recipe = mixed.data.result.structuredContent;
  assert.match(recipe.generation_prompt, /Northstar/);
  assert.match(recipe.generation_prompt, /Align product language/);
  assert.match(recipe.generation_prompt, /#08090a/);
  assert.ok(recipe.conflict_rules.length > 0);
  assert.ok(recipe.acceptance_criteria.length >= 4);
  assert.ok(recipe.do_not_copy.length >= 3);
  assert.equal(recipe.research_scope, "editorial_summary");
});

test("MCP 检索不编造结果，混搭拒绝未知或冲突配方", async () => {
  const env = freshEnv();
  const empty = await mcpCall(env, "tools/call", { name: "search_recipes", arguments: { query: "no-such-recipe-xyz", collection: "all" } });
  assert.deepEqual(empty.data.result.structuredContent.results, []);
  const invalidInputs = [
    {},
    { brand: "Northstar", primary_recipe_id: "unknown", need: "Landing page" },
    { brand: "Northstar", primary_recipe_id: "linear", need: "Landing page", auxiliary_recipe_ids: ["linear"] },
    { brand: "Northstar", primary_recipe_id: "linear", need: "Landing page", auxiliary_recipe_ids: ["apple", "notion", "stripe"] },
    { brand: "Northstar", primary_recipe_id: "linear", need: "Landing page", auxiliary_recipe_ids: ["unknown"] },
  ];
  for (const args of invalidInputs) {
    const res = await mcpCall(env, "tools/call", { name: "mix_recipes", arguments: args });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.result.isError, true, JSON.stringify(args));
    assert.ok(res.data.result.content[0].text.length > 0);
  }
  const unknownTool = await mcpCall(env, "tools/call", { name: "not_a_tool", arguments: {} });
  assert.equal(unknownTool.data.error.code, -32602);
});

test("MCP 现代协议支持发现、缓存提示与严格请求头校验", async () => {
  const env = freshEnv();
  const discovered = await mcpCall(env, "server/discover", {}, { modern: true });
  assert.equal(discovered.status, 200, discovered.text);
  assert.ok(discovered.data.result.supportedVersions.includes("2026-07-28"));
  assert.ok(discovered.data.result.supportedVersions.includes("2025-11-25"));
  assert.equal(discovered.data.result.resultType, "complete");
  assert.equal(discovered.data.result.ttlMs, 300000);
  assert.equal(discovered.data.result.cacheScope, "public");
  assert.equal(discovered.data.result._meta["io.modelcontextprotocol/serverInfo"].name, "aglaia");

  const listed = await mcpCall(env, "tools/list", {}, { modern: true });
  assert.equal(listed.status, 200, listed.text);
  assert.equal(listed.data.result.ttlMs, 300000);
  assert.equal(listed.data.result.cacheScope, "public");
  const called = await mcpCall(env, "tools/call", { name: "list_facets", arguments: {} }, { modern: true });
  assert.equal(called.status, 200, called.text);
  assert.equal(called.data.result.resultType, "complete");
  assert.ok(called.data.result.structuredContent.industries.length > 0);

  const mismatch = await mcpCall(env, "tools/call", { name: "list_facets", arguments: {} }, { modern: true, nameHeader: "search_recipes" });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.data.error.code, -32020);
  const missing = await mcpCall(env, "tools/list", {}, { modern: true, omitMethodHeader: true });
  assert.equal(missing.status, 400);
  assert.equal(missing.data.error.code, -32020);
  const unsupported = await mcpCall(env, "tools/list", {}, { modern: true, version: "1900-01-01" });
  assert.equal(unsupported.status, 400);
  assert.equal(unsupported.data.error.code, -32022);
  assert.deepEqual(unsupported.data.error.data.requested, "1900-01-01");
});

test("MCP 传输错误、来源验证、响应头与静态资源隔离", async () => {
  const env = freshEnv();
  assert.equal((await call(env, "GET", "/mcp")).status, 405);
  assert.equal((await call(env, "DELETE", "/mcp")).status, 405);
  const wrongOrigin = await mcpCall(env, "tools/list", {}, { headers: { Origin: "https://evil.example" } });
  assert.equal(wrongOrigin.status, 403);
  const sameOrigin = await mcpCall(env, "tools/list", {}, { headers: { Origin: "https://aglaia.design" } });
  assert.equal(sameOrigin.status, 200, sameOrigin.text);
  const malformed = await call(env, "POST", "/mcp", { raw: "{", headers: { "Content-Type": "application/json" } });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.data.error.code, -32700);
  const invalid = await call(env, "POST", "/mcp", { json: { jsonrpc: "2.0", id: 1 } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.data.error.code, -32600);
  const unknown = await mcpCall(env, "unknown/method");
  assert.equal(unknown.status, 404);
  assert.equal(unknown.data.error.code, -32601);
  const oversized = await call(env, "POST", "/mcp", { raw: "x".repeat(257 * 1024), headers: { "Content-Type": "application/json" } });
  assert.equal(oversized.status, 413);
  const alias = await mcpCall(env, "tools/list", {}, { path: "/mcp/" });
  assert.equal(alias.status, 200);
  assert.match(alias.headers.get("Cache-Control"), /no-store/);
  assert.equal(alias.headers.get("X-Content-Type-Options"), "nosniff");
});

test("MCP 匿名限流按 IP 隔离且不影响其他地址", async () => {
  const env = freshEnv();
  const ip = "10.250.1.9";
  for (let index = 0; index < 120; index += 1) {
    const res = await mcpCall(env, "tools/list", {}, { ip, id: index + 1 });
    assert.equal(res.status, 200, `request ${index + 1}: ${res.text}`);
  }
  const limited = await mcpCall(env, "tools/list", {}, { ip, id: 121 });
  assert.equal(limited.status, 429);
  const other = await mcpCall(env, "tools/list", {}, { ip: "10.250.1.10" });
  assert.equal(other.status, 200, other.text);
});

test("邮箱验证与密码找回：令牌单次有效，重置后旧会话吊销", async () => {
  const env = freshEnv();
  const sent = [];
  env.RESEND_API_KEY = "test-key";
  env.EMAIL_FETCH = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response("{}", { status: 200 });
  };
  const registered = await register(env, { email: "verify@example.com" });
  assert.equal(registered.status, 201);
  assert.equal(registered.data.user.email_verified, false);
  const verifyMail = sent.find((mail) => mail.subject.includes("验证"));
  assert.ok(verifyMail, "注册后应发送验证邮件");
  const verifyToken = verifyMail.text.match(/token=([a-f0-9]{64})/)[1];
  const verified = await call(env, "GET", `/api/auth/verify?token=${verifyToken}`);
  assert.equal(verified.status, 302);
  assert.ok((verified.headers.get("location") || "").includes("verified=1"));
  const me = await call(env, "GET", "/api/auth/me", { cookie: cookieOf(registered) });
  assert.equal(me.data.user.email_verified, true);
  // 令牌复用失效
  const reused = await call(env, "GET", `/api/auth/verify?token=${verifyToken}`);
  assert.ok((reused.headers.get("location") || "").includes("verified=0"));

  const resetReq = await call(env, "POST", "/api/auth/password-reset-request", { json: { email: "verify@example.com" } });
  assert.equal(resetReq.status, 200);
  const resetMail = sent.find((mail) => mail.subject.includes("重置"));
  const resetToken = resetMail.text.match(/reset_token=([a-f0-9]{64})/)[1];
  const reset = await call(env, "POST", "/api/auth/password-reset", { json: { token: resetToken, password: "newpassword456" } });
  assert.equal(reset.status, 200);
  const meAfter = await call(env, "GET", "/api/auth/me", { cookie: cookieOf(registered) });
  assert.equal(meAfter.status, 401, "重置后旧会话应被吊销");
  const login = await call(env, "POST", "/api/auth/login", { json: { email: "verify@example.com", password: "newpassword456" } });
  assert.equal(login.status, 200);
  // 未注册邮箱申请找回也返回 ok，不泄露
  const ghost = await call(env, "POST", "/api/auth/password-reset-request", { json: { email: "ghost@example.com" } });
  assert.equal(ghost.status, 200);
});
