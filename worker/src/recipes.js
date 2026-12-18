import { REFERENCES } from "../../shared/references.mjs";
import { PALETTES } from "./design-catalog.js";

const STYLE_LABELS = {
  editorial: { zh: "编辑感", en: "Editorial" },
  minimal: { zh: "极简", en: "Minimal" },
  luxury: { zh: "高奢", en: "Luxury" },
  product: { zh: "产品叙事", en: "Product-led" },
  immersive: { zh: "沉浸式", en: "Immersive" },
  systematic: { zh: "系统化", en: "Systematic" },
};
const normalize = (value) => String(value || "").trim().toLowerCase();
const bounded = (value, max, fallback = "") => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : fallback;
const fail = (message) => { const error = new Error(message); error.recipeValidation = true; throw error; };

function publicRecipe(item) {
  return {
    id: item.id,
    name: item.name,
    group: item.group,
    core: item.core,
    industries: [...item.industries],
    styles: [...item.styles],
    industry: { ...item.industry },
    style: { ...item.style },
    lesson: { ...item.lesson },
    research_scope: "editorial_summary",
    source_url: `https://aglaia.design/references/${item.id}`,
  };
}

function assertKeys(args, allowed) {
  if (!args || typeof args !== "object" || Array.isArray(args)) fail("工具参数必须是 JSON 对象");
  const extra = Object.keys(args).filter((key) => !allowed.has(key));
  if (extra.length) fail(`未知参数：${extra.join(", ")}`);
}

export function listFacets(args = {}) {
  assertKeys(args, new Set());
  const industries = new Map();
  const styles = new Map();
  for (const item of REFERENCES) {
    for (const id of item.industries) if (!industries.has(id)) industries.set(id, { id, ...item.industry });
    for (const id of item.styles) if (!styles.has(id)) styles.set(id, { id, ...(STYLE_LABELS[id] || { zh: id, en: id }) });
  }
  return {
    industries: [...industries.values()],
    styles: [...styles.values()],
    palettes: Object.entries(PALETTES).map(([id, palette]) => ({ id, ...palette })),
    groups: [
      { id: "luxury", zh: "高奢与生活方式", en: "Luxury & lifestyle" },
      { id: "system", zh: "科技与系统设计", en: "Technology & systematic design" },
    ],
    collections: [
      { id: "core", description: "Only references marked as core editorial selections." },
      { id: "all", description: "Every public editorial summary currently available through MCP." },
    ],
    research_scope: "editorial_summary",
  };
}

function matchesFacet(item, key, value) {
  if (!value) return true;
  const needle = normalize(value);
  const listKey = key === "industry" ? "industries" : "styles";
  return item[listKey].some((id) => normalize(id) === needle)
    || normalize(item[key].zh).includes(needle)
    || normalize(item[key].en).includes(needle);
}

function queryScore(item, query) {
  const q = normalize(query);
  if (!q) return 0;
  const haystack = normalize(`${item.name} ${item.industry.zh} ${item.industry.en} ${item.style.zh} ${item.style.en} ${item.lesson.zh} ${item.lesson.en} ${item.industries.join(" ")} ${item.styles.join(" ")}`);
  if (haystack.includes(q)) return 8;
  return q.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 2).reduce((score, token) => score + (haystack.includes(token) ? 1 : 0), 0);
}

export function searchRecipes(args = {}) {
  assertKeys(args, new Set(["query", "industry", "style", "collection", "limit"]));
  const query = bounded(args.query, 300);
  const industry = bounded(args.industry, 100);
  const style = bounded(args.style, 100);
  const collection = args.collection === undefined ? "core" : args.collection;
  if (collection !== "core" && collection !== "all") fail("collection 只能是 core 或 all");
  const limit = args.limit === undefined ? 6 : args.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 12) fail("limit 必须是 1–12 的整数");
  const hasFacetFilter = Boolean(industry || style);
  const scored = REFERENCES
    .filter((item) => collection === "all" || item.core)
    .filter((item) => matchesFacet(item, "industry", industry) && matchesFacet(item, "style", style))
    .map((item, index) => ({ item, index, score: queryScore(item, query) }))
    .filter(({ score }) => !query || hasFacetFilter || score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit);
  return {
    query: { query, industry, style, collection, limit },
    results: scored.map(({ item }) => publicRecipe(item)),
    research_scope: "editorial_summary",
    next_step: scored.length ? "Choose a primary recipe and call mix_recipes with real brand and content variables." : "No public summary matched. Call list_facets and revise the filters; do not invent a recipe.",
  };
}

