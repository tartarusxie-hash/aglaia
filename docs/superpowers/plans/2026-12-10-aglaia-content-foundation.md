# Aglaia Content Experience Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task in the current session. Do not use subagents. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不替换 Aglaia 品牌与内容的前提下，完成首页任务分流、资源库紧凑目录、分类头部和艺术风格详情阅读体验，为 B+ 画廊提供稳定的内容基础。

**Architecture:** 保持 Astro 5 静态双语站点和现有 collections／风格页面数据源，把首页与目录展示拆成职责单一的 Astro 组件。先让无 JavaScript 的内容、搜索链接、静态卡片和详情页完整可用，再由另一份计划渐进增强画廊。

**Tech Stack:** Astro 5、TypeScript、Tailwind CSS 3、node:test、Playwright、axe-core。

## Global Constraints

- 不另起一套网站，不替换现有品牌视觉。
- 内容重新分层，不以“页面更短”为理由删除知识内容。
- 保留 `hero.webm`、`hero.mp4`、`hero-poster.jpg`、`preface-bg.webp`、全部吉祥物和 39／37／30 项内容。
- 搜索沿用 `/search` 和现有索引，复制沿用现有按钮逻辑；不重构内容 schema，不修改 Worker API。
- 首页品牌片是唯一持续运动的品牌主角；其他内容只做一次短促揭示。
- 验收视口：320、375、768、1440px；不得出现页面级横向溢出。
- 英文页面复用相同结构，不单独建立另一套布局。
- 不调整工作台，不合并或部署 PR。
- 每个行为缺陷先增加失败测试，确认失败原因后再写实现。

---

### Task 1: 首页品牌落版 CTA、任务搜索与静态精选

**Files:**
- Create: `src/components/home/HomeTasks.astro`
- Create: `src/components/home/FeaturedArchive.astro`
- Modify: `src/views/Home.astro`
- Modify: `src/layouts/Base.astro`
- Test: `test/production.test.mjs`
- Test: `test/browser-production.mjs`

**Interfaces:**
- Produces: `<HomeTasks lang={lang} />`、`<FeaturedArchive lang={lang} />`。
- Produces: 首页 `#home-tasks`、`#featured-archive`、`#home-preface`、`#home-community`，以及 `[data-home-tab]`／`[data-home-panel]`。
- Consumes: 现有 `STYLES`、`entries`、`effects`、`lp(lang, path)`。

- [ ] **Step 1: Write the failing tests**

在 `test/production.test.mjs` 增加：

```js
test("首页保留品牌片并提供任务搜索与静态精选", () => {
  const home = read("src/views/Home.astro");
  assert.match(home, /hero\.webm/);
  assert.match(home, /HomeTasks/);
  assert.match(home, /FeaturedArchive/);
  assert.match(home, /id="hero-settled"/);
  assert.match(home, /id="home-tasks"/);
  assert.doesNotMatch(home, /scroll-snap-type:\s*y/);
  assert.doesNotMatch(home, /MarqueeRow/);
});
```

在 `test/browser-production.mjs` 增加：

```js
await page.goto(`${base}/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#home-tasks input[name='q']").count(), 1);
assert.equal(await page.locator("#featured-archive [data-home-tab]").count(), 3);
await page.locator("[data-home-tab='effects']").click();
assert.equal(await page.locator("[data-home-panel='effects']").isVisible(), true);
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run test:production`

Expected: FAIL，当前首页没有 `HomeTasks`、`FeaturedArchive`，仍包含整页贴靠和 `MarqueeRow`。

Run: `node test/browser-production.mjs`（先在另一终端运行 `npm run dev -- --host 127.0.0.1 --port 7102`）

Expected: FAIL，找不到 `#home-tasks`。

- [ ] **Step 3: Implement the home task component**

创建 `HomeTasks.astro`，使用原生 GET 表单，无 JavaScript 也可搜索：

