import { chromium } from "playwright";
import axe from "axe-core";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

const base = process.env.AGLAIA_PREVIEW_URL || "http://127.0.0.1:7102";
const output = new URL("../test-results/", import.meta.url);
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const page = await context.newPage();
const report = { checks: [], violations: [], errors: [], badResponses: [] };
page.on("pageerror", (error) => report.errors.push(String(error)));
page.on("response", (response) => {
  if (response.url().startsWith(base) && response.status() >= 400) report.badResponses.push(`${response.status()} ${response.url()}`);
});
const check = (name) => { report.checks.push(name); console.log(`✓ ${name}`); };
const elementCount = () => page.locator("#wb-page .wb-canvas-element").count();
const openAssets = async () => {
  if (page.viewportSize().width <= 680) await page.locator('[data-mobile-panel="left"]').click();
  await page.locator('[data-left-tab="assets"]').click();
};
const closeMobilePanels = async () => {
  if (page.viewportSize().width <= 680) await page.locator('[data-mobile-panel="canvas"]').click();
};
const selectElement = async (type) => {
  const id = await page.locator(`#wb-page .wb-canvas-element[data-type="${type}"]`).first().getAttribute("data-element-id");
  if (page.viewportSize().width <= 680) await page.locator('[data-mobile-panel="left"]').click();
  await page.locator('[data-left-tab="layers"]').click();
  await page.locator(`[data-layer-id="${id}"]`).click();
  await closeMobilePanels();
};
async function audit(name) {
  const result = await page.evaluate(async (source) => {
    const script = document.createElement("script");
    script.textContent = source;
    document.head.appendChild(script);
    return window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } });
  }, axe.source);
  for (const violation of result.violations) {
    report.violations.push({ page: name, id: violation.id, impact: violation.impact, nodes: violation.nodes.slice(0, 6).map((node) => ({ target: node.target, summary: node.failureSummary })) });
  }
}