export function mixRecipes(args = {}) {
  assertKeys(args, new Set(["brand", "primary_recipe_id", "auxiliary_recipe_ids", "industry", "audience", "language", "style", "palette_id", "need", "content"]));
  const brand = bounded(args.brand, 80);
  const need = bounded(args.need, 4000);
  if (!brand) fail("brand 为必填项");
  if (!need) fail("need 为必填项，请说明真实网站目标");
  const primary = REFERENCES.find((item) => item.id === args.primary_recipe_id);
  if (!primary) fail("primary_recipe_id 不存在；请先调用 search_recipes");
  if (args.auxiliary_recipe_ids !== undefined && !Array.isArray(args.auxiliary_recipe_ids)) fail("auxiliary_recipe_ids 必须是数组");
  const auxiliaryIds = args.auxiliary_recipe_ids || [];
  if (auxiliaryIds.length > 2) fail("最多选择两个辅助配方");
  if (new Set(auxiliaryIds).size !== auxiliaryIds.length) fail("辅助配方不能重复");
  if (auxiliaryIds.includes(primary.id)) fail("辅助配方不能与主配方重复");
  const auxiliaries = auxiliaryIds.map((id) => {
    const item = REFERENCES.find((entry) => entry.id === id);
    if (!item) fail(`辅助配方不存在：${id}`);
    return item;
  });
  const paletteId = args.palette_id === undefined || args.palette_id === "" ? (primary.id === "linear" ? "linear-dark" : "minimal-paper") : args.palette_id;
  if (typeof paletteId !== "string" || !PALETTES[paletteId]) fail("palette_id 不存在；请先调用 list_facets");
  const palette = PALETTES[paletteId];
  const variables = {
    brand,
    industry: bounded(args.industry, 100, primary.industry.en),
    audience: bounded(args.audience, 200, "Use the brand's real audience; do not invent customer facts."),
    language: bounded(args.language, 40, "Chinese"),
    style: bounded(args.style, 100, primary.style.en),
    need,
    content: bounded(args.content, 5000, "Use only supplied brand facts; mark missing testimonials, metrics and customer logos as placeholders."),
  };
  const selected = [primary, ...auxiliaries];
  const principles = selected.map((item, index) => `${index === 0 ? "Primary" : `Auxiliary ${index}`} — ${item.name}: ${item.lesson.en}`).join("\n");
  const generationPrompt = `为 ${variables.brand} 制作一个原创网站。\n行业：${variables.industry}\n受众：${variables.audience}\n语言：${variables.language}\n设计方向：${variables.style}\n网站目标：${variables.need}\n真实内容：${variables.content}\n\n可迁移的编辑策展规律：\n${principles}\n\n主配方决定整体叙事，辅助配方只补充其明确列出的设计规律，不复制任何来源站表面表达。\n配色：background ${palette.background}；text ${palette.text}；muted ${palette.muted}；accent ${palette.accent}；border ${palette.border}。\n输出完整、可运行、响应式的页面；使用真实内容结构，不编造客户、数据、证言或研究结论。\n保留以下 do_not_copy 边界，并在最终自查中逐项确认。`;
  return {
    research_scope: "editorial_summary",
    variables,
    palette: { id: paletteId, ...palette },
    primary_recipe: publicRecipe(primary),
    auxiliary_recipes: auxiliaries.map(publicRecipe),
    generation_prompt: generationPrompt,
    conflict_rules: [
      "The primary recipe controls the overall narrative and information hierarchy.",
      "Auxiliary recipes contribute only their returned editorial lessons; do not combine source layouts or brand assets.",
      "The supplied palette controls colour roles; resolve style conflicts in favour of readability, consistency and the primary recipe.",
      "Missing brand facts remain explicit placeholders rather than generated claims.",
    ],
    acceptance_criteria: [
      "The first screen makes the product category, audience and primary action clear.",
      "All visible sections serve the supplied website need and real content inventory.",
      "Colour roles follow the supplied palette and body text meets WCAG AA contrast.",
      "The result is responsive at desktop and 390px mobile widths without horizontal overflow.",
      "Motion, if any, supports comprehension and respects prefers-reduced-motion.",
      "No source-site copy, images, logos, screenshots, code or protected visual expression is reproduced.",
    ],
    do_not_copy: [
      "Do not copy reference-site layouts, text, images, logos, screenshots or code.",
      "Do not imitate protected visual expression or imply affiliation, endorsement or authorization.",
      "Use underlying editorial principles only and create an original composition.",
      "Do not fabricate deeper reverse-engineering findings beyond the returned editorial summaries.",
    ],
  };
}

const readOnlyAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const recipeTools = [
  {
    name: "list_facets",
    title: "List Aglaia recipe facets",
    description: "List the actual industries, styles, palettes, groups and collections currently available in Aglaia's public editorial recipe catalog.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: readOnlyAnnotations,
  },
  {
    name: "search_recipes",
    title: "Search Aglaia design recipes",
    description: "Search real public editorial summaries by industry, style and query. Results are design-principle summaries, not full reverse-engineering reports. Use core by default or all for the full public set.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 300, description: "Optional design or product need." },
        industry: { type: "string", maxLength: 100, description: "Industry ID or label from list_facets." },
        style: { type: "string", maxLength: 100, description: "Style ID or label from list_facets." },
        collection: { type: "string", enum: ["core", "all"], default: "core" },
        limit: { type: "integer", minimum: 1, maximum: 12, default: 6 },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "mix_recipes",
    title: "Mix an original Aglaia website recipe",
    description: "Combine one primary public editorial recipe with up to two auxiliary recipes and real brand variables. Returns a deterministic generation prompt, palette, conflict rules, acceptance criteria and do_not_copy boundaries.",
    inputSchema: {
      type: "object",
      properties: {
        brand: { type: "string", minLength: 1, maxLength: 80 },
        primary_recipe_id: { type: "string", description: "A recipe ID returned by search_recipes." },
        auxiliary_recipe_ids: { type: "array", items: { type: "string" }, maxItems: 2, uniqueItems: true },
        industry: { type: "string", maxLength: 100 },
        audience: { type: "string", maxLength: 200 },
        language: { type: "string", maxLength: 40 },
        style: { type: "string", maxLength: 100 },
        palette_id: { type: "string", description: "A palette ID returned by list_facets." },
        need: { type: "string", minLength: 1, maxLength: 4000 },
        content: { type: "string", maxLength: 5000, description: "Real content inventory and brand facts." },
      },
      required: ["brand", "primary_recipe_id", "need"],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
];

export function executeRecipeTool(name, args) {
  if (name === "list_facets") return listFacets(args);
  if (name === "search_recipes") return searchRecipes(args);
  if (name === "mix_recipes") return mixRecipes(args);
  fail(`未知工具：${name}`);
}
