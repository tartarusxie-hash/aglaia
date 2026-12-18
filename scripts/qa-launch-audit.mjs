import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { evaluateLaunchAudit } from "./lib/launch-audit-gate.mjs";

const base = (process.env.AGLAIA_BASE_URL || "https://aglaia.design").replace(/\/$/, "");
const phase = process.env.AGLAIA_AUDIT_PHASE === "preview" ? "preview" : "production";
const origin = new URL(base).origin;
const out = process.env.AGLAIA_QA_OUT || "qa/launch-audit";
mkdirSync(out, { recursive: true });

const routes = ["/", "/pick/", "/connect/", "/account/", "/privacy/", "/terms/", "/en/", "/en/pick/", "/en/connect/", "/en/account/", "/en/privacy/", "/en/terms/"];
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const pageAudits = [];
const networkErrors = [];
const thirdPartyHosts = new Set();
const links = new Map();
const scriptUrls = new Set();
const analyticsRequests = new Set();

page.on("pageerror", (error) => networkErrors.push(`pageerror: ${error.message}`));
page.on("response", (response) => {
  const url = new URL(response.url());
  const expectedAnonymousAuth = response.status() === 401 && url.pathname === "/api/auth/me";
  if (response.status() >= 400 && !expectedAnonymousAuth) networkErrors.push(`${response.status()} ${response.url()}`);
  if (url.origin !== origin) thirdPartyHosts.add(url.host);
  if (url.hostname === "cloudflareinsights.com" || url.hostname.endsWith(".cloudflareinsights.com")) analyticsRequests.add(`${response.status()} ${response.url()}`);
  if (url.origin === origin && url.pathname.startsWith("/_astro/") && url.pathname.endsWith(".js")) scriptUrls.add(response.url());
});

