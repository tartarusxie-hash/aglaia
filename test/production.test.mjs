import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const exists = (path) => existsSync(join(root, path));

const mainRoutes = ["index", "connect", "pick", "account"];
for (const lang of ["", "en/"]) {
  test(`${lang || "zh/"} 四个主页面与法律页面存在`, () => {
    for (const route of mainRoutes) assert.ok(exists(`src/pages/${lang}${route}.astro`), `${lang}${route} 必须存在`);
    for (const route of ["privacy", "terms"]) assert.ok(exists(`src/pages/${lang}${route}.astro`));
  });
}

test("旧资源库、工作台、社区和搜索页面退出构建目录", () => {
  for (const route of ["library", "workbench", "community", "resources", "search"]) {
    assert.equal(exists(`src/pages/${route}.astro`), false, `${route} 不应继续作为页面输出`);
    assert.ok(exists(`legacy-pages/${route}.astro`), `${route} 源文件应移入归档`);
  }
  assert.ok(exists("src/pages/[...legacy].astro"));
  const legacy = JSON.parse(read("src/lib/legacy-routes.json"));
  for (const route of ["library", "workbench", "community", "resources", "references/aesop"]) assert.ok(legacy.includes(route), `${route} 应有升级跳转`);
});

test("首页使用真实案例演示，不展示收录数量、旧档案模块或Prompt生成器", () => {
  const home = read("src/views/Home.astro");
  assert.match(home, /拆解好网站/);
  assert.match(home, /只收录头部网站/);
  assert.match(home, /头部来源 · 严格审美筛选 · 整站设计配方 · 持续扩充更新/);
  assert.match(home, /真实案例演示/);
  assert.match(home, /class="demo-variables"/);
  assert.match(home, /data-demo-prompt/);
  assert.match(home, /linear-source\.webp/);
  assert.match(home, /enargeon-result\.webp/);
  assert.match(home, /风格源站/);
  assert.match(home, /最终成品/);
  assert.match(home, /MCP 接入/);
  assert.match(home, /preface-bg\.webp/);
  assert.doesNotMatch(home, /RecipePicker|data-copy-recipe|id="recipe-picker"/);
  const homeMarkup = home.split("<script>")[0];
  assert.equal((homeMarkup.match(/class="hero-principles"/g) || []).length, 2, "首屏原则应同时存在于基础层与显图层");
  assert.doesNotMatch(homeMarkup, /class="hero-meta"|class="hero-hint"|移动鼠标，发现好设计/);
  assert.match(homeMarkup, /class="principle-index"/);
  assert.equal((homeMarkup.match(/data-reveal-surface/g) || []).length, 1, "只有主标题框保留显图背景");
  for (const removed of ["art-nouveau-bg.webp", "futurism-bg.webp", "chinese-landscape-bg.webp", "swiss-style-bg.webp"]) assert.doesNotMatch(home, new RegExp(removed));
  assert.match(home, /data-reveal-hero/);
  assert.match(home, /requestAnimationFrame/);
  assert.match(home, /clip-path: circle/);
  assert.match(home, /legacy-notice/);
  for (const forbidden of ["305 站", "核心配方 155", "reference-wall", "translation-mosaic", "styles-section", "community-section", "data-reference-spine", "<video"]) assert.doesNotMatch(home, new RegExp(forbidden));
});

test("真实案例包含五项可变量与双站实景资源", () => {
  const prompt = read("public/demo/enargeon-prompt.txt");
  for (const variable of ["[enargeon]", "[SEO与GEO]", "[中小型企业、OPC、独立站]", "[以英文为主，可切换为中文]", "[主色，默认 #5e6ad2]"]) assert.ok(prompt.includes(variable), `Prompt 缺少 ${variable}`);
  assert.ok(exists("public/demo/linear-source.webp"));
  assert.ok(exists("public/demo/enargeon-result.webp"));
});

test("导航采用首页、工作台、账号、MCP 接入顺序", () => {
  const base = read("src/layouts/Base.astro");
  const nav = base.split("const navItems = [")[1].split("];")[0];
  const keys = [...nav.matchAll(/key: "(home|pick|account|connect)"/g)].map((match) => match[1]);
  assert.deepEqual(keys, ["home", "pick", "account", "connect"]);
  assert.match(nav, /Workspace/);
  assert.match(nav, /工作台/);
  assert.match(nav, /Connect MCP/);
  assert.match(nav, /MCP 接入/);
  assert.doesNotMatch(nav, /Industry × Style/);
});

