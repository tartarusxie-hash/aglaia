import { chromium } from "playwright";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const base = process.env.AGLAIA_PREVIEW_URL || "http://127.0.0.1:7102";
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
const badResponses = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("response", (response) => { if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`); });

async function register(nickname, email) {
  await page.goto(`${base}/account/`, { waitUntil: "networkidle" });
  await page.locator("#tab-register").click();
  await page.locator("#reg-nickname").fill(nickname);
  await page.locator("#reg-email").fill(email);
  await page.locator("#reg-password").fill("password123");
  await page.locator("#reg-password-confirm").fill("password123");
  await page.locator("#register-submit").click();
  await page.locator("#account-profile:not(.hidden)").waitFor();
}
async function logout() {
  await page.goto(`${base}/account/settings/`, { waitUntil: "networkidle" });
  await page.locator("#settings-main:not(.hidden)").waitFor();
  await page.locator("#settings-logout").click();
  await page.locator("#account-auth:not(.hidden)").waitFor();
}
async function login(email) {
  await page.goto(`${base}/account/`, { waitUntil: "networkidle" });
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill("password123");
  await page.locator("#login-submit").click();
  await page.locator("#account-profile:not(.hidden)").waitFor();
}

await register("验收创作者甲", "browser-a@example.com");
await page.goto(`${base}/community/`, { waitUntil: "networkidle" });
await page.locator("[data-open-composer]").first().click();
await page.locator("input[name='kind'][value='work']").check();
await page.locator("#compose-title").fill("浏览器验收作品");
await page.locator("#compose-body").fill("验证作品上传、互动、私信和账号数据管理的完整闭环。");
await page.locator("#compose-tags").fill("验收,交互");
await page.locator("#compose-file").setInputFiles(fileURLToPath(new URL("../public/brand/avatars/bauhaus.webp", import.meta.url)));
await page.locator("#compose-rights").check();
await page.locator("#composer-submit").click();
await page.locator("#composer-dialog:not([open])").waitFor({ state: "attached" });
const work = page.locator("[data-post-id]:visible").filter({ hasText: "浏览器验收作品" }).first();
await work.waitFor();
assert.ok(await work.locator("img").count(), "上传作品应显示图片");

await page.locator("[role='tab'][data-community-tab='feed']").click();
const feedWork = page.locator("article[data-post-id]").filter({ hasText: "浏览器验收作品" }).first();
await feedWork.locator("[data-report-type='post']").click();
await page.locator("#report-reason").fill("浏览器自动化验收举报流程");
await page.locator("#report-form button[type='submit']").click();
await page.locator("dialog:has(#report-form):not([open])").waitFor({ state: "attached" });
await logout();

await register("验收创作者乙", "browser-b@example.com");
await page.goto(`${base}/community/`, { waitUntil: "networkidle" });
const otherWork = page.locator("article[data-post-id]").filter({ hasText: "浏览器验收作品" }).first();
await otherWork.locator("[data-action='comment']").click();
await otherWork.locator("textarea").fill("这条评论用于验证跨账号互动。");
await otherWork.locator("[data-comment-form] button").click();
await otherWork.locator("text=这条评论用于验证跨账号互动。").waitFor();
await otherWork.locator("[data-action='like']").click();
await otherWork.locator("[data-action='like'][aria-pressed='true']").waitFor();

await page.locator("[role='tab'][data-community-tab='people']").click();
await page.locator("#people-search").fill("验收创作者甲");
const person = page.locator("#people-list article").filter({ hasText: "验收创作者甲" });
await person.locator("[data-follow-user]").click();
await person.locator("[data-follow-user][aria-pressed='true']").waitFor();
await person.locator("[data-block-user]").click();
await page.locator("[data-block-user][aria-pressed='true']").waitFor();
await page.locator("[data-block-user][aria-pressed='true']").click();
await page.locator("[data-block-user][aria-pressed='false']").waitFor();
await person.locator("[data-message-user]").click();
await page.locator("#message-thread:not(.hidden)").waitFor();
await page.locator("#message-input").fill("你好，这是跨账号私信验收。");
await page.locator("#message-send").click();
await page.locator("#message-list").getByText("你好，这是跨账号私信验收。").waitFor();
await logout();

await login("browser-a@example.com");
await page.goto(`${base}/community/?tab=messages`, { waitUntil: "networkidle" });
await page.locator("#conversation-list [data-conversation]").first().click();
await page.locator("#message-list").getByText("你好，这是跨账号私信验收。").waitFor();
await page.goto(`${base}/account/settings/`, { waitUntil: "networkidle" });
await page.locator("#settings-main:not(.hidden)").waitFor();
const downloadPromise = page.waitForEvent("download");
await page.locator("#account-export").click();
const download = await downloadPromise;
assert.match(download.suggestedFilename(), /^aglaia-account-.*\.json$/);
await page.locator("#delete-password").fill("wrong-password");
await page.locator("#delete-confirm").check();
await page.locator("#delete-submit").click();
await page.locator("#delete-err:not(.hidden)").waitFor();
assert.match(await page.locator("#delete-err").textContent(), /密码不正确/);
await page.locator("#delete-password").fill("password123");
await page.locator("#delete-submit").click();
await page.waitForURL(/account=deleted/);
await page.goto(`${base}/community/`, { waitUntil: "networkidle" });
assert.equal(await page.locator("article[data-post-id]").filter({ hasText: "浏览器验收作品" }).count(), 0, "注销后本人作品应删除");

writeFileSync(new URL("../test-results/community-flow.json", import.meta.url), JSON.stringify({ ok: true, errors, badResponses }, null, 2));
writeFileSync(new URL("../test-results/community-after-flow.png", import.meta.url), await page.screenshot({ fullPage: true }));
await browser.close();
assert.deepEqual(errors, [], "浏览器不应出现脚本异常");
assert.deepEqual(badResponses, [], "完整交互不应产生失败请求");
console.log(JSON.stringify({ ok: true, flow: ["register", "upload", "report", "comment", "like", "follow", "block", "message", "export", "delete"], errors, badResponses }, null, 2));