async function settlePage(route) {
  const response = await page.goto(`${base}${route}`, { waitUntil: "networkidle", timeout: 45000 });
  await page.evaluate(async () => {
    window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    window.scrollTo({ top: 0, behavior: "instant" });
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  await page.waitForLoadState("networkidle").catch(() => {});
  return response;
}

async function contrastAudit() {
  return page.evaluate(() => {
    const parse = (value) => {
      const numbers = String(value).match(/[\d.]+/g)?.map(Number) || [];
      if (numbers.length < 3) return null;
      return { r: numbers[0], g: numbers[1], b: numbers[2], a: numbers.length > 3 ? numbers[3] : 1 };
    };
    const channel = (value) => {
      const c = value / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color) => 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
    const ratio = (a, b) => {
      const l1 = luminance(a);
      const l2 = luminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const solidBackground = (element) => {
      let current = element;
      while (current) {
        const style = getComputedStyle(current);
        const background = parse(style.backgroundColor);
        if (background && background.a >= 0.95) return { color: background, hasImage: style.backgroundImage !== "none" };
        current = current.parentElement;
      }
      return null;
    };
    const describe = (element) => {
      if (element.id) return `#${element.id}`;
      const classes = [...element.classList].slice(0, 2).join(".");
      return `${element.tagName.toLowerCase()}${classes ? `.${classes}` : ""}`;
    };
    const failures = [];
    const imageBackgroundText = [];
    let checked = 0;
    for (const element of document.querySelectorAll("body *")) {
      const directText = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent.trim()).join(" ").trim();
      if (!directText || !element.getClientRects().length) continue;
      if (element.closest('[aria-hidden="true"]')) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      const foreground = parse(style.color);
      const background = solidBackground(element);
      if (!foreground || !background) continue;
      if (background.hasImage || element.closest("[data-reveal-layer]")) {
        imageBackgroundText.push({ element: describe(element), text: directText.slice(0, 80) });
        continue;
      }
      const size = parseFloat(style.fontSize);
      const weight = Number(style.fontWeight) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const required = large ? 3 : 4.5;
      const actual = ratio(foreground, background.color);
      checked += 1;
      if (actual + 0.01 < required) failures.push({ element: describe(element), text: directText.slice(0, 80), ratio: Number(actual.toFixed(2)), required, foreground: style.color, background: getComputedStyle(element).backgroundColor });
    }
    const placeholderFailures = [];
    let placeholderChecked = 0;
    for (const element of document.querySelectorAll("input[placeholder], textarea[placeholder]")) {
      if (!element.getClientRects().length) continue;
      const style = getComputedStyle(element, "::placeholder");
      const foreground = parse(style.color);
      const background = solidBackground(element);
      if (!foreground || !background || background.hasImage) continue;
      const actual = ratio({ ...foreground, a: 1 }, background.color);
      placeholderChecked += 1;
      if (actual + 0.01 < 4.5) placeholderFailures.push({ element: describe(element), placeholder: element.getAttribute("placeholder").slice(0, 80), ratio: Number(actual.toFixed(2)), required: 4.5, foreground: style.color });
    }
    return { checked, failures, placeholderChecked, placeholderFailures, imageBackgroundText };
  });
}

for (const route of routes) {
  const response = await settlePage(route);
  const audit = await page.evaluate(() => ({
    title: document.title,
    description: document.querySelector("meta[name='description']")?.content || "",
    canonical: document.querySelector("link[rel='canonical']")?.href || "",
    robots: document.querySelector("meta[name='robots']")?.content || "",
    ogImage: document.querySelector("meta[property='og:image']")?.content || "",
    ogAlt: document.querySelector("meta[property='og:image:alt']")?.content || "",
    twitterAlt: document.querySelector("meta[name='twitter:image:alt']")?.content || "",
    h1Count: document.querySelectorAll("main h1").length,
    missingAlt: [...document.querySelectorAll("img:not([alt])")].map((image) => image.src),
    brokenImages: [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.src),
    images: [...document.images].map((image) => ({ src: image.currentSrc || image.src, alt: image.alt, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, loading: image.loading })),
    overflow: document.documentElement.scrollWidth > innerWidth,
    nav: [...document.querySelectorAll(".desktop-nav a")].map((anchor) => ({ text: anchor.textContent.trim(), href: anchor.getAttribute("href") })),
    entryCtas: [...document.querySelectorAll(".entry-card")].map((anchor) => ({ text: anchor.textContent.trim().replace(/\s+/g, " "), href: anchor.getAttribute("href") })),
  }));
  const contrast = await contrastAudit();
  pageAudits.push({ route, status: response?.status() || 0, ...audit, contrast });
  for (const anchor of await page.locator("a[href]").evaluateAll((items) => items.map((item) => ({ href: item.href, text: item.textContent.trim().replace(/\s+/g, " ") })))) {
    if (/^(https?:)?\/\//.test(anchor.href) || anchor.href.startsWith(origin)) links.set(anchor.href, anchor.text);
  }
}

await page.setViewportSize({ width: 390, height: 844 });
const mobileAudits = [];
for (const route of routes) {
  const response = await settlePage(route);
  const audit = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > innerWidth,
    viewport: document.querySelector("meta[name='viewport']")?.content || "",
    h1Count: document.querySelectorAll("main h1").length,
    missingAlt: document.querySelectorAll("img:not([alt])").length,
    menuButtonVisible: (() => { const button = document.querySelector("#menu-btn"); return Boolean(button && button.getClientRects().length && getComputedStyle(button).display !== "none"); })(),
    skipLinkHidden: (() => { const link = document.querySelector(".skip-link"); return Boolean(link && link.getBoundingClientRect().bottom <= 0); })(),
  }));
  const contrast = await contrastAudit();
  mobileAudits.push({ route, status: response?.status() || 0, ...audit, contrast: { checked: contrast.checked, failures: contrast.failures, placeholderChecked: contrast.placeholderChecked, placeholderFailures: contrast.placeholderFailures } });
  if (["/", "/pick/", "/connect/", "/account/"].includes(route)) await page.screenshot({ path: `${out}/${route === "/" ? "home" : route.split("/")[1]}-mobile.png`, fullPage: true });
}

await settlePage("/");
await page.click("#menu-btn");
const mobileMenu = await page.evaluate(() => ({
  expanded: document.querySelector("#menu-btn")?.getAttribute("aria-expanded"),
  visible: Boolean(document.querySelector("#mobile-nav")?.getClientRects().length),
  links: [...document.querySelectorAll("#mobile-nav a")].map((anchor) => ({ text: anchor.textContent.trim(), href: anchor.getAttribute("href") })),
  overflow: document.documentElement.scrollWidth > innerWidth,
}));
await page.click("#menu-btn");

await page.setViewportSize({ width: 1440, height: 1000 });
await settlePage("/");
await page.screenshot({ path: `${out}/home-desktop.png`, fullPage: true });

const notFoundContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
const notFoundPage = await notFoundContext.newPage();
const notFoundResponse = await notFoundPage.goto(`${base}/definitely-not-a-real-page-${Date.now()}`, { waitUntil: "networkidle" });
const notFound = await notFoundPage.evaluate(() => ({ title: document.title, robots: document.querySelector("meta[name='robots']")?.content || "", h1: document.querySelector("main h1")?.textContent || "", overflow: document.documentElement.scrollWidth > innerWidth, ctas: [...document.querySelectorAll(".not-found a")].map((anchor) => anchor.getAttribute("href")) }));
notFound.status = notFoundResponse?.status() || 0;
await notFoundPage.screenshot({ path: `${out}/404-mobile.png`, fullPage: true });
await notFoundContext.close();

const linkResults = [];
const linkQueue = [...links];
await Promise.all(Array.from({ length: 6 }, async () => {
  while (linkQueue.length) {
    const [href, text] = linkQueue.shift();
    try {
      const response = await context.request.get(href, { timeout: 25000, maxRedirects: 8, headers: { Accept: "text/html,application/xhtml+xml" } });
      linkResults.push({ href, text, status: response.status(), finalUrl: response.url() });
    } catch (error) {
      linkResults.push({ href, text, status: 0, error: error.message });
    }
  }
}));

const assetResults = [];
for (const asset of ["/og/aglaia-og.png", "/favicon.ico", "/favicon-32.png", "/favicon-16.png", "/apple-touch-icon.png", "/robots.txt", "/sitemap.xml"]) {
  const response = await context.request.get(`${base}${asset}`);
  const body = await response.body();
  const isPng = body.length > 24 && body.subarray(1, 4).toString("ascii") === "PNG";
  assetResults.push({ asset, status: response.status(), bytes: body.length, contentType: response.headers()["content-type"] || "", ...(isPng ? { width: body.readUInt32BE(16), height: body.readUInt32BE(20) } : {}) });
}

const legal = { privacy: {}, terms: {} };
const legalResponses = await Promise.all(["/privacy/", "/en/privacy/", "/terms/", "/en/terms/"].map(async (route) => ({ route, response: await context.request.get(`${base}${route}`) })));
const legalHtml = new Map();
for (const { route, response } of legalResponses) {
  const html = await response.text();
  legalHtml.set(route, html);
  if (route === "/privacy/") legal.privacy.zh = response.status() === 200 && html.includes("隐私政策");
  if (route === "/en/privacy/") legal.privacy.en = response.status() === 200 && html.includes("Privacy Policy");
  if (route === "/terms/") legal.terms.zh = response.status() === 200 && html.includes("服务条款");
  if (route === "/en/terms/") legal.terms.en = response.status() === 200 && /Terms (?:&amp;|and|&) Conditions/.test(html);
}
legal.privacy.analyticsDisclosure = Boolean(legalHtml.get("/privacy/")?.includes("不使用 Cookie 或 localStorage") && legalHtml.get("/en/privacy/")?.includes("does not use client-side state such as cookies or localStorage"));

const robotsResponse = await context.request.get(`${base}/robots.txt`);
const robotsText = await robotsResponse.text();
const sitemapResponse = await context.request.get(`${base}/sitemap.xml`);
const sitemapText = await sitemapResponse.text();
const sitemapUrls = [...sitemapText.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
const sitemapChecks = [];
for (const url of sitemapUrls) {
  const parsed = new URL(url);
  const target = parsed.origin === origin ? url : `${base}${parsed.pathname}${parsed.search}`;
  const response = await context.request.get(target);
  const html = await response.text();
  sitemapChecks.push({ url, status: response.status(), canonical: html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i)?.[1] || "" });
}

const httpResponse = await context.request.get(base.replace(/^https:/, "http:"), { maxRedirects: 0 });
const httpsRedirect = { status: httpResponse.status(), location: httpResponse.headers().location || "" };
const maliciousOriginResponse = await context.request.post(`${base}/api/auth/login`, { headers: { Origin: "https://malicious.example", "Content-Type": "application/json" }, data: { email: "nobody@example.com", password: "not-a-real-password" } });
const maliciousOrigin = { status: maliciousOriginResponse.status(), body: await maliciousOriginResponse.text() };

