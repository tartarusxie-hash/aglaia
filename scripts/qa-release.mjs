import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";

const base = process.env.QA_BASE || "http://localhost:7103";
const out = "qa/release";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
const thirdPartyHosts = new Set();
const internalLinks = new Set();

page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
page.on("response", (response) => {
  const host = new URL(response.url()).host;
  if (host && host !== new URL(base).host) thirdPartyHosts.add(host);
  if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
});

const routes = ["/", "/pick", "/connect", "/account", "/privacy", "/terms", "/en/", "/en/pick", "/en/connect", "/en/account", "/en/privacy", "/en/terms"];
const pageAudits = [];
for (const route of routes) {
  const response = await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  assert.equal(response.status(), 200, `${route} should return 200`);
  const audit = await page.evaluate(() => ({
    title: document.title,
    description: document.querySelector("meta[name='description']")?.content || "",
    canonical: document.querySelector("link[rel='canonical']")?.href || "",
    ogImage: document.querySelector("meta[property='og:image']")?.content || "",
    ogAlt: document.querySelector("meta[property='og:image:alt']")?.content || "",
    twitterAlt: document.querySelector("meta[name='twitter:image:alt']")?.content || "",
    h1Count: document.querySelectorAll("main h1").length,
    missingAlt: document.querySelectorAll("img:not([alt])").length,
    brokenImages: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.src),
    overflow: document.documentElement.scrollWidth > innerWidth,
  }));
  assert.ok(audit.title.length > 0, `${route} title`);
  assert.ok(audit.description.length >= 10, `${route} description`);
  assert.ok(audit.canonical.startsWith("https://aglaia.design"), `${route} canonical`);
  assert.ok(audit.ogImage.startsWith("https://aglaia.design"), `${route} OG image`);
  assert.ok(audit.ogAlt && audit.twitterAlt, `${route} social alt`);
  assert.equal(audit.h1Count, 1, `${route} one h1`);
  assert.equal(audit.missingAlt, 0, `${route} image alt attributes`);
  assert.deepEqual(audit.brokenImages, [], `${route} broken images`);
  assert.equal(audit.overflow, false, `${route} desktop overflow`);
  pageAudits.push({ route, ...audit });
  const links = await page.locator("a[href]").evaluateAll((anchors, origin) => anchors.map((anchor) => anchor.href).filter((href) => new URL(href).origin === origin), new URL(base).origin);
  for (const link of links) internalLinks.add(link);
}

for (const route of ["/privacy", "/terms"]) {
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  assert.match(await page.locator("main").textContent(), /2026/);
  if (route === "/privacy") assert.match(await page.locator("main").textContent(), /未启用第三方统计/);
  await page.screenshot({ path: `${out}/${route.slice(1)}-desktop.png`, fullPage: true });
}

const linkResults = [];
for (const href of [...internalLinks].sort()) {
  const response = await context.request.get(href, { maxRedirects: 0 });
  linkResults.push({ href: new URL(href).pathname, status: response.status() });
  assert.ok(response.status() < 400, `broken internal link ${href}: ${response.status()}`);
}

for (const asset of ["/og/aglaia-og.png", "/favicon.ico", "/favicon-32.png", "/favicon-16.png", "/apple-touch-icon.png", "/robots.txt"]) {
  const response = await context.request.get(`${base}${asset}`);
  assert.equal(response.status(), 200, `${asset} should exist`);
  assert.ok((await response.body()).length > 0, `${asset} should not be empty`);
}

await page.goto(`${base}/`, { waitUntil: "networkidle" });
assert.deepEqual(await page.locator(".entry-card").evaluateAll((cards) => cards.map((card) => card.getAttribute("href"))), ["/pick", "/connect"]);
assert.equal(await page.locator(".entry-card img").count(), 0);
assert.deepEqual(await context.cookies(), [], "public homepage should not set cookies");
await page.screenshot({ path: `${out}/home-production-desktop.png`, fullPage: true });