try {
  await page.goto(`${base}/workbench/`, { waitUntil: "networkidle" });
  await page.locator("#wb-loading").waitFor({ state: "hidden" });
  assert.equal(await elementCount(), 0);
  check("工作台加载并创建本地项目");

  await openAssets();
  await page.locator('[data-add-element="text"]').click();
  assert.equal(await elementCount(), 1);
  await page.locator("#wb-element-text").fill("Aglaia 设计档案馆");
  await page.locator("#wb-element-text").press("Tab");
  assert.equal(await page.locator('#wb-page [data-type="text"]').textContent(), "Aglaia 设计档案馆");
  await page.locator('[data-prop="fontSize"]').fill("32");
  await page.locator('[data-prop="fontSize"]').press("Tab");
  assert.equal(await page.locator('#wb-page [data-type="text"]').evaluate((node) => node.style.fontSize), "32px");
  check("添加文本并编辑内容与字号");

  await openAssets();
  await page.locator('[data-add-element="button"]').click();
  await openAssets();
  await page.locator('[data-add-element="rect"]').click();
  await openAssets();
  await page.locator('[data-asset-src="/brand/mascot-standing.jpg"]').click();
  assert.equal(await elementCount(), 4);
  assert.equal(await page.locator('#wb-page [data-type="image"] img').getAttribute("alt"), "阿格莱亚品牌素材");
  check("按钮、矩形与原有品牌素材可添加到画布");

  await selectElement("button");
  const button = page.locator('#wb-page [data-type="button"]');
  const beforeDrag = await button.evaluate((node) => ({ x: parseFloat(node.style.left), y: parseFloat(node.style.top) }));
  const buttonBounds = await button.boundingBox();
  await page.mouse.move(buttonBounds.x + 25, buttonBounds.y + 20);
  await page.mouse.down();
  await page.mouse.move(buttonBounds.x + 90, buttonBounds.y + 65, { steps: 8 });
  await page.mouse.up();
  const afterDrag = await button.evaluate((node) => ({ x: parseFloat(node.style.left), y: parseFloat(node.style.top) }));
  assert.ok(afterDrag.x > beforeDrag.x && afterDrag.y > beforeDrag.y, "拖动未更新元素坐标");
  check("指针拖动按画布缩放比例更新坐标");

  await selectElement("text");
  const textNode = page.locator('#wb-page [data-type="text"]');
  const beforeResize = await textNode.evaluate((node) => parseFloat(node.style.width));
  const handle = page.locator('[data-handle="se"]');
  const handleBounds = await handle.boundingBox();
  await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y + handleBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBounds.x + 60, handleBounds.y + 40, { steps: 6 });
  await page.mouse.up();
  const afterResize = await textNode.evaluate((node) => parseFloat(node.style.width));
  assert.ok(afterResize > beforeResize, "八向手柄未调整元素尺寸");
  await page.locator('[data-align="left"]').click();
  assert.equal(await textNode.evaluate((node) => parseFloat(node.style.left)), 0);
  check("八向缩放与单元素画板对齐");

  await selectElement("button");
  const rectId = await page.locator('#wb-page [data-type="rect"]').getAttribute("data-element-id");
  await page.locator('[data-left-tab="layers"]').click();
  await page.locator(`[data-layer-id="${rectId}"]`).click({ modifiers: ["Shift"] });
  assert.equal(await page.locator("#wb-page .wb-selection-box").count(), 2);
  await page.locator('[data-align="middle"]').click();
  check("Shift 多选与选区对齐");

  const pageBounds = await page.locator("#wb-page").boundingBox();
  await page.mouse.move(pageBounds.x + 3, pageBounds.y + 3);
  await page.mouse.down();
  await page.mouse.move(pageBounds.x + pageBounds.width - 3, pageBounds.y + pageBounds.height - 3, { steps: 12 });
  await page.mouse.up();
  assert.ok(await page.locator("#wb-page .wb-selection-box").count() >= 4, "框选未选中画板内元素");
  check("空白区域拖动画框可选中多个元素");

  await selectElement("text");
  const countBeforeDuplicate = await elementCount();
  await page.locator("#wb-viewport").focus();
  await page.keyboard.press("Control+d");
  assert.equal(await elementCount(), countBeforeDuplicate + 1);
  await page.keyboard.press("Control+z");
  assert.equal(await elementCount(), countBeforeDuplicate);
  await page.keyboard.press("Control+Shift+z");
  assert.equal(await elementCount(), countBeforeDuplicate + 1);
  const lastTextId = await page.locator('#wb-page [data-type="text"]').last().getAttribute("data-element-id");
  await page.locator('[data-left-tab="layers"]').click();
  await page.locator(`[data-layer-id="${lastTextId}"]`).click();
  await page.locator("#wb-viewport").focus();
  await page.keyboard.press("Delete");
  assert.equal(await elementCount(), countBeforeDuplicate);
  check("复制、撤销、重做与删除快捷键");

  await selectElement("text");
  const originalText = await page.locator('#wb-page [data-type="text"]').first().textContent();
  await page.locator("#wb-page .wb-selection-box").dblclick({ position: { x: 12, y: 12 } });
  await page.keyboard.press("Meta+a");
  await page.keyboard.type("双击编辑已验证");
  await page.locator("#wb-selected-name").click();
  assert.equal(await page.locator('#wb-page [data-type="text"]').first().textContent(), "双击编辑已验证");
  assert.notEqual(originalText, "双击编辑已验证");
  check("双击文本进入行内编辑并提交");

  await page.locator('[data-left-tab="pages"]').click();
  await page.locator("#wb-add-page").click();
  assert.equal(await page.locator("#wb-page-list .wb-page-item").count(), 2);
  await openAssets();
  await page.locator('[data-add-element="button"]').click();
  await page.locator('[data-mode="prototype"]').click();
  const firstPageId = await page.locator("#wb-page-list .wb-page-item").first().getAttribute("data-page-id");
  await page.locator("#wb-prototype-target").selectOption(firstPageId);
  await page.locator("#wb-connect-prototype").click();
  assert.equal(await page.locator("#wb-prototype-links .wb-prototype-link").count(), 1);
  await page.locator("#wb-preview").click();
  const frame = page.frameLocator("#wb-preview-frame");
  await frame.locator("[data-prototype-target]").click();
  assert.equal(await frame.locator(`.aglaia-page[data-page-id="${firstPageId}"]`).isVisible(), true);
  await page.locator("#wb-preview-close").click();
  check("多页面、原型连接与预览点击跳转");

  await page.locator("#wb-export").click();
  const jsonDownloadPromise = page.waitForEvent("download");
  await page.locator("#wb-download-json").click();
  const jsonDownload = await jsonDownloadPromise;
  const exportedJson = JSON.parse(await readFile(await jsonDownload.path(), "utf8"));
  assert.equal(exportedJson.version, 1);
  assert.equal(exportedJson.pages.length, 2);
  assert.ok(jsonDownload.suggestedFilename().endsWith(".json"));
  const htmlDownloadPromise = page.waitForEvent("download");
  await page.locator("#wb-download-html").click();
  const htmlDownload = await htmlDownloadPromise;
  const exportedHtml = await readFile(await htmlDownload.path(), "utf8");
  assert.ok(exportedHtml.includes("data-prototype-target"));
  assert.ok(exportedHtml.includes("双击编辑已验证"));
  assert.ok(htmlDownload.suggestedFilename().endsWith(".html"));
  await page.locator("#wb-export-dialog .wb-dialog-header button").click();
  check("下载版本化 JSON 与可交互独立 HTML");

  await page.waitForFunction(() => document.querySelector("#wb-save-status").dataset.state === "saved");
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("#wb-loading").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#wb-page-list .wb-page-item").count(), 2);
  assert.equal(await elementCount(), 1);
  await page.locator("#wb-page-list .wb-page-item").first().click();
  assert.ok(await page.locator('#wb-page [data-type="text"]').first().textContent());
  check("刷新后从 IndexedDB 恢复项目与页面");

  await page.locator("#wb-zoom-value").click();
  await audit("workbench-desktop");
  writeFileSync(new URL("workbench-desktop.png", output), await page.screenshot({ fullPage: true }));
  const desktopDimensions = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
  assert.ok(desktopDimensions.width <= desktopDimensions.viewport + 1, `桌面横向溢出 ${desktopDimensions.width}`);
  check("桌面布局与 WCAG 自动检查");

  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator("#wb-zoom-fit").click();
  await closeMobilePanels();
  const mobileDimensions = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
  assert.ok(mobileDimensions.width <= mobileDimensions.viewport + 1, `移动端横向溢出 ${mobileDimensions.width}`);
  await page.locator('[data-mobile-panel="left"]').click();
  assert.equal(await page.locator("#wb-left").evaluate((node) => node.classList.contains("is-open")), true);
  await page.locator('[data-left-tab="assets"]').click();
  await page.locator('[data-add-element="rect"]').click();
  assert.equal(await page.locator("#wb-left").evaluate((node) => node.classList.contains("is-open")), false);
  await page.locator('[data-mobile-panel="right"]').click();
  assert.equal(await page.locator("#wb-right").evaluate((node) => node.classList.contains("is-open")), true);
  await page.locator('[data-mobile-panel="canvas"]').click();
  await audit("workbench-mobile");
  writeFileSync(new URL("workbench-mobile.png", output), await page.screenshot({ fullPage: true }));
  check("375px 移动抽屉、添加元素与属性面板");

  for (const viewport of [{ width: 320, height: 568 }, { width: 844, height: 390 }, { width: 768, height: 1024 }]) {
    await page.setViewportSize(viewport);
    await page.locator("#wb-zoom-fit").click();
    const dimensions = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }));
    assert.ok(dimensions.width <= viewport.width + 1, `${viewport.width}px 横向溢出 ${dimensions.width}`);
    assert.ok(dimensions.height <= viewport.height + 1, `${viewport.width}x${viewport.height} 纵向裁切 ${dimensions.height}`);
  }
  check("320px、844px 横屏与 768px 平板布局");

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/en/workbench/`, { waitUntil: "networkidle" });
  await page.locator("#wb-loading").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#workbench").getAttribute("data-lang"), "en");
  assert.equal(await page.locator('[data-mode="design"]').textContent(), "Design");
  await audit("workbench-english");
  check("英文工作台复用本地项目且界面语言正确");

  assert.deepEqual(report.errors, [], "浏览器出现脚本异常");
  assert.deepEqual(report.badResponses, [], "本地资源出现失败响应");
  assert.deepEqual(report.violations, [], "axe 检测到可访问性违规");
} finally {
  writeFileSync(new URL("workbench-browser-report.json", output), JSON.stringify(report, null, 2));
  await browser.close();
}

console.log(JSON.stringify(report, null, 2));
