import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const base = process.env.AGLAIA_BASE_URL || "http://localhost:7103";
const out = process.env.AGLAIA_QA_OUT || "qa/agent-first";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  const expectedAnonymousAuth = message.text().includes("401") && message.location().url.endsWith("/api/auth/me");
  if (message.type() === "error" && !expectedAnonymousAuth) errors.push(`console: ${message.text()}`);
});
page.on("response", (response) => {
  const expectedAnonymousAuth = response.status() === 401 && new URL(response.url()).pathname === "/api/auth/me";
  if (response.status() >= 400 && !expectedAnonymousAuth) errors.push(`${response.status()} ${response.url()}`);
});

await page.goto(`${base}/`, { waitUntil: "networkidle" });
assert.match(await page.title(), /拆解好网站/);
assert.deepEqual(await page.locator(".desktop-nav a").allTextContents(), ["首页", "工作台", "账号", "MCP 接入"]);
assert.equal(await page.locator(".entry-card").count(), 2);
assert.equal(await page.locator(".hero-meta, .hero-hint").count(), 0);
assert.equal(await page.locator(".hero-principles").count(), 2);
assert.match(await page.locator(".hero-base .hero-principles").textContent(), /头部来源 · 严格审美筛选 · 整站设计配方 · 持续扩充更新/);
assert.match(await page.locator("#demo-title").textContent(), /从明确需求/);
assert.deepEqual(await page.locator(".entry-card").evaluateAll((cards) => cards.map((card) => card.getAttribute("href"))), ["/pick", "/connect"]);
assert.equal(await page.locator("[data-reveal-surface]").count(), 1);
assert.equal(await page.locator("[data-reveal-layer] > img").count(), 1);
assert.equal(await page.locator("[data-reveal-layer] > img").getAttribute("src"), "/brand/preface-bg.webp");
assert.deepEqual(await page.locator(".entry-card, .demo-section, .principle-section").evaluateAll((surfaces) => [...new Set(surfaces.map((surface) => getComputedStyle(surface).backgroundColor))]), ["rgb(247, 244, 237)"]);
assert.equal(await page.locator(".entry-card img, .principle-section img").count(), 0);
assert.equal(await page.locator(".recipe-picker, [data-copy-recipe], #recipe-picker").count(), 0);
assert.equal(await page.locator(".demo-variable").count(), 5);
const variableText = await page.locator(".demo-variables").textContent();
for (const variable of ["[enargeon]", "[SEO与GEO]", "[中小型企业、OPC、独立站]", "[以英文为主，可切换为中文]", "[#5e6ad2]"]) assert.ok(variableText.includes(variable), `missing demo variable ${variable}`);
assert.deepEqual(await page.locator(".demo-site").evaluateAll((links) => links.map((link) => link.getAttribute("href"))), ["https://linear.app/", "https://enargeon.com/"]);
assert.deepEqual(await page.locator(".demo-actions a").evaluateAll((links) => links.map((link) => link.getAttribute("href"))), ["/pick", "/connect"]);
assert.deepEqual(await page.locator("[data-reveal-layer] > img").evaluateAll((images) => [...new Set(images.map((image) => getComputedStyle(image).objectFit))]), ["contain"]);
const frameWidths = await page.locator("[data-reveal-hero], .demo-section, .principle-section").evaluateAll((frames) => frames.map((frame) => frame.getBoundingClientRect().width));
assert.equal(Math.max(...frameWidths) - Math.min(...frameWidths) < 1, true, "major frame widths differ");
const connectedFrames = await page.evaluate(() => {
  const entryBottom = Math.max(...[...document.querySelectorAll(".entry-card")].map((frame) => frame.getBoundingClientRect().bottom));
  const demo = document.querySelector(".demo-section").getBoundingClientRect();
  const principle = document.querySelector(".principle-section").getBoundingClientRect();
  return Math.abs(demo.top - entryBottom) < 1 && Math.abs(principle.top - demo.bottom) < 1;
});
assert.equal(connectedFrames, true, "major homepage frames must touch without gaps");
assert.deepEqual(await page.locator(".demo-section, .principle-section").evaluateAll((sections) => sections.map((section) => `${getComputedStyle(section).paddingLeft}/${getComputedStyle(section).paddingRight}`)), ["0px/0px", "0px/0px"], "outer sections must not inset their table rows");
const tableRowsMeetOuterFrame = await page.evaluate(() => {
  const selectors = [".demo-heading", ".demo-variables", ".demo-brief", ".demo-comparison", ".demo-actions", ".principle-header", ".principle-lines"];
  return selectors.every((selector) => {
    const row = document.querySelector(selector);
    const frame = row.parentElement;
    const rowRect = row.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    const frameStyle = getComputedStyle(frame);
    const left = frameRect.left + parseFloat(frameStyle.borderLeftWidth);
    const right = frameRect.right - parseFloat(frameStyle.borderRightWidth);
    return Math.abs(rowRect.left - left) < 1 && Math.abs(rowRect.right - right) < 1;
  });
});
assert.equal(tableRowsMeetOuterFrame, true, "every table row must meet the outer frame directly");
assert.equal(await page.locator(".demo-brief").evaluate((element) => getComputedStyle(element).borderLeftWidth), "0px");
assert.equal(await page.locator(".demo-comparison").evaluate((element) => getComputedStyle(element).borderLeftWidth), "0px");
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

