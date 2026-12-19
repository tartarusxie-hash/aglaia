// 把网站设计圣经 305 站配方打包成 worker 内数据文件。
// 来源：~/workspace/goals/figma/website-design-bible/recipes/
//   - 核心 155：完整配方 JSON（骨架/视觉系统/组件/动效/规则/do_not_copy/
//     generation_prompt/验收），打包时裁掉 evidence 等生成用不到的字段。
//   - 补充 150：recipes-index.json 里的摘要档，只带摘要。
// 产物 worker/src/recipe-library-data.js 随仓库提交；圣经更新后重跑本脚本。
// 深挖配方只进登录用户生成链路，匿名 MCP 仍只暴露 12 编辑摘要。
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BIBLE = process.env.AGLAIA_BIBLE_DIR
  || join(process.env.HOME || "", "workspace/goals/figma/website-design-bible");
const RECIPES_DIR = join(BIBLE, "recipes");

const clip = (value, max) => {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
};
const clipList = (list, maxItems, maxChars) =>
  (Array.isArray(list) ? list : []).slice(0, maxItems).map((item) => clip(String(item), maxChars)).filter(Boolean);

function compactCore(recipe) {
  const identity = recipe.identity || {};
  const visual = recipe.visual_system || {};
  return {
    entry: identity.entry_no,
    site: identity.site_name,
    domain: identity.domain,
    industry: identity.industry,
    styles: (identity.styles || []).map((style) => style.style_id).filter(Boolean),
    tier: "core",
    one_line: clip(recipe.positioning?.one_line, 160),
    best_for: clipList(recipe.positioning?.best_for, 4, 40),
    skeleton: (recipe.skeleton || []).slice(0, 9).map((block) =>
      `${block.block}（${clip(block.purpose, 60)}）${block.notes ? `：${clip(block.notes, 90)}` : ""}`),
    visual: {
      color: clip(JSON.stringify(visual.color_roles || {}), 420),
      typography: clip(JSON.stringify(visual.typography || {}), 320),
      spacing: clip(JSON.stringify(visual.spacing || {}), 200),
      shape: clip(JSON.stringify(visual.shape || {}), 200),
      imagery: clip(JSON.stringify(visual.imagery || {}), 220),
    },
    components: (recipe.components_in_situ || []).slice(0, 8).map((item) =>
      `${item.canonical_id}/${clip(item.variant, 30)}：${clip(item.params, 110)}`),
    motion: (recipe.motion || []).slice(0, 6).map((item) =>
      item.rule ? clip(item.rule, 140) : `${item.canonical_id}（${clip(item.trigger, 30)}）：${clip(item.params, 110)}`),
    rules: clipList(recipe.rules, 8, 90),
    do_not_copy: clipList(recipe.do_not_copy, 4, 110),
    avoid: clipList(recipe.avoid, 5, 80),
    generation_prompt: clip(recipe.generation_prompt, 1100),
    acceptance: clipList(recipe.acceptance, 6, 70),
  };
}

const index = JSON.parse(readFileSync(join(RECIPES_DIR, "recipes-index.json"), "utf8"));
const coreByEntry = new Map();
for (const file of readdirSync(RECIPES_DIR).filter((name) => /^\d+-.*\.json$/.test(name))) {
  const data = JSON.parse(readFileSync(join(RECIPES_DIR, file), "utf8"));
  const compact = compactCore(data.recipe);
  coreByEntry.set(compact.entry, compact);
}

const library = [];
for (const entry of index.recipes) {
  const core = coreByEntry.get(entry.entry_no);
  if (core) { library.push(core); continue; }
  library.push({
    entry: entry.entry_no,
    site: entry.site,
    domain: entry.domain,
    industry: entry.industry,
    styles: entry.styles || [],
    tier: "supplementary",
    one_line: clip(entry.summary, 520),
    best_for: [],
    skeleton: [], visual: null, components: [], motion: [],
    rules: [], do_not_copy: ["参考站的文案、logo、截图、代码与品牌资产一律不复制；站名只作来源标注"],
    avoid: [], generation_prompt: "", acceptance: [],
  });
}
library.sort((a, b) => a.entry - b.entry);

const coreCount = library.filter((item) => item.tier === "core").length;
const body = `// 由 worker/scripts/build-recipe-library.mjs 从网站设计圣经生成，请勿手改。
// 核心 ${coreCount} 站完整配方（裁剪版）+ 补充 ${library.length - coreCount} 站摘要。
// 深挖内容只进登录用户生成链路；匿名 MCP 不暴露本数据。
export const RECIPE_LIBRARY = ${JSON.stringify(library)};
`;
writeFileSync(join(ROOT, "worker/src/recipe-library-data.js"), body);
console.log(`recipe-library-data.js: ${library.length} recipes (${coreCount} core), ${(body.length / 1024).toFixed(0)} KiB source`);
