// 306 站配方库（核心 156 深挖 + 补充 150 摘要）的匹配与生成注入。
// 只供登录用户生成链路与方向推荐使用；匿名 MCP 仍只暴露 12 编辑摘要。
import { RECIPE_LIBRARY} from "./recipe-library-data.js";

export const RECIPE_COUNT = RECIPE_LIBRARY.length;
export const CORE_RECIPE_COUNT = RECIPE_LIBRARY.filter((item) => item.tier === "core").length;

const byEntry = new Map(RECIPE_LIBRARY.map((item) => [item.entry, item]));
export function recipeByEntry(entry) { return byEntry.get(Number(entry)) || null;}

export function representativeOf(recipe) {
if (!recipe?.domain) return null;
return { site: recipe.site, url: `https://${recipe.domain}`, entry: recipe.entry, tier: recipe.tier};
}

// 中文关键词切分：按非汉字/字母数字断开，再取 2 字滑窗做弱匹配。
function keywords(text) {
const clean = String(text || "").toLowerCase();
const words = new Set(clean.split(/[^a-z0-9\u4e00-\u9fff]+/).filter((word) => word.length >= 2));
  const han = clean.replace(/[^\u4e00-\u9fff]/g, "");
for (let i = 0; i + 2 <= han.length; i += 1) words.add(han.slice(i, i + 2));
return words;
}

function scoreRecipe(recipe, { style = "", industry = "", description = ""}) {
let score = recipe.tier === "core"? 6: 0;
if (style && recipe.styles.includes(style)) score += recipe.styles[0] === style? 30: 18;
const haystack = `${recipe.industry} ${recipe.one_line} ${(recipe.best_for || []).join(" ")}`.toLowerCase();
for (const word of keywords(industry)) if (word.length >= 2 && haystack.includes(word)) score += 4;
let hits = 0;
for (const word of keywords(description)) {
if (word.length >= 2 && haystack.includes(word)) hits += 1;
if (hits >= 8) break;
}
score += hits * 1.5;
return score;
}

// 按风格+行业+描述匹配配方；优先核心深挖，补充摘要只作陪衬。
export function matchRecipes({ style = "", industry = "", description = "", limit = 3} = {}) {
return RECIPE_LIBRARY
.map((recipe) => ({ recipe, score: scoreRecipe(recipe, { style, industry, description})}))
.filter((item) => item.score > 6)
.sort((a, b) => b.score - a.score || a.recipe.entry - b.recipe.entry)
.slice(0, limit)
.map((item) => item.recipe);
}

// 方向推荐前给模型看的候选配方一行摘要（真实站名只作来源标注）。
export function candidateRecipeLines(description, limit = 12) {
const matched = matchRecipes({ description, limit});
const pool = matched.length >= 6? matched: [...matched,...RECIPE_LIBRARY.filter((r) => r.tier === "core" &&!matched.includes(r)).slice(0, limit - matched.length)];
return pool.map((recipe) =>
`- [配方${recipe.entry}] ${recipe.site}（${recipe.industry}；风格 ${recipe.styles.join("/")}）：${recipe.one_line.slice(0, 110)}`);
}

// 动效必做清单：从 REA 动效记录提炼的通用层 + 所选配方自身动效。
export function motionChecklist(recipe) {
const own = (recipe?.motion || []).filter(Boolean);
return [
"入场动效：Hero 标题与主视觉淡入+上移 12–24px，400–800ms ease-out，只播一次",
"滚动显现：各区块进入视口时淡入上移（IntersectionObserver，threshold 约 0.15，只播一次，不反复重播）",
"悬停反馈：按钮/链接/卡片只变颜色、底色或轻微位移，120–200ms，不弹跳不旋转",
"导航与 CTA 状态：当前页/当前区块有明确状态指示，焦点可见",
...(own.length? [`配方动效（按此气质取舍，不要全堆）：${own.join("；")}`]: []),
"克制原则：动效服务于层级与反馈；禁止粒子、光标拖尾、无限闪烁、大面积视差堆砌",
"prefers-reduced-motion: reduce 时全部动效降级为直接显示（CSS 媒体查询 + JS 判断）",
];
}

// 把主配方深挖 + 陪衬摘要注入生成提示词。学规则不拿素材，do_not_copy 随行。
export function recipePromptBlock(primary, supporting = []) {
if (!primary) return "";
const lines = [
`## 设计配方注入 · 主配方 ${primary.entry}（来源标注：${primary.site}，只学设计语言，不复制其任何资产）`,
`定位：${primary.one_line}`,
];
if (primary.best_for?.length) lines.push(`适合：${primary.best_for.join("、")}`);
if (primary.skeleton?.length) lines.push(`版式骨架（按顺序落地，可按多页结构拆分）：\n${primary.skeleton.map((item, i) => `${i + 1}. ${item}`).join("\n")}`);
if (primary.visual) {
lines.push(`视觉系统（token 口径，配色以用户所选调色板为准、此处学层级方法）：颜色角色 ${primary.visual.color}；字体 ${primary.visual.typography}；间距 ${primary.visual.spacing}；形状 ${primary.visual.shape}；影像 ${primary.visual.imagery}`);
}
if (primary.components?.length) lines.push(`组件做法：${primary.components.join("；")}`);
if (primary.rules?.length) lines.push(`设计规则（必须遵守）：${primary.rules.join("；")}`);
if (primary.generation_prompt) lines.push(`配方生成要点（变量替换为本品牌事实）：${primary.generation_prompt}`);
if (primary.avoid?.length) lines.push(`禁忌：${primary.avoid.join("；")}`);
if (primary.acceptance?.length) lines.push(`验收标准（生成后自检）：${primary.acceptance.join("；")}`);
lines.push(`## 动效必做清单\n${motionChecklist(primary).map((item) => `- ${item}`).join("\n")}`);
const others = supporting.filter((item) => item && item.entry!== primary.entry);
if (others.length) {
lines.push(`## 陪衬配方（只借局部手法，不与主配方冲突）\n${others.map((item) => `- ${item.site}（${item.industry}）：${item.one_line.slice(0, 220)}`).join("\n")}`);
}
const boundaries = [...new Set([...(primary.do_not_copy || []),...others.flatMap((item) => item.do_not_copy || [])])];
if (boundaries.length) lines.push(`## 不可复制边界\n${boundaries.join("；")}`);
return lines.join("\n");
}

// 生成时按输入解析配方：优先方向里已定的 recipe_entry，否则现场匹配。
export function resolveRecipesForInput(input) {
const pinned = recipeByEntry(input?.recipe_entry);
const matched = matchRecipes({
style: input?.style || "",
industry: input?.industry || "",
description: `${input?.description || ""} ${input?.need || ""}`,
limit: 3,
});
const primary = pinned || matched[0] || null;
const supporting = matched.filter((item) => item.entry!== primary?.entry).slice(0, 2);
return { primary, supporting};
}
