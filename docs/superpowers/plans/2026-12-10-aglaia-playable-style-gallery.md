# Aglaia Playable Style Gallery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task in the current session. Do not use subagents. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有 39 个艺术风格及详情页之上，实现可搜索、可暂停、可键盘操作、可返回定位的轻量 2.5D 弧形档案画廊，并保留完整静态网格降级。

**Architecture:** `styles-data.mjs` 继续作为唯一共享索引，新增纯 JavaScript 搜索／状态模块和独立 DOM 控制器。Astro 始终输出完整静态列表；浏览器支持且用户未要求减少动态时，再增强为 CSS 3D 轨道。状态、URL 和渲染分离，自动运动只有一个调度器，不引入 WebGL 或外部搜索服务。

**Tech Stack:** Astro 5、TypeScript、原生 CSS 3D、node:test、Playwright、axe-core、现有 `640 × 360` WebP 风格卡片。

**Prerequisite:** 先完成并通过 `docs/superpowers/plans/2026-12-10-aglaia-content-foundation.md`；本计划复用其中的紧凑分类头部、静态内容基础和浏览器回归。

## Global Constraints

- 画廊首先必须可搜索、可暂停、可键盘操作、可返回定位，其次才是空间动效。
- 不强制接管页面滚动；普通垂直滚轮继续滚动页面。
- 不引入 WebGL、大型 3D 引擎、新搜索服务或 Worker API 修改。
- 保留全部 39 个风格、详情路由、双语 Prompt、复制逻辑和静态完整列表。
- 缩略图只用现有 `/brand/styles/{id}-card.webp`；原图 `/brand/styles/{id}-bg.webp` 留在详情页。
- 手动暂停不能被 hover／focus 离开覆盖；页面后台、画廊离屏和减少动态时不得持续运动。
- 验收视口：320、375、768、1440px；不得出现页面级横向溢出。
- 本计划只实施艺术风格试点；组件与效果复用必须在试点全部验收后单独评估。
- 不调整工作台，不合并或部署 PR。

---

### Task 1: 为 39 个风格补齐可检索元数据与素材完整性检查

**Files:**
- Modify: `scripts/extract-styles-data.mjs`
- Modify: `src/lib/styles-data.mjs`（仅由生成器产生）
- Create: `test/style-gallery-data.test.mjs`

**Interfaces:**
- Consumes: 每个 `src/pages/styles/{id}.astro` 已导出的 `style` 对象。
- Produces: `STYLES` 项新增 `definitionEn: string`、`keywords: string[]`；原字段保持不变。
- Produces: `node --test test/style-gallery-data.test.mjs`。

- [ ] **Step 1: Write the failing data test**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { STYLES } from "../src/lib/styles-data.mjs";

