import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const exists = (path) => existsSync(join(root, path));

test("中英文隐私政策、服务条款与分享图存在", () => {
  for (const file of [
    "src/pages/privacy.astro",
    "src/pages/terms.astro",
    "src/pages/en/privacy.astro",
    "src/pages/en/terms.astro",
    "public/og/aglaia-og.png",
  ]) assert.ok(exists(file), `${file} 必须存在`);
});

test("Base 输出 canonical、双语 alternate、OG 与 Twitter Card", () => {
  const base = read("src/layouts/Base.astro");
  assert.match(base, /rel="canonical"/);
  assert.match(base, /rel="alternate"/);
  assert.match(base, /property="og:image"/);
  assert.match(base, /name="twitter:card"/);
  assert.match(base, /name="theme-color"/);
});

test("robots 声明 Sitemap，构建提供 Sitemap 生成器", () => {
  assert.ok(exists("public/robots.txt"));
  assert.match(read("public/robots.txt"), /Sitemap:\s*https:\/\/aglaia\.design\/sitemap\.xml/i);
  assert.ok(exists("scripts/generate-sitemap.mjs"));
  assert.match(read("package.json"), /generate-sitemap\.mjs/);
});

test("英文艺术风格路由和 noindex 404 存在", () => {
  assert.ok(exists("src/pages/en/styles/index.astro"));
  assert.ok(exists("src/pages/en/styles/[id].astro"));
  assert.match(read("src/pages/404.astro"), /noindex/);
});

test("资源库导航不错误使用 aria-pressed", () => {
  assert.doesNotMatch(read("src/components/LibraryTrack.astro"), /aria-pressed/);
});

test("首页导航背景不依赖未生成的自定义透明度类", () => {
  const base = read("src/layouts/Base.astro");
  assert.doesNotMatch(base, /bg-bg\/95/);
  assert.match(base, /site-header/);
});

test("首页小屏使用可增长高度并保留品牌片 metadata 加载", () => {
  const home = read("src/views/Home.astro");
  assert.match(home, /id="slide-styles" class="[^"]*min-h-\[100svh\]/);
  assert.match(home, /id="slide-components" class="[^"]*min-h-\[100svh\]/);
  assert.doesNotMatch(home, /id="slide-styles" class="[^"]*(?<![\w-])h-\[100svh\]/);
  assert.doesNotMatch(home, /id="slide-components" class="[^"]*(?<![\w-])h-\[100svh\]/);
  assert.match(home, /preload="metadata"/);
  assert.match(home, /hero-mobile-copy/);
});

test("轮播提供暂停、位置和减少动态效果支持", () => {
  for (const file of ["src/components/StyleCarousel.astro", "src/components/SectionCarousel.astro"]) {
    const source = read(file);
    assert.match(source, /data-[a-z]+-toggle/);
    assert.match(source, /aria-live="polite"/);
    assert.match(source, /prefers-reduced-motion: reduce/);
    assert.match(source, /tabindex=\{[^}]*copy[^}]*-1/);
  }
  const marquee = read("src/components/MarqueeRow.astro");
  assert.match(marquee, /data-marquee-toggle/);
  assert.match(marquee, /@media \(prefers-reduced-motion: reduce\)/);
});

test("资源库枢纽页每区限制精选卡片数量", () => {
  const library = read("src/views/LibraryPage.astro");
  for (const name of ["componentCards", "effectCards", "promptCards", "resourceCards", "learnCards", "skillCards", "fontCards"]) {
    assert.match(library, new RegExp(`${name}\\.slice\\(0, 6\\)`), `${name} 应只输出六张精选卡`);
  }
});
