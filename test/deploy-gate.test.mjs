import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { evaluateLaunchAudit } from "../scripts/lib/launch-audit-gate.mjs";
import { runDeployment } from "../scripts/deploy-production.mjs";

const routes = ["/", "/pick/", "/connect/", "/account/", "/privacy/", "/terms/", "/en/", "/en/pick/", "/en/connect/", "/en/account/", "/en/privacy/", "/en/terms/"];

function validReport() {
  const pageAudits = routes.map((route) => ({
    route,
    status: 200,
    title: "Aglaia",
    description: "A sufficiently descriptive page description",
    canonical: `https://aglaia.design${route}`,
    robots: route.includes("/pick/") || route.includes("/account/") ? "noindex, nofollow" : "",
    ogImage: "https://aglaia.design/og/aglaia-og.png",
    ogAlt: "Aglaia",
    twitterAlt: "Aglaia",
    h1Count: 1,
    missingAlt: [],
    brokenImages: [],
    overflow: false,
    nav: [{ href: "/" }, { href: "/pick/" }, { href: "/account/" }, { href: "/connect/" }],
    entryCtas: route === "/" ? [{ href: "/pick/" }, { href: "/connect/" }] : [],
    images: [{ src: "https://aglaia.design/assets/hero.webp", alt: "", naturalWidth: 1200, naturalHeight: 800 }],
    contrast: { checked: 20, failures: [], placeholderChecked: 2, placeholderFailures: [] },
  }));
  const mobileAudits = routes.map((route) => ({
    route,
    status: 200,
    overflow: false,
    viewport: "width=device-width",
    h1Count: 1,
    missingAlt: 0,
    menuButtonVisible: true,
    skipLinkHidden: true,
    contrast: { checked: 20, failures: [], placeholderChecked: 2, placeholderFailures: [] },
  }));
  const performance = ["desktop-cold", "mobile-cold"].flatMap((label) => [1, 2, 3].map((run) => ({
    label: `${label}-${run}`,
    ttfbMs: 900,
    domContentLoadedMs: 1200,
    loadMs: 2200,
    fcpMs: 1400,
    lcpMs: 1700,
    cls: 0.001,
    requestCount: 10,
    transferBytes: 374262,
    decodedBytes: 700000,
    images: [{ url: "https://aglaia.design/assets/hero.webp", transferBytes: 167008, decodedBytes: 500000 }],
  })));
  return {
    generatedAt: "2026-12-18T14:33:41.956Z",
    base: "https://aglaia.design",
    pageAudits,
    mobileAudits,
    mobileMenu: { expanded: "true", visible: true, links: [{ href: "/" }, { href: "/pick/" }, { href: "/account/" }, { href: "/connect/" }], overflow: false },
    notFound: { status: 404, title: "404", robots: "noindex, nofollow", h1: "页面不存在", overflow: false, ctas: ["/", "/pick/"] },
    linkResults: [{ href: "https://aglaia.design/pick/", status: 200 }],
    assetResults: [
      { asset: "/og/aglaia-og.png", status: 200, bytes: 151419, contentType: "image/png", width: 1200, height: 630 },
      ...["/favicon.ico", "/favicon-32.png", "/favicon-16.png", "/apple-touch-icon.png", "/robots.txt", "/sitemap.xml"].map((asset) => ({ asset, status: 200, bytes: 1000, contentType: "application/octet-stream" })),
    ],
    robots: { status: 200, allowsPublic: true, blocksApi: true, sitemapDeclared: true },
    sitemap: { status: 200, urls: [{ url: "https://aglaia.design/", status: 200, canonical: "https://aglaia.design/" }] },
    httpsRedirect: { status: 301, location: "https://aglaia.design/" },
    security: { maliciousOrigin: { status: 403, body: "forbidden_origin" }, hsts: "max-age=31536000; includeSubDomains", secretMatches: [] },
    cookies: { publicCookies: [], consentBannerApplicable: false },
    formChecks: {
      authPosts: 0,
      emptyLogin: "请输入有效邮箱和密码",
      invalidEmail: "请输入有效邮箱和密码",
      passwordMismatch: "两次输入的密码不一致",
      registerFormAttributes: [{ name: "email", type: "email", required: true, minlength: -1, maxlength: 254 }, { name: "password", type: "password", required: true, minlength: 8, maxlength: 128 }],
      anonymousWorkspace: { generateDisabled: true, loginVisible: true, requiredFields: ["description"] },
    },
    networkErrors: [],
    analytics: { analyticsScriptFound: true, analyticsScriptUrls: ["https://cloudflareinsights.com/beacon.js"], analyticsRequests: ["200 https://cloudflareinsights.com/beacon.js"], localStorageKeys: [] },
    legal: {
      privacy: { zh: true, en: true, analyticsDisclosure: true },
      terms: { zh: true, en: true },
    },
    performance,
  };
}