```astro
---
import { dict, lp, type Lang } from "../../lib/i18n";
import { entries, effects } from "../../lib/content";
import { STYLES } from "../../lib/styles-data";
const { lang } = Astro.props as { lang: Lang };
const en = lang === "en";
const d = dict(lang);
const cards = [
  { href: "/styles", count: STYLES.length, zh: "艺术风格", en: "Art styles", descZh: "定义整体视觉", descEn: "Define the visual language" },
  { href: "/components", count: entries.length, zh: "组件", en: "Components", descZh: "找到界面零件", descEn: "Find interface parts" },
  { href: "/effects", count: effects.length, zh: "效果", en: "Effects", descZh: "理解交互动效", descEn: "Explore motion and interaction" },
];
---
<section id="home-tasks" class="mx-auto max-w-6xl scroll-mt-24 px-4 py-14 sm:px-6 sm:py-20" aria-labelledby="home-tasks-title">
  <h2 id="home-tasks-title" class="text-3xl font-bold tracking-tight">{en ? "Find the name. Take the prompt." : "查名字，拿提示词，让 AI 做设计。"}</h2>
  <form action={lp(lang, "/search")} method="get" role="search" class="mt-7 flex max-w-2xl gap-2">
    <label class="sr-only" for="home-search">{en ? "Search the archive" : "搜索设计档案"}</label>
    <input id="home-search" name="q" type="search" placeholder={en ? "Glassmorphism / login form" : "玻璃拟态／登录表单"} class="min-w-0 flex-1 rounded-md border border-linestrong bg-surface px-4 py-3" />
    <button class="rounded-md bg-primary px-5 py-3 font-semibold text-onprimary">{en ? "Search" : "搜索"}</button>
  </form>
  <div class="mt-8 grid gap-4 sm:grid-cols-3">
    {cards.map((card) => <a href={lp(lang, card.href)} class="rounded-xl border border-line p-5 transition-colors hover:border-ink">
      <span class="text-sm text-muted">{card.count}</span>
      <h3 class="mt-2 text-xl font-semibold">{en ? card.en : card.zh}</h3>
      <p class="mt-2 text-sm text-ink2">{en ? card.descEn : card.descZh}</p>
    </a>)}
  </div>
  <nav class="mt-5 flex flex-wrap gap-x-4 gap-y-2 text-sm text-ink2" aria-label={en ? "More resources" : "更多资源"}>
    {(["prompts", "resources", "learn", "skills", "fonts"] as const).map((key) => <a class="underline underline-offset-4" href={lp(lang, `/${key}`)}>{d.nav[key]}</a>)}
  </nav>
</section>
```

- [ ] **Step 4: Implement static featured tabs**

创建 `FeaturedArchive.astro`。服务端输出三个完整面板，默认仅显示风格；脚本只切换 `hidden` 和 `aria-selected`，不创建轮播。每类调用 `.slice(0, 6)`，风格图使用现有 `/brand/styles/${id}-card.webp`，组件使用 `LibraryCard`，效果使用 `EffectCard`。

