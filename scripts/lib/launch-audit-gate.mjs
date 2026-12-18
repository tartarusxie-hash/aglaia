const REQUIRED_ROUTES = ["/", "/pick/", "/connect/", "/account/", "/privacy/", "/terms/", "/en/", "/en/pick/", "/en/connect/", "/en/account/", "/en/privacy/", "/en/terms/"];
const REQUIRED_ASSETS = ["/favicon.ico", "/favicon-32.png", "/favicon-16.png", "/apple-touch-icon.png"];

const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return Number.NaN;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const isSuccessfulStatus = (status) => status > 0 && status < 400;
const paths = (items = []) => items.map((item) => {
  const value = typeof item === "string" ? item : item?.href || "";
  try {
    const pathname = new URL(value, "https://aglaia.design").pathname;
    return pathname === "/" ? pathname : pathname.replace(/\/+$/, "");
  } catch { return value; }
});

export function evaluateLaunchAudit(report) {
  const checks = [];
  const add = (id, label, passed, details, status = passed ? "pass" : "fail") => {
    const normalizedDetails = Array.isArray(details) ? details : [details];
    checks.push({ id, label, status, details: normalizedDetails.filter(Boolean) });
  };
  const pages = report.pageAudits || [];
  const mobilePages = report.mobileAudits || [];
  const page = (route) => pages.find((item) => item.route === route);
  const assets = report.assetResults || [];
  const asset = (path) => assets.find((item) => item.asset === path);
  const legal = report.legal || {};
  const security = report.security || {};
  const forms = report.formChecks || {};
  const analytics = report.analytics || {};
  const performance = report.performance || [];

  add("privacy-policy", "隐私政策", Boolean(legal.privacy?.zh && legal.privacy?.en && legal.privacy?.analyticsDisclosure), "中英文隐私政策与统计披露均可访问");
  add("terms-conditions", "服务条款", Boolean(legal.terms?.zh && legal.terms?.en), "中英文服务条款均可访问");
  add("frontend-secrets", "前端 API Key 与密钥", (security.secretMatches || []).length === 0, security.secretMatches?.length ? security.secretMatches : "未发现常见格式的前端密钥");

  const redirect = report.httpsRedirect || {};
  const hsts = security.hsts || "";
  const maxAge = Number(hsts.match(/max-age=(\d+)/i)?.[1] || 0);
  add("https", "强制 HTTPS", [301, 308].includes(redirect.status) && String(redirect.location).startsWith("https:") && maxAge >= 31536000, `${redirect.status || 0} → ${redirect.location || "无跳转地址"}；HSTS ${hsts || "缺失"}`);

  const cookies = report.cookies || {};
  const cookiePassed = !cookies.consentBannerApplicable || cookies.consentBannerSeen === true;
  add("cookie-consent", "Cookie 授权", cookiePassed, cookies.consentBannerApplicable ? "检测到非必要 Cookie，必须展示授权界面" : "当前没有非必要 Cookie，无需授权弹窗", cookiePassed && !cookies.consentBannerApplicable ? "not-applicable" : cookiePassed ? "pass" : "fail");

  const missingMetadata = pages.filter((item) => !item.title || !item.description || !item.canonical || !item.ogImage || !item.ogAlt || !item.twitterAlt || item.h1Count !== 1 || item.status !== 200).map((item) => item.route);
  const missingRoutes = REQUIRED_ROUTES.filter((route) => !page(route));
  add("meta-tags", "Meta 标题与描述", pages.length === REQUIRED_ROUTES.length && !missingMetadata.length && !missingRoutes.length, [...missingRoutes, ...missingMetadata].length ? [...missingRoutes, ...missingMetadata] : `${pages.length} 个正式页面元数据完整`);

  const og = asset("/og/aglaia-og.png");
  add("og-image", "社交媒体分享预览图", Boolean(og && og.status === 200 && og.bytes > 0 && og.width === 1200 && og.height === 630), og ? `${og.width || "?"}×${og.height || "?"}，${og.bytes} bytes` : "OG 图片缺失");

  const badFavicons = REQUIRED_ASSETS.filter((path) => !asset(path) || asset(path).status !== 200 || asset(path).bytes <= 0);
  add("favicon", "网站图标", badFavicons.length === 0, badFavicons.length ? badFavicons : "ICO、PNG 与 Apple Touch Icon 均可用");

  const robots = report.robots || {};
  const sitemap = report.sitemap || {};
  const badSitemapUrls = (sitemap.urls || []).filter((item) => item.status !== 200 || item.canonical !== item.url);
  add("sitemap-robots", "Sitemap 与 robots.txt", robots.status === 200 && robots.allowsPublic && robots.blocksApi && robots.sitemapDeclared && sitemap.status === 200 && (sitemap.urls || []).length > 0 && badSitemapUrls.length === 0, badSitemapUrls.length ? badSitemapUrls : `${(sitemap.urls || []).length} 个规范 URL；robots 规则完整`);

  const badAltPages = pages.filter((item) => (item.missingAlt || []).length || (item.brokenImages || []).length).map((item) => item.route);
  const badMobileAltPages = mobilePages.filter((item) => item.missingAlt > 0).map((item) => item.route);
  add("image-alt", "图片 Alt 属性", badAltPages.length === 0 && badMobileAltPages.length === 0, [...badAltPages, ...badMobileAltPages].length ? [...badAltPages, ...badMobileAltPages] : "图片 Alt 完整且没有破损图片");

  const imageResources = performance.flatMap((item) => item.images || []);
  const oversizedImages = imageResources.filter((item) => (item.transferBytes || 0) > 500000);
  const unoptimizedImages = imageResources.filter((item) => !/\.(?:webp|avif|svg)(?:[?#]|$)/i.test(item.url || ""));
  add("image-optimization", "图片压缩与体积优化", imageResources.length > 0 && oversizedImages.length === 0 && unoptimizedImages.length === 0, oversizedImages.length || unoptimizedImages.length ? [...oversizedImages, ...unoptimizedImages] : `${imageResources.length} 个图片资源使用现代格式，单张传输量不超过 500 KB`);

  const performanceGroups = ["desktop-cold", "mobile-cold"].map((group) => {
    const runs = performance.filter((item) => item.label?.startsWith(group));
    return {
      group,
      runs: runs.length,
      ttfb: median(runs.map((item) => item.ttfbMs)),
      fcp: median(runs.map((item) => item.fcpMs)),
      lcp: median(runs.map((item) => item.lcpMs)),
      load: median(runs.map((item) => item.loadMs)),
      cls: median(runs.map((item) => item.cls)),
      transfer: median(runs.map((item) => item.transferBytes)),
    };
  });
  const performanceFailures = performanceGroups.filter((item) => item.runs === 0 || item.ttfb > 3000 || item.fcp > 2500 || item.lcp > 3000 || item.load > 8000 || item.cls > 0.1 || item.transfer > 2000000);
  add("page-speed", "页面加载速度", performanceFailures.length === 0, performanceFailures.length ? performanceFailures : performanceGroups.map((item) => `${item.group}: LCP ${item.lcp} ms，FCP ${item.fcp} ms，TTFB ${item.ttfb} ms，Load ${item.load} ms，CLS ${item.cls}`));

  const contrastFailures = [
    ...pages.flatMap((item) => [...(item.contrast?.failures || []), ...(item.contrast?.placeholderFailures || [])].map((failure) => ({ route: item.route, ...failure }))),
    ...mobilePages.flatMap((item) => [...(item.contrast?.failures || []), ...(item.contrast?.placeholderFailures || [])].map((failure) => ({ route: `mobile:${item.route}`, ...failure }))),
  ];
  add("color-contrast", "页面颜色对比度", contrastFailures.length === 0, contrastFailures.length ? contrastFailures : "正文与 placeholder 对比度均通过");

  const menu = report.mobileMenu || {};
  const badMobilePages = mobilePages.filter((item) => item.status !== 200 || item.overflow || !item.viewport || item.h1Count !== 1 || !item.menuButtonVisible || !item.skipLinkHidden).map((item) => item.route);
  const mobileMenuPassed = menu.expanded === "true" && menu.visible === true && !menu.overflow && (menu.links || []).length === 4;
  add("mobile-responsive", "移动端响应式", mobilePages.length === REQUIRED_ROUTES.length && badMobilePages.length === 0 && mobileMenuPassed, badMobilePages.length || !mobileMenuPassed ? { badMobilePages, mobileMenu: menu } : `${mobilePages.length} 个页面无横向溢出，移动菜单正常`);

  const notFound = report.notFound || {};
  add("custom-404", "自定义 404", notFound.status === 404 && /noindex/i.test(notFound.robots || "") && /nofollow/i.test(notFound.robots || "") && !notFound.overflow && paths(notFound.ctas || []).includes("/pick"), notFound);

  const brokenLinks = (report.linkResults || []).filter((item) => !isSuccessfulStatus(item.status));
  const networkErrors = report.networkErrors || [];
  add("broken-links", "失效链接", (report.linkResults || []).length > 0 && brokenLinks.length === 0 && networkErrors.length === 0, brokenLinks.length || networkErrors.length ? [...brokenLinks, ...networkErrors] : `${(report.linkResults || []).length} 个链接与页面资源均正常`);

  const inputs = forms.registerFormAttributes || [];
  const emailInput = inputs.find((item) => item.type === "email");
  const passwordInput = inputs.find((item) => item.type === "password" && item.name === "password");
  const formsPassed = forms.authPosts === 0 && Boolean(forms.emptyLogin && forms.invalidEmail && forms.passwordMismatch) && Boolean(emailInput?.required) && Boolean(passwordInput?.required && passwordInput.minlength >= 8 && passwordInput.maxlength <= 128) && forms.anonymousWorkspace?.generateDisabled === true && forms.anonymousWorkspace?.loginVisible === true;
  add("form-validation", "表单数据验证", formsPassed, formsPassed ? "无效输入不会发起认证请求，匿名生成受到限制" : forms);

  const malicious = security.maliciousOrigin || {};
  add("abuse-protection", "垃圾与恶意提交防护", malicious.status === 403 && /forbidden_origin/i.test(malicious.body || ""), malicious.status === 403 ? "跨源写入被拒绝；限流与服务端校验由部署前 Worker 测试覆盖" : malicious);

  const analyticsPassed = analytics.analyticsScriptFound === true && (analytics.analyticsRequests || []).some((item) => /^200\s/.test(item)) && (analytics.localStorageKeys || []).length === 0 && legal.privacy?.analyticsDisclosure === true;
  const previewAnalytics = report.phase === "preview";
  add("analytics", "网站数据分析", previewAnalytics || analyticsPassed, previewAnalytics ? "候选域名不注入 Cloudflare 自动统计；正式域名复检仍强制验证脚本、请求与隐私披露" : analyticsPassed ? "统计脚本加载成功且隐私披露完整；后台报表需单独核验" : analytics, previewAnalytics ? "not-applicable" : analyticsPassed ? "pass" : "fail");

  const home = page("/") || {};
  const entryPaths = paths(home.entryCtas || []);
  const badNavigation = pages.filter((item) => (item.nav || []).length !== 4).map((item) => item.route);
  const ctaPassed = entryPaths.includes("/pick") && entryPaths.includes("/connect") && badNavigation.length === 0 && paths(notFound.ctas || []).includes("/pick");
  add("cta", "CTA 转化入口", ctaPassed, ctaPassed ? "首页、导航与 404 统一指向工作台、MCP 和账号" : { entryPaths, badNavigation, notFoundCtas: notFound.ctas });

  const failures = checks.filter((check) => check.status === "fail").map((check) => `${check.id}: ${JSON.stringify(check.details)}`);
  return { ok: failures.length === 0, checks, failures };
}