test("行业与风格选项来自新版配方索引的完整检索面", () => {
  const options = read("src/lib/recipe-options.ts");
  const industries = options.split("export const INDUSTRIES")[1].split("export const STYLES")[0];
  const styles = options.split("export const STYLES")[1];
  assert.equal((industries.match(/\{ value:/g) || []).length, 30);
  assert.equal((styles.match(/\{ value:/g) || []).length, 56);
  const picker = read("src/components/RecipePicker.astro");
  assert.match(picker, /search_recipes/);
  assert.match(picker, /mix_recipes/);
  assert.match(picker, /do_not_copy/);
  assert.match(picker, /navigator\.clipboard\.writeText/);
  assert.match(picker, /不要假装已经调用/);
});

test("MCP 接入页使用与首页同宽的单一连续表格，代码区之间没有断线", () => {
  const connect = read("src/views/ConnectPage.astro");
  assert.match(connect, /class="table-shell connect-shell"/);
  assert.match(connect, /class="continuous-table connect-table"/);
  assert.match(connect, /class="table-heading connect-heading"/);
  assert.ok(connect.indexOf('class="continuous-table connect-table"') < connect.indexOf('class="table-heading connect-heading"'), "主标题必须进入连续表格外框");
  assert.equal((connect.match(/class="connect-step"/g) || []).length, 3);
  assert.equal((connect.match(/class="table-code connect-code"/g) || []).length, 3);
  assert.match(connect, /\.connect-shell \{ width: min\(100%, 1440px\);/);
  assert.match(connect, /\.connect-step \{ border-bottom: 1px solid #17233d;/);
  assert.match(connect, /\.connect-step \.table-row, \.connect-tools \{/);
  assert.match(connect, /@media \(max-width: 680px\)/);
});

test("接入页发布真实官方 MCP 地址、配置与三个只读工具", () => {
  const connect = read("src/views/ConnectPage.astro");
  assert.match(connect, /把阿格莱亚接入你的 AI/);
  assert.match(connect, /https:\/\/aglaia\.design\/mcp/);
  assert.match(connect, /mcpServers/);
  assert.match(connect, /"type": "http"/);
  assert.match(connect, /data-connect-prompt/);
  assert.match(connect, /data-copy-config/);
  assert.match(connect, /navigator\.clipboard\.writeText/);
  for (const tool of ["list_facets", "search_recipes", "mix_recipes"]) assert.match(connect, new RegExp(tool));
  assert.match(connect, /无需 Token/);
  assert.doesNotMatch(connect, /连通验收中|正式安装地址尚未发布/);
  const account = read("src/views/AccountPage.astro");
  assert.match(account, /配方免费|Recipes free/);
  assert.match(account, /无需 Token|need no token/);
  assert.match(account, /MCP TOKEN/);
  assert.match(account, /billing-balance/);
  const legal = read("src/views/LegalPage.astro");
  assert.match(legal, /MCP 服务处理匿名安全限流记录/);
});

test("智能工作台默认只要求自然语言简报，专家模式与完整字段仍可展开", () => {
  const workbench = read("src/components/Workbench.astro");
  for (const field of ["brand", "description", "industry", "audience", "language", "style", "color", "need", "content"]) assert.match(workbench, new RegExp(`name="${field}"`));
  assert.match(workbench, /帮我推荐设计方案/);
  assert.match(workbench, /data-direction-select/);
  assert.match(workbench, /data-expert-fields/);
  assert.match(workbench, /Idempotency-Key/);
  assert.match(workbench, /草稿已保存/);
  assert.match(workbench, /aglaia:history-refresh/);
  assert.match(workbench, /aglaia:draft-open/);
  assert.match(workbench, /asset_ids/);
  assert.doesNotMatch(workbench, /保持页面打开|下载尚未开放/);
  const studio = read("worker/src/studio.js");
  assert.match(studio, /tartarusxie@gmail\.com/);
  const llm = read("worker/src/llm.js");
  assert.match(llm, /AES-GCM/);
  assert.match(llm, /LLM_CONFIG_ENCRYPTION_KEY/);
  assert.doesNotMatch(llm, /api_key:\s*apiKey/);
});

test("生成过场与历史提供真实阶段、状态恢复、离线下载和版本修改", () => {
  const progress = read("src/components/GenerationProgress.astro");
  const result = read("src/components/GenerationResult.astro");
  const history = read("src/components/GenerationHistory.astro");
  for (const stage of ["queued", "preparing", "generating", "validating", "finalizing"]) assert.match(progress, new RegExp(stage));
  assert.match(progress, /prefers-reduced-motion/);
  assert.match(progress, /2_500/);
  assert.match(progress, /8_000/);
  assert.doesNotMatch(progress, /%\s*完成|minimumDelay/);
  assert.match(result, /format=html/);
  assert.match(result, /format=zip/);
  assert.match(result, /createRevision/);
  assert.match(read("src/lib/studio-client.ts"), /\/revisions/);
  assert.match(result, /sandbox="allow-scripts allow-forms"/);
  assert.doesNotMatch(result, /allow-same-origin/);
  assert.match(result, /preview\.removeAttribute\("srcdoc"\)/);
  assert.match(result, /preview\.src = `\/api\/studio\/generations\/\$\{generation\.id\}\/preview`/);
  assert.doesNotMatch(result, /preview\.srcdoc = generation\.html/);
  assert.match(history, /<details class="generation-history"/);
  assert.match(history, /<summary class="history-heading"/);
  assert.doesNotMatch(history, /<details class="generation-history"[^>]*\sopen[\s>]/);
  assert.match(history, /<style is:inline>/);
  assert.match(history, /open\.className = "table-button history-open"/);
  assert.match(history, /data-history-toggle/);
  assert.match(history, /未提交草稿/);
  assert.match(history, /aglaia:draft-open/);
  assert.match(history, /aglaia:generation-open/);
  assert.match(history, /studioClient\.history/);
  assert.match(read("src/lib/studio-client.ts"), /\/api\/studio\/history/);
});

test("站长总控提供队列指标、动态并发、暂停与同版本失败重试", () => {
  const admin = read("src/components/StudioAdmin.astro");
  for (const field of ["queued", "running", "average_wait_seconds", "average_generation_seconds", "rate_limit_errors", "timeout_errors", "truncation_errors"]) assert.match(admin, new RegExp(`data-queue="${field}"`));
  assert.match(admin, /id="queue-concurrency"/);
  assert.match(admin, /id="queue-paused"/);
  assert.match(admin, /\/api\/studio\/admin\/queue/);
  assert.match(admin, /\/retry/);
  assert.match(admin, /没有创建额外版本/);
  const worker = read("worker/src/studio-queue.js");
  assert.match(worker, /UPDATE generation_runs/);
  assert.match(worker, /SELECT COUNT\(\*\) FROM generation_runs/);
  assert.match(worker, /NOT EXISTS/);
});
test("站长模型配置提供官方接口、模型快捷选项与明确的生成模式", () => {
  const admin = read("src/components/StudioAdmin.astro");
  assert.match(admin, /list="llm-model-options"/);
  assert.match(admin, /id="llm-model-options"/);
  assert.match(admin, /selected\.models/);
  const llm = read("worker/src/llm.js");
  assert.match(llm, /baseUrl: "https:\/\/api\.deepseek\.com"/);
  assert.match(llm, /defaultModel: "deepseek-flash"/);
  assert.match(llm, /payload\.thinking = \{ type: "disabled" \}/);
});

test("工作台分类上传、私有素材和生成关联具备完整实现", () => {
  const manager = read("src/components/AssetManager.astro");
  const workbench = read("src/components/Workbench.astro");
  const assets = read("worker/src/studio-assets.js");
  const studio = read("worker/src/studio.js");
  assert.match(manager, /data-file-input="image"/);
  assert.match(manager, /data-file-input="document"/);
  assert.match(manager, /\.docx,\.pptx,\.xlsx,\.pdf/);
  assert.match(manager, /data-dropzone="image"/);
  assert.match(manager, /查看提取内容/);
  assert.match(manager, /\/api\/studio\/assets\/upload\?kind=/);
  assert.match(workbench, /asset_ids/);
  assert.match(workbench, /aglaia:assets-change/);
  assert.match(assets, /studio\/\$\{session\.userId\}/);
  assert.match(assets, /generation_id = \? AND a\.id = \?/);
  assert.match(assets, /DRAFT_TTL_SECONDS/);
  assert.match(assets, /asset_in_use/);
  const generation = read("worker/src/studio-generation.js");
  assert.match(generation, /materializeGenerationHtml\(env, generationId, html\)/);
  const storage = read("worker/src/object-storage.js");
  assert.match(storage, /OSS_ACCESS_KEY_ID/);
  assert.match(storage, /x-oss-object-acl/);
  assert.match(storage, /x-oss-server-side-encryption/);
  assert.match(storage, /OSS_ENDPOINT_RE/);
  assert.ok(exists("docs/oss-storage.md"), "必须提供 OSS 配置与最小权限部署说明");
  const media = read("worker/src/media.js");
  assert.match(media, /studio\//);
});

test("站长素材总览、清理和中英文隐私保留规则完整", () => {
  const admin = read("src/components/StudioAdmin.astro");
  assert.match(admin, /data-stat="assets"/);
  assert.match(admin, /data-stat="asset-storage"/);
  assert.match(admin, /data-stat="parsed_assets"/);
  assert.match(admin, /data-stat="asset_issues"/);
  assert.match(admin, /\/api\/studio\/admin\/assets\/cleanup/);
  const legal = read("src/views/LegalPage.astro");
  for (const text of ["私有 S3 兼容存储", "美国硅谷", "自托管 Garage", "单机存储", "24 小时", "图片素材引用信息", "private S3-compatible storage", "Silicon Valley", "self-hosted Garage", "single server without off-site redundant backup", "24 hours", "short-lived signed URLs"]) assert.ok(legal.includes(text), `隐私政策缺少 ${text}`);
});

test("账号保留真实登录注册，如实说明公开 MCP 无需个人 Token", () => {
  const account = read("src/views/AccountPage.astro");
  assert.match(account, /getMe/);
  assert.match(account, /login\(/);
  assert.match(account, /register\(/);
  assert.match(account, /公开只读/);
  for (const forbidden of ["getActivity", "tabPosts", "community", "创建 Token", "复制 Token", "尚未开放"]) assert.doesNotMatch(account, new RegExp(forbidden));
});

test("基础 SEO、分享图与 Sitemap 配置保留", () => {
  const base = read("src/layouts/Base.astro");
  assert.match(base, /rel="canonical"/);
  assert.match(base, /rel="alternate"/);
  assert.match(base, /property="og:image"/);
  assert.match(base, /name="twitter:card"/);
  assert.ok(exists("public/og/aglaia-og.png"));
  assert.match(read("public/robots.txt"), /Sitemap:\s*https:\/\/aglaia\.design\/sitemap\.xml/i);
  assert.match(read("package.json"), /generate-sitemap\.mjs/);
});

test("法律说明与 404 不再指向旧社区、资源库或搜索", () => {
  const legal = read("src/views/LegalPage.astro");
  assert.match(legal, /MCP/);
  assert.doesNotMatch(legal, /community content|社区内容|\/contact/);
  const notFound = read("src/pages/404.astro");
  assert.match(notFound, /noindex/);
  assert.match(notFound, /进入工作台/);
  assert.doesNotMatch(notFound, /\/search|选择行业/);
});

test("占位文字可读，公开统计与静态分发配置有明确约束", () => {
  assert.match(read("src/styles/global.css"), /input::placeholder, textarea::placeholder \{ color: var\(--color-ink-muted\); opacity: 1; \}/);
  const legal = read("src/views/LegalPage.astro");
  assert.match(legal, /Cloudflare Web Analytics/);
  assert.match(legal, /不使用 Cookie 或 localStorage/);
  assert.match(legal, /does not use client-side state such as cookies or localStorage/);
  const build = read("worker/scripts/build-worker.mjs");
  assert.match(build, /include: \["\/api\/\*", "\/mcp", "\/mcp\/", "\/media\/\*", "\/studio-media\/\*"\]/);
  const headers = read("public/_headers");
  assert.match(read("astro.config.mjs"), /inlineStylesheets: "always"/);
  for (const header of ["Strict-Transport-Security", "Content-Security-Policy", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy"]) assert.ok(headers.includes(header), `_headers 缺少 ${header}`);
});