```astro
---
import { lp, type Lang } from "../../lib/i18n";
import { entries, effects } from "../../lib/content";
import { STYLES } from "../../lib/styles-data";
import LibraryCard from "../LibraryCard.astro";
import EffectCard from "../EffectCard.astro";
const { lang } = Astro.props as { lang: Lang };
const en = lang === "en";
const tabs = [["styles", en ? "Styles" : "风格"], ["components", en ? "Components" : "组件"], ["effects", en ? "Effects" : "效果"]] as const;
---
<section id="featured-archive" class="mx-auto max-w-6xl px-4 py-14 sm:px-6" aria-labelledby="featured-title">
  <h2 id="featured-title" class="text-2xl font-bold">{en ? "Selected archive" : "精选档案"}</h2>
  <div role="tablist" class="mt-5 flex gap-2" aria-label={en ? "Featured archive type" : "精选档案类型"}>
    {tabs.map(([key, label], i) => <button type="button" role="tab" id={`home-tab-${key}`} aria-controls={`home-panel-${key}`} aria-selected={i === 0 ? "true" : "false"} data-home-tab={key} class="rounded-full border border-line px-4 py-2">{label}</button>)}
  </div>
  <div id="home-panel-styles" role="tabpanel" aria-labelledby="home-tab-styles" data-home-panel="styles" class="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3">
    {STYLES.slice(0, 6).map((s) => <a href={lp(lang, `/styles/${s.id}`)}><img src={`/brand/styles/${s.id}-card.webp`} alt={en ? `Aglaia in ${s.nameEn} style` : `阿格莱亚变身${s.nameZh}`} width="640" height="360" loading="lazy" class="aspect-video rounded-lg object-cover" /><h3 class="mt-2 font-semibold">{en ? s.nameEn : s.nameZh}</h3><p class="text-xs text-muted">{en ? s.nameZh : s.nameEn}</p><p class="text-xs text-muted">{s.years} · {s.origin}</p></a>)}
  </div>
  <div id="home-panel-components" role="tabpanel" aria-labelledby="home-tab-components" data-home-panel="components" hidden class="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3">{entries.slice(0, 6).map((item) => <LibraryCard lang={lang} item={item} />)}</div>
  <div id="home-panel-effects" role="tabpanel" aria-labelledby="home-tab-effects" data-home-panel="effects" hidden class="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3">{effects.slice(0, 6).map((item) => <EffectCard lang={lang} item={item} />)}</div>
  <script>
    const tabs = Array.from(document.querySelectorAll("[data-home-tab]"));
    const activate = (tab) => {
      const key = tab.getAttribute("data-home-tab");
      tabs.forEach((item) => {
        item.setAttribute("aria-selected", String(item === tab));
        (item as HTMLElement).tabIndex = item === tab ? 0 : -1;
      });
      document.querySelectorAll("[data-home-panel]").forEach((panel) => { (panel as HTMLElement).hidden = panel.getAttribute("data-home-panel") !== key; });
    };
    tabs.forEach((tab, index) => {
      (tab as HTMLElement).tabIndex = index === 0 ? 0 : -1;
      tab.addEventListener("click", () => activate(tab));
      tab.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes((event as KeyboardEvent).key)) return;
        event.preventDefault();
        const key = (event as KeyboardEvent).key;
        const next = key === "Home" ? 0 : key === "End" ? tabs.length - 1 : (index + (key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        activate(tabs[next]);
        (tabs[next] as HTMLElement).focus();
      });
    });
  </script>
  <noscript><style>[data-home-tab] { display: none; } [data-home-panel][hidden] { display: grid; }</style></noscript>
</section>
```

无 JavaScript 时隐藏不可操作的 Tab 按钮并展开三个静态面板，确保组件与效果内容也可直接阅读。

- [ ] **Step 5: Recompose the homepage without removing the film**

在 `Home.astro` 保留现有视频元素和播放逻辑，把 `#hero-settled` 改为以下落版层，保留原 `hero-replay` id 以继续使用现有事件：

```astro
<div id="hero-settled" hidden class="absolute inset-x-0 bottom-8 flex justify-center px-4">
  <div class="pointer-events-auto max-w-xl rounded-xl bg-ink/75 p-5 text-center text-white backdrop-blur">
    <p class="text-xl font-semibold">{en ? "Find the name. Take the prompt. Let AI design." : "查名字，拿提示词，让 AI 做设计。"}</p>
    <div class="mt-4 flex flex-wrap justify-center gap-3">
      <a href="#home-tasks" class="rounded-md bg-white px-4 py-2 text-ink">{en ? "Explore the archive" : "进入设计档案"}</a>
      <a href={lp(lang, "/search")} class="rounded-md border border-white px-4 py-2">{en ? "Search directly" : "直接搜索"}</a>
      <button id="hero-replay" type="button" class="rounded-md border border-white px-4 py-2">{en ? "Watch again" : "再看一次"}</button>
    </div>
  </div>
</div>
```

