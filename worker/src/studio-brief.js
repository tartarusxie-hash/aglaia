import { PALETTES, STYLE_CATALOG, catalogPrompt, styleAllowed, validPalette } from "./design-catalog.js";
import { clean, requestModel, resolvedSettings } from "./llm.js";
import { recordModelUsage } from "./model-usage.js";
import { candidateRecipeLines, matchRecipes, representativeOf } from "./recipe-library.js";
import { normalizePages } from "./site-files.js";
import { resolvePreferences } from "./design-library.js";

function parseJson(content) {
  const text = String(content || "").trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  try { return JSON.parse(fenced ? fenced[1] : text); } catch { return null; }
}

function bounded(value, max, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : fallback;
}

export async function createDesignBrief(env, input, context = {}) {
  const brand = clean(input.brand, 80);
  const description = clean(input.description || input.need, 4000);
  if (!brand || !description) {
    const error = new Error("brief_input_invalid"); error.retryable = false; throw error;
  }
  // 专家偏好硬约束：选定的风格/配色由服务端钉死，模型只能在其内写方向说明。
  const preferences = resolvePreferences(input.preferences);
  if (preferences?.error) { const error = new Error("brief_preferences_invalid"); error.retryable = false; throw error; }
  const industryHint = clean(input.industry, 100);
  const { safe, apiKey } = await resolvedSettings(env);
  if (!safe.enabled || !apiKey) throw new Error("generation_unavailable");
  const prompt = `请把用户的自然语言需求整理成网页设计简报，并给出三个有差异的设计方向。
品牌名：${brand}
语言偏好：${clean(input.language, 40) || "根据描述判断，默认中文"}
用户描述：${description}
${industryHint ? `用户已选行业：${industryHint}（brief.industry 以此为准）` : ""}
${preferences?.style ? `硬约束：用户已选定风格「${preferences.style.zh}」（${preferences.style.id}，代表站 ${preferences.style.representative.site}），三个方向的 style 必须全部为 ${preferences.style.id}，不得改选。` : ""}
${preferences?.palette ? (preferences.palette.custom
  ? `硬约束：用户已自选配色（背景 ${preferences.palette.background}、文字 ${preferences.palette.text}、次要 ${preferences.palette.muted}、强调 ${preferences.palette.accent}、边框 ${preferences.palette.border}），三个方向必须全部采用这套自选配色，palette_id 填 "custom"，不得改选。`
  : `硬约束：用户已选定配色「${preferences.palette.name_zh}」（${preferences.palette.id}，背景 ${preferences.palette.background}、强调 ${preferences.palette.accent}），三个方向的 palette_id 必须全部为 ${preferences.palette.id}，不得改选。`) : ""}
${catalogPrompt()}
配方库候选（306 站设计配方中与需求最接近的，方向应借其设计语言；站名只作来源标注，不得复制其文案/logo/资产）：
${candidateRecipeLines(`${industryHint} ${description}`).join("\n")}
只输出 JSON 对象，不要 Markdown。结构：
{"brief":{"industry":"具体行业","audience":"具体受众","language":"网站语言","need":"整理后的网站目标与必要页面","pages":[{"path":"index.html","title":"首页","purpose":"页面职责"},{"path":"services.html","title":"服务","purpose":"页面职责"}]},"recommended_direction_id":"direction-1","directions":[{"id":"direction-1","name":"人话名称","description":"版式与体验说明","reason":"为何适合此品牌","style":"目录内风格ID","palette_id":"目录内调色板ID","recipe_entry":候选配方编号数字或null}]}
pages 为多页站页面计划：首页 index.html 必含，其余按行业与需求给 1–7 个二级页（path 用小写英文 .html），总数不超过 8；简单需求可只给首页。
必须恰好三个方向，id 只能为 direction-1、direction-2、direction-3；不能编造参考网站、截图、客户或数据。描述不足时做保守推断，不虚构品牌事实。`;
  let result;
  try {
    result = await requestModel(env, safe, apiKey, [
      { role: "system", content: "你是设计简报编辑，只选择给定目录内的风格和调色板，只输出严格 JSON。" },
      { role: "user", content: prompt },
    ], 2500, { responseFormat: { type: "json_object" }, temperature: 0.3, timeoutMs: 90_000 });
  } catch (error) {
    await recordModelUsage(env, { userId: context.userId, kind: "brief", provider: safe.provider, model: safe.model, promptTokens: error?.promptTokens, completionTokens: error?.completionTokens, cachedTokens: error?.cachedTokens, status: "failed" });
    throw error;
  }
  await recordModelUsage(env, { userId: context.userId, kind: "brief", provider: safe.provider, model: safe.model, promptTokens: result.promptTokens, completionTokens: result.completionTokens, cachedTokens: result.cachedTokens, status: "succeeded" });
  const data = parseJson(result.content);
  const brief = data?.brief;
  if (!brief || !Array.isArray(data.directions) || data.directions.length !== 3) throw new Error("brief_invalid");
  const normalizedBrief = {
    brand,
    industry: industryHint || bounded(brief.industry, 100),
    audience: bounded(brief.audience, 200),
    language: bounded(brief.language, 40, clean(input.language, 40) || "中文"),
    need: bounded(brief.need, 4000, description),
    description,
    content: clean(input.content, 5000),
    asset_ids: Array.isArray(input.asset_ids) ? input.asset_ids.filter((id) => typeof id === "string").slice(0, 30) : [],
    pages: normalizePages(brief.pages, Array.isArray(brief.pages) ? brief.pages.length : undefined),
  };
  if (!normalizedBrief.industry || !normalizedBrief.audience || !normalizedBrief.need) throw new Error("brief_invalid");
  const ids = new Set();
  const directions = data.directions.map((direction, index) => {
    const id = `direction-${index + 1}`;
    if (direction?.id !== id || ids.has(id)) throw new Error("brief_invalid");
    if (!preferences?.style && !styleAllowed(direction.style)) throw new Error("brief_invalid");
    if (!preferences?.palette && !PALETTES[direction.palette_id]) throw new Error("brief_invalid");
    const palette = preferences?.palette
      ? { name: preferences.palette.name_zh, background: preferences.palette.background, text: preferences.palette.text, muted: preferences.palette.muted, accent: preferences.palette.accent, border: preferences.palette.border }
      : { ...PALETTES[direction.palette_id] };
    if (!validPalette(palette)) throw new Error("brief_invalid");
    const name = bounded(direction.name, 60);
    const descriptionText = bounded(direction.description, 500);
    const reason = bounded(direction.reason, 500);
    if (!name || !descriptionText || !reason) throw new Error("brief_invalid");
    ids.add(id);
    const styleId = preferences?.style?.id || direction.style;
    const matched = matchRecipes({ style: styleId, industry: normalizedBrief.industry, description, limit: 3 });
    const pinned = preferences?.style
      ? matched.find((recipe) => recipe.entry === preferences.style.representative.entry) || { entry: preferences.style.representative.entry, site: preferences.style.representative.site, domain: new URL(preferences.style.representative.url).hostname, tier: "core" }
      : matched.find((recipe) => recipe.entry === Number(direction.recipe_entry));
    const primary = pinned || matched[0] || null;
    return {
      id, name, description: descriptionText, reason,
      style: styleId,
      style_name: preferences?.style?.zh || STYLE_CATALOG[direction.style],
      palette_id: preferences?.palette?.id || direction.palette_id,
      palette: { ...palette },
      recipe_entry: primary?.entry || null,
      representative: representativeOf(primary),
      supporting: matched.filter((recipe) => recipe.entry !== primary?.entry).map((recipe) => representativeOf(recipe)),
      preview_type: "wireframe",
      preview_src: null,
    };
  });
  if (!ids.has(data.recommended_direction_id)) throw new Error("brief_invalid");
  return { brief: normalizedBrief, directions, recommended_direction_id: data.recommended_direction_id };
}

export function inputFromDirection(result, directionId, overrides = {}) {
  const direction = result.directions.find((item) => item.id === directionId);
  if (!direction) throw new Error("direction_invalid");
  const brief = { ...result.brief, ...overrides };
  return {
    ...brief,
    style: direction.style,
    color: direction.palette.accent,
    palette: { ...direction.palette },
    palette_id: direction.palette_id,
    recipe_entry: direction.recipe_entry || undefined,
    pages: brief.pages,
    direction,
  };
}