test("完整验收报告生成二十项可追溯检查", () => {
  const result = evaluateLaunchAudit(validReport());
  assert.equal(result.ok, true, result.failures.join("\n"));
  assert.equal(result.checks.length, 20);
  assert.equal(new Set(result.checks.map((check) => check.id)).size, 20);
  assert.ok(result.checks.every((check) => check.status === "pass" || check.status === "not-applicable"));
});

test("CTA 地址末尾斜杠差异不会误判为失效入口", () => {
  const report = validReport();
  report.pageAudits[0].entryCtas = [{ href: "/pick" }, { href: "/connect" }];
  report.notFound.ctas = ["/", "/pick"];
  const result = evaluateLaunchAudit(report);
  assert.equal(result.checks.find((check) => check.id === "custom-404").status, "pass");
  assert.equal(result.checks.find((check) => check.id === "cta").status, "pass");
});

test("密钥泄露和失效链接会使验收失败并保留具体原因", () => {
  const report = validReport();
  report.security.secretMatches.push({ url: "https://aglaia.design/", pattern: "sk", count: 1 });
  report.linkResults.push({ href: "https://aglaia.design/missing", status: 404 });
  const result = evaluateLaunchAudit(report);
  assert.equal(result.ok, false);
  assert.equal(result.checks.find((check) => check.id === "frontend-secrets").status, "fail");
  assert.equal(result.checks.find((check) => check.id === "broken-links").status, "fail");
  assert.match(result.failures.join("\n"), /missing/);
});

test("可见内容指标正常时辅助网络耗时的合理波动不会误伤门禁", () => {
  const report = validReport();
  report.performance.filter((item) => item.label.startsWith("mobile-cold")).forEach((item) => {
    item.ttfbMs = 2500;
    item.loadMs = 6000;
    item.fcpMs = 2200;
    item.lcpMs = 2200;
  });
  const result = evaluateLaunchAudit(report);
  assert.equal(result.checks.find((check) => check.id === "page-speed").status, "pass");
});

test("候选域名不注入自动统计时标记为不适用", () => {
  const report = validReport();
  report.phase = "preview";
  report.analytics = { analyticsScriptFound: false, analyticsScriptUrls: [], analyticsRequests: [], localStorageKeys: [] };
  const result = evaluateLaunchAudit(report);
  assert.equal(result.ok, true, result.failures.join("\n"));
  assert.equal(result.checks.find((check) => check.id === "analytics").status, "not-applicable");
});

test("正式环境缺少统计脚本仍会阻断发布", () => {
  const report = validReport();
  report.phase = "production";
  report.analytics = { analyticsScriptFound: false, analyticsScriptUrls: [], analyticsRequests: [], localStorageKeys: [] };
  const result = evaluateLaunchAudit(report);
  assert.equal(result.ok, false);
  assert.equal(result.checks.find((check) => check.id === "analytics").status, "fail");
});

test("正式环境的接口 404 不会被豁免", () => {
  const report = validReport();
  report.phase = "production";
  report.networkErrors.push("404 https://aglaia.design/api/auth/me");
  const result = evaluateLaunchAudit(report);
  assert.equal(result.ok, false);
  assert.equal(result.checks.find((check) => check.id === "broken-links").status, "fail");
});

test("性能回归、移动溢出和对比度问题都会阻断验收", () => {
  const report = validReport();
  report.performance.filter((item) => item.label.startsWith("desktop-cold")).forEach((item) => { item.lcpMs = 4200; });
  report.mobileAudits[0].overflow = true;
  report.pageAudits[0].contrast.placeholderFailures.push({ ratio: 2.1 });
  const result = evaluateLaunchAudit(report);
  for (const id of ["page-speed", "mobile-responsive", "color-contrast"]) assert.equal(result.checks.find((check) => check.id === id).status, "fail");
});

