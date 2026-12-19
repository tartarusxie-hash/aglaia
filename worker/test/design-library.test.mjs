// 双模式工作台：风格/配色库去重、专家偏好硬约束、简易模式匹配链路。
import { test } from "node:test";
import assert from "node:assert/strict";

import worker from "../src/index.js";
import { __resetMigrationForTests } from "../src/db.js";
import { MockD1 } from "./mock-d1.mjs";
import { STYLE_LIBRARY as DESIGN_STYLES, PALETTE_LIBRARY as DESIGN_PALETTES } from "../src/design-library-data.js";
import { resolvePreferences, applyPreferences, paletteForDirection } from "../src/design-library.js";
import { generationPrompt } from "../src/studio-generation.js";

let ipCounter = 5000;
class MockQueue { constructor() { this.messages = []; } async send(body) { this.messages.push(body); } }
function freshEnv() {
  __resetMigrationForTests();
  return { DB: new MockD1(), GENERATION_QUEUE: new MockQueue(), LLM_CONFIG_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };
}
async function call(env, method, path, opts = {}) {
  const headers = { "CF-Connecting-IP": `10.220.0.${++ipCounter}`, ...(opts.headers || {}) };
  let body;
  if (opts.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.json); }
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await worker.fetch(new Request(`https://aglaia.design${path}`, { method, headers, body }), env);
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, headers: res.headers };
}
async function register(env, email) {
  const res = await call(env, "POST", "/api/auth/register", {
    json: { nickname: "测试用户", email, password: "password123", password_confirm: "password123" },
  });
  assert.equal(res.status, 201, res.text);
  return { cookie: (res.headers.get("Set-Cookie") || "").split(";")[0], user: res.data.user };
}
async function enableModel(env, ownerCookie) {
  const res = await call(env, "PUT", "/api/studio/admin/llm", {
    cookie: ownerCookie,
    json: { provider: "deepseek", model: "deepseek-flash", api_key: "dl-secret", enabled: true },
  });
  assert.equal(res.status, 200, res.text);
}
function modelResponse(content) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 200, completion_tokens: 300 } }),
    { status: 200, headers: { "Content-Type": "application/json" } });
}
function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("风格库：去重全集、代表站不重复、MiMo 306 在库", () => {
  assert.ok(DESIGN_STYLES.length >= 20, `风格 ${DESIGN_STYLES.length} 应明显多于 6`);
  assert.equal(new Set(DESIGN_STYLES.map((s) => s.id)).size, DESIGN_STYLES.length, "风格 id 不重复");
  const domains = DESIGN_STYLES.map((s) => new URL(s.representative.url).hostname.replace(/^www\./, ""));
  assert.equal(new Set(domains).size, domains.length, "代表站域名不重复");
  for (const style of DESIGN_STYLES) {
    assert.match(style.representative.url, /^https:\/\//);
    assert.ok(style.zh && style.en && style.mood_zh && style.mood_en, `${style.id} 双语与气质齐全`);
  }
  const mimo = DESIGN_STYLES.find((s) => s.id === "continuous-table");
  assert.ok(mimo, "连续表格风格在库");
  assert.equal(mimo.representative.entry, 306);
  assert.match(mimo.representative.url, /mimo\.xiaomi\.com/);
});

test("配色库：24+ 套、去重、五角色齐全且正文对比度达标", () => {
  assert.ok(DESIGN_PALETTES.length >= 24, `配色 ${DESIGN_PALETTES.length} 应达到 24+`);
  assert.equal(new Set(DESIGN_PALETTES.map((p) => p.id)).size, DESIGN_PALETTES.length, "配色 id 不重复");
  const pairs = DESIGN_PALETTES.map((p) => `${p.background}|${p.accent}`);
  assert.equal(new Set(pairs).size, pairs.length, "背景+强调色组合不重复");
  for (const palette of DESIGN_PALETTES) {
    for (const role of ["background", "text", "muted", "accent", "border"]) assert.match(palette[role], /^#[0-9a-f]{6}$/);
    assert.ok(contrast(palette.text, palette.background) >= 4.5, `${palette.id} 正文对比度`);
    assert.ok(palette.name_zh && palette.name_en);
  }
  assert.ok(DESIGN_PALETTES.some((p) => p.mode === "dark") && DESIGN_PALETTES.some((p) => p.mode === "light"), "明暗都有");
});

test("专家偏好：resolve/apply 硬覆盖，未知 id 报错，生成提示词含硬约束", () => {
  const style = DESIGN_STYLES.find((s) => s.id === "continuous-table");
  const palette = DESIGN_PALETTES.find((p) => p.source_site);
  const resolved = resolvePreferences({ style_id: style.id, palette_id: palette.id });
  assert.ok(!resolved.error);
  const input = applyPreferences({ brand: "测试", style: "minimalism", color: "#000000", palette_id: "minimal-paper" }, resolved);
  assert.equal(input.style, "continuous-table");
  assert.equal(input.recipe_entry, 306);
  assert.equal(input.palette_id, palette.id);
  assert.equal(input.palette.accent, palette.accent);
  assert.equal(input.color, palette.accent);
  assert.ok(resolvePreferences({ style_id: "no-such-style" }).error);
  assert.ok(resolvePreferences({ palette_id: "no-such-palette" }).error);
  assert.equal(paletteForDirection(palette.id).accent, palette.accent);
  const prompt = generationPrompt({ ...input, industry: "科技", audience: "开发者", language: "中文", need: "官网", page_count: 4 });
  assert.match(prompt, /用户选定硬约束/);
  assert.ok(prompt.includes(palette.accent) && prompt.includes(palette.background), "提示词带确切 hex");
});

const BRIEF_JSON = JSON.stringify({
  brief: {
    industry: "咖啡馆", audience: "附近上班族", language: "中文", need: "菜单、空间、预约", content: "",
    pages: [{ path: "index.html", title: "首页" }, { path: "menu.html", title: "菜单" }],
  },
  directions: [1, 2, 3].map((n) => ({
    id: `direction-${n}`, name: `方向${n}`, description: "版式说明", reason: "适配理由",
    style: "minimalism", palette_id: "minimal-paper",
  })),
  recommended_direction_id: "direction-1",
});

test("简易模式：行业提示进入匹配，方向带代表站链接", async () => {
  const env = freshEnv();
  const owner = await register(env, "tartarusxie@gmail.com");
  env.DB.users.get(owner.user.id).role = "admin";
  await enableModel(env, owner.cookie);
  const user = await register(env, "simple@example.com");
  let seenPrompt = "";
  env.LLM_FETCH = async (_url, init) => {
    seenPrompt = JSON.parse(init.body).messages.map((m) => m.content).join("\n");
    return modelResponse(BRIEF_JSON);
  };
  const res = await call(env, "POST", "/api/studio/briefs", {
    cookie: user.cookie,
    json: { brand: "山外山咖啡", description: "社区咖啡馆，需要菜单和预约", industry: "餐饮/咖啡" },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.brief.industry, "餐饮/咖啡", "用户选的行业不被模型改写");
  assert.match(seenPrompt, /用户已选行业：餐饮\/咖啡/);
  assert.match(seenPrompt, /配方库候选/);
  assert.equal(res.data.directions.length, 3);
  for (const direction of res.data.directions) {
    assert.ok(direction.palette?.accent, "方向带完整配色");
    assert.ok(direction.representative?.url?.startsWith("https://"), "方向带代表站链接");
  }
});

test("专家偏好透传 brief：模型改选也被服务端覆盖；未知偏好 400", async () => {
  const env = freshEnv();
  const owner = await register(env, "tartarusxie@gmail.com");
  env.DB.users.get(owner.user.id).role = "admin";
  await enableModel(env, owner.cookie);
  const user = await register(env, "expert@example.com");
  const palette = DESIGN_PALETTES.find((p) => p.source_site);
  env.LLM_FETCH = async () => modelResponse(BRIEF_JSON); // 模型返回 minimalism + ink-paper
  const res = await call(env, "POST", "/api/studio/briefs", {
    cookie: user.cookie,
    json: {
      brand: "山外山咖啡", description: "社区咖啡馆", industry: "餐饮/咖啡",
      preferences: { style_id: "continuous-table", palette_id: palette.id },
    },
  });
  assert.equal(res.status, 200, res.text);
  for (const direction of res.data.directions) {
    assert.equal(direction.style, "continuous-table", "风格被硬覆盖");
    assert.equal(direction.palette_id, palette.id, "配色被硬覆盖");
    assert.equal(direction.palette.accent, palette.accent);
    assert.equal(direction.recipe_entry, 306);
    assert.match(direction.representative.url, /mimo\.xiaomi\.com/);
  }
  const bad = await call(env, "POST", "/api/studio/briefs", {
    cookie: user.cookie,
    json: { brand: "x", description: "y", preferences: { style_id: "nope" } },
  });
  assert.equal(bad.status, 400, bad.text);
});

test("专家偏好透传生成：未知 id 400，合法偏好冻结扣费并入队", async () => {
  const env = freshEnv();
  const owner = await register(env, "tartarusxie@gmail.com");
  env.DB.users.get(owner.user.id).role = "admin";
  await enableModel(env, owner.cookie);
  const user = await register(env, "expert-gen@example.com");
  const palette = DESIGN_PALETTES.find((p) => p.source_site);
  const base = {
    brand: "山外山咖啡", industry: "餐饮/咖啡", audience: "上班族", language: "中文",
    style: "minimalism", color: "#a34a2a", need: "咖啡馆官网", page_count: 4,
  };
  const bad = await call(env, "POST", "/api/studio/generations", {
    cookie: user.cookie, json: { ...base, preferences: { palette_id: "nope" } },
    headers: { "Idempotency-Key": "design-library-bad-1" },
  });
  assert.equal(bad.status, 400, bad.text);
  const ok = await call(env, "POST", "/api/studio/generations", {
    cookie: user.cookie,
    json: { ...base, preferences: { style_id: "continuous-table", palette_id: palette.id } },
    headers: { "Idempotency-Key": "design-library-ok-1" },
  });
  assert.equal(ok.status, 202, ok.text);
  assert.equal(env.GENERATION_QUEUE.messages.length, 1);
});

const CUSTOM = { bg: "#101418", text: "#f2f0ea", muted: "#9aa3ad", accent: "#ff7847", border: "#2a3138" };

test("自选配色：resolve/apply 硬覆盖，非法 hex 与互斥报错，提示词含确切 hex", () => {
  const resolved = resolvePreferences({ style_id: "continuous-table", custom_palette: CUSTOM });
  assert.ok(!resolved.error);
  assert.equal(resolved.palette.custom, true);
  assert.equal(resolved.palette.background, CUSTOM.bg);
  const input = applyPreferences({ brand: "测试", style: "minimalism", color: "#000000", palette_id: "minimal-paper" }, resolved);
  assert.equal(input.palette_id, undefined, "自选时清掉库 palette_id");
  assert.equal(input.palette.accent, CUSTOM.accent);
  assert.equal(input.color, CUSTOM.accent);
  assert.deepEqual(input.preferences.custom_palette, CUSTOM);
  assert.equal(input.preferences.palette_id, undefined);
  // #rgb 缩写与大写归一
  const short = resolvePreferences({ custom_palette: { ...CUSTOM, bg: "#ABC" } });
  assert.equal(short.palette.background, "#aabbcc");
  // 非法 / 缺角色 / 互斥
  assert.ok(resolvePreferences({ custom_palette: { ...CUSTOM, accent: "orange" } }).error);
  assert.ok(resolvePreferences({ custom_palette: { bg: "#000000" } }).error);
  assert.ok(resolvePreferences({ palette_id: "warm-natural", custom_palette: CUSTOM }).error, "palette_id 与 custom_palette 互斥");
  const prompt = generationPrompt({ ...input, industry: "科技", audience: "开发者", language: "中文", need: "官网", page_count: 4 });
  assert.match(prompt, /用户自选配色/);
  assert.ok(prompt.includes(CUSTOM.bg) && prompt.includes(CUSTOM.accent), "提示词带自选确切 hex");
});

test("自选配色透传 brief：三方向全部采用自选 hex", async () => {
  const env = freshEnv();
  const owner = await register(env, "tartarusxie@gmail.com");
  env.DB.users.get(owner.user.id).role = "admin";
  await enableModel(env, owner.cookie);
  const user = await register(env, "custom-brief@example.com");
  let seenPrompt = "";
  env.LLM_FETCH = async (_url, init) => {
    seenPrompt = JSON.parse(init.body).messages.map((m) => m.content).join("\n");
    return modelResponse(BRIEF_JSON);
  };
  const res = await call(env, "POST", "/api/studio/briefs", {
    cookie: user.cookie,
    json: { brand: "山外山咖啡", description: "社区咖啡馆", preferences: { custom_palette: CUSTOM } },
  });
  assert.equal(res.status, 200, res.text);
  assert.match(seenPrompt, /用户已自选配色/);
  for (const direction of res.data.directions) {
    assert.equal(direction.palette_id, "custom");
    assert.equal(direction.palette.background, CUSTOM.bg);
    assert.equal(direction.palette.accent, CUSTOM.accent);
  }
  const bad = await call(env, "POST", "/api/studio/briefs", {
    cookie: user.cookie,
    json: { brand: "x", description: "y", preferences: { custom_palette: { ...CUSTOM, bg: "red" } } },
  });
  assert.equal(bad.status, 400, bad.text);
});

test("自选配色透传生成：合法入队且 input 带 custom_palette，非法/互斥 400", async () => {
  const env = freshEnv();
  const owner = await register(env, "tartarusxie@gmail.com");
  env.DB.users.get(owner.user.id).role = "admin";
  await enableModel(env, owner.cookie);
  const user = await register(env, "custom-gen@example.com");
  const base = {
    brand: "山外山咖啡", industry: "餐饮/咖啡", audience: "上班族", language: "中文",
    style: "minimalism", color: CUSTOM.accent, need: "咖啡馆官网", page_count: 4,
  };
  const ok = await call(env, "POST", "/api/studio/generations", {
    cookie: user.cookie,
    json: { ...base, preferences: { custom_palette: CUSTOM } },
    headers: { "Idempotency-Key": "custom-palette-ok-1" },
  });
  assert.equal(ok.status, 202, ok.text);
  assert.deepEqual(ok.data.generation.input.preferences.custom_palette, CUSTOM);
  assert.equal(ok.data.generation.input.palette.background, CUSTOM.bg);
  assert.equal(ok.data.generation.input.palette_id, undefined);
  const invalid = await call(env, "POST", "/api/studio/generations", {
    cookie: user.cookie,
    json: { ...base, preferences: { custom_palette: { ...CUSTOM, border: "#12345" } } },
    headers: { "Idempotency-Key": "custom-palette-bad-1" },
  });
  assert.equal(invalid.status, 400, invalid.text);
  const conflict = await call(env, "POST", "/api/studio/generations", {
    cookie: user.cookie,
    json: { ...base, preferences: { palette_id: "warm-natural", custom_palette: CUSTOM } },
    headers: { "Idempotency-Key": "custom-palette-conflict-1" },
  });
  assert.equal(conflict.status, 400, conflict.text);
});

test("MCP generate_website schema 支持 custom_palette", async () => {
  const env = freshEnv();
  const res = await call(env, "POST", "/mcp", {
    json: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  assert.equal(res.status, 200, res.text);
  const tool = res.data.result.tools.find((item) => item.name === "generate_website");
  assert.ok(tool, "generate_website 在工具列表");
  const custom = tool.inputSchema.properties.preferences.properties.custom_palette;
  assert.ok(custom, "preferences 含 custom_palette");
  assert.deepEqual([...custom.required].sort(), ["accent", "bg", "border", "muted", "text"]);
});
