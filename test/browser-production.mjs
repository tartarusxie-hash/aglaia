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
    sections: ["slide-styles", "slide-components"].map((id) => {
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
const carousel = page.locator("[data-sc]").first();
const toggle = carousel.locator("[data-sc-toggle]");
await toggle.click();
assert.equal(await toggle.getAttribute("aria-pressed"), "true");
const activeBefore = await carousel.locator("[data-sc-item].is-active").getAttribute("data-sc-pos");
await page.waitForTimeout(2800);
assert.equal(await carousel.locator("[data-sc-item].is-active").getAttribute("data-sc-pos"), activeBefore, "暂停后轮播仍移动");
await carousel.locator("[data-sc-next]").focus();
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(600);
assert.notEqual(await carousel.locator("[data-sc-item].is-active").getAttribute("data-sc-pos"), activeBefore, "键盘未能切换轮播");
assert.equal(await carousel.locator("[data-sc-item][inert]").count(), 78, "轮播克隆必须退出可访问性树与 Tab 顺序");
await audit(page, "home-desktop");

for (const path of ["/community/", "/privacy/", "/en/terms/", "/library/"]) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await audit(page, path);
}
await page.goto(`${base}/community/`, { waitUntil: "networkidle" });
writeFileSync(new URL("community-desktop.png", output), await page.screenshot({ fullPage: true }));
await page.close();

const reduced = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
await reduced.goto(`${base}/`, { waitUntil: "networkidle" });
assert.equal(await reduced.locator("[data-sc-toggle]").first().getAttribute("aria-pressed"), "true", "减少动态效果时轮播应默认暂停");
assert.equal(await reduced.locator("#hero-video").evaluate((video) => video.paused), true, "减少动态效果时品牌片不应自动播放");
await reduced.close();
await browser.close();

console.log(JSON.stringify(report, null, 2));
if (report.errors.length) process.exitCode = 1;
