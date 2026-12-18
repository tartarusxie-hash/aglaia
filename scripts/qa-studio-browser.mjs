import { chromium } from "playwright";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const out = fileURLToPath(new URL("../qa/production-studio-browser/", import.meta.url));
mkdirSync(out, { recursive: true });
const base = "https://aglaia.design";
const runId = randomUUID();
const suffix = runId.slice(0, 8);
const brand = `Aglaia 界面验收 ${suffix}`;
const generationId = `gen_${runId}`;
const draftId = `dft_${runId}`;
const token = randomBytes(32).toString("base64url");
const sessionId = createHash("sha256").update(token).digest("hex");
const now = Math.floor(Date.now() / 1000);
const html = readFileSync(fileURLToPath(new URL("../qa/production-studio/version-1.html", import.meta.url)), "utf8")
  .replaceAll("Aglaia 验收 78f6587a", brand);
const report = { base, brand, checks: [], errors: [], screenshots: [], cleanup: false, ok: false };
let browser;

async function d1(sql) {
  const { stdout } = await exec("npx", ["wrangler", "d1", "execute", "aglaia-db", "--remote", "--json", "--command", sql], { cwd: root, maxBuffer: 10 * 1024 * 1024 });
  return JSON.parse(stdout);
}
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
async function screenshot(page, name) {
  await page.screenshot({ path: `${out}${name}`, fullPage: true });
  report.screenshots.push(name);
}
async function noOverflow(page, label) {
  const dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
  assert.ok(dimensions.content <= dimensions.viewport, `${label} horizontal overflow: ${JSON.stringify(dimensions)}`);
}