const formChecks = { authPosts: 0 };
await page.setViewportSize({ width: 1440, height: 1000 });
await settlePage("/account/");
await page.waitForSelector("#account-auth", { state: "visible" });
page.on("request", (request) => { if (request.method() === "POST" && /\/api\/auth\/(login|register)/.test(new URL(request.url()).pathname)) formChecks.authPosts += 1; });
await page.locator("#form-login button[type='submit']").click();
formChecks.emptyLogin = (await page.locator("#auth-alert").textContent())?.trim() || "";
await page.fill("#login-email", "not-an-email");
await page.fill("#login-password", "password");
await page.locator("#form-login button[type='submit']").click();
formChecks.invalidEmail = (await page.locator("#auth-alert").textContent())?.trim() || "";
await page.click("#tab-register");
await page.fill("#reg-nickname", "只读验收");
await page.fill("#reg-email", "readonly-audit@example.com");
await page.fill("#reg-password", "password123");
await page.fill("#reg-password-confirm", "password456");
await page.locator("#form-register button[type='submit']").click();
formChecks.passwordMismatch = (await page.locator("#auth-alert").textContent())?.trim() || "";
formChecks.registerFormAttributes = await page.locator("#form-register").evaluate((form) => [...form.querySelectorAll("input")].map((input) => ({ name: input.name, type: input.type, required: input.required, minlength: input.minLength, maxlength: input.maxLength, autocomplete: input.autocomplete })));

await settlePage("/pick/");
formChecks.anonymousWorkspace = await page.evaluate(() => ({ generateDisabled: document.querySelector("#generate-button")?.disabled, loginVisible: Boolean(document.querySelector("[data-login-link]")?.getClientRects().length), requiredFields: [...document.querySelectorAll("#website-generator [required]")].map((field) => field.getAttribute("name")) }));

const publicCookies = await context.cookies();
const secretPatterns = [/sk-[A-Za-z0-9_-]{20,}/g, /AIza[0-9A-Za-z_-]{30,}/g, /AKIA[0-9A-Z]{16}/g, /ghp_[A-Za-z0-9]{30,}/g, /github_pat_[A-Za-z0-9_]{30,}/g, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g];
const secretMatches = [];
for (const url of [`${base}/`, ...scriptUrls]) {
  const response = await context.request.get(url);
  const text = await response.text();
  for (const pattern of secretPatterns) {
    const matches = text.match(pattern);
    if (matches?.length) secretMatches.push({ url, pattern: String(pattern), count: matches.length });
  }
}

async function performanceRun(label, viewport) {
  const performanceContext = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const performancePage = await performanceContext.newPage();
  const cdp = await performanceContext.newCDPSession(performancePage);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await performancePage.addInitScript(() => {
    window.__launchMetrics = { lcp: 0, cls: 0 };
    new PerformanceObserver((list) => { const entries = list.getEntries(); if (entries.length) window.__launchMetrics.lcp = entries[entries.length - 1].startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__launchMetrics.cls += entry.value; }).observe({ type: "layout-shift", buffered: true });
  });
  await performancePage.goto(`${base}/`, { waitUntil: "networkidle", timeout: 45000 });
  await performancePage.waitForTimeout(700);
  const metrics = await performancePage.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const resources = performance.getEntriesByType("resource");
    const resourceTiming = resources.map((resource) => ({ url: resource.name, initiatorType: resource.initiatorType, startMs: Math.round(resource.startTime), responseEndMs: Math.round(resource.responseEnd), durationMs: Math.round(resource.duration), transferBytes: resource.transferSize, decodedBytes: resource.decodedBodySize }));
    const images = resources.filter((resource) => resource.initiatorType === "img" || /\.(?:png|jpe?g|webp|avif|gif|svg)(?:\?|$)/i.test(resource.name)).map((resource) => ({ url: resource.name, transferBytes: resource.transferSize, decodedBytes: resource.decodedBodySize, durationMs: Math.round(resource.duration) }));
    return {
      ttfbMs: Math.round(nav.responseStart),
      domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
      loadMs: Math.round(nav.loadEventEnd),
      fcpMs: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime || 0),
      lcpMs: Math.round(window.__launchMetrics.lcp),
      cls: Number(window.__launchMetrics.cls.toFixed(4)),
      requestCount: resources.length + 1,
      transferBytes: Math.round(nav.transferSize + resources.reduce((sum, resource) => sum + (resource.transferSize || 0), 0)),
      decodedBytes: Math.round(nav.decodedBodySize + resources.reduce((sum, resource) => sum + (resource.decodedBodySize || 0), 0)),
      resourceTiming,
      images,
    };
  });
  await performanceContext.close();
  return { label, viewport, ...metrics };
}
const performanceRuns = Math.max(1, Math.min(5, Number(process.env.AGLAIA_PERF_RUNS) || 3));
const performance = [];
for (const [label, viewport] of [["desktop-cold", { width: 1440, height: 1000 }], ["mobile-cold", { width: 390, height: 844 }]]) {
  for (let run = 1; run <= performanceRuns; run += 1) performance.push(await performanceRun(`${label}-${run}`, viewport));
}