保留 `#slide-film` 及视频，删除旧 `slide-styles`、`slide-components` 和全屏序言节点。其后依次插入 `<HomeTasks lang={lang} />`、`<FeaturedArchive lang={lang} />`、包含“查名字／看示例／复制 Prompt”三步的 `#home-how`、带 `preface-bg.webp` 和关于页链接的 `#home-preface`、带社区真实链接的 `#home-community`。删除全局 `html { scroll-snap-type: y proximity; }` 与 `MarqueeRow`、`StyleCarousel` 引用。Base 桌面和移动导航各增加一个指向 `lp(lang, "/search")`、文案为 `d.nav.search` 的真实链接。

- [ ] **Step 6: Run focused tests**

Run: `npm run test:production && node test/browser-production.mjs`

Expected: 首页、轮播旧断言已按新信息架构更新；320／375／768／1440 无横向溢出，精选 Tab、搜索表单、品牌片和减少动态测试通过。

- [ ] **Step 7: Commit**

```bash
git add src/views/Home.astro src/components/home src/layouts/Base.astro test/production.test.mjs test/browser-production.mjs
git commit -m "feat: make home archive tasks primary"
```

---

### Task 2: 资源库八区紧凑目录与精选网格

**Files:**
- Create: `src/components/library/LibraryDirectory.astro`
- Modify: `src/views/LibraryPage.astro`
- Test: `test/production.test.mjs`
- Test: `test/browser-production.mjs`

**Interfaces:**
- Consumes: `LIBRARY_SECTIONS`、`STYLES.length`、`entries.length`、`effects.length`。
- Produces: `<LibraryDirectory lang={lang} counts={counts} />` 和 `#library-directory`。

- [ ] **Step 1: Write the failing test**

```js
test("资源库使用紧凑目录而不是八个大横幅轮播", () => {
  const page = read("src/views/LibraryPage.astro");
  assert.match(page, /LibraryDirectory/);
  assert.doesNotMatch(page, /SectionCarousel/);
  assert.doesNotMatch(page, /StyleCarousel/);
  assert.match(page, /registry\.json/);
  assert.match(page, /llms\.txt/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:production`

Expected: FAIL，当前仍引入两个轮播并输出八个 16:9 框。

- [ ] **Step 3: Implement the directory**

`LibraryDirectory.astro` 接收 `counts: Record<LibrarySection, number>`，前三项输出核心卡，其余五项输出文字链接。每卡包含小图、数量、用途与真实链接，图片 `loading="lazy"`，不使用 `sm:aspect-video`。

```astro
---
import { dict, lp, type Lang } from "../../lib/i18n";
import { LIBRARY_SECTIONS, type LibrarySection } from "../../lib/library";
const { lang, counts } = Astro.props as { lang: Lang; counts: Record<LibrarySection, number> };
const en = lang === "en";
const d = dict(lang);
const core = new Set(["styles", "components", "effects"]);
---
<div id="library-directory" class="mt-8">
  <div class="grid gap-4 sm:grid-cols-3">
    {LIBRARY_SECTIONS.filter((s) => core.has(s.key)).map((s) => <a href={s.zhOnly ? s.href : lp(lang, s.href)} class="rounded-xl border border-line p-5 hover:border-ink">
      <img src={s.key === "styles" ? "/brand/styles/art-styles-bg-right.webp" : `/brand/sections/${s.key}-bg.webp`} alt="" width="640" height="360" loading="lazy" class="h-28 w-full rounded-lg object-contain" />
      <h2 class="mt-4 text-xl font-semibold">{d.nav[s.key]}</h2><p class="mt-1 text-sm text-muted">{counts[s.key]}</p>
    </a>)}
  </div>
  <nav class="mt-6 flex flex-wrap gap-3" aria-label={en ? "More library sections" : "更多资源分类"}>
    {LIBRARY_SECTIONS.filter((s) => !core.has(s.key)).map((s) => <a class="rounded-full border border-line px-4 py-2 text-sm" href={lp(lang, s.href)}>{d.nav[s.key]}<span class="ml-2 text-muted">{counts[s.key]}</span></a>)}
  </nav>
</div>
```