try {
  const owner = await d1("SELECT id FROM users WHERE email = 'tartarusxie@gmail.com'");
  const ownerId = owner[0]?.results?.[0]?.id;
  assert.ok(ownerId, "owner account missing");
  await d1(`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('${sessionId}', '${ownerId}', ${now + 1800}, ${now})`);
  const draftInput = { brand, description: "界面验收草稿：独立创作者作品集，包含项目、服务和联系方式。" };
  const generationInput = {
    brand,
    description: "独立创作者作品集，包含三个项目、服务范围和联系方式。",
    industry: "个人作品集",
    audience: "潜在客户与合作方",
    language: "中文",
    style: "editorial-minimal",
    color: "#315c4c",
    palette: { background: "#f7f7f5", text: "#171715", muted: "#62625c", accent: "#315c4c", border: "#d7d7d0" },
    need: "生成一个克制、清楚、移动端可阅读的完整单页作品集。",
    content: "只展示明确给出的项目、服务与联系信息，不编造客户和奖项。",
    asset_ids: [],
  };
  const direction = {
    id: "quiet-editorial", name: "清晰的作品集", description: "以作品和说明为核心。", reason: "适合独立创作者展示真实项目。",
    style: "editorial-minimal", style_name: "编辑式极简", palette_id: "forest-paper", palette: generationInput.palette,
    preview_type: "wireframe", preview_src: null,
  };
  await d1(`INSERT INTO studio_drafts (id, user_id, title, input_json, direction_json, parent_generation_id, submitted_generation_id, created_at, updated_at) VALUES ('${draftId}', '${ownerId}', ${quote(brand)}, ${quote(JSON.stringify(draftInput))}, '{}', NULL, NULL, ${now}, ${now});
    INSERT INTO generation_runs (id, user_id, status, input_json, html, model, prompt_tokens, completion_tokens, error_message, created_at, completed_at, stage, parent_id, root_id, version, revision_instruction, direction_json, idempotency_key_hash, draft_id, attempts, queued_at, started_at, updated_at) VALUES ('${generationId}', '${ownerId}', 'pending', ${quote(JSON.stringify(generationInput))}, '', 'browser-qa-no-model-call', 0, 0, '', ${now}, NULL, 'generating', NULL, '${generationId}', 1, '', ${quote(JSON.stringify(direction))}, NULL, NULL, 1, ${now}, ${now}, ${now})`);

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  await context.addCookies([{ name: "aglaia_session", value: token, domain: "aglaia.design", path: "/", httpOnly: true, secure: true, sameSite: "Lax" }]);
  const page = await context.newPage();
  page.on("pageerror", (error) => report.errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error") report.errors.push(`console: ${message.text()}`); });

  await page.goto(`${base}/pick/`, { waitUntil: "networkidle" });
  const history = page.locator("[data-generation-history]");
  assert.equal(await history.evaluate((node) => node.open), false, "history must start collapsed");
  assert.equal(await page.locator("[data-history-list]").isVisible(), false, "records must be hidden while collapsed");
  await page.waitForFunction(() => document.querySelector("[data-access-title]")?.textContent?.includes("欢迎回来"));
  await page.locator("[data-generation-progress]").waitFor({ state: "visible" });
  assert.equal(await page.locator("[data-progress-visual]").getAttribute("data-progress-visual"), "generating");
  assert.equal(await page.locator("[data-expert-fields]").evaluate((node) => node.open), false);
  await noOverflow(page, "active desktop");
  await screenshot(page, "studio-active-desktop.png");
  report.checks.push("登录状态、真实运行阶段动画与活动历史在桌面端正常显示");

  await page.locator("[data-expert-fields] summary").click();
  assert.equal(await page.locator("[data-expert-fields]").evaluate((node) => node.open), true);
  await page.locator("[data-color='#06786c']").click();
  assert.equal(await page.locator("[data-color-value]").textContent(), "#06786c");
  await screenshot(page, "studio-expert-desktop.png");
  await page.locator("[data-expert-fields] summary").click();
  report.checks.push("专家模式真实展开，配色按钮与颜色值同步");

  await page.reload({ waitUntil: "networkidle" });
  await page.locator("[data-generation-progress]").waitFor({ state: "visible" });
  assert.equal(await page.locator("[data-progress-visual]").getAttribute("data-progress-visual"), "generating");
  report.checks.push("刷新后从服务端历史恢复正在生成的任务");

  const finishedAt = Math.floor(Date.now() / 1000);
  await d1(`UPDATE generation_runs SET status = 'succeeded', stage = 'completed', html = ${quote(html)}, model = 'deepseek-chat', prompt_tokens = 1234, completion_tokens = 2345, completed_at = ${finishedAt}, updated_at = ${finishedAt} WHERE id = '${generationId}'`);
  await page.locator("[data-generation-result]").waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForFunction(() => document.querySelector("[data-generation-progress]")?.hidden === true);
  assert.match(await page.locator("[data-download-html]").getAttribute("href"), new RegExp(`${generationId}.*format=html`));
  assert.match(await page.locator("[data-download-zip]").getAttribute("href"), new RegExp(`${generationId}.*format=zip`));
  assert.equal(await page.locator("#website-preview").getAttribute("sandbox"), "allow-scripts allow-forms");
  await page.locator("#website-preview").waitFor({ state: "visible" });
  const generatedHeading = page.frameLocator("#website-preview").locator("h1");
  await generatedHeading.waitFor({ state: "visible" });
  assert.ok((await generatedHeading.textContent())?.trim());
  await page.locator("#website-preview").scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.locator("#website-preview").screenshot({ path: `${out}generated-preview-desktop.png` });
  report.screenshots.push("generated-preview-desktop.png");
  await noOverflow(page, "result desktop");
  await screenshot(page, "studio-result-desktop.png");
  report.checks.push("生成完成后自动切换到隔离预览，HTML 与 ZIP 下载入口指向当前版本");

  const htmlDownloadEvent = page.waitForEvent("download");
  await page.locator("[data-download-html]").click();
  const htmlDownload = await htmlDownloadEvent;
  await htmlDownload.saveAs(`${out}button-download.html`);
  assert.ok(readFileSync(`${out}button-download.html`, "utf8").includes("</html>"));
  const zipDownloadEvent = page.waitForEvent("download");
  await page.locator("[data-download-zip]").click();
  const zipDownload = await zipDownloadEvent;
  await zipDownload.saveAs(`${out}button-download.zip`);
  const files = unzipSync(readFileSync(`${out}button-download.zip`));
  for (const name of ["index.html", "brief.json", "VERSION.txt"]) assert.ok(files[name], `ZIP missing ${name}`);
  assert.ok(strFromU8(files["index.html"]).includes("</html>"));
  report.checks.push("页面上的 HTML 与 ZIP 下载按钮均真实保存完整离线文件");

  await page.locator("[data-viewport='mobile']").click();
  assert.equal(await page.locator("[data-preview-canvas]").getAttribute("data-mode"), "mobile");
  assert.equal(await page.locator("[data-viewport='mobile']").getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#website-preview").scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.locator("#website-preview").screenshot({ path: `${out}generated-preview-mobile.png` });
  report.screenshots.push("generated-preview-mobile.png");
  await noOverflow(page, "result mobile");
  await screenshot(page, "studio-result-mobile.png");
  report.checks.push("桌面／手机预览切换及 390px 页面布局通过，无横向溢出");

  await history.locator("summary").click();
  assert.equal(await history.evaluate((node) => node.open), true, "history opens on click");
  const completedResponse = page.waitForResponse((response) => response.url().includes("/api/studio/history?filter=completed") && response.status() === 200);
  await page.locator("[data-history-filter]").selectOption("completed");
  await completedResponse;
  await page.waitForFunction((expected) => {
    const rows = [...document.querySelectorAll("[data-history-list] .history-item")];
    return rows.some((row) => row.textContent?.includes(expected)) && rows.every((row) => row.textContent?.includes("已完成"));
  }, brand);
  const draftResponse = page.waitForResponse((response) => response.url().includes("/api/studio/history?filter=draft") && response.status() === 200);
  await page.locator("[data-history-filter]").selectOption("draft");
  await draftResponse;
  await page.waitForFunction((expected) => {
    const rows = [...document.querySelectorAll("[data-history-list] .history-item")];
    return rows.some((row) => row.textContent?.includes(expected)) && rows.every((row) => row.textContent?.includes("未提交草稿"));
  }, brand);
  report.checks.push("已完成版本与未提交草稿的历史筛选均正确");

  const allHistoryResponse = page.waitForResponse((response) => response.url().includes("/api/studio/history?filter=all") && response.status() === 200);
  await page.locator("[data-history-filter]").selectOption("all");
  await allHistoryResponse;
  const historyRow = page.locator("[data-history-list] .history-item").filter({ hasText: brand }).first();
  await page.locator("[data-history-list] .history-item").filter({ hasText: brand }).filter({ hasText: "已完成" }).first().waitFor({ state: "visible" });
  await historyRow.waitFor({ state: "visible" });
  assert.equal(await historyRow.evaluate((node) => getComputedStyle(node).display), "grid", "dynamic history rows must use the continuous table grid");
  assert.match(await historyRow.locator("button").getAttribute("class"), /table-button/, "dynamic open action must use the shared button style");
  await noOverflow(page, "history mobile");
  await history.screenshot({ path: `${out}studio-history-mobile.png` });
  report.screenshots.push("studio-history-mobile.png");
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal((await historyRow.evaluate((node) => getComputedStyle(node).gridTemplateColumns)).split(" ").length, 4, "desktop history must have four aligned columns");
  await noOverflow(page, "history desktop");
  await history.screenshot({ path: `${out}studio-history-desktop.png` });
  report.screenshots.push("studio-history-desktop.png");
  report.checks.push("历史默认收起，点击后显示四列表格；动态样式与统一按钮在桌面和手机端均生效");
  await page.locator("#gen-brand").fill(`${brand} 已自动保存`);
  await page.waitForFunction(() => document.querySelector("[data-draft-status]")?.textContent?.includes("草稿已保存到账号"), { timeout: 15_000 });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction((expected) => document.querySelector("#gen-brand")?.value === expected, `${brand} 已自动保存`);
  report.checks.push("草稿自动保存并在刷新后恢复填写内容");

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${base}/account/`, { waitUntil: "networkidle" });
  await page.locator("#studio-admin").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#queue-concurrency")?.value);
  assert.equal(await page.locator("#queue-concurrency").inputValue(), "3");
  assert.equal(await page.locator("#queue-paused").isChecked(), false);
  assert.equal(await page.locator("#llm-key").inputValue(), "");
  assert.match(await page.locator("#llm-key-state").textContent(), /已保存密钥/);
  await noOverflow(page, "admin desktop");
  await screenshot(page, "studio-admin-desktop.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page, "admin mobile");
  await screenshot(page, "studio-admin-mobile.png");
  report.checks.push("站长总控桌面与手机端正常，队列为 3 并发且未暂停，完整密钥未返回浏览器");

  assert.deepEqual(report.errors, [], `browser errors: ${report.errors.join("\n")}`);
  report.ok = true;
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  await d1(`DELETE FROM generation_downloads WHERE generation_id = '${generationId}'; DELETE FROM generation_runs WHERE id = '${generationId}'; DELETE FROM draft_assets WHERE draft_id IN (SELECT id FROM studio_drafts WHERE input_json LIKE ${quote(`%${brand}%`)}); DELETE FROM studio_drafts WHERE input_json LIKE ${quote(`%${brand}%`)}; DELETE FROM sessions WHERE id = '${sessionId}'`).catch(() => {});
  const remaining = await d1(`SELECT (SELECT COUNT(*) FROM generation_runs WHERE id = '${generationId}') AS generations, (SELECT COUNT(*) FROM studio_drafts WHERE input_json LIKE ${quote(`%${brand}%`)}) AS drafts, (SELECT COUNT(*) FROM sessions WHERE id = '${sessionId}') AS sessions, (SELECT COUNT(*) FROM generation_downloads WHERE generation_id = '${generationId}') AS downloads`).catch(() => null);
  const counts = remaining?.[0]?.results?.[0];
  report.cleanup = Boolean(counts && Object.values(counts).every((value) => Number(value) === 0));
  report.remaining = counts || null;
  writeFileSync(`${out}report.json`, JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report, null, 2));
