import { chromium } from "playwright";
import axe from "axe-core";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const base = process.env.AGLAIA_PREVIEW_URL || "http://127.0.0.1:7102";
const output = new URL("../test-results/", import.meta.url);
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const report = { viewports: [], violations: [], errors: [], badResponses: [] };

async function audit(page, name) {
  const result = await page.evaluate(async (source) => {
    const script = document.createElement("script");
    script.textContent = source;
    document.head.appendChild(script);
    return window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
  }, axe.source);
  for (const violation of result.violations) {
    report.violations.push({ page: name, id: violation.id, impact: violation.impact, nodes: violation.nodes.slice(0, 5).map((node) => ({ target: node.target, summary: node.failureSummary })) });
  }
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 844, height: 390 },
  { width: 1440, height: 1000 },
]) {
  const page = await browser.newPage({ viewport });
  page.on("pageerror", (error) => report.errors.push(String(error)));
  page.on("response", (response) => { if (response.status() >= 400) report.badResponses.push(`${response.status()} ${response.url()}`); });
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  const dimensions = await page.evaluate(() => ({
    viewport: innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    headerBackground: getComputedStyle(document.querySelector(".site-header")).backgroundColor,
    sections: ["slide-film"].map((id) => {
      const section = document.getElementById(id);
      const inner = section?.firstElementChild?.nextElementSibling?.nextElementSibling;
      return { id, height: section?.getBoundingClientRect().height, contentHeight: inner?.getBoundingClientRect().height, scrollHeight: section?.scrollHeight, clientHeight: section?.clientHeight };
    }),
  }));
  assert.ok(dimensions.documentWidth <= viewport.width + 1, `${viewport.width}px 首页存在横向溢出：${dimensions.documentWidth}`);
  assert.notEqual(dimensions.headerBackground, "rgba(0, 0, 0, 0)", "导航必须有实色或半透明背景");
  for (const section of dimensions.sections) assert.ok(section.scrollHeight <= section.clientHeight + 2, `${viewport.width}x${viewport.height} ${section.id} 内容被裁切`);
  if ([375, 844, 1440].includes(viewport.width)) writeFileSync(new URL(`home-${viewport.width}.png`, output), await page.screenshot({ fullPage: true }));
  report.viewports.push({ ...viewport, ...dimensions });
  await page.close();
}

