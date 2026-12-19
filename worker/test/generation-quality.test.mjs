// 生成质量升级测试：配方注入、动效清单、多页存储/预览/下载、超额页扣费与失败退款。
import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";

import worker from "../src/index.js";
import queueConsumer from "../src/queue-consumer.js";
import { __resetMigrationForTests } from "../src/db.js";
import { MockD1 } from "./mock-d1.mjs";
import { CORE_RECIPE_COUNT, RECIPE_COUNT, matchRecipes, recipePromptBlock, representativeOf, resolveRecipesForInput } from "../src/recipe-library.js";
import { generationPrompt } from "../src/studio-generation.js";
import { normalizePages, pageCost, parseSiteFiles, validateSiteFiles } from "../src/site-files.js";
import { creditBalance, grantCredits } from "../src/billing.js";

let ipCounter = 1000;
class MockQueue {
  constructor() { this.messages = []; }
  async send(body) { this.messages.push(body); }
}
function freshEnv() {
  __resetMigrationForTests();
  return { DB: new MockD1(), GENERATION_QUEUE: new MockQueue(), LLM_CONFIG_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
}
async function call(env, method, path, opts = {}) {
  const headers = { "CF-Connecting-IP": `10.210.0.${++ipCounter}`, ...(opts.headers || {}) };
  let body;
  if (opts.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.json); }
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await worker.fetch(new Request(`https://aglaia.design${path}`, { method, headers, body }), env);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, bytes, headers: res.headers };
}
async function register(env, email) {
  const res = await call(env, "POST", "/api/auth/register", {
    json: { nickname: "测试用户", email, password: "password123", password_confirm: "password123" },
  });
  assert.equal(res.status, 201, res.text);
  return { cookie: (res.headers.get("Set-Cookie") || "").split(";")[0], user: res.data.user };
}
async function drainQueue(env) {
  while (env.GENERATION_QUEUE.messages.length) {
    const messages = env.GENERATION_QUEUE.messages.splice(0).map((body) => ({
      body, acked: false, retried: false,
      ack() { this.acked = true; },
      retry() { this.retried = true; env.GENERATION_QUEUE.messages.push(body); },
    }));
    await queueConsumer.queue({ messages }, env);
    if (messages.some((message) => message.retried)) break;
  }
}
function siteFiles(paths) {
  return paths.map((path) =>
    `===FILE: ${path}===\n<!doctype html><html lang="zh-CN"><head><title>山外山 ${path}</title><link rel="stylesheet" href="styles.css"></head><body><nav>${paths.map((item) => `<a href="${item}">${item}</a>`).join("")}</nav><main><h1>山外山咖啡</h1><p>${path}</p></main></body></html>`,
  ).join("\n") + `\n===FILE: styles.css===\nbody{margin:0;background:#f7f2e9;color:#28231d;font-family:system-ui,sans-serif;line-height:1.75}nav{display:flex;gap:24px;padding:20px 32px;border-bottom:1px solid #d8cfc0}main{max-width:1120px;margin:0 auto;padding:64px 32px}h1{font-size:56px;line-height:1.1;letter-spacing:-.02em}p{color:#6f675c;max-width:640px}a{color:#a34a2a;text-decoration:none;transition:color 160ms ease}section{padding:72px 32px;border-bottom:1px solid #d8cfc0}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:#d8cfc0}.card{background:#f7f2e9;padding:32px}footer{padding:48px 32px;color:#6f675c}@media(max-width:720px){.grid{grid-template-columns:1fr}h1{font-size:36px}main{padding:40px 20px}}.reveal{opacity:0;transform:translateY(16px);transition:opacity 600ms ease-out,transform 600ms ease-out}.reveal.in{opacity:1;transform:none}@media (prefers-reduced-motion: reduce){*{transition:none!important}.reveal{opacity:1;transform:none}}`;
}
function modelResponse(content) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 200, completion_tokens: 300 } }),
    { status: 200, headers: { "Content-Type": "application/json" } });
}
const INPUT = {
  brand: "山外山咖啡", industry: "咖啡馆", audience: "附近上班族", language: "中文",
  style: "minimalism", color: "#a34a2a", need: "咖啡馆官网：菜单、空间、预约",
};

test("配方库：306 站打包，核心 156 深挖，匹配与代表站真实", () => {
  assert.equal(RECIPE_COUNT, 306);
  assert.equal(CORE_RECIPE_COUNT, 156);
  const matched = matchRecipes({ style: "dark-mode-ui", industry: "SaaS/生产力", description: "开发者工具落地页" });
  assert.ok(matched.length >= 1);
  assert.equal(matched[0].tier, "core");
  const rep = representativeOf(matched[0]);
  assert.match(rep.url, /^https:\/\/[a-z0-9.-]+$/);
  const block = recipePromptBlock(matched[0], matched.slice(1));
  assert.match(block, /设计配方注入/);
  assert.match(block, /版式骨架/);
  assert.match(block, /动效必做清单/);
  assert.match(block, /prefers-reduced-motion/);
  assert.match(block, /不可复制边界/);
});

test("生成提示词：配方注入 + 动效清单 + 多页协议齐全", () => {
  const prompt = generationPrompt({ ...INPUT, page_count: 4 });
  assert.match(prompt, /设计配方注入 · 主配方 \d+/);
  assert.match(prompt, /动效必做清单/);
  assert.match(prompt, /输出协议/);
  assert.match(prompt, /services\.html/);
  assert.match(prompt, /不可复制边界/);
  const { primary } = resolveRecipesForInput(INPUT);
  assert.ok(primary, "应匹配到主配方");
});