在 `LibraryPage.astro` 保留 H1、全站 GET 搜索、`LibraryTrack`、三个分类的六项精选和 AI 接入链接，用 `<LibraryDirectory>` 替换 `boxes`、八个轮播与 Google Fonts 预览请求。沿用页面现有的 `entries`、`effects`、`prompts`、`scenes`、`resources`、`guides`、`SKILLS`、`FONTS` 导入，并从 `../../lib/styles-data` 导入 `STYLES`。传入真实数量：

```ts
import { STYLES } from "../../lib/styles-data";

const counts = {
  styles: STYLES.length,
  components: entries.length,
  effects: effects.length,
  prompts: prompts.length + scenes.length,
  resources: resources.length,
  learn: guides.length,
  skills: SKILLS.length,
  fonts: FONTS.length,
};
```

- [ ] **Step 4: Run tests and inspect the directory**

Run: `npm run test:production && node test/browser-production.mjs`

Expected: 测试通过；`/library/` 无 16:9 大横幅、自动轮播或字体预览额外请求，所有八区链接可访问。

- [ ] **Step 5: Commit**

```bash
git add src/views/LibraryPage.astro src/components/library/LibraryDirectory.astro test/production.test.mjs test/browser-production.mjs
git commit -m "feat: simplify the library directory"
```

---

### Task 3: 分类紧凑头部与移动分类选择器

**Files:**
- Create: `src/components/library/CompactCategoryHero.astro`
- Modify: `src/components/LibraryShell.astro`
- Modify: `src/components/LibraryTrack.astro`
- Modify: `src/views/StylesIndexPage.astro`
- Modify: `src/views/ComponentsIndex.astro`
- Modify: `src/views/EffectsIndex.astro`
- Modify: `src/views/PromptsIndex.astro`
- Modify: `src/views/LearnIndex.astro`
- Modify: `src/views/ResourcesPage.astro`
- Test: `test/browser-production.mjs`

**Interfaces:**
- Produces: `<CompactCategoryHero title intro imageSrc imageAlt? total />`。
- Consumes: 现有 `hero.src` 和 `side`；`maxWidthClass` 随旧全屏背景布局一起移除。

- [ ] **Step 1: Write the failing browser assertions**

```js
for (const path of ["/styles/", "/components/", "/effects/"]) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  const hero = await page.locator("[data-compact-hero]").boundingBox();
  assert.ok(hero && hero.height <= 380, `${path} 分类头部过高：${hero?.height}`);
  assert.equal(await page.locator("[data-library-category-select]").count(), 1);
}
await page.setViewportSize({ width: 375, height: 812 });
await page.goto(`${base}/effects/`, { waitUntil: "networkidle" });
assert.ok(await page.locator("[data-effect-item]:visible").count() <= 9);
const before = await page.locator("[data-effect-item]:visible").count();
await page.locator("[data-effects-more]").click();
assert.ok(await page.locator("[data-effect-item]:visible").count() > before);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test/browser-production.mjs`

Expected: FAIL，找不到 `[data-compact-hero]` 和移动分类选择器。

- [ ] **Step 3: Implement the compact hero**

`CompactCategoryHero.astro` 使用文字与图片两列，图片不参与文字背景：

```astro
---
const { title, intro, imageSrc, imageAlt = "", total } = Astro.props;
---
<header data-compact-hero class="grid items-center gap-5 rounded-xl border border-line p-5 sm:grid-cols-[minmax(0,3fr)_minmax(220px,2fr)] sm:p-7">
  <div><h1 class="text-4xl font-bold tracking-tight">{title}</h1><p class="mt-2 text-sm text-muted">{total}</p><p class="mt-4 max-w-2xl leading-relaxed text-ink2">{intro}</p></div>
  <img src={imageSrc} alt={imageAlt} width="640" height="360" loading="eager" class="max-h-64 w-full object-contain" />
</header>
```

`LibraryShell` 和 `StylesIndexPage` 用该组件替换 16:9 头部；各调用方删除 `maxWidthClass`，原图文件不修改。`LibraryTrack` 增加小屏原生 `<select data-library-category-select>`，选项由 `LIBRARY_SECTIONS` 生成，`change` 时导航到选中链接；桌面原轨道保留，两个导航不能同时显示。