await page.locator("[data-demo-details] summary").click();
await page.waitForFunction(() => document.querySelector("[data-demo-prompt]")?.textContent?.includes("[主色，默认 #5e6ad2]"));
assert.match(await page.locator("[data-demo-prompt]").textContent(), /\[enargeon\]/);
assert.equal(await page.locator("[data-demo-details]").evaluate((details) => details.open), true);
await page.locator(".demo-comparison").scrollIntoViewIfNeeded();
await page.waitForFunction(() => [...document.querySelectorAll(".demo-shot img")].every((image) => image.complete && image.naturalWidth === 1440));
assert.deepEqual(await page.locator(".demo-shot img").evaluateAll((images) => images.map((image) => image.naturalWidth)), [1440, 1440]);
await page.locator(".demo-section").screenshot({ path: `${out}/home-demo-desktop.png` });
await page.locator(".demo-comparison").screenshot({ path: `${out}/home-demo-comparison.png` });
await page.locator(".demo-brief").screenshot({ path: `${out}/home-demo-prompt-expanded.png` });
await page.locator("[data-demo-details] summary").click();
assert.equal(await page.locator("[data-demo-details]").evaluate((details) => details.open), false);
await page.evaluate(() => scrollTo(0, 0));
await page.screenshot({ path: `${out}/home-desktop.png`, fullPage: true });
const heroBox = await page.locator("[data-reveal-hero]").boundingBox();
assert.ok(heroBox);
await page.mouse.move(heroBox.x + heroBox.width * 0.62, heroBox.y + heroBox.height * 0.42);
await page.waitForTimeout(450);
assert.match(await page.locator("[data-hero-reveal]").evaluate((element) => element.style.clipPath), /^polygon\(/);
assert.equal(await page.locator("[data-reveal-hero]").getAttribute("data-reveal-active"), "true");
await page.screenshot({ path: `${out}/home-hover.png`, fullPage: false });
for (const [selector, name] of [
  [".entry-card:first-child", "workspace-card"],
  [".entry-card:nth-child(2)", "connect-card"],
]) {
  const surface = page.locator(selector);
  await surface.hover();
  assert.equal(await surface.evaluate((element) => getComputedStyle(element).backgroundColor), "rgb(0, 0, 0)", `${name} hover background`);
  assert.equal(await surface.locator("h2").evaluate((element) => getComputedStyle(element).color), "rgb(255, 255, 255)", `${name} hover heading`);
  assert.equal(await surface.locator(".entry-content > span").evaluate((element) => getComputedStyle(element).color), "rgb(255, 255, 255)", `${name} hover body`);
  assert.equal(await surface.locator("[data-reveal-layer], img").count(), 0, `${name} must stay image-free`);
  await surface.screenshot({ path: `${out}/${name}.png` });
}
await page.locator(".principle-section").screenshot({ path: `${out}/principle.png` });

await page.goto(`${base}/pick`, { waitUntil: "networkidle" });
assert.match(await page.locator("[data-access-title]").textContent(), /登录后使用工作台/);
assert.equal(await page.locator("[data-login-link]").isVisible(), true);
assert.equal(await page.locator("#generate-button").isDisabled(), true);
assert.equal(await page.locator("select[name='industry'] option").count(), 30);
assert.equal(await page.locator("select[name='style'] option").count(), 56);
for (const name of ["brand", "industry", "audience", "language", "style", "color", "need", "content"]) assert.equal(await page.locator(`[name='${name}']`).count(), 1, `missing workbench field ${name}`);
assert.equal(await page.locator("[data-color]").count(), 6);
await page.selectOption("select[name='industry']", "金融科技");
await page.selectOption("select[name='style']", "swiss-style");
await page.fill("textarea[name='need']", "为一家跨境支付公司制作可信、清晰的产品官网。");
await page.click("[data-color='#06786c']");
assert.equal(await page.locator("input[name='color']").inputValue(), "#06786c");
assert.equal(await page.locator(".recipe-picker, [data-copy-recipe]").count(), 0);
const workbenchFrame = await page.locator("[data-workbench]").boundingBox();
const workbenchForm = await page.locator("#website-generator").boundingBox();
assert.ok(workbenchFrame && workbenchForm && Math.abs(workbenchFrame.width - workbenchForm.width) <= 2.1, "workbench form must meet the outer frame");
await page.screenshot({ path: `${out}/pick-desktop.png`, fullPage: true });

for (const route of ["/connect", "/pick", "/account", "/en/", "/en/connect", "/en/pick", "/en/account"]) {
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${route} desktop overflow`);
}
await page.goto(`${base}/en/`, { waitUntil: "networkidle" });
assert.match(await page.locator("#demo-title").textContent(), /From a clear brief/);
assert.equal(await page.locator(".recipe-picker, [data-copy-recipe], #recipe-picker").count(), 0);
await page.locator("[data-demo-details] summary").click();
await page.waitForFunction(() => document.querySelector("[data-demo-prompt]")?.textContent?.includes("[enargeon]"));
assert.match(await page.locator("[data-demo-prompt]").textContent(), /你是一名资深网页设计师/);

await page.goto(`${base}/connect`, { waitUntil: "networkidle" });
assert.equal(await page.locator("[data-connect-prompt]").count(), 1);
await page.click("[data-copy-connect]");
await page.waitForFunction(() => document.querySelector("[data-copy-connect-status]")?.textContent?.includes("已复制"));
assert.match(await page.evaluate(() => navigator.clipboard.readText()), /Aglaia MCP/);
await page.screenshot({ path: `${out}/connect-desktop.png`, fullPage: true });
await page.goto(`${base}/pick?industry=${encodeURIComponent("金融科技")}&style=swiss-style`, { waitUntil: "networkidle" });
assert.equal(await page.locator("select[name='industry']").inputValue(), "金融科技");
assert.equal(await page.locator("select[name='style']").inputValue(), "swiss-style");

for (const route of ["/pick", "/connect"]) {
  await page.goto(`${base}/`, { waitUntil: "networkidle" });
  await page.click(`.entry-card[href='${route}']`);
  await page.waitForURL(new RegExp(`${route}/?$`));
  assert.equal(new URL(page.url()).pathname.replace(/\/$/, ""), route);
}

await page.goto(`${base}/`, { waitUntil: "networkidle" });
for (const width of [375, 768, 1024, 1440]) {
  await page.setViewportSize({ width, height: 1000 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `home overflow at ${width}px`);
}
await page.setViewportSize({ width: 1440, height: 1000 });

await page.goto(`${base}/library`, { waitUntil: "networkidle" });
await page.waitForURL(/retired=1/, { timeout: 10000 });
assert.equal(await page.locator("#legacy-notice").isVisible(), true);
assert.match(await page.locator("#legacy-notice").textContent(), /旧版资源库、档案页和社区分区已下线/);

await page.setViewportSize({ width: 375, height: 812 });
await page.goto(`${base}/`, { waitUntil: "networkidle" });
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile home overflow");
await page.locator(".demo-comparison").scrollIntoViewIfNeeded();
await page.waitForFunction(() => [...document.querySelectorAll(".demo-shot img")].every((image) => image.complete && image.naturalWidth === 1440));
await page.locator(".demo-comparison").screenshot({ path: `${out}/home-demo-comparison-mobile-375.png` });
await page.evaluate(() => scrollTo(0, 0));
await page.screenshot({ path: `${out}/home-mobile-375.png`, fullPage: true });
await page.click("#menu-btn");
assert.equal(await page.locator("#mobile-nav").isVisible(), true);
await page.click("#mobile-nav a[href='/connect']");
await page.waitForURL(/\/connect/);
assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile connect overflow");
await page.screenshot({ path: `${out}/connect-mobile-375.png`, fullPage: false });

for (const route of ["/pick", "/account", "/en/", "/en/connect", "/en/pick", "/en/account"]) {
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${route} mobile overflow`);
}
await page.goto(`${base}/pick`, { waitUntil: "networkidle" });
await page.screenshot({ path: `${out}/pick-mobile-375.png`, fullPage: true });
await page.goto(`${base}/account`, { waitUntil: "networkidle" });
await page.waitForSelector("#account-auth", { state: "visible" });
assert.equal(await page.locator("#form-login").isVisible(), true);
await page.click("#tab-register");
assert.equal(await page.locator("#form-register").isVisible(), true);
await page.screenshot({ path: `${out}/account-mobile-375.png`, fullPage: true });

