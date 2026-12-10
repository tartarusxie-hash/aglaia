# Aglaia P0/P1 Production Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 保留 Aglaia 当前内容、品牌片、机器人素材与页面结构，完成 P0/P1 上线修复并用自动化测试和真实浏览器复测。

**Architecture:** Astro 继续输出静态双语站点，法律页面、SEO、Sitemap 与分享图随构建生成；Worker 继续使用 D1 持久化会话与社区数据，限流迁移到 D1，图片优先写 R2、无绑定时保留兼容路径。首页与资源库只做响应式、可访问性、加载和交互修复。

**Tech Stack:** Astro 5、TypeScript、Tailwind CSS 3、Cloudflare Workers／D1／R2、node:test、Playwright、axe-core。

## Global Constraints

- 不删除或替换品牌片、机器人素材、五段首页和八区资源库。
- 不在前端写入密钥；统计脚本必须由用户同意触发。
- 不声称本地实验室指标等同真实用户 Core Web Vitals。
- 每个缺陷先增加失败测试，确认失败原因后再写实现。
- 工作台不在本计划或本分支内实现。

---

### Task 1: 站点质量回归测试与法律／SEO 基础

**Files:**
- Create: `test/production.test.mjs`
- Create: `src/views/LegalPage.astro`
- Create: `src/pages/privacy.astro`, `src/pages/terms.astro`, `src/pages/en/privacy.astro`, `src/pages/en/terms.astro`
- Create: `public/robots.txt`, `public/og/aglaia-og.png`
- Modify: `src/layouts/Base.astro`, `astro.config.mjs`, `package.json`

**Interfaces:**
- Produces: `npm run test:production`，检查法律页、canonical、OG、description、Sitemap、404 与内部链接。

- [ ] **Step 1: Write the failing test**

```js
test("法律、SEO 与分享资源存在", () => {
  for (const file of ["src/pages/privacy.astro", "src/pages/terms.astro", "src/pages/en/privacy.astro", "src/pages/en/terms.astro", "public/og/aglaia-og.png"]) {
    assert.ok(existsSync(file), `${file} 必须存在`);
  }
  const base = readFileSync("src/layouts/Base.astro", "utf8");
  assert.match(base, /rel="canonical"/);
  assert.match(base, /property="og:image"/);
  assert.match(base, /name="twitter:card"/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/production.test.mjs`
Expected: FAIL，法律页、OG 或 canonical 缺失。

- [ ] **Step 3: Write minimal implementation**