const analytics = {
  thirdPartyHosts: [...thirdPartyHosts],
  analyticsScriptFound: await page.evaluate(() => Boolean(document.querySelector("script[src*='cloudflareinsights'], script[src*='googletagmanager'], script[src*='google-analytics'], script[src*='plausible'], script[src*='umami'], script[src*='posthog']"))),
  analyticsScriptUrls: await page.evaluate(() => [...document.scripts].map((script) => script.src).filter((src) => /cloudflareinsights|googletagmanager|google-analytics|plausible|umami|posthog/.test(src))),
  analyticsRequests: [...analyticsRequests],
  localStorageKeys: await page.evaluate(() => Object.keys(localStorage)),
};

const report = {
  generatedAt: new Date().toISOString(),
  base,
  phase,
  scope: "Read-only production audit; no account created and no generation submitted",
  pageAudits,
  mobileAudits,
  mobileMenu,
  notFound,
  linkResults,
  assetResults,
  robots: { status: robotsResponse.status(), allowsPublic: /Allow:\s*\//i.test(robotsText), blocksApi: /Disallow:\s*\/api\//i.test(robotsText), sitemapDeclared: /Sitemap:\s*https:\/\/aglaia\.design\/sitemap\.xml/i.test(robotsText) },
  sitemap: { status: sitemapResponse.status(), urls: sitemapChecks },
  httpsRedirect,
  security: { maliciousOrigin, hsts: (await context.request.get(`${base}/`)).headers()["strict-transport-security"] || "", secretMatches },
  cookies: { publicCookies, consentBannerApplicable: publicCookies.some((cookie) => !/session/i.test(cookie.name)) },
  formChecks,
  legal,
  networkErrors,
  analytics,
  performance,
};
const gate = evaluateLaunchAudit(report);
report.ok = gate.ok;
report.checks = gate.checks;
report.failures = gate.failures;
const serialized = JSON.stringify(report, null, 2) + "\n";
writeFileSync(`${out}/report.json`, serialized);
mkdirSync(`${out}/history`, { recursive: true });
writeFileSync(`${out}/history/${report.generatedAt.replace(/[:.]/g, "-")}.json`, serialized);
console.log(JSON.stringify({
  ok: report.ok,
  failures: report.failures,
  checks: report.checks,
  pages: pageAudits.length,
  mobilePages: mobileAudits.length,
  links: linkResults.length,
  brokenLinks: linkResults.filter((link) => link.status === 0 || link.status >= 400),
  missingMetadata: pageAudits.filter((audit) => !audit.title || !audit.description || !audit.canonical || !audit.ogImage || audit.h1Count !== 1).map((audit) => audit.route),
  missingAlt: pageAudits.filter((audit) => audit.missingAlt.length).map((audit) => audit.route),
  desktopOverflow: pageAudits.filter((audit) => audit.overflow).map((audit) => audit.route),
  mobileOverflow: mobileAudits.filter((audit) => audit.overflow).map((audit) => audit.route),
  mobileSkipLinkVisible: mobileAudits.filter((audit) => !audit.skipLinkHidden).map((audit) => audit.route),
  mobileMenu,
  contrastFailures: [...pageAudits.map((audit) => ({ route: audit.route, failures: audit.contrast.failures })), ...mobileAudits.map((audit) => ({ route: `mobile:${audit.route}`, failures: audit.contrast.failures }))].filter((audit) => audit.failures.length),
  placeholderFailures: [...pageAudits.map((audit) => ({ route: audit.route, failures: audit.contrast.placeholderFailures })), ...mobileAudits.map((audit) => ({ route: `mobile:${audit.route}`, failures: audit.contrast.placeholderFailures }))].filter((audit) => audit.failures.length),
  notFound,
  httpsRedirect,
  maliciousOrigin,
  publicCookies,
  secretMatches,
  formChecks,
  legal,
  networkErrors,
  analytics,
  performance: performance.map(({ label, ttfbMs, domContentLoadedMs, loadMs, fcpMs, lcpMs, cls, requestCount, transferBytes, decodedBytes }) => ({ label, ttfbMs, domContentLoadedMs, loadMs, fcpMs, lcpMs, cls, requestCount, transferBytes, decodedBytes })),
}, null, 2));
await browser.close();
if (!report.ok) process.exitCode = 1;