`EffectsIndex.astro` 的每个包装节点增加 `data-effect-item`。小屏增强脚本每批显示 9 项，并提供原生 `<button data-effects-more>`；按钮初始 `hidden`，只有脚本就绪且仍有剩余项目时显示。筛选后重新计算当前可见集合，桌面与无 JavaScript 模式始终显示全部 30 项，窗口尺寸变化时不得把已展开内容重新隐藏。

- [ ] **Step 4: Run responsive tests**

Run: `node test/browser-production.mjs`

Expected: 分类头部桌面不超过 380px；手机图片完整、标题不压图；选择器可到达八区；无横向溢出。

- [ ] **Step 5: Commit**

```bash
git add src/components/library/CompactCategoryHero.astro src/components/LibraryShell.astro src/components/LibraryTrack.astro src/views test/browser-production.mjs
git commit -m "feat: compact library category headers"
```

---

### Task 4: 风格详情 Prompt 前置、完整原图与阅读目录

**Files:**
- Create: `src/components/styles/StylePrompt.astro`
- Create: `src/components/styles/StyleToc.astro`
- Modify: `src/views/StylePage.astro`
- Test: `test/production.test.mjs`
- Test: `test/browser-production.mjs`

**Interfaces:**
- Produces: `<StylePrompt lang={lang} style={s} />`、`<StyleToc lang={lang} />`。
- Consumes: 当前 `StyleData` 和 `.copy-btn[data-copy]` 复制逻辑。
- Preserves: `promptZh`、`promptEn`、全部 variants、palette、intro、gallery、timeline、figures、influence、relatedStyles、relatedComponents、keywords。

- [ ] **Step 1: Write the failing tests**

```js
test("风格详情 Prompt 前置且不公开内部审稿状态", () => {
  const page = read("src/views/StylePage.astro");
  assert.ok(page.indexOf("<StylePrompt") < page.indexOf('id="introduction"'));
  assert.match(page, /StyleToc/);
  assert.doesNotMatch(page, /s\.footerNote/);
});
```

浏览器增加：

```js
await page.goto(`${base}/styles/bauhaus/`, { waitUntil: "networkidle" });
const image = page.locator("[data-style-hero-image]");
assert.equal(await image.evaluate((img) => getComputedStyle(img).objectFit), "contain");
assert.equal(await page.locator("#first-prompt").count(), 1);
assert.equal(await page.locator(".copy-btn").count() >= 2, true);
assert.equal(await page.locator("text=样张草稿，待审").count(), 0);
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run test:production && node test/browser-production.mjs`

Expected: FAIL，当前简介位于 Prompt 前，头图使用 `cover`，仍输出 `footerNote`。

- [ ] **Step 3: Implement prompt and TOC components**

`StylePrompt.astro` 将现有两个 `<figure>` 和 variants 原样移入 `<section id="first-prompt">`，复制按钮继续使用 `data-copy`，不要新建第二套复制逻辑。`StyleToc.astro` 输出以下真实锚点：

```astro
<nav aria-label={lang === "en" ? "On this page" : "本页目录"} class="style-toc">
  <a href="#first-prompt">{lang === "en" ? "First prompt" : "第一个 Prompt"}</a>
  <a href="#style-card">{lang === "en" ? "Style card" : "风格卡"}</a>
  <a href="#introduction">{lang === "en" ? "Introduction" : "简介"}</a>
  <a href="#references">{lang === "en" ? "Works and references" : "代表作品与参考来源"}</a>
  <a href="#history">{lang === "en" ? "History" : "历史流变"}</a>
  <a href="#related">{lang === "en" ? "Related entries" : "相关条目"}</a>
</nav>
```

- [ ] **Step 4: Recompose the detail page**

头部使用面包屑、文字列和 `<img data-style-hero-image class="aspect-video w-full object-contain">`，不设置全屏高度或文字覆盖。文字列提供“复制中文 Prompt”和“查看风格卡”两个明确入口：前者复用现有 `data-copy`，后者链接到 `#style-card`。按以下顺序移动现有完整节点，不重写数据：