const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(`${base}/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#home-tasks input[name='q']").count(), 1);
assert.equal(await page.locator("#featured-archive [data-home-tab]").count(), 3);
assert.equal(await page.locator("[data-home-panel='styles']").isVisible(), true);
assert.equal(await page.locator("[data-home-panel='components']").isVisible(), false, "默认不应展开组件面板");
assert.equal(await page.locator("[data-home-panel='effects']").isVisible(), false, "默认不应展开效果面板");
await page.locator("[data-home-tab='effects']").click();
assert.equal(await page.locator("[data-home-panel='effects']").isVisible(), true);
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
const effectsTab = page.locator("[data-home-tab='effects']");
await effectsTab.focus();
await page.keyboard.press("ArrowLeft");
assert.equal(await page.locator("[data-home-tab='components']").getAttribute("aria-selected"), "true");
assert.equal(await page.locator("[data-home-panel='components']").isVisible(), true);
await page.locator("[data-home-tab='styles']").click();
assert.equal(await page.locator("[data-home-panel='styles']").isVisible(), true);
assert.equal(await page.locator("[data-sc], [data-marquee-toggle]").count(), 0, "首页不应再包含自动轮播");
await audit(page, "home-desktop");

await page.goto(`${base}/library/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#library-directory [data-library-directory-link]").count(), 8, "资源库必须提供八个真实分类入口");
for (const key of ["styles", "components", "effects"]) {
  assert.equal(await page.locator(`[data-library-featured='${key}'] > a, [data-library-featured='${key}'] > .fx-card`).count(), 6, `${key} 应保留六张精选`);
}
assert.equal(await page.locator("[data-sc], [data-marquee-toggle]").count(), 0, "资源库不应再包含自动轮播");
assert.equal(await page.locator("link[href*='fonts.googleapis.com']").count(), 0, "资源库不应额外请求字体预览");
assert.equal(await page.locator("a[href='/registry.json']").count(), 1);
assert.equal(await page.locator("a[href='/llms.txt']").count(), 1);
writeFileSync(new URL("library-desktop.png", output), await page.screenshot({ fullPage: true }));

for (const path of ["/styles/", "/components/", "/effects/"]) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  const hero = await page.locator("[data-compact-hero]").boundingBox();
  assert.ok(hero && hero.height <= 380, `${path} 分类头部过高：${hero?.height}`);
  assert.equal(await page.locator("[data-library-category-select]").count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${path} 不应横向溢出`);
}
await page.setViewportSize({ width: 375, height: 812 });
await page.goto(`${base}/effects/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("[data-library-category-select]").isVisible(), true, "手机应显示分类选择器");
assert.equal(await page.locator("[data-library-track-nav]").isVisible(), false, "手机不应同时显示桌面轨道");
assert.ok(await page.locator("[data-effect-item]:visible").count() <= 9, "手机效果首批最多九项");
const before = await page.locator("[data-effect-item]:visible").count();
await page.locator("[data-effects-more]").click();
assert.ok(await page.locator("[data-effect-item]:visible").count() > before, "加载更多应展开后续效果");
await page.setViewportSize({ width: 1440, height: 1000 });
await page.goto(`${base}/styles/bauhaus/`, { waitUntil: "networkidle" });
const styleHeroImage = page.locator("[data-style-hero-image]");
assert.equal(await styleHeroImage.evaluate((img) => getComputedStyle(img).objectFit), "contain");
assert.equal(await page.locator("#first-prompt").count(), 1);
assert.equal(await page.locator(".copy-btn").count() >= 2, true);
assert.equal(await page.locator("text=样张草稿，待审").count(), 0);
const promptPosition = await page.locator("#first-prompt").evaluate((el) => el.getBoundingClientRect().top + scrollY);
const introPosition = await page.locator("#introduction").evaluate((el) => el.getBoundingClientRect().top + scrollY);
assert.ok(promptPosition < introPosition, "第一个 Prompt 应位于简介之前");

await page.goto(`${base}/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#home-community-list").count(), 1);
const firstPostLink = page.locator("#home-community-list a[href*='#post-']").first();
if (await firstPostLink.count()) {
  const href = await firstPostLink.getAttribute("href");
  await firstPostLink.click();
  await page.waitForLoadState("networkidle");
  assert.equal(new URL(page.url()).hash, new URL(href, base).hash);
  assert.equal(await page.locator(new URL(page.url()).hash).count(), 1, "社区原帖锚点必须唯一");
}
await page.goto(`${base}/about/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#full-preface").count(), 1);
assert.equal(await page.locator("#full-preface > div > p").count(), 4, "完整四段序言必须保留");
await page.goto(`${base}/community/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("#community-contribution-model").count(), 1);
assert.equal(await page.locator("#community-contribution-model > div > div").count(), 4, "四项社区贡献说明必须保留");

for (const path of ["/community/", "/privacy/", "/en/terms/", "/library/"]) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await audit(page, path);
}
await page.goto(`${base}/community/`, { waitUntil: "networkidle" });
writeFileSync(new URL("community-desktop.png", output), await page.screenshot({ fullPage: true }));
await page.close();

const contentPages = [
  ["home", "/"],
  ["library", "/library/"],
  ["styles", "/styles/"],
  ["components", "/components/"],
  ["effects", "/effects/"],
  ["style-bauhaus", "/styles/bauhaus/"],
  ["about", "/about/"],
  ["community", "/community/"],
];
for (const width of [320, 375, 768, 1440]) {
  const responsive = await browser.newPage({ viewport: { width, height: 900 } });
  responsive.on("pageerror", (error) => report.errors.push(String(error)));
  responsive.on("response", (response) => { if (response.status() >= 400) report.badResponses.push(`${response.status()} ${response.url()}`); });
  for (const [name, path] of contentPages) {
    await responsive.goto(`${base}${path}`, { waitUntil: "networkidle" });
    assert.equal(await responsive.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${width}px ${path} 存在横向溢出`);
    writeFileSync(new URL(`content-foundation-${name}-${width}.png`, output), await responsive.screenshot({ fullPage: true }));
  }
  await responsive.close();
}

const noJs = await browser.newPage({ viewport: { width: 375, height: 812 }, javaScriptEnabled: false });
await noJs.goto(`${base}/`, { waitUntil: "networkidle" });
assert.equal(await noJs.locator("#home-tasks form[method='get']").isVisible(), true);
assert.equal(await noJs.locator("[data-home-panel='components']").isVisible(), true, "无 JavaScript 时组件精选仍应可读");
await noJs.goto(`${base}/library/`, { waitUntil: "networkidle" });
assert.equal(await noJs.locator("#library-directory [data-library-directory-link]").count(), 8);
await noJs.goto(`${base}/styles/`, { waitUntil: "networkidle" });
assert.equal(await noJs.locator("[data-style-row]:visible").count(), 39, "无 JavaScript 时全部风格链接仍应可读");
await noJs.goto(`${base}/styles/bauhaus/`, { waitUntil: "networkidle" });
assert.equal(await noJs.locator("#first-prompt figure").count(), 2);
assert.equal(await noJs.locator("#introduction p").count() > 1, true);
await noJs.close();

const english = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await english.goto(`${base}/en/components/`, { waitUntil: "networkidle" });
assert.equal(await english.locator("[data-compact-hero] h1").textContent(), "Components");
await english.goto(`${base}/en/styles/bauhaus/`, { waitUntil: "networkidle" });
assert.equal(await english.locator("#first-prompt").count(), 1);
assert.equal(await english.locator("[data-style-hero-image]").evaluate((img) => getComputedStyle(img).objectFit), "contain");
await english.close();

const reduced = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
await reduced.goto(`${base}/`, { waitUntil: "networkidle" });
assert.equal(await reduced.locator("[data-sc], [data-marquee-toggle]").count(), 0, "减少动态模式不应加载首页自动轮播");
assert.equal(await reduced.locator("[data-home-panel='styles']").isVisible(), true, "减少动态模式仍应展示静态精选");
assert.equal(await reduced.locator("#hero-video").evaluate((video) => video.paused), true, "减少动态效果时品牌片不应自动播放");
await reduced.close();
await browser.close();

console.log(JSON.stringify(report, null, 2));
if (report.errors.length || report.violations.length || report.badResponses.length) process.exitCode = 1;