test("39 个风格都有检索字段、卡片图和详情原图", () => {
  assert.equal(STYLES.length, 39);
  for (const style of STYLES) {
    assert.ok(style.id && style.nameZh && style.nameEn && style.definition);
    assert.ok(style.definitionEn, `${style.id} 缺 definitionEn`);
    assert.ok(Array.isArray(style.keywords) && style.keywords.length > 0, `${style.id} 缺 keywords`);
    assert.ok(existsSync(new URL(`../public/brand/styles/${style.id}-card.webp`, import.meta.url)), `${style.id} 缺卡片图`);
    assert.ok(existsSync(new URL(`../public/brand/styles/${style.id}-bg.webp`, import.meta.url)), `${style.id} 缺详情原图`);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/style-gallery-data.test.mjs`

Expected: FAIL，当前生成数据没有 `definitionEn` 和 `keywords`。

- [ ] **Step 3: Extend the existing extractor without changing source content**

在 `scripts/extract-styles-data.mjs` 增加数组字段提取并加入输出：

```js
const arrayField = (src, name) => {
  const match = src.match(new RegExp(`${name}:\\s*(\\[[\\s\\S]*?\\])`, "m"));
  if (!match) return [];
  try {
    const value = JSON.parse(match[1]);
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
  } catch {
    throw new Error(`${name} 必须是 JSON 字符串数组`);
  }
};

// 在循环内 definition 之后提取：
const definitionEn = field(src, "definitionEn") || "";
const keywords = arrayField(src, "keywords");
if (!definitionEn || !keywords.length) missing.push(`${id}（检索字段不全）`);

// 替换 styles.push：
styles.push({ id, category: cat, nameZh, nameEn, years, origin, definition, definitionEn, keywords, heroTone });
```

Run: `node scripts/extract-styles-data.mjs`

Expected: `styles: 39` 和 `all 39 extracted, no missing`。

- [ ] **Step 4: Run data tests**

Run: `node --test test/style-gallery-data.test.mjs`

Expected: PASS，39 项及 78 个图片路径全部存在。

- [ ] **Step 5: Commit**

```bash
git add scripts/extract-styles-data.mjs src/lib/styles-data.mjs test/style-gallery-data.test.mjs
git commit -m "feat: expose art style search metadata"
```

---

### Task 2: 纯搜索、暂停状态与 URL 状态模块

**Files:**
- Create: `src/lib/archive-gallery.mjs`
- Create: `test/archive-gallery.test.mjs`

**Interfaces:**
- Produces: `searchStyleItems(items, query)`，返回 `{ item, score, reasons }[]`。
- Produces: `createGalleryState(firstId)`、`reduceGalleryState(state, action)`、`shouldAutoPlay(state, reducedMotion)`。
- Produces: `readGalleryUrl(search, ids)`、`applyGalleryUrl(url, state)`、`visibleGalleryItems(items, selectedId, radius = 4)`。
- Consumes: Task 1 的 `STYLES` 项。

- [ ] **Step 1: Write failing unit tests**

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { STYLES } from "../src/lib/styles-data.mjs";
import { searchStyleItems, createGalleryState, reduceGalleryState, shouldAutoPlay, readGalleryUrl, applyGalleryUrl, visibleGalleryItems } from "../src/lib/archive-gallery.mjs";

test("精确与元数据近似搜索返回真实理由", () => {
  assert.equal(searchStyleItems(STYLES, "包豪斯")[0].item.id, "bauhaus");
  const hits = searchStyleItems(STYLES, "几何 网格");
  assert.ok(hits.some((hit) => hit.item.id === "bauhaus"));
  assert.ok(hits.every((hit) => hit.reasons.length > 0));
  assert.deepEqual(searchStyleItems(STYLES, "不存在的风格"), []);
});

test("手动暂停不被 hover 或 focus 离开覆盖", () => {
  let state = createGalleryState("bauhaus");
  state = reduceGalleryState(state, { type: "PAUSE" });
  state = reduceGalleryState(state, { type: "HOVER", value: true });
  state = reduceGalleryState(state, { type: "HOVER", value: false });
  state = reduceGalleryState(state, { type: "FOCUS", value: false });
  assert.equal(shouldAutoPlay(state, false), false);
  state = reduceGalleryState(state, { type: "PLAY" });
  assert.equal(shouldAutoPlay(state, false), true);
});

test("搜索定位暂停，播放可显式恢复", () => {
  let state = createGalleryState("bauhaus");
  state = reduceGalleryState(state, { type: "LOCATE", id: "minimalism" });
  assert.equal(state.selectedId, "minimalism");
  assert.equal(shouldAutoPlay(state, false), false);
  state = reduceGalleryState(state, { type: "PLAY" });
  assert.equal(shouldAutoPlay(state, false), true);
});

test("首次选中保持暂停，自动步进不会误开搜索暂停", () => {
  let state = createGalleryState("bauhaus");
  state = reduceGalleryState(state, { type: "SELECT", id: "minimalism", pause: true });
  assert.equal(shouldAutoPlay(state, false), false);
  state = reduceGalleryState(state, { type: "SELECT", id: "bauhaus" });
  assert.equal(state.searchPaused, false);
});

test("URL 可复现 q、item、view 并过滤非法条目", () => {
  const ids = STYLES.map((style) => style.id);
  const state = readGalleryUrl("?q=%E5%87%A0%E4%BD%95&item=bauhaus&view=gallery", ids);
  assert.equal(state.q, "几何");
  assert.equal(state.selectedId, "bauhaus");
  assert.equal(state.view, "gallery");
  assert.equal(readGalleryUrl("?item=bad&view=bad", ids).selectedId, ids[0]);
  const url = new URL("https://aglaia.design/styles/?cat=modern");
  applyGalleryUrl(url, state);
  assert.equal(url.searchParams.get("cat"), "modern");
  assert.equal(url.searchParams.get("item"), "bauhaus");
});

test("窗口循环且不复制 DOM 条目", () => {
  const visible = visibleGalleryItems(STYLES, STYLES[0].id, 2);
  assert.equal(visible.length, 5);
  assert.equal(new Set(visible.map((entry) => entry.item.id)).size, 5);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/archive-gallery.test.mjs`

Expected: FAIL，模块不存在。

- [ ] **Step 3: Implement search**

```js
const normalize = (value) => String(value || "").trim().toLocaleLowerCase();

export function searchStyleItems(items, query) {
  const q = normalize(query);
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  return items.flatMap((item) => {
    const names = [item.id, item.nameZh, item.nameEn].map(normalize);
    const fields = [
      { label: "name", values: names },
      { label: "keyword", values: (item.keywords || []).map(normalize) },
      { label: "definition", values: [item.definition, item.definitionEn].map(normalize) },
      { label: "period", values: [item.years, item.origin].map(normalize) },
    ];
    if (!terms.every((term) => fields.some((field) => field.values.some((value) => value.includes(term))))) return [];
    const exact = names.includes(q);
    const reasons = fields.filter((field) => field.values.some((value) => terms.some((term) => value.includes(term)))).map((field) => field.label);
    const score = (exact ? 1000 : 0) + (names.some((name) => name.startsWith(q)) ? 200 : 0) + reasons.length * 20;
    return [{ item, score, reasons }];
  }).sort((a, b) => b.score - a.score || a.item.nameEn.localeCompare(b.item.nameEn));
}
```

- [ ] **Step 4: Implement the state machine**

```js
export function createGalleryState(firstId) {
  return { selectedId: firstId, q: "", view: "gallery", manualPaused: false, hovered: false, focused: false, touched: false, searchPaused: false, inView: true, pageVisible: true };
}

export function reduceGalleryState(state, action) {
  switch (action.type) {
    case "SELECT": return { ...state, selectedId: action.id, searchPaused: action.pause ?? false, touched: action.touch ?? state.touched };
    case "LOCATE": return { ...state, selectedId: action.id, searchPaused: true };
    case "QUERY": return { ...state, q: action.q };
    case "VIEW": return { ...state, view: action.view === "grid" ? "grid" : "gallery" };
    case "PAUSE": return { ...state, manualPaused: true };
    case "PLAY": return { ...state, manualPaused: false, searchPaused: false, touched: false };
    case "HOVER": return { ...state, hovered: action.value };
    case "FOCUS": return { ...state, focused: action.value };
    case "TOUCH": return { ...state, touched: action.value };
    case "IN_VIEW": return { ...state, inView: action.value };
    case "PAGE_VISIBLE": return { ...state, pageVisible: action.value };
    default: return state;
  }
}

export function shouldAutoPlay(state, reducedMotion) {
  return !reducedMotion && state.view === "gallery" && !state.manualPaused && !state.hovered && !state.focused && !state.touched && !state.searchPaused && state.inView && state.pageVisible;
}

export function readGalleryUrl(search, ids) {
  const params = new URLSearchParams(search);
  const requested = params.get("item");
  return { ...createGalleryState(ids.includes(requested) ? requested : ids[0]), q: params.get("q") || "", view: params.get("view") === "grid" ? "grid" : "gallery", searchPaused: Boolean(requested || params.get("q")) };
}

export function applyGalleryUrl(url, state) {
  if (state.q) url.searchParams.set("q", state.q); else url.searchParams.delete("q");
  if (state.selectedId) url.searchParams.set("item", state.selectedId); else url.searchParams.delete("item");
  url.searchParams.set("view", state.view);
  return url;
}

export function visibleGalleryItems(items, selectedId, radius = 4) {
  const selected = Math.max(0, items.findIndex((item) => item.id === selectedId));
  return Array.from({ length: Math.min(radius * 2 + 1, items.length) }, (_, slot) => {
    const offset = slot - Math.min(radius, Math.floor((items.length - 1) / 2));
    const index = (selected + offset + items.length) % items.length;
    return { item: items[index], offset };
  });
}
```

- [ ] **Step 5: Run unit tests**

Run: `node --test test/archive-gallery.test.mjs test/style-gallery-data.test.mjs`

Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add src/lib/archive-gallery.mjs test/archive-gallery.test.mjs
git commit -m "feat: add testable archive gallery state"
```

---

### Task 3: Astro 静态列表与渐进增强画廊骨架

**Files:**
- Create: `src/components/gallery/ArchiveGallery.astro`
- Create: `src/components/gallery/archive-gallery.css`
- Modify: `src/views/StylesIndexPage.astro`
- Modify: `test/production.test.mjs`
- Create: `test/browser-gallery.mjs`

**Interfaces:**
- Produces: `<ArchiveGallery lang={lang} items={STYLES} />`。
- Produces: `[data-gallery-root]`、`[data-gallery-stage]`、`[data-gallery-grid]`、39 个 `[data-gallery-grid-item]`。
- Consumes: Task 2 的纯模块；客户端控制器在 Task 4 接入。

- [ ] **Step 1: Write failing markup and no-JavaScript tests**

在 `test/production.test.mjs` 增加：

```js
test("风格索引保留完整静态列表并引入画廊", () => {
  const page = read("src/views/StylesIndexPage.astro");
  const gallery = read("src/components/gallery/ArchiveGallery.astro");
  assert.match(page, /ArchiveGallery/);
  assert.match(gallery, /items\.map/);
  assert.match(gallery, /data-style-row/);
  assert.match(gallery, /data-cat=\{s\.category\}/);
});
```

创建 `test/browser-gallery.mjs`，先加入：

```js
import { chromium } from "playwright";
import assert from "node:assert/strict";
const base = process.env.AGLAIA_PREVIEW_URL || "http://127.0.0.1:7102";
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ javaScriptEnabled: false });
const page = await context.newPage();
await page.goto(`${base}/styles/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("[data-gallery-grid-item]").count(), 39);
assert.equal(await page.locator("[data-gallery-stage]").isVisible(), false);
assert.equal(await page.locator("[data-gallery-control]:visible").count(), 0);
assert.equal(await page.locator("[data-gallery-search]").getAttribute("action"), "/search");
assert.equal(await page.locator("[data-gallery-grid-item] h3").allTextContents().then((names) => names.includes("包豪斯")), true);
await browser.close();
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run test:production && node test/browser-gallery.mjs`

Expected: FAIL，`ArchiveGallery` 和静态列表标记不存在。

- [ ] **Step 3: Implement the server-rendered component**

`ArchiveGallery.astro` 输出工具区、初始隐藏的舞台和始终存在的静态网格。JSON 仅包含必要字段，静态网格链接使用 `lp(lang, `/styles/${s.id}`)`：

```astro
---
import { lp, type Lang } from "../../lib/i18n";
import "./archive-gallery.css";
const { lang, items } = Astro.props;
const en = lang === "en";
const data = items.map((s) => ({ id: s.id, category: s.category, nameZh: s.nameZh, nameEn: s.nameEn, years: s.years, origin: s.origin, definition: s.definition, definitionEn: s.definitionEn, keywords: s.keywords, image: `/brand/styles/${s.id}-card.webp` }));
---
<section data-gallery-root data-lang={lang} class="archive-gallery" aria-label={en ? "Playable art style archive" : "可游玩艺术风格档案"}>
  <div class="gallery-toolbar">
    <form data-gallery-search action={lp(lang, "/search")} method="get" role="search"><label for="gallery-query">{en ? "Search art styles" : "搜索艺术风格"}</label><input id="gallery-query" name="q" type="search" autocomplete="off" /><button type="submit">{en ? "Search" : "搜索"}</button></form>
    <button type="button" data-gallery-prev data-gallery-control hidden aria-label={en ? "Previous style" : "上一个风格"}>‹</button>
    <button type="button" data-gallery-play data-gallery-control hidden aria-pressed="false">{en ? "Pause" : "暂停"}</button>
    <button type="button" data-gallery-next data-gallery-control hidden aria-label={en ? "Next style" : "下一个风格"}>›</button>
    <button type="button" data-gallery-view data-gallery-control hidden aria-pressed="false">{en ? "Grid view" : "网格视图"}</button>
  </div>
  <div data-gallery-results role="region" aria-label={en ? "Search results" : "搜索结果"}></div>
  <div data-gallery-stage hidden class="gallery-stage"><div data-gallery-track class="gallery-track"></div><article data-gallery-current></article><p data-gallery-position></p></div>
  <div data-gallery-grid class="gallery-grid">
    {items.map((s) => <a data-gallery-grid-item data-style-row data-cat={s.category} href={lp(lang, `/styles/${s.id}`)}><img src={`/brand/styles/${s.id}-card.webp`} alt={en ? `Aglaia in ${s.nameEn} style` : `阿格莱亚变身${s.nameZh}`} width="640" height="360" loading="lazy" /><h3>{en ? s.nameEn : s.nameZh}</h3><p>{s.years} · {s.origin}</p></a>)}
  </div>
  <script type="application/json" data-gallery-data set:html={JSON.stringify(data).replace(/</g, "\\u003c")}></script>
</section>
```

将组件放在风格索引紧凑头部与现有分类筛选之后，用其静态网格替换原网格；原时期筛选继续作用于 `[data-gallery-grid-item]`。在现有筛选 `apply()` 末尾增加 `window.dispatchEvent(new CustomEvent("aglaia:style-category", { detail: { cat } }))`，供增强控制器同步过滤画廊；无 JavaScript 时舞台保持 `hidden`，39 个真实链接全部可读。

- [ ] **Step 4: Run fallback tests**

Run: `npm run test:production && node test/browser-gallery.mjs`

Expected: PASS；无 JavaScript 无空白区域，39 个详情链接存在。

- [ ] **Step 5: Commit**

```bash
git add src/components/gallery src/views/StylesIndexPage.astro test/production.test.mjs test/browser-gallery.mjs
git commit -m "feat: add accessible archive gallery fallback"
```

---

### Task 4: 2.5D 弧形轨道、统一暂停调度与选中行为

**Files:**
- Create: `src/components/gallery/archive-gallery-client.ts`
- Modify: `src/components/gallery/ArchiveGallery.astro`
- Modify: `src/components/gallery/archive-gallery.css`
- Modify: `test/browser-gallery.mjs`

**Interfaces:**
- Consumes: `createGalleryState`、`reduceGalleryState`、`shouldAutoPlay`、`visibleGalleryItems`。
- Produces: 每个可见卡片为 `<button data-gallery-card data-id>`，当前详情为 `<a data-gallery-detail>`。
- Produces: `3200ms` 单组自动步进；无 requestAnimationFrame 无限循环。

- [ ] **Step 1: Write failing interaction tests**

在 `test/browser-gallery.mjs` 的无 JavaScript 检查后、关闭浏览器前增加正常上下文：

```js
const active = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await active.goto(`${base}/styles/?view=gallery`, { waitUntil: "networkidle" });
assert.equal(await active.locator("[data-gallery-stage]").isVisible(), true);
assert.ok(await active.locator("[data-gallery-card]").count() <= 9);
await active.locator("[data-gallery-play]").click();
const pausedId = await active.locator("[data-gallery-current] [data-gallery-detail]").getAttribute("data-id");
await active.locator("[data-gallery-stage]").hover();
await active.mouse.move(0, 0);
await active.waitForTimeout(3500);
assert.equal(await active.locator("[data-gallery-current] [data-gallery-detail]").getAttribute("data-id"), pausedId);
await active.locator("[data-gallery-next]").click();
assert.equal(await active.locator("[data-gallery-current] [data-gallery-detail]").getAttribute("data-id") === pausedId, false);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test/browser-gallery.mjs`

Expected: FAIL，舞台仍隐藏且没有画廊卡片。

- [ ] **Step 3: Implement the DOM renderer and scheduler**

在 `ArchiveGallery.astro` 末尾加入 `<script>import "./archive-gallery-client";</script>`。客户端读取 JSON，使用 `readGalleryUrl(location.search, ids)` 初始化状态，并保留当前分类项目。`render()` 只重建当前窗口，按钮文本和详情字段使用 `textContent`。自动调度必须遵守：

```ts
type GalleryItem = {
  id: string; category: string; nameZh: string; nameEn: string; years: string; origin: string;
  definition: string; definitionEn: string; keywords: string[]; image: string;
};
const items = JSON.parse(root.querySelector("[data-gallery-data]")?.textContent || "[]") as GalleryItem[];
let activeItems = items;
let state = readGalleryUrl(location.search, items.map((item) => item.id));
let timer = 0;

const nextId = (direction: number) => {
  if (!activeItems.length) return state.selectedId;
  const current = Math.max(0, activeItems.findIndex((item) => item.id === state.selectedId));
  return activeItems[(current + direction + activeItems.length) % activeItems.length].id;
};
const stop = () => { if (timer) { clearTimeout(timer); timer = 0; } };
const schedule = () => {
  stop();
  if (!shouldAutoPlay(state, motion.matches)) return;
  timer = window.setTimeout(() => {
    dispatch({ type: "SELECT", id: nextId(1) });
  }, 3200);
};
const dispatch = (action) => {
  state = reduceGalleryState(state, action);
  render();
  schedule();
};
```

本任务先不接 URL 写入；Task 5 在 `dispatch()` 的 `render()` 与 `schedule()` 之间加入 `syncUrl()`，避免引用尚未定义的函数。

初始化时计算 `staticOnly = motion.matches || !CSS.supports("transform-style", "preserve-3d") || Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData)`。`staticOnly` 为 true 时保持舞台隐藏、显示静态网格并保留表单的全站搜索提交；否则移除 `[data-gallery-control]` 的 `hidden`，按 `state.view` 切换舞台和网格，并在搜索提交时 `preventDefault()` 后执行画廊内定位。完成事件绑定后调用 `render()` 和 `schedule()`。播放按钮根据 `shouldAutoPlay(state, motion.matches)` 决定动作：当前会自动运动时分发 `PAUSE`，否则分发 `PLAY`，所以带 `item` 的搜索定位状态点击一次是显式恢复播放，不带定位参数的默认状态点击一次才是手动暂停。

卡片指针点击规则：未选中时分发 `{ type: "SELECT", id, pause: true }`，居中后保持暂停；已选中时导航到详情。`mouseenter`／`mouseleave` 分发 `HOVER`，`focusin`／`focusout` 分发 `FOCUS`，触屏选中分发 `TOUCH`。前后按钮与方向键分发 `SELECT`，`Escape` 将焦点移到搜索框。`IntersectionObserver` 分发 `IN_VIEW`，`visibilitychange` 分发 `PAGE_VISIBLE`；卸载时 `stop()` 并断开 observer。

轨道使用 `touch-action: pan-y` 和 Pointer Events。只有 `abs(dx) > abs(dy) + 8` 才认定为横向拖拽，位移超过 48px 后分发一次 `SELECT`；未达到阈值时保留卡片点击，纵向手势不 `preventDefault()`。触控板仅在 `abs(deltaX) > abs(deltaY)` 且横向增量超过 24 时按 350ms 节流切换一项，纵向滚轮始终交还页面。拖拽与触控板切换先分发 `{ type: "TOUCH", value: true }` 再选中，确保暂停且不能形成第二个连续动画循环。

- [ ] **Step 4: Implement the arc with transforms only**

`archive-gallery.css` 使用 `perspective` 和每张卡的 CSS 变量，不移动整个页面：

```css
.gallery-stage { position: relative; overflow: hidden; }
.gallery-track { position: relative; min-height: 340px; perspective: 1100px; transform-style: preserve-3d; }
.gallery-card {
  position: absolute; left: 50%; top: 24px; width: min(420px, 68vw);
  transform: translateX(calc(-50% + var(--x, 0px))) translateZ(var(--z, 0px)) rotateY(var(--r, 0deg));
  opacity: var(--opacity, 1);
  transition: transform 480ms cubic-bezier(.22,1,.36,1), opacity 240ms ease;
}
.gallery-card[aria-current="true"] { z-index: 2; }
@media (max-width: 640px) {
  .gallery-track { min-height: 250px; perspective: 800px; }
}
@media (prefers-reduced-motion: reduce) {
  .gallery-stage { display: none !important; }
  .gallery-card { transition: none; }
}
```

`render()` 对 `visibleGalleryItems` 返回的每项计算并设置变量，不在 CSS 中用乘法混合长度与数字：

```ts
const compact = window.matchMedia("(max-width: 640px)").matches;
for (const { item, offset } of visibleGalleryItems(activeItems, state.selectedId)) {
  const distance = Math.abs(offset);
  const card = document.createElement("button");
  card.style.setProperty("--x", `${offset * (compact ? window.innerWidth * 0.58 : 210)}px`);
  card.style.setProperty("--z", `${distance * (compact ? -55 : -95)}px`);
  card.style.setProperty("--r", `${offset * (compact ? -8 : -12)}deg`);
  card.style.setProperty("--opacity", String(Math.max(0.2, 1 - distance * 0.16)));
  card.setAttribute("aria-current", String(offset === 0));
  // 创建图片、名称和选择行为；文本一律使用 textContent。
}
```

监听 `resize` 时重新渲染空间变量。`aria-current` 仅为当前项；不要生成循环克隆 DOM，`visibleGalleryItems` 已负责循环索引。

- [ ] **Step 5: Run interaction tests**

Run: `node --test test/archive-gallery.test.mjs && node test/browser-gallery.mjs`

Expected: PASS；最多九张真实按钮卡，手动暂停跨 hover 保持，前后切换与链接正确。

- [ ] **Step 6: Commit**

```bash
git add src/components/gallery test/browser-gallery.mjs
git commit -m "feat: add playable 2.5d style gallery"
```

---

### Task 5: 搜索定位、可分享 URL 与详情返回恢复

**Files:**
- Modify: `src/components/gallery/archive-gallery-client.ts`
- Modify: `src/components/gallery/ArchiveGallery.astro`
- Modify: `test/archive-gallery.test.mjs`
- Modify: `test/browser-gallery.mjs`

**Interfaces:**
- Consumes: `searchStyleItems`、`readGalleryUrl`、`applyGalleryUrl`。
- Produces: `?q=<query>&item=<slug>&view=gallery|grid`。
- Produces: `sessionStorage["aglaia:gallery-return"]`，结构 `{ path, scrollY }`。

- [ ] **Step 1: Write failing browser tests**

```js
await active.goto(`${base}/styles/`, { waitUntil: "networkidle" });
await active.locator("#gallery-query").fill("包豪斯");
await active.locator("[data-gallery-search] button").click();
assert.equal(await active.locator("[data-gallery-current] [data-gallery-detail]").getAttribute("data-id"), "bauhaus");
await active.locator("#gallery-query").fill("几何 网格");
await active.locator("[data-gallery-search] button").click();
const bauhausResult = active.locator("[data-gallery-result][data-id='bauhaus']");
assert.equal(await bauhausResult.count(), 1);
await bauhausResult.click();
assert.equal(new URL(active.url()).searchParams.get("item"), "bauhaus");
assert.equal(new URL(active.url()).searchParams.get("q"), "几何 网格");
await active.locator("[data-gallery-detail]").click();
await active.goBack({ waitUntil: "networkidle" });
assert.equal(new URL(active.url()).searchParams.get("item"), "bauhaus");
assert.equal(await active.locator("[data-gallery-current] [data-gallery-detail]").getAttribute("data-id"), "bauhaus");
await active.locator("[data-style-filter='early']").click();
assert.equal(new URL(active.url()).searchParams.get("cat"), "early");
assert.equal(await active.locator("[data-gallery-current] [data-gallery-detail]").getAttribute("data-id"), "impressionism");
await active.locator("[data-style-filter='modern']").click();
await active.locator("[data-gallery-view]").click();
assert.equal(new URL(active.url()).searchParams.get("view"), "grid");
assert.equal(await active.locator("[data-gallery-grid]").isVisible(), true);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test/browser-gallery.mjs`

Expected: FAIL，搜索结果、URL 和视图状态尚未接入。

- [ ] **Step 3: Implement search results and URL synchronization**

控制器保留 `activeItems`。抽出 `applyCategory(cat)`：按 `item.category` 过滤，清空查询与搜索结果；若当前选中项不在结果中且结果非空，则对第一项分发 `LOCATE`，空结果则停止调度并保留清除筛选入口。监听 `aglaia:style-category` 时调用 `applyCategory(event.detail.cat)`，初始化时也用 URL 中经过 `STYLE_CATEGORIES` 校验的 `cat` 调用一次，保证直接打开分类链接与点击筛选一致。搜索只查询 `activeItems`，静态网格仍由原筛选脚本处理，`cat` 继续由 `applyGalleryUrl` 原样保留。

提交搜索时，唯一精确命中直接定位，其余结果显示匹配原因：

```ts
const hits = searchStyleItems(activeItems, query);
dispatch({ type: "QUERY", q: query });
if (hits[0]?.score >= 1000) {
  dispatch({ type: "LOCATE", id: hits[0].item.id });
  renderResults([]);
} else {
  renderResults(hits);
}
```

每个结果按钮设置 `data-gallery-result` 和 `data-id`，附属理由来自固定映射 `{ name, keyword, definition, period }`，不拼接用户 HTML。点击结果时把该命中的 `reasons` 存入 `activeReasons`，再 `dispatch({ type: "LOCATE", id })` 并清空结果区域但保留 `q`；精确命中也保存对应理由。当前作品信息在 `q` 存在时展示这些真实匹配理由，普通手动选择或清除查询时清空 `activeReasons`。无结果显示清除按钮、现有 `STYLE_CATEGORIES` 推荐分类和“查看全部搜索”链接；推荐分类复用真实筛选行为，不生成智能推荐。中文全站链接到 `/search?q=`，英文链接到 `/en/search?q=`，并保留静态列表入口。

定义 `syncUrl()`，并在 Task 4 的 `dispatch()` 中按 `render()` → `syncUrl()` → `schedule()` 的顺序调用。同步只替换当前历史项，不新增历史记录：

```ts
const syncUrl = () => {
  const url = applyGalleryUrl(new URL(location.href), state);
  history.replaceState({ gallery: true }, "", url);
};

const dispatch = (action) => {
  state = reduceGalleryState(state, action);
  render();
  syncUrl();
  schedule();
};
```

画廊详情链接和静态网格详情链接都在进入前记录同一状态：

```ts
root.addEventListener("click", (event) => {
  const link = (event.target as HTMLElement).closest("a[href*='/styles/']");
  if (!link) return;
  sessionStorage.setItem("aglaia:gallery-return", JSON.stringify({ path: location.pathname, scrollY: window.scrollY }));
});
```

`pageshow` 时若路径匹配，先按 URL 渲染，再 `scrollTo({ top: saved.scrollY, behavior: "auto" })` 并删除记录；浏览器原生前进后退仍由 URL 状态决定，不在每次卡片移动时新增历史。

- [ ] **Step 4: Run state and browser tests**

Run: `node --test test/archive-gallery.test.mjs && node test/browser-gallery.mjs`

Expected: PASS；搜索、无结果、视图、分享 URL、详情返回与滚动位置均恢复。

- [ ] **Step 5: Commit**

```bash
git add src/components/gallery test/archive-gallery.test.mjs test/browser-gallery.mjs
git commit -m "feat: connect gallery search and return state"
```

---

### Task 6: 响应式、可访问性、性能与整体验收

**Files:**
- Modify: `src/components/gallery/archive-gallery.css`
- Modify: `src/components/gallery/archive-gallery-client.ts`
- Modify: `test/browser-gallery.mjs`
- Output: `test-results/gallery-{320,375,768,1440}.png`

**Interfaces:**
- Produces: 艺术风格试点验收证据。
- Consumes: 全部前置任务和内容基础计划的浏览器回归。

- [ ] **Step 1: Add failing accessibility and reduced-motion checks**

```js
const reduced = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
await reduced.goto(`${base}/styles/`, { waitUntil: "networkidle" });
assert.equal(await reduced.locator("[data-gallery-stage]").isVisible(), false);
assert.equal(await reduced.locator("[data-gallery-grid-item]").count(), 39);

await active.goto(`${base}/styles/?item=bauhaus`, { waitUntil: "networkidle" });
await active.locator("[data-gallery-play]").click();
await active.locator("[data-gallery-next]").focus();
await active.keyboard.press("ArrowRight");
await active.keyboard.press("Escape");
assert.equal(await active.evaluate(() => document.activeElement?.id), "gallery-query");
assert.equal(await active.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
```

- [ ] **Step 2: Run tests to verify any remaining failure**

Run: `node test/browser-gallery.mjs`

Expected: 若焦点、减少动态或视口断言失败，记录具体失败项后只修复对应行为；若已通过，本步骤作为预防性回归通过记录，不制造额外改动。

- [ ] **Step 3: Complete responsive and accessibility behavior**

确保播放按钮 `aria-pressed` 表示“用户已暂停”，视图按钮 `aria-pressed` 表示“网格视图已启用”。当前位置可见文本为 `艺术风格 · 包豪斯 · 12／39`，并同时显示“自动浏览”或“已暂停”；自动步进不更新 live region，只有用户主动选择时更新一次。图片失败时用名称卡片替换图片并保留详情按钮。所有按钮最小点击高度 44px，焦点轮廓不被 `overflow` 裁掉。工具区使用带实色背景的 `position: sticky`，其高度和层级不得遮挡搜索结果、作品名称或详情按钮。监听 `motion.change`，运行中改为减少动态时立即停止计时器并切换静态网格。分别对画廊和网格状态运行一次 axe-core WCAG A／AA 扫描，新增问题必须修复后再验收。

- [ ] **Step 4: Measure loading and motion without claiming real-user CWV**

在浏览器收集中：

```js
const requests = [];
active.on("request", (request) => requests.push(request.url()));
await active.goto(`${base}/styles/?item=bauhaus`, { waitUntil: "networkidle" });
assert.equal(requests.some((url) => url.includes("-bg.webp")), false);
const cardRequests = requests.filter((url) => url.includes("-card.webp"));
assert.ok(cardRequests.length <= 9, `画廊首屏加载了 ${cardRequests.length} 张卡片图`);
const frameStats = await active.evaluate(async () => {
  const intervals = [];
  let previous = performance.now();
  for (let i = 0; i < 90; i++) {
    const now = await new Promise(requestAnimationFrame);
    intervals.push(now - previous);
    previous = now;
  }
  intervals.sort((a, b) => a - b);
  return { median: intervals[45], p95: intervals[85] };
});
console.log({ cardRequests: cardRequests.length, frameStats });
```

同时用 `PerformanceObserver({ type: "longtask" })` 记录交互长任务；该数据只作为本机对比，不称为真实用户 Core Web Vitals。

- [ ] **Step 5: Run the complete regression suite**

Run: `npm run test:worker && npm run build && npm run test:production && node --test test/archive-gallery.test.mjs test/style-gallery-data.test.mjs && node test/browser-production.mjs && node test/browser-gallery.mjs && node test/browser-community.mjs`

Expected: 全部通过；构建无错误，39 个风格、英文详情路由、双语 Prompt、社区功能和减少动态无回退。

- [ ] **Step 6: Capture previews and verify branch boundaries**

保存 320、375、768、1440px 的画廊与静态网格截图，并检查手机首屏包含搜索、主作品和详情入口。运行：

```bash
git diff --name-only 80e9e03 -- src/views/WorkbenchPage.astro src/pages/workbench.astro src/pages/en/workbench.astro
git status --short
```

Expected: 工作台路径无输出；状态只包含本计划审查过的文件。

- [ ] **Step 7: Commit the verified pilot**

```bash
git add src/components/gallery test/browser-gallery.mjs
git commit -m "test: verify the playable style gallery pilot"
```

## Pilot Gate

只有 Task 6 全部通过后，才把同一展示组件评估用于 37 个组件和 30 个效果。复用前必须分别确认演示卡尺寸、交互冲突、图片请求和详情返回，不得直接把艺术风格参数复制过去。Prompt、文章、工具、资源等文本型内容继续使用列表／网格，不在后续复用中 3D 化。
