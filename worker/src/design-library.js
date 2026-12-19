// 专家模式风格库/配色库（由 scripts/build-design-library.mjs 从 306 站配方生成）。
// 专家选定的风格/配色在此解析为硬约束：服务端覆盖 input，模型无权改选。
import { STYLE_LIBRARY, PALETTE_LIBRARY } from "./design-library-data.js";
import { PALETTES } from "./design-catalog.js";

export { STYLE_LIBRARY, PALETTE_LIBRARY };

const styleById = new Map(STYLE_LIBRARY.map((style) => [style.id, style]));
const paletteById = new Map(PALETTE_LIBRARY.map((palette) => [palette.id, palette]));

export const libraryStyle = (id) => styleById.get(String(id || "")) || null;
export const libraryPalette = (id) => paletteById.get(String(id || "")) || null;

// 自选配色：五角色 hex（bg/text/muted/accent/border），与库配色同一硬约束机制。
const CUSTOM_ROLES = [["bg", "background"], ["text", "text"], ["muted", "muted"], ["accent", "accent"], ["border", "border"]];

export function normalizeHex(value) {
  if (typeof value !== "string") return null;
  const match = value.trim().toLowerCase().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (!match) return null;
  const hex = match[1].length === 3 ? [...match[1]].map((char) => char + char).join("") : match[1];
  return `#${hex}`;
}

// 解析自选配色；任一角色缺失/非法返回 null（调用方报错，不静默降级）。
export function resolveCustomPalette(custom) {
  if (!custom || typeof custom !== "object" || Array.isArray(custom)) return null;
  const palette = { id: "custom", name_zh: "自选配色", name_en: "Custom palette", custom: true };
  const normalized = {};
  for (const [key, field] of CUSTOM_ROLES) {
    const hex = normalizeHex(custom[key] ?? (key === "bg" ? custom.background : undefined));
    if (!hex) return null;
    palette[field] = hex;
    normalized[key] = hex;
  }
  palette.custom_palette = normalized;
  return palette;
}

// 解析用户偏好 { style_id, palette_id | custom_palette }；给了但无效返回 { error }。
// palette_id 与 custom_palette 互斥，同时给出报错。
export function resolvePreferences(preferences) {
  if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) return null;
  const styleId = typeof preferences.style_id === "string" ? preferences.style_id : "";
  const paletteId = typeof preferences.palette_id === "string" ? preferences.palette_id : "";
  const hasCustom = preferences.custom_palette !== undefined && preferences.custom_palette !== null;
  if (!styleId && !paletteId && !hasCustom) return null;
  if (paletteId && hasCustom) return { error: "custom_palette_conflict" };
  const style = styleId ? libraryStyle(styleId) : null;
  const palette = paletteId ? libraryPalette(paletteId) : (hasCustom ? resolveCustomPalette(preferences.custom_palette) : null);
  if (styleId && !style) return { error: "style_id" };
  if (paletteId && !palette) return { error: "palette_id" };
  if (hasCustom && !palette) return { error: "custom_palette" };
  return { style, palette };
}

// 把硬约束写进生成 input：风格、配色、主色、代表配方全部以库为准。
export function applyPreferences(input, resolved) {
  if (!resolved || resolved.error) return input;
  const { style, palette } = resolved;
  if (style) {
    input.style = style.id;
    input.style_name = style.zh;
    input.recipe_entry = style.representative.entry;
  }
  if (palette) {
    input.palette = {
      name: palette.name_zh,
      background: palette.background, text: palette.text, muted: palette.muted,
      accent: palette.accent, border: palette.border,
    };
    if (palette.custom) delete input.palette_id;
    else input.palette_id = palette.id;
    input.color = palette.accent;
  }
  input.preferences = {
    ...(style ? { style_id: style.id } : {}),
    ...(palette ? (palette.custom ? { custom_palette: palette.custom_palette } : { palette_id: palette.id }) : {}),
  };
  return input;
}

// 方向推荐的配色解析：受控 8 套与配色库统一入口。
export function paletteForDirection(paletteId) {
  const library = libraryPalette(paletteId);
  if (library) {
    return {
      name: library.name_zh, background: library.background, text: library.text,
      muted: library.muted, accent: library.accent, border: library.border,
    };
  }
  return PALETTES[paletteId] ? { ...PALETTES[paletteId] } : null;
}
