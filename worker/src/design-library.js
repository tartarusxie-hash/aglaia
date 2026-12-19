// 专家模式风格库/配色库（由 scripts/build-design-library.mjs 从 306 站配方生成）。
// 专家选定的风格/配色在此解析为硬约束：服务端覆盖 input，模型无权改选。
import { STYLE_LIBRARY, PALETTE_LIBRARY } from "./design-library-data.js";
import { PALETTES } from "./design-catalog.js";

export { STYLE_LIBRARY, PALETTE_LIBRARY };

const styleById = new Map(STYLE_LIBRARY.map((style) => [style.id, style]));
const paletteById = new Map(PALETTE_LIBRARY.map((palette) => [palette.id, palette]));

export const libraryStyle = (id) => styleById.get(String(id || "")) || null;
export const libraryPalette = (id) => paletteById.get(String(id || "")) || null;

// 解析用户偏好 { style_id, palette_id }；任一给了但不在库里返回 { error }。
export function resolvePreferences(preferences) {
  if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) return null;
  const styleId = typeof preferences.style_id === "string" ? preferences.style_id : "";
  const paletteId = typeof preferences.palette_id === "string" ? preferences.palette_id : "";
  if (!styleId && !paletteId) return null;
  const style = styleId ? libraryStyle(styleId) : null;
  const palette = paletteId ? libraryPalette(paletteId) : null;
  if (styleId && !style) return { error: "style_id" };
  if (paletteId && !palette) return { error: "palette_id" };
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
    input.palette_id = palette.id;
    input.color = palette.accent;
  }
  input.preferences = {
    ...(style ? { style_id: style.id } : {}),
    ...(palette ? { palette_id: palette.id } : {}),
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
