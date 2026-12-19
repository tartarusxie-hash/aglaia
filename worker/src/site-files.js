// 多页站文件协议：模型按 ===FILE: path=== 分隔输出多文件，服务端解析/校验/存储。
// 旧单页 HTML（无分隔符）兼容为只有 index.html 的站点。

export const INCLUDED_PAGES = 4; // 5 credits 含首页 + 3 二级页
export const MAX_PAGES = 8;
const MAX_FILE_BYTES = 240_000;
const MAX_TOTAL_BYTES = 900_000;
const SAFE_PATH = /^[a-z0-9][a-z0-9-]*\.(html|css|js)$/;

export function pageCost(pageCount) {
  const count = Math.max(1, Math.min(MAX_PAGES, Math.floor(Number(pageCount) || 1)));
  return 5 + Math.max(0, count - INCLUDED_PAGES);
}

const DEFAULT_PAGES = [
  { path: "index.html", title: "首页", purpose: "品牌主张、核心卖点与主 CTA" },
  { path: "services.html", title: "服务", purpose: "服务/产品明细与价格档位" },
  { path: "about.html", title: "关于", purpose: "品牌故事、空间与团队" },
  { path: "contact.html", title: "联系", purpose: "地址、营业时间与预约/咨询入口" },
];

// 规范化页面计划：首页恒为 index.html，路径只允许安全相对名，去重并限量。
export function normalizePages(rawPages, pageCount) {
  const wanted = Math.max(1, Math.min(MAX_PAGES, Math.floor(Number(pageCount) || (Array.isArray(rawPages) ? rawPages.length : INCLUDED_PAGES))));
  const pages = [];
  const seen = new Set();
  const push = (path, title, purpose) => {
    const cleanPath = String(path || "").trim().toLowerCase().replace(/^\.?\//, "");
    if (!SAFE_PATH.test(cleanPath) || !cleanPath.endsWith(".html") || seen.has(cleanPath)) return;
    seen.add(cleanPath);
    pages.push({
      path: cleanPath,
      title: String(title || cleanPath.replace(".html", "")).trim().slice(0, 40) || cleanPath,
      purpose: String(purpose || "").trim().slice(0, 160),
    });
  };
  push("index.html", "首页", DEFAULT_PAGES[0].purpose);
  for (const page of Array.isArray(rawPages) ? rawPages : []) {
    if (pages.length >= wanted) break;
    if (page && typeof page === "object") push(page.path, page.title, page.purpose);
  }
  for (const page of DEFAULT_PAGES) {
    if (pages.length >= wanted) break;
    push(page.path, page.title, page.purpose);
  }
  let extra = 2;
  while (pages.length < wanted) {
    push(`page-${extra}.html`, `页面 ${extra}`, "按简报补充的二级页面");
    extra += 1;
  }
  return pages;
}

function validHtmlDocument(html) {
  return /<html[\s>]/i.test(html) && /<body[\s>]/i.test(html) && /<\/body>/i.test(html) && /<\/html>/i.test(html);
}

// 解析模型输出为文件表。无分隔符时按旧单页处理。
export function parseSiteFiles(content) {
  const text = String(content || "").trim();
  const fenced = text.match(/```(?:html)?\s*([\s\S]*?)```/i);
  const body = (fenced && !text.includes("===FILE:") ? fenced[1] : text).trim();
  const files = {};
  if (!body.includes("===FILE:")) {
    const start = body.search(/<!doctype\s+html|<html[\s>]/i);
    const html = (start > 0 ? body.slice(start) : body).trim();
    if (validHtmlDocument(html)) files["index.html"] = html;
    return files;
  }
  const parts = body.split(/^===FILE:\s*([^\s=]+)\s*===\s*$/m);
  // parts: [前置文本, path, 内容, path, 内容, ...]
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const path = parts[i].trim().toLowerCase().replace(/^\.?\//, "");
    const fileBody = parts[i + 1].trim();
    if (!SAFE_PATH.test(path) || !fileBody) continue;
    if (path.endsWith(".html")) {
      const start = fileBody.search(/<!doctype\s+html|<html[\s>]/i);
      const html = (start > 0 ? fileBody.slice(start) : fileBody).trim();
      if (validHtmlDocument(html)) files[path] = html;
    } else {
      files[path] = fileBody;
    }
  }
  return files;
}

// 验收自检：页面齐全、导航互链、动效存在、减动效兜底。返回问题清单（空=通过）。
export function validateSiteFiles(files, pages) {
  const issues = [];
  const encoder = new TextEncoder();
  let total = 0;
  for (const [path, body] of Object.entries(files)) {
    const bytes = encoder.encode(body).byteLength;
    total += bytes;
    if (bytes > MAX_FILE_BYTES) issues.push(`${path} 超过单文件大小上限`);
  }
  if (total > MAX_TOTAL_BYTES) issues.push("站点总大小超过上限");
  if (!files["index.html"]) issues.push("缺少 index.html 首页");
  for (const page of pages || []) {
    if (!files[page.path]) issues.push(`缺少页面 ${page.path}`);
  }
  const htmlAll = Object.entries(files).filter(([path]) => path.endsWith(".html")).map(([, body]) => body).join("\n");
  const cssAll = `${htmlAll}\n${files["styles.css"] || ""}`;
  if ((pages || []).length > 1) {
    for (const page of pages) {
      if (page.path === "index.html") continue;
      if (!htmlAll.includes(`href="${page.path}"`) && !htmlAll.includes(`href='./${page.path}'`) && !htmlAll.includes(`href="./${page.path}"`)) {
        issues.push(`导航未链接到 ${page.path}`);
      }
    }
  }
  const cssOnly = (htmlAll.match(/<style[^>]*>[\s\S]*?<\/style>/gi) || []).join("\n") + "\n" + (files["styles.css"] || "");
  if (cssOnly.replace(/<\/?style[^>]*>/gi, "").trim().length < 800) issues.push("样式严重不足（CSS 过少，页面将无排版）");
  if (!/(^|[\s,{])body\s*\{/m.test(cssOnly)) issues.push("缺少 body 基础样式");
  const hasMotion = /@keyframes|transition\s*:|IntersectionObserver|requestAnimationFrame/.test(cssAll);
  if (!hasMotion) issues.push("缺少动效（入场/滚动显现/悬停反馈至少其一，且应有 transition 或 @keyframes）");
  if (!/prefers-reduced-motion/.test(cssAll)) issues.push("缺少 prefers-reduced-motion 减动效兜底");
  if (/https?:\/\/(?!www\.w3\.org)/.test(htmlAll.replace(/asset:\/\/[A-Za-z0-9_-]+/g, ""))) {
    // 外链只提示不拦截：生成规范已禁止外部框架/图片，验收时记录。
    issues.push("存在外部链接引用（应改为内联或 asset:// 素材）");
  }
  return issues;
}

// 预览时把页间相对链接改写到预览路由；下载/ZIP 保持相对链接不变。
export function rewritePreviewLinks(html, generationId, knownPaths) {
  let output = html;
  for (const path of knownPaths) {
    const target = `/api/studio/generations/${generationId}/preview/${path}`;
    output = output
      .replaceAll(`href="${path}"`, `href="${target}"`)
      .replaceAll(`href="./${path}"`, `href="${target}"`)
      .replaceAll(`href='${path}'`, `href='${target}'`)
      .replaceAll(`href='./${path}'`, `href='${target}'`);
  }
  if (knownPaths.includes("styles.css")) {
    const target = `/api/studio/generations/${generationId}/preview/styles.css`;
    output = output.replaceAll('href="styles.css"', `href="${target}"`).replaceAll('href="./styles.css"', `href="${target}"`);
  }
  return output;
}

export function pagesMeta(files, plannedPages) {
  const planned = new Map((plannedPages || []).map((page) => [page.path, page]));
  return Object.keys(files)
    .filter((path) => path.endsWith(".html"))
    .sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)))
    .map((path) => {
      const titleMatch = files[path].match(/<title>([^<]{1,80})<\/title>/i);
      return { path, title: planned.get(path)?.title || titleMatch?.[1]?.trim() || path };
    });
}

// 预览时把共享 styles.css 内联进 HTML，彻底避开外链样式的路由/CSP/写法差异。
export function inlinePreviewStyles(html, css) {
  if (!css) return html;
  const withoutLink = html.replace(/<link[^>]*href=["'][^"']*styles\.css["'][^>]*>/gi, "");
  const styleTag = `<style data-aglaia-inline-styles>\n${css.replace(/<\/style/gi, "<\\/style")}\n</style>`;
  if (/<\/head>/i.test(withoutLink)) return withoutLink.replace(/<\/head>/i, `${styleTag}</head>`);
  return styleTag + withoutLink;
}