1. `<StylePrompt lang={lang} style={s} />`，包含现有两个 Prompt figure 和全部 variants。
2. `<section id="style-card">`，包含现有 palette、typography、composition、forms、texture、donts 全部节点。
3. `<section id="introduction">`，包含现有 intro 全部段落与 definitionEn。
4. `<section id="references">`，标题改为“代表作品与参考来源”，包含现有 gallery 全部文字卡、来源和链接。
5. `<section id="history">`，包含现有 timeline、figures、influence。
6. `<section id="related">`，包含现有 relatedStyles、relatedComponents、keywords。

桌面外层使用 `lg:grid-cols-[220px_minmax(0,1fr)]`，`StyleToc` 在 `lg:sticky lg:top-24`；手机用 `<details><summary>本页目录</summary><StyleToc /></details>`。删除 `s.footerNote` 的公开输出，源数据不改。复制提示按 `en` 显示 `Copied`／`已复制`，异常时保留文本域降级。

- [ ] **Step 5: Run tests and verify content preservation**

Run: `npm run test:production && node test/browser-production.mjs && npm run build`

Expected: 测试与构建通过；包豪斯手机头图完整，Prompt 位于简介前，全部原章节和双语 Prompt 仍可访问。

- [ ] **Step 6: Commit**

```bash
git add src/views/StylePage.astro src/components/styles test/production.test.mjs test/browser-production.mjs
git commit -m "feat: improve art style reading and prompt access"
```

---

### Task 5: 完整序言、社区贡献说明与真实首页动态

**Files:**
- Create: `src/components/home/HomeCommunity.astro`
- Modify: `src/views/Home.astro`
- Modify: `src/views/AboutPage.astro`
- Modify: `src/views/CommunityPage.astro`
- Modify: `src/lib/community-ui.ts`
- Test: `test/browser-production.mjs`

**Interfaces:**
- Consumes: `getFeedPage("all", 1, 3)`，返回 `{ posts: Post[], page, limit, total }`。
- Produces: 首页 `#home-community-list`；每条动态包含作者、类型和指向社区原帖的 `#post-<id>` 链接；无数据或服务失败时仅显示真实社区入口，不虚构卡片。
- Preserves: 社区现有 tabs、发布、互动和私信逻辑；只增加原帖锚点定位。

- [ ] **Step 1: Write the failing browser test**