await page.goto(`${base}/account`, { waitUntil: "networkidle" });
await page.waitForSelector("#account-auth", { state: "visible" });
await page.locator("#form-login button[type='submit']").click();
assert.match(await page.locator("#auth-alert").textContent(), /请输入有效邮箱和密码/);
await page.fill("#login-email", "not-an-email");
await page.fill("#login-password", "password");
await page.locator("#form-login button[type='submit']").click();
assert.match(await page.locator("#auth-alert").textContent(), /请输入有效邮箱和密码/);
await page.click("#tab-register");
await page.fill("#reg-nickname", "上线验收");
await page.fill("#reg-email", "release@example.com");
await page.fill("#reg-password", "password123");
await page.fill("#reg-password-confirm", "password456");
await page.locator("#form-register button[type='submit']").click();
assert.match(await page.locator("#auth-alert").textContent(), /两次输入的密码不一致/);
await page.fill("#reg-password-confirm", "password123");
await page.locator("#form-register button[type='submit']").click();
await page.waitForSelector("#account-profile", { state: "visible" });
assert.equal(await page.locator("#profile-nickname").textContent(), "上线验收");
await page.click("#profile-logout");
await page.waitForSelector("#account-auth", { state: "visible" });

// Expected 404 is checked in an isolated page so it is not reported as a broken resource.
const notFoundPage = await context.newPage();
await notFoundPage.setViewportSize({ width: 375, height: 812 });
const notFoundResponse = await notFoundPage.goto(`${base}/definitely-not-a-real-page`, { waitUntil: "networkidle" });
assert.equal(notFoundResponse.status(), 404);
assert.match(await notFoundPage.title(), /404/);
assert.equal(await notFoundPage.locator("meta[name='robots']").getAttribute("content"), "noindex, nofollow");
assert.equal(await notFoundPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
await notFoundPage.screenshot({ path: `${out}/404-mobile.png`, fullPage: true });
await notFoundPage.close();

await page.setViewportSize({ width: 375, height: 812 });
for (const route of routes) {
  await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${route} mobile overflow`);
  assert.equal(await page.locator("img:not([alt])").count(), 0, `${route} mobile image alt`);
}
await page.goto(`${base}/`, { waitUntil: "networkidle" });
await page.screenshot({ path: `${out}/home-production-mobile.png`, fullPage: true });

const performanceContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const performancePage = await performanceContext.newPage();
const cdp = await performanceContext.newCDPSession(performancePage);
await cdp.send("Network.enable");
await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
await performancePage.addInitScript(() => {
  window.__releaseMetrics = { lcp: 0, cls: 0 };
  new PerformanceObserver((list) => {
    const entries = list.getEntries();
    if (entries.length) window.__releaseMetrics.lcp = entries[entries.length - 1].startTime;
  }).observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__releaseMetrics.cls += entry.value;
  }).observe({ type: "layout-shift", buffered: true });
});
await performancePage.goto(`${base}/`, { waitUntil: "networkidle" });
await performancePage.waitForTimeout(700);
const performance = await performancePage.evaluate(() => {
  const nav = performance.getEntriesByType("navigation")[0];
  const resources = performance.getEntriesByType("resource");
  return {
    domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
    loadMs: Math.round(nav.loadEventEnd),
    lcpMs: Math.round(window.__releaseMetrics.lcp),
    cls: Number(window.__releaseMetrics.cls.toFixed(4)),
    requestCount: resources.length + 1,
    transferBytes: Math.round(nav.transferSize + resources.reduce((sum, resource) => sum + (resource.transferSize || 0), 0)),
    decodedBytes: Math.round(nav.decodedBodySize + resources.reduce((sum, resource) => sum + (resource.decodedBodySize || 0), 0)),
  };
});
assert.ok(performance.cls < 0.1, `CLS should be below 0.1, got ${performance.cls}`);
assert.ok(performance.domContentLoadedMs < 3000, `DOMContentLoaded too slow: ${performance.domContentLoadedMs}ms`);
assert.ok(performance.lcpMs < 3000, `LCP too slow: ${performance.lcpMs}ms`);
assert.ok(performance.transferBytes > 100000, `transfer metrics should exclude cached zero-byte entries: ${performance.transferBytes}`);
await performanceContext.close();

const report = {
  ok: errors.length === 0,
  base,
  errors,
  pagesChecked: routes.length,
  internalLinksChecked: linkResults.length,
  linkResults,
  thirdPartyHosts: [...thirdPartyHosts],
  analytics: "not-enabled-no-service-credentials",
  cookieBanner: "not-applicable-no-nonessential-cookies",
  formValidation: ["empty login", "invalid email", "password mismatch", "valid local registration", "logout"],
  custom404: "HTTP 404, noindex, mobile layout passed",
  performance,
  pageAudits,
};
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2) + "\n");
await browser.close();
console.log(JSON.stringify({ ok: report.ok, errors, pagesChecked: report.pagesChecked, internalLinksChecked: report.internalLinksChecked, thirdPartyHosts: report.thirdPartyHosts, performance }, null, 2));
if (errors.length) process.exitCode = 1;
