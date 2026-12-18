import { chromium } from "playwright";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes } from "node:crypto";
import assert from "node:assert/strict";

const exec = promisify(execFile);
const base = "https://aglaia.design";
const token = randomBytes(32).toString("base64url");
const sessionId = createHash("sha256").update(token).digest("hex");
let browser;
async function d1(sql) {
  const { stdout } = await exec("npx", ["wrangler", "d1", "execute", "aglaia-db", "--remote", "--json", "--command", sql], { maxBuffer: 10 * 1024 * 1024 });
  return JSON.parse(stdout);
}
try {
  const now = Math.floor(Date.now() / 1000);
  const owner = await d1("SELECT id FROM users WHERE email = 'tartarusxie@gmail.com'");
  const ownerId = owner[0].results[0].id;
  await d1(`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('${sessionId}', '${ownerId}', ${now + 600}, ${now})`);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addCookies([{ name: "aglaia_session", value: token, domain: "aglaia.design", path: "/", httpOnly: true, secure: true, sameSite: "Lax" }]);
  const page = await context.newPage();
  const errors = [];
  const failedRequests = [];
  const navigations = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("requestfailed", (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText}`));
  page.on("framenavigated", (frame) => navigations.push(frame.url()));
  await page.goto(`${base}/pick/`, { waitUntil: "networkidle" });
  const history = page.locator("[data-generation-history]");
  assert.equal(await history.evaluate((node) => node.open), false, "history must start collapsed");
  await history.locator("summary").click();
  assert.equal(await history.evaluate((node) => node.open), true, "history should open only after a user click");
  const row = page.locator("[data-history-list] .history-item").filter({ hasText: "马辣姬" }).filter({ hasText: "已完成" }).first();
  await row.waitFor({ state: "visible" });
  const previewResponseEvent = page.waitForResponse((response) => response.url().endsWith("/preview") && response.status() === 200);
  await row.locator("button").click();
  const previewResponse = await previewResponseEvent;
  assert.match(previewResponse.headers()["cache-control"] || "", /no-transform/, "production preview must disable edge HTML injection");
  await page.locator("[data-generation-result]").waitFor({ state: "visible" });
  const frame = page.frameLocator("#website-preview");
  await frame.locator("h1").waitFor({ state: "visible" });
  await page.locator("#website-preview").scrollIntoViewIfNeeded();
  const checks = [];
  for (const [label, hash] of [["Get Early Access", "#signup"], ["Explore the Collection", "#products"], ["Share the Launch", "#campaign"]]) {
    await frame.locator("body").evaluate(() => {
      document.documentElement.style.scrollBehavior = "auto";
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(400);
    await frame.getByRole("link", { name: label, exact: true }).first().click();
    await page.waitForTimeout(150);
    const currentHash = await frame.locator("body").evaluate(() => location.hash);
    console.log(JSON.stringify({ label, currentHash, errors, failedRequests, navigations }));
    assert.equal(currentHash, hash, `${label} should navigate to ${hash}`);
    checks.push(`${label} → ${hash}`);
  }
  await frame.locator("#shareName").fill("Preview Test");
  await frame.locator("#shareEmail").fill("preview@example.com");
  await frame.locator("#shareProduct").fill("Original Chili");
  await frame.getByRole("button", { name: "Generate my link", exact: true }).click();
  await frame.locator("#shareStatus.show").waitFor({ state: "visible" });
  assert.match(await frame.locator("#shareStatus").textContent(), /Your share link is ready/);
  checks.push("分享表单在原预览内完成校验并显示结果");
  await frame.locator("#signupEmail").fill("preview@example.com");
  await frame.getByRole("button", { name: "Join the list", exact: true }).click();
  await frame.locator("#signupStatus.show").waitFor({ state: "visible" });
  assert.match(await frame.locator("#signupStatus").textContent(), /Thanks/);
  checks.push("订阅表单在原预览内完成校验并显示结果");
  const errorNavigation = navigations.find((url) => /chrome-error|err_blocked|error/i.test(url));
  assert.equal(errorNavigation, undefined, `error navigation: ${errorNavigation}`);
  assert.deepEqual(errors, [], `console errors: ${errors.join("\n")}`);
  assert.deepEqual(failedRequests, [], `failed requests: ${failedRequests.join("\n")}`);
  console.log(JSON.stringify({ ok: true, checks, errors, failedRequests, navigations: [...new Set(navigations)] }, null, 2));
} finally {
  if (browser) await browser.close().catch(() => {});
  await d1(`DELETE FROM sessions WHERE id = '${sessionId}'`).catch(() => {});
}