```js
await page.goto(`${base}/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#home-community-list").count(), 1);
const firstPostLink = page.locator("#home-community-list a[href*='#post-']").first();
if (await firstPostLink.count()) {
  const href = await firstPostLink.getAttribute("href");
  await firstPostLink.click();
  assert.equal(new URL(page.url()).hash, new URL(href, base).hash);
  assert.equal(await page.locator(new URL(page.url()).hash).count(), 1);
}
await page.goto(`${base}/about/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#full-preface").count(), 1);
await page.goto(`${base}/community/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#community-contribution-model").count(), 1);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node test/browser-production.mjs`

Expected: FAIL，三个目标区域尚不存在。

- [ ] **Step 3: Implement real community preview**

`HomeCommunity.astro` 静态输出标题、发布入口和空列表。客户端调用：

```ts
import { getFeedPage } from "../../lib/community-client";

const list = document.querySelector("#home-community-list");
const response = await getFeedPage("all", 1, 3).catch(() => null);
const en = document.documentElement.lang === "en";
const communityPath = en ? "/en/community/" : "/community/";
if (list && response) {
  for (const post of response.posts) {
    const article = document.createElement("article");
    const title = document.createElement("h3");
    const link = document.createElement("a");
    const meta = document.createElement("p");
    const body = document.createElement("p");
    link.href = `${communityPath}#post-${encodeURIComponent(post.id)}`;
    link.textContent = post.title;
    title.append(link);
    const kind = post.kind === "work" ? (en ? "Work" : "作品") : (en ? "Discussion" : "讨论");
    const official = post.author?.role === "official" ? (en ? " · Official" : " · 官方") : "";
    meta.textContent = `${post.author?.nickname || (en ? "Community member" : "社区成员")} · ${kind}${official}`;
    body.textContent = post.body.slice(0, 160);
    article.append(title, meta, body);
    list.append(article);
  }
  if (!response.posts.length) list.textContent = en ? "No published posts yet. Start the first contribution." : "还没有已发布内容，来发布第一份作品。";
} else if (list) {
  list.textContent = en ? "Community posts are unavailable right now. Visit the community to contribute." : "社区动态暂时无法读取，你仍可以进入社区查看和贡献。";
}
```

所有动态文本使用 `textContent`，不拼接 API HTML。官方示例只能来自 API 返回并展示已有作者、类型和官方角色，不添加虚构互动数字。`community-ui.ts` 给现有原帖 `<article>` 增加 `id="post-${post.id}"`，并在动态列表完成渲染后，如果 `location.hash` 匹配已存在的原帖，则调用 `scrollIntoView()`；只响应当前页面内的 `post-` 锚点，不根据哈希请求或注入内容。这样首页链接指向真实原帖，而不是无效详情路由。

- [ ] **Step 4: Migrate the complete copy**

将当前首页 `slide-intro` 的四段序言完整移入 `AboutPage.astro` 的 `<section id="full-preface">`，中英文分别保留原文，首页只保留摘要和链接。将首页“分享你的作品、贡献有回报、好作品能卖、一起让它长大”四项移入 `CommunityPage.astro` 的 `<section id="community-contribution-model">`，位置在贡献指南之后，不改变 tabs、发布、互动或私信逻辑。

- [ ] **Step 5: Run browser tests**

Run: `node test/browser-production.mjs`

Expected: 三个区域存在；API 成功时最多三条真实动态，失败与空状态文案明确；社区原功能测试无回退。

- [ ] **Step 6: Commit**

```bash
git add src/components/home/HomeCommunity.astro src/views/Home.astro src/views/AboutPage.astro src/views/CommunityPage.astro src/lib/community-ui.ts test/browser-production.mjs
git commit -m "feat: clarify preface and community contributions"
```

---

### Task 6: 内容基础全量回归与预览证据

**Files:**
- Test: `test/production.test.mjs`
- Test: `test/browser-production.mjs`
- Test: `test/browser-community.mjs`
- Output: `test-results/content-foundation-{viewport}.png`

**Interfaces:**
- Produces: 内容基础验收记录，供画廊计划复测时对比。
- Consumes: 前五个任务的页面与测试。

- [ ] **Step 1: Run automated checks**

Run: `npm run test:worker && npm run build && npm run test:production && node test/browser-production.mjs && node test/browser-community.mjs`

Expected: 全部通过，无构建错误、浏览器 pageerror、资源 404 或新增 axe WCAG A／AA 问题。

- [ ] **Step 2: Inspect responsive and fallback states**

在 320、375、768、1440px 检查首页、`/library/`、`/styles/`、`/components/`、`/effects/`、`/styles/bauhaus/`、`/about/`、`/community/`。保存完整页面截图。另用浏览器禁用 JavaScript，确认首页搜索、八区目录、39 个风格链接、Prompt 文本和详情内容可读。

- [ ] **Step 3: Verify content and branch boundaries**

Run:

```bash
node scripts/extract-styles-data.mjs
npm run build
git diff --exit-code -- src/lib/styles-data.mjs
git diff --name-only 80e9e03 -- src/views/WorkbenchPage.astro src/pages/workbench.astro src/pages/en/workbench.astro
```

Expected: 输出 `styles: 39`、`all 39 extracted, no missing`；生成文件无差异；工作台路径无输出。

- [ ] **Step 4: Record verification without claiming deployment**

在测试输出中记录实际命令、视口、内容数量和已知限制。不得把本地预览称为线上部署，不得修改或推送 PR #4。

只有测试文件在本轮实际变化时才提交；无变化则保留已有测试，不创建空提交：

```bash
git add test/production.test.mjs test/browser-production.mjs test/browser-community.mjs
git diff --cached --quiet || git commit -m "test: cover the content experience foundation"
```