Base 统一输出 canonical、双语 alternate、Open Graph、Twitter Card 与默认中英文 description；法律页给出生效日期、数据类别、Cookie、用户内容、删除导出、版权与联系渠道。Sitemap 在构建后从 `dist` 的 HTML 页面生成，排除 noindex 页面。分享图使用现有品牌素材生成 1200×630 静态 PNG。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:production`
Expected: PASS。

### Task 2: 修复导航、404 与内部路由

**Files:**
- Modify: `src/layouts/Base.astro`, `src/pages/404.astro`, `src/components/LibraryTrack.astro`, `src/views/Home.astro`, `src/views/LibraryPage.astro`, `src/components/StyleCarousel.astro`
- Create: `src/pages/en/styles/index.astro`, `src/pages/en/styles/[id].astro`
- Test: `test/production.test.mjs`

**Interfaces:**
- Produces: 所有站内 `<a href>` 均有可解析目标；404 输出 noindex；导航链接只使用 `aria-current`。

- [ ] **Step 1: Write the failing test**

```js
test("不存在失效的英文风格入口，404 不索引", () => {
  assert.ok(existsSync("src/pages/en/styles/index.astro"));
  assert.ok(existsSync("src/pages/en/styles/[id].astro"));
  assert.match(readFileSync("src/pages/404.astro", "utf8"), /noindex/);
  assert.doesNotMatch(readFileSync("src/components/LibraryTrack.astro", "utf8"), /aria-pressed/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/production.test.mjs`
Expected: FAIL，英文风格动态路由不存在且 404 未 noindex。

- [ ] **Step 3: Write minimal implementation**

英文风格路由复用 `STYLES` 和 `StylePage`；所有风格链接经 `lp(lang, …)` 生成。Base 接收可选 `switchHref`，404 指向首页而不是虚构翻译页。移除导航链接上的 `aria-pressed`，保留 `aria-current="page"`。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run build && npm run test:production`
Expected: 构建成功，内部链接扫描无 404。

### Task 3: 响应式、对比度、轮播与减少动态效果

**Files:**
- Modify: `src/styles/global.css`, `src/layouts/Base.astro`, `src/views/Home.astro`, `src/components/StyleCarousel.astro`, `src/components/SectionCarousel.astro`, `src/components/MarqueeRow.astro`, `src/components/LibraryTrack.astro`
- Test: `test/production.test.mjs`, `test/browser-production.mjs`

**Interfaces:**
- Produces: 320×568、375×812、768×1024、844×390、1440×1000 无内容裁切；轮播可暂停、可键盘操作、克隆内容不可聚焦。

- [ ] **Step 1: Write the failing browser test**

```js
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
for (const id of ["slide-styles", "slide-components"]) {
  const clipped = await page.locator(`#${id}`).evaluate(el => el.scrollHeight > el.clientHeight + 2);
  assert.equal(clipped, false, `${id} 不得裁切`);
}
assert.equal(await page.locator("[data-sc] [data-sc-item][tabindex='-1']").count() > 0, true);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test/browser-production.mjs`
Expected: 小屏裁切、透明导航或克隆焦点断言失败。

- [ ] **Step 3: Write minimal implementation**

用明确的半透明背景 CSS 替代未生成的自定义颜色透明度工具类；首页第 3／4 段改 `min-h-[100svh]`，小屏自然流动。首屏保留 16:9 影片并在手机留白区增加定位文案和资源库 CTA。轮播补暂停、位置状态、键盘按钮，克隆链接 `tabindex=-1`、`inert` 与 `aria-hidden`；减少动态效果时关闭自动推进。

- [ ] **Step 4: Run test to verify it passes**

Run: `node test/browser-production.mjs`
Expected: 所有视口、键盘、减少动态效果与 axe 严重问题检查通过。

### Task 4: 资源加载与社区布局稳定性

**Files:**
- Modify: `src/views/LibraryPage.astro`, `src/views/Home.astro`, `src/components/SectionCarousel.astro`, `src/lib/community-ui.ts`
- Test: `test/production.test.mjs`, `test/browser-production.mjs`

**Interfaces:**
- Produces: 枢纽页每区最多 6 张精选卡，完整内容仍从分区页访问；首屏以下图片懒加载，轮播与作品图预留尺寸。

- [ ] **Step 1: Write the failing test**

```js
const library = readFileSync("src/views/LibraryPage.astro", "utf8");
assert.match(library, /componentCards\.slice\(0, 6\)/);
assert.match(readFileSync("src/views/Home.astro", "utf8"), /preload="metadata"/);
```

- [ ] **Step 2: Run test to verify it fails**

Expected: 当前仍渲染全部卡片且视频 `preload="auto"`。

- [ ] **Step 3: Write minimal implementation**

仅限制枢纽页初始卡片数量，不删除数据；为视频提供 `metadata`、海报和移动端加载策略。作品图片使用固定宽高比容器，tab 数字预留稳定宽度。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:production && node test/browser-production.mjs`
Expected: DOM 数量下降、无图片导致的大幅 CLS，品牌片仍可播放、跳过和重播。

### Task 5: Worker 请求安全、全局限流与 R2

**Files:**
- Modify: `worker/src/index.js`, `worker/src/community.js`, `worker/migrations/0001_init.sql`, `worker/test/api.test.mjs`, `worker/test/mock-d1.mjs`
- Create: `worker/src/security.js`, `worker/src/media.js`

**Interfaces:**
- Produces: `assertSameOrigin(request)`、`readJsonBody(request)`、`rateLimited(env, kind, key, limit, windowMs)`、`storeImage(env, key, bytes, mime)`。

- [ ] **Step 1: Write the failing test**

```js
test("跨源写请求被拒绝", async () => {
  const res = await call(freshEnv(), "POST", "/api/auth/login", { headers: { Origin: "https://evil.example" }, json: {} });
  assert.equal(res.status, 403);
});
test("限流在新 isolate 仍生效", async () => {
  const env = freshEnv();
  for (let i = 0; i < 10; i++) await call(env, "POST", "/api/auth/login", { ip: "10.9.9.9", json: {} });
  const nextIsolate = (await import(`../src/index.js?isolate=${Date.now()}`)).default;
  const req = new Request("https://aglaia.design/api/auth/login", { method: "POST", headers: { "CF-Connecting-IP": "10.9.9.9", "Content-Type": "application/json" }, body: "{}" });
  assert.equal((await nextIsolate.fetch(req, env)).status, 429);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:worker`
Expected: 跨源请求不是 403，新 isolate 限流不是 429。

- [ ] **Step 3: Write minimal implementation**

所有非 GET／HEAD API 校验 Origin 与 Host；Content-Length 超限直接 413。D1 `rate_limits` 使用固定窗口与原子 UPSERT，失败时关闭注册／登录写操作而不退回内存计数。R2 绑定时头像和作品写对象存储，未绑定时保留现有兼容行为，魔法字节和文件大小限制不变。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:worker`
Expected: 新旧测试全部通过，无密码、令牌或私信进入日志。

### Task 6: 社区分页与账户数据权利

**Files:**
- Modify: `worker/src/community.js`, `worker/src/index.js`, `src/lib/community-client.ts`, `src/lib/community-ui.ts`, `src/views/SettingsPage.astro`
- Test: `worker/test/api.test.mjs`, `worker/test/mock-d1.mjs`

**Interfaces:**
- Produces: feed／people／messages 的 `page`、`limit`、`total`；`GET /api/account/export`、`POST /api/account/delete`；举报和拉黑 API。

- [ ] **Step 1: Write the failing test**

```js
test("动态分页不返回整表", async () => {
  const res = await call(env, "GET", "/api/community/feed?page=2&limit=1");
  assert.equal(res.data.page, 2);
  assert.equal(res.data.limit, 1);
  assert.equal(res.data.posts.length, 1);
  assert.ok(res.data.total >= 2);
});
```

- [ ] **Step 2: Run test to verify it fails**

Expected: 当前接口忽略分页参数并返回整表。

- [ ] **Step 3: Write minimal implementation**

列表 SQL 使用 LIMIT／OFFSET 与 COUNT，作者和互动数据批量查询，避免逐条 N+1；评论和消息采用有界分页。账号导出返回用户本人数据，删除要求当前密码并清除会话及拥有内容；举报和拉黑写入 D1 并阻止被拉黑用户发私信。

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:worker && npm run test:production`
Expected: 分页、越权、删除、导出、举报和拉黑测试通过。

### Task 7: 全量复测与交付

**Files:**
- Test: `test/production.test.mjs`, `test/browser-production.mjs`, `worker/test/api.test.mjs`

- [ ] **Step 1: Run all automated checks**

Run: `npm run test:worker && npm run build && npm run test:production && node test/browser-production.mjs`
Expected: 全部通过，构建无错误，浏览器无 console error 和资源 404。

- [ ] **Step 2: Inspect real-browser states**

检查首页、资源库、社区、法律页、404 与工作台入口；覆盖桌面、手机、小屏横屏、减少动态效果、键盘操作和主要表单。

- [ ] **Step 3: Commit only reviewed production fixes**

```bash
git add src public scripts test worker package.json astro.config.mjs
git commit -m "fix: harden Aglaia production experience"
```

- [ ] **Step 4: Push the existing PR branch and report residual limits**

仅推送 `fix/aglaia-production-refinement-20261210`，不合并。真实用户 CWV、邮件发送、Turnstile 密钥与生产 R2 绑定需部署环境验证，不作为本地已验证事项。
