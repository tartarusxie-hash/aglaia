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
import { __resetMigrationForTests, OFFICIAL_EMAIL, OFFICIAL_PASSWORD_HASH, splitMigrationStatements } from "../src/db.js";
import { MIGRATION_SQL } from "../src/migration-sql.js";
import { verifyPassword } from "../src/crypto.js";
import { MockD1 } from "./mock-d1.mjs";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
let ipCounter = 0;

function freshEnv() {
  __resetMigrationForTests();
  return { DB: new MockD1() };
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
  }
  if (opts.cookie) headers.Cookie = opts.cookie;
  const req = new Request(`https://aglaia.design${path}`, { method, headers, body });
  const res = await worker.fetch(req, env);
  let data = null;
  const text = await res.text();
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, data, text, headers: res.headers };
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

test("迁移拆分：账号、限流与社区共 30 条完整 DDL，逐条跑进 mock", async () => {
  const stmts = splitMigrationStatements(MIGRATION_SQL);
  assert.equal(stmts.length, 30);
  assert.ok(stmts.every((s) => !s.includes("--")), "拆出的语句里不得残留注释");
  assert.ok(stmts.filter((s) => s.toLowerCase().startsWith("create table")).length === 13);
  assert.ok(stmts.filter((s) => s.toLowerCase().startsWith("create index")).length === 17);
  // 关键回归：多行 CREATE TABLE 必须保持完整（真实 D1 的 exec() 按行
  // 切分会把它切碎，2026-11-19 曾因此 500；逐条 prepare().run() 才安全）
  assert.ok(stmts[0].includes("avatar_type") && stmts[0].includes("created_at"));
  const env = freshEnv();
  const res = await register(env);
  assert.equal(res.status, 201);
  assert.equal(env.DB.ddlCalls.length, 30);
  assert.equal(env.DB.execCalls.length, 0);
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