for (const width of [375, 768]) {
  const touchContext = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : 1024 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });
  const touchPage = await touchContext.newPage();
  touchPage.on("pageerror", (error) => errors.push(`touch ${width} pageerror: ${error.message}`));
  touchPage.on("console", (message) => { if (message.type() === "error") errors.push(`touch ${width} console: ${message.text()}`); });
  touchPage.on("response", (response) => { if (response.status() >= 400) errors.push(`touch ${width} ${response.status()} ${response.url()}`); });
  await touchPage.goto(`${base}/`, { waitUntil: "networkidle" });
  assert.notEqual(await touchPage.locator("[data-hero-reveal]").evaluate((element) => getComputedStyle(element).clipPath), "none");
  assert.equal(await touchPage.locator(".hero-hint").count(), 0);
  assert.equal(await touchPage.locator(".recipe-picker, [data-copy-recipe], #recipe-picker").count(), 0);
  assert.equal(await touchPage.locator(".demo-variable").count(), 5);
  assert.deepEqual(await touchPage.locator("[data-reveal-layer] > img").evaluateAll((images) => [...new Set(images.map((image) => getComputedStyle(image).objectFit))]), ["contain"]);
  assert.equal(await touchPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `touch home overflow at ${width}`);
  await touchPage.locator(".demo-comparison").scrollIntoViewIfNeeded();
  await touchPage.waitForFunction(() => [...document.querySelectorAll(".demo-shot img")].every((image) => image.complete && image.naturalWidth === 1440));
  await touchPage.evaluate(() => scrollTo(0, 0));
  await touchPage.screenshot({ path: `${out}/home-touch-${width}.png`, fullPage: true });
  for (const [selector, name] of [["[data-reveal-hero]", "hero"]]) {
    const surface = touchPage.locator(selector);
    await surface.evaluate((element) => element.focus());
    await touchPage.waitForTimeout(80);
    assert.match(await surface.locator("[data-reveal-layer]").evaluate((element) => getComputedStyle(element).clipPath), /inset\(/, `${name} touch reveal at ${width}`);
    await surface.screenshot({ path: `${out}/${name}-touch-${width}.png` });
  }
  assert.equal(await touchPage.locator(".entry-card [data-reveal-layer], .demo-section [data-reveal-layer], .principle-section [data-reveal-layer]").count(), 0);
  await touchContext.close();
}

const reducedContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
const reducedPage = await reducedContext.newPage();
await reducedPage.goto(`${base}/`, { waitUntil: "networkidle" });
await reducedPage.locator("[data-reveal-hero]").hover();
assert.match(await reducedPage.locator("[data-hero-reveal]").evaluate((element) => getComputedStyle(element).clipPath), /inset\(/);
await reducedContext.close();

// 独立 UI 集成验收：拦截 HTTP API 以验证交互，不把测试替身当作真实模型验收。
// 本地与生产静态页面均运行同一套明确标注的接口替身。
{
const uiBase = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(base) ? base.replace(/localhost|127\.0\.0\.1/, "ui.localhost") : base;
const uiContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const uiPage = await uiContext.newPage();
uiPage.on("pageerror", (error) => errors.push(`studio UI pageerror: ${error.message}`));
const jsonResponse = (data, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(data) });
await uiPage.route("**/api/auth/me", (route) => route.fulfill(jsonResponse({ user: { id: "usr_ui", nickname: "界面测试", email: "ui@example.com", role: "user", avatar_url: "", bio: "", created_at: new Date().toISOString() } })));
await uiPage.route("**/api/studio/status", (route) => route.fulfill(jsonResponse({ generation_available: true, storage_available: true, model: "ui-test-model", owner: false })));
const uploadedAssets = [];
let generationPayload;
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
await uiPage.route("**/__qa/*.png", (route) => route.fulfill({ status: 200, contentType: "image/png", body: pixel }));
await uiPage.route("**/api/studio/assets", (route) => route.fulfill(jsonResponse({ assets: uploadedAssets, limits: { maxImages: 20, maxDocuments: 10 } })));
await uiPage.route("**/api/studio/assets/upload?kind=*", async (route) => {
  const request = route.request();
  const kind = new URL(request.url()).searchParams.get("kind") || "document";
  const filename = decodeURIComponent(request.headers()["x-aglaia-filename"] || (kind === "image" ? "image.png" : "brief.txt"));
  const id = `ast_ui_${kind}`;
  const asset = { id, kind, filename, extension: kind === "image" ? "png" : "txt", size: kind === "image" ? pixel.length : 24, status: "ready", parse_status: "parsed", text_chars: kind === "image" ? 0 : 24, page_count: 0, note: "", purpose: kind === "image" ? "auto" : "", position: uploadedAssets.length, error: "", url: kind === "image" ? "/__qa/asset-image.png" : "" };
  const index = uploadedAssets.findIndex((item) => item.id === id);
  if (index >= 0) uploadedAssets[index] = asset; else uploadedAssets.push(asset);
  await route.fulfill(jsonResponse({ asset }, 201));
});
await uiPage.route(/\/api\/studio\/assets\/ast_[^/]+\/content$/, (route) => route.fulfill(jsonResponse({ filename: "brief.txt", text: "已提取的真实需求正文，仅用于界面测试。", parse_status: "parsed" })));
await uiPage.route(/\/api\/studio\/assets\/ast_[^/]+$/, async (route) => {
  const id = route.request().url().split("/").pop();
  const asset = uploadedAssets.find((item) => item.id === id);
  if (route.request().method() === "PATCH") Object.assign(asset, route.request().postDataJSON());
  await route.fulfill(jsonResponse({ asset }));
});
await uiPage.route("**/api/studio/generations", async (route) => {
  generationPayload = route.request().postDataJSON();
  await route.fulfill(jsonResponse({ generation: { id: "gen_ui", status: "succeeded", html: "<!doctype html><html lang='zh-CN'><head><title>预览验收</title></head><body><main><h1>真实沙箱预览验收</h1><p>这是接口测试替身，不是生产模型结果。</p><img src='/__qa/generated-image.png' alt='界面测试品牌图'></main></body></html>", model: "ui-test-model", usage: { prompt_tokens: 10, completion_tokens: 20 }, assets: uploadedAssets } }, 201));
});
await uiPage.goto(`${uiBase}/pick`, { waitUntil: "networkidle" });
await uiPage.fill("#gen-brand", "界面验收");
await uiPage.fill("#gen-audience", "网站设计师");
await uiPage.fill("#gen-need", "验证完整表单生成与预览交互。");
await uiPage.locator("[data-file-input='image']").setInputFiles({ name: "brand.png", mimeType: "image/png", buffer: pixel });
await uiPage.waitForSelector("[data-asset-id='ast_ui_image']");
assert.equal(await uiPage.locator("[data-asset-id='ast_ui_image']").evaluate((element) => getComputedStyle(element).display), "grid");
assert.equal(await uiPage.locator("[data-asset-id='ast_ui_image'] .asset-item-actions button").evaluate((element) => element.getBoundingClientRect().height >= 44), true);
await uiPage.locator("[data-file-input='document']").setInputFiles({ name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from("已提取的真实需求正文，仅用于界面测试。") });
await uiPage.waitForSelector("[data-asset-id='ast_ui_document']");
await uiPage.getByRole("button", { name: "查看提取内容", exact: true }).click();
await uiPage.waitForSelector("#document-viewer[open]");
assert.match(await uiPage.locator("#document-viewer-content").textContent(), /真实需求正文/);
await uiPage.click("[data-close-document]");
const purposePatch = uiPage.waitForResponse((response) => response.url().endsWith("/api/studio/assets/ast_ui_image") && response.request().method() === "PATCH");
await uiPage.getByLabel("图片用途").selectOption("product");
await purposePatch;
assert.equal(uploadedAssets.find((asset) => asset.id === "ast_ui_image").purpose, "product");
assert.equal(await uiPage.locator("#generate-button").isEnabled(), true);
await uiPage.click("#generate-button");
await uiPage.waitForSelector("#preview-section", { state: "visible" });
assert.deepEqual(generationPayload.asset_ids.sort(), ["ast_ui_document", "ast_ui_image"]);
assert.equal(await uiPage.locator("#website-preview").getAttribute("sandbox"), "allow-scripts");
assert.equal(await uiPage.frameLocator("#website-preview").locator("h1").textContent(), "真实沙箱预览验收");
await uiPage.frameLocator("#website-preview").locator("img[alt='界面测试品牌图']").waitFor();
assert.equal(await uiPage.frameLocator("#website-preview").locator("img").evaluate((image) => image.complete && image.naturalWidth === 1), true);
await uiPage.click("[data-viewport='mobile']");
await uiPage.waitForFunction(() => Math.abs(document.querySelector("#website-preview").getBoundingClientRect().width - 390) < 1);
assert.equal(Math.round(await uiPage.locator("#website-preview").evaluate((element) => element.getBoundingClientRect().width)), 390);
await uiPage.screenshot({ path: `${out}/workbench-preview-ui.png`, fullPage: true });
await uiPage.setViewportSize({ width: 375, height: 812 });
assert.equal(await uiPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "asset workbench mobile overflow");
await uiPage.screenshot({ path: `${out}/workbench-assets-mobile-ui.png`, fullPage: true });
await uiPage.setViewportSize({ width: 1440, height: 1000 });
await uiPage.unroute("**/api/**");

const ownerUser = { id: "usr_owner_ui", nickname: "站长界面测试", email: "tartarusxie@gmail.com", role: "admin", avatar_url: "", bio: "", created_at: new Date().toISOString() };
await uiPage.route("**/api/auth/me", (route) => route.fulfill(jsonResponse({ user: ownerUser })));
await uiPage.route("**/api/studio/admin/llm", (route) => route.fulfill(jsonResponse({ settings: { provider: "openai", provider_label: "OpenAI", base_url: "https://api.openai.com/v1", model: "gpt-4.1-mini", enabled: false, has_api_key: false, updated_at: null }, providers: [{ value: "openai", label: "OpenAI", base_url: "https://api.openai.com/v1", default_model: "gpt-4.1-mini" }, { value: "deepseek", label: "DeepSeek", base_url: "https://api.deepseek.com/v1", default_model: "deepseek-chat" }, { value: "moonshot", label: "Moonshot AI", base_url: "https://api.moonshot.cn/v1", default_model: "kimi-k2-0905-preview" }] })));
await uiPage.route("**/api/studio/admin/overview", (route) => route.fulfill(jsonResponse({ stats: { users: 2, generations: 1, succeeded: 1, failed: 0, prompt_tokens: 10, completion_tokens: 20, assets: 2, asset_bytes: 2048, parsed_assets: 2, asset_issues: 0 }, recent: [{ id: "gen_ui", email: "ui@example.com", nickname: "界面测试", status: "succeeded", input: { brand: "界面验收" }, model: "ui-test-model", usage: { prompt_tokens: 10, completion_tokens: 20 }, created_at: new Date().toISOString() }] })));
await uiPage.route("**/api/studio/admin/llm/test", (route) => route.fulfill(jsonResponse({ ok: true, latency_ms: 25, model: "gpt-4.1-mini", provider: "OpenAI" })));
await uiPage.route("**/api/studio/admin/assets/cleanup", (route) => route.fulfill(jsonResponse({ ok: true, deleted: 2 })));
await uiPage.goto(`${uiBase}/account`, { waitUntil: "networkidle" });
await uiPage.waitForSelector("#studio-admin", { state: "visible" });
assert.equal(await uiPage.locator("[data-stat='users']").textContent(), "2");
assert.equal(await uiPage.locator("[data-stat='assets']").textContent(), "2");
assert.equal(await uiPage.locator("[data-stat='asset-storage']").textContent(), "2 KB");
assert.equal(await uiPage.locator("#recent-runs tr").count(), 1);
assert.equal(await uiPage.locator("#llm-key").inputValue(), "");
await uiPage.click("#llm-test");
await uiPage.waitForFunction(() => document.querySelector("#llm-status")?.textContent?.includes("连接成功"));
await uiPage.click("#asset-cleanup");
await uiPage.waitForFunction(() => document.querySelector("#llm-status")?.textContent?.includes("已清理 2"));
await uiPage.screenshot({ path: `${out}/owner-desktop-ui.png`, fullPage: true });
await uiPage.setViewportSize({ width: 375, height: 812 });
assert.equal(await uiPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "owner mobile overflow");
await uiPage.screenshot({ path: `${out}/owner-mobile-ui.png`, fullPage: true });
await uiContext.close();
}

await browser.close();
const uiChecks = ["classified image/document upload, extracted-text viewer and purpose editing with explicit test double", "generation asset_ids and image rendering in isolated iframe with explicit test double", "asset workbench mobile overflow check", "owner asset overview, cleanup and connection-test UI with explicit test double"];
const report = { ok: errors.length === 0, errors, checks: ["desktop home", "four-entry navigation order", "two working entry cards", "single double-cat hero reveal", "continuous equal-width major frames", "five real-case variables", "complete Prompt disclosure", "real Linear and Enargeon screenshots", "workbench and MCP demo actions", "image-free unified entry and method sections", "full-body contain hero image", "mouse capsule reveal", "touch focus reveal at 375/768", "reduced motion", "home at 375/768/1024/1440", "30 industries", "56 styles", "complete eight-field workbench", "colour palette", "continuous table frame", "clipboard", "four pages desktop/mobile", "English real-case page", "legacy redirect notice", "mobile menu", "account tabs", ...uiChecks] };
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
if (errors.length) process.exitCode = 1;
