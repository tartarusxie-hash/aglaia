import { PALETTES, STYLE_CATALOG, catalogPrompt, styleAllowed, validPalette } from "./design-catalog.js";
import { clean, requestModel, resolvedSettings } from "./llm.js";
import { recordModelUsage } from "./model-usage.js";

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
  const { safe, apiKey } = await resolvedSettings(env);
  if (!safe.enabled || !apiKey) throw new Error("generation_unavailable");
  const prompt = `请把用户的自然语言需求整理成网页设计简报，并给出三个有差异的设计方向。
品牌名：${brand}
语言偏好：${clean(input.language, 40) || "根据描述判断，默认中文"}
用户描述：${description}
${catalogPrompt()}
只输出 JSON 对象，不要 Markdown。结构：
{"brief":{"industry":"具体行业","audience":"具体受众","language":"网站语言","need":"整理后的网站目标与必要页面"},"recommended_direction_id":"direction-1","directions":[{"id":"direction-1","name":"人话名称","description":"版式与体验说明","reason":"为何适合此品牌","style":"目录内风格ID","palette_id":"目录内调色板ID"}]}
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
    industry: bounded(brief.industry, 100),
    audience: bounded(brief.audience, 200),
    language: bounded(brief.language, 40, clean(input.language, 40) || "中文"),
    need: bounded(brief.need, 4000, description),
    description,
    content: clean(input.content, 5000),
    asset_ids: Array.isArray(input.asset_ids) ? input.asset_ids.filter((id) => typeof id === "string").slice(0, 30) : [],
  };
  if (!normalizedBrief.industry || !normalizedBrief.audience || !normalizedBrief.need) throw new Error("brief_invalid");
  const ids = new Set();
  const directions = data.directions.map((direction, index) => {
    const id = `direction-${index + 1}`;
    if (direction?.id !== id || ids.has(id) || !styleAllowed(direction.style) || !PALETTES[direction.palette_id]) throw new Error("brief_invalid");
    const palette = PALETTES[direction.palette_id];
    if (!validPalette(palette)) throw new Error("brief_invalid");
    const name = bounded(direction.name, 60);
    const descriptionText = bounded(direction.description, 500);
    const reason = bounded(direction.reason, 500);
    if (!name || !descriptionText || !reason) throw new Error("brief_invalid");
    ids.add(id);
    return {
      id, name, description: descriptionText, reason,
      style: direction.style,
      style_name: STYLE_CATALOG[direction.style],
      palette_id: direction.palette_id,
      palette: { ...palette },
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
    direction,
  };
}