test("候选部署验收失败时不会发布正式站点", async () => {
  const commands = [];
  const auditBases = [];
  await assert.rejects(() => runDeployment({
    runCommand: async (command, args) => {
      commands.push([command, ...args].join(" "));
      if (args.includes("release-candidate")) return { stdout: "https://candidate.aglaia-1ce.pages.dev" };
      return { stdout: "" };
    },
    waitForReady: async () => {},
    audit: async ({ base }) => {
      auditBases.push(base);
      return { ok: false, failures: ["broken-links: 404"] };
    },
  }), /候选部署验收失败/);
  assert.equal(auditBases.length, 1);
  assert.equal(commands.some((command) => command.includes("--branch main")), false);
});

test("候选接口轮询到预期匿名响应后才返回就绪", async () => {
  const { waitForPreviewReady } = await import("../scripts/deploy-production.mjs");
  assert.equal(typeof waitForPreviewReady, "function");
  const statuses = [404, 404, 401];
  const sleeps = [];
  const result = await waitForPreviewReady("https://candidate.aglaia-1ce.pages.dev", {
    fetchImpl: async () => ({ status: statuses.shift() }),
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.equal(result.status, 401);
  assert.equal(result.attempts, 3);
  assert.deepEqual(sleeps, [2000, 2000]);
});

test("候选接口持续不可用时会超时并阻止验收", async () => {
  const { waitForPreviewReady } = await import("../scripts/deploy-production.mjs");
  assert.equal(typeof waitForPreviewReady, "function");
  await assert.rejects(() => waitForPreviewReady("https://candidate.aglaia-1ce.pages.dev", {
    fetchImpl: async () => ({ status: 404 }),
    sleep: async () => {},
    timeoutMs: 0,
  }), /未在 0 秒内就绪.*404/);
});

test("候选部署通过后才发布并复验正式站点", async () => {
  const commands = [];
  const auditBases = [];
  const readyBases = [];
  const result = await runDeployment({
    runCommand: async (command, args) => {
      commands.push([command, ...args].join(" "));
      if (args.includes("release-candidate")) return { stdout: "https://candidate.aglaia-1ce.pages.dev" };
      if (args.includes("main")) return { stdout: "https://production.aglaia-1ce.pages.dev" };
      return { stdout: "" };
    },
    waitForReady: async (base) => readyBases.push(base),
    audit: async ({ base, phase }) => {
      auditBases.push(`${phase}:${base}`);
      return { ok: true, failures: [], checks: [] };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(readyBases, ["https://candidate.aglaia-1ce.pages.dev"]);
  assert.deepEqual(auditBases, ["preview:https://candidate.aglaia-1ce.pages.dev", "production:https://aglaia.design"]);
  assert.equal(commands.filter((command) => command.includes("wrangler pages deploy")).length, 2);
  assert.ok(commands.some((command) => command.includes("test:production")));
  assert.ok(commands.some((command) => command.includes("test:worker")));
});

test("默认验收命令收到候选与正式环境标识", async () => {
  const outRoot = `qa/deploy-gate/test-phase-${Date.now()}`;
  const phases = [];
  try {
    await runDeployment({
      outRoot,
      runCommand: async (command, args, options) => {
        if (command === "node" && args.includes("scripts/qa-launch-audit.mjs")) {
          const phase = options?.env?.AGLAIA_AUDIT_PHASE;
          phases.push(phase);
          mkdirSync(options.env.AGLAIA_QA_OUT, { recursive: true });
          writeFileSync(`${options.env.AGLAIA_QA_OUT}/report.json`, JSON.stringify({ ok: true, failures: [], checks: [] }));
        }
        if (args.includes("release-candidate")) return { stdout: "https://candidate.aglaia-1ce.pages.dev" };
        if (args.includes("main")) return { stdout: "https://production.aglaia-1ce.pages.dev" };
        return { stdout: "" };
      },
      waitForReady: async () => {},
    });
    assert.deepEqual(phases, ["preview", "production"]);
  } finally {
    rmSync(outRoot, { recursive: true, force: true });
  }
});