test("多页协议：解析、校验、页数计价", () => {
  const pages = normalizePages([{ path: "menu.html", title: "菜单" }], 5);
  assert.equal(pages.length, 5);
  assert.equal(pages[0].path, "index.html");
  assert.equal(pageCost(1), 5);
  assert.equal(pageCost(4), 5);
  assert.equal(pageCost(5), 6);
  assert.equal(pageCost(8), 9);
  const files = parseSiteFiles(siteFiles(pages.map((page) => page.path)));
  assert.deepEqual(validateSiteFiles(files, pages), []);
  const single = parseSiteFiles("<!doctype html><html><body>旧单页</body></html>");
  assert.ok(single["index.html"], "旧单页兼容");
  const issues = validateSiteFiles(single, pages);
  assert.ok(issues.some((issue) => issue.includes("缺少页面")));
  assert.ok(issues.some((issue) => issue.includes("动效")));
});

test("多页生成端到端：5 页冻结 6 credits，预览子页与 ZIP 全站", async () => {
  const env = freshEnv();
  const owner = await register(env, "tartarusxie@gmail.com");
  env.DB.users.get(owner.user.id).role = "admin";
  // 站长邮箱才豁免；这里用普通用户走扣费，先给足 credits。
  const user = await register(env, "gq-user@example.com");
  await grantCredits(env, { userId: user.user.id, amount: 20, source: "compensation", reference: "gq-grant-1" });
  await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie,
    json: { provider: "deepseek", model: "deepseek-flash", api_key: "gq-secret", enabled: true },
  });
  const paths = ["index.html", "menu.html", "services.html", "about.html", "contact.html"];
  env.LLM_FETCH = async () => modelResponse(siteFiles(paths));
  const created = await call(env, "POST", "/api/studio/generations", {
    cookie: user.cookie,
    json: { ...INPUT, page_count: 5, pages: paths.map((path) => ({ path, title: path })) },
    headers: { "Idempotency-Key": "gq-multipage-1" },
  });
  assert.equal(created.status, 202, created.text);
  assert.equal((await creditBalance(env, user.user.id)).balance, 25 - 6, "注册 5 + 发放 20 - 冻结 6");
  await drainQueue(env);
  const id = created.data.generation.id;
  const got = await call(env, "GET", `/api/studio/generations/${id}`, { cookie: user.cookie });
  assert.equal(got.data.generation.status, "succeeded", got.text);
  assert.equal(got.data.generation.pages.length, 5);
  assert.equal((await creditBalance(env, user.user.id)).balance, 19, "成功后冻结转扣减，余额不变");
  const preview = await call(env, "GET", `/api/studio/generations/${id}/preview/menu.html`, { cookie: user.cookie });
  assert.equal(preview.status, 200, preview.text);
  assert.match(preview.text, new RegExp(`/api/studio/generations/${id}/preview/services\\.html`), "页间链接改写到预览路由");
  const css = await call(env, "GET", `/api/studio/generations/${id}/preview/styles.css`, { cookie: user.cookie });
  assert.equal(css.status, 200);
  assert.match(css.headers.get("Content-Type"), /text\/css/);
  const archive = await call(env, "GET", `/api/studio/generations/${id}/download?format=zip`, { cookie: user.cookie });
  assert.equal(archive.status, 200, archive.text);
  const files = unzipSync(archive.bytes);
  for (const path of [...paths, "styles.css", "brief.json", "VERSION.txt"]) assert.ok(files[path], `ZIP 缺 ${path}`);
  assert.match(strFromU8(files["menu.html"]), /href="services\.html"/, "ZIP 内保持相对链接");
  const html = await call(env, "GET", `/api/studio/generations/${id}/download?format=html`, { cookie: user.cookie });
  assert.equal(html.status, 200);
  assert.match(html.text, /山外山咖啡/);
});

test("多页生成永久失败：冻结全额释放", async () => {
  const env = freshEnv();
  const owner = await register(env, "tartarusxie@gmail.com");
  env.DB.users.get(owner.user.id).role = "admin";
  await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: owner.cookie,
    json: { provider: "deepseek", model: "deepseek-flash", api_key: "gq-secret", enabled: true },
  });
  const user = await register(env, "gq-fail@example.com");
  await grantCredits(env, { userId: user.user.id, amount: 20, source: "compensation", reference: "gq-grant-2" });
  env.LLM_FETCH = async () => new Response("denied", { status: 401 });
  const created = await call(env, "POST", "/api/studio/generations", {
    cookie: user.cookie,
    json: { ...INPUT, page_count: 6 },
    headers: { "Idempotency-Key": "gq-fail-1" },
  });
  assert.equal(created.status, 202, created.text);
  assert.equal((await creditBalance(env, user.user.id)).balance, 25 - 7, "6 页冻结 7");
  await drainQueue(env);
  const got = await call(env, "GET", `/api/studio/generations/${created.data.generation.id}`, { cookie: user.cookie });
  assert.equal(got.data.generation.status, "failed");
  assert.equal((await creditBalance(env, user.user.id)).balance, 25, "失败全退");
});
