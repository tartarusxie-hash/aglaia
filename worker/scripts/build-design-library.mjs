// 从 306 站配方库导出专家模式的风格库与配色库。
// 风格：按 style_id 去重全集，每风格一个代表站且代表站域名不重复
//   （稀有风格先分配，避免其唯一代表被热门风格占走；代表优先核心配方+主风格）。
// 配色：现有 8 套受控调色板 + 从核心配方 visual.color 提取的真实底色/强调色，
//   文字/次要/边框按对比度规则补齐并校验（bg/text 与 bg/muted ≥ 4.5），
//   按模式+色相桶去重。来源站只作标注，不复制其品牌组合。
// 产物 worker/src/design-library-data.js 随仓库提交；配方库更新后重跑本脚本。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RECIPE_LIBRARY } from "../src/recipe-library-data.js";
import { PALETTES, contrastRatio, validPalette } from "../src/design-catalog.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// 风格中英名：优先取站内已有目录 src/lib/recipe-options.ts，缺的在下面补。
const optionsText = readFileSync(join(ROOT, "src/lib/recipe-options.ts"), "utf8");
const LABELS = {};
for (const match of optionsText.matchAll(/\{ value: "([^"]+)", zh: "([^"]+)", en: "([^"]+)" \}/g)) {
  LABELS[match[1]] = { zh: match[2], en: match[3] };
}
Object.assign(LABELS, {
  "continuous-table": { zh: "连续表格", en: "Continuous table" },
  "flat-design": { zh: "扁平设计", en: "Flat design" },
});

// 气质说明（策展文案，按风格 id；搜索关键词一并在此）。
const MOODS = {
  "continuous-table": ["一个外框、分隔线直达外框，编号行列表，黑白反色", "One frame, dividers reaching the edge, numbered rows, black-white inversion", "表格 线框 编号 克制 table grid rows"],
  minimalism: ["克制安静，只留必要信息，靠间距说话", "Quiet and restrained; spacing does the talking", "极简 留白 安静 minimal whitespace"],
  "flat-design": ["无投影无渐变，色块与图标直截了当", "No shadows or gradients; flat colour and icons", "扁平 色块 flat"],
  "swiss-style": ["网格、左对齐、无衬线，秩序即美感", "Grids, left alignment, sans-serif order", "瑞士 网格 秩序 swiss grid"],
  "dark-mode-ui": ["深底界面，内容靠层级与微光区分", "Dark surfaces, hierarchy by subtle elevation", "深色 夜晚 dark night"],
  "bento-grid": ["大小不一的格子拼成信息便当", "Mixed-size cells packed like a bento box", "便当 格子 bento cells"],
  maximalism: ["信息与色彩全开，热闹即吸引力", "Everything turned up: colour and density", "极繁 热闹 maximal"],
  "pop-art": ["高饱和撞色与大字报式表达", "High-saturation clashes and poster energy", "波普 撞色 pop"],
  "kinetic-typography": ["文字本身在动，字阶即视觉", "Type in motion; scale is the visual", "动态字体 大字 kinetic type"],
  scrollytelling: ["滚动推进叙事，章节感强", "Scroll-driven chapters and narrative", "滚动 叙事 scroll story"],
  "flat-illustration": ["扁平插画人物与场景，亲和易懂", "Friendly flat illustration of people and scenes", "插画 亲和 illustration"],
  bauhaus: ["几何原色与功能主义构成", "Primary geometry and functional composition", "包豪斯 几何 bauhaus"],
  "light-academia": ["明亮书卷气，衬线与米白纸面", "Bright scholarly serif on warm paper", "学院 书卷 academia"],
  "material-design": ["卡片、层级与系统化组件规范", "Cards, elevation and systematic components", "material 卡片 系统"],
  "corporate-memphis": ["企业风扁平人物与抽象色块", "Corporate flat figures and abstract shapes", "企业 插画 corporate"],
  "aurora-gradient": ["极光式柔和渐变光晕作氛围", "Soft aurora gradients as atmosphere", "渐变 光晕 gradient aurora"],
  "collage-zine": ["拼贴、撕纸与杂志式错落", "Collage, torn paper, zine layout", "拼贴 杂志 collage zine"],
  brutalism: ["裸露结构、粗边框、反精致", "Exposed structure, thick borders, anti-polish", "粗野 裸露 brutalist"],
  "wabi-sabi": ["不完美之美，留白与自然质感", "Beauty in imperfection and natural texture", "侘寂 自然 wabi"],
  "art-deco": ["几何对称与金色线条的奢华秩序", "Geometric symmetry and gilded luxury", "装饰艺术 奢华 deco"],
  postmodernism: ["戏谑引用与规则打破", "Playful quotation and rule-breaking", "后现代 戏谑 postmodern"],
  cottagecore: ["田园、手作与柔和自然色", "Pastoral, handmade, soft natural tones", "田园 手作 cottage"],
  "arts-and-crafts": ["手工艺质感与装饰纹样", "Craft texture and decorative pattern", "工艺 纹样 craft"],
  claymorphism: ["黏土般圆润柔软的立体块面", "Soft clay-like rounded volumes", "黏土 圆润 clay"],
  "doodle-illustration": ["手绘涂鸦线条，轻松有人味", "Hand-drawn doodle lines with warmth", "涂鸦 手绘 doodle"],
  photorealism: ["照片写实主导，产品即画面", "Photography-led, the product is the picture", "照片 写实 photo"],
  "parallax-scrolling": ["多层视差滚动制造纵深", "Layered parallax depth on scroll", "视差 纵深 parallax"],
  "line-illustration": ["细线描绘，克制而精确", "Fine line drawing, restrained and precise", "线条 线描 line"],
  neubrutalism: ["粗黑边+高饱和色块+硬投影", "Thick black borders, saturated blocks, hard shadows", "新粗野 撞色 neubrutalism"],
  "punk-diy": ["DIY 海报感，粗粝直接", "DIY poster roughness, direct and raw", "朋克 海报 punk"],
  "clay-3d": ["黏土质感 3D 角色与场景", "Clay-textured 3D characters and scenes", "3d 黏土 clay"],
  surrealism: ["梦境逻辑与超现实并置", "Dream logic and surreal juxtaposition", "超现实 梦境 surreal"],
  "apple-hig-style": ["系统级克制，毛玻璃与大圆角", "System-level restraint, blur and large radii", "apple 系统 hig"],
  cyberpunk: ["霓虹、故障与未来都市感", "Neon, glitch and future-city energy", "赛博 霓虹 cyberpunk neon"],
  memphis: ["80 年代几何色块与俏皮图案", "Eighties geometry and playful pattern", "孟菲斯 几何 memphis"],
  "pixel-art": ["像素颗粒与复古游戏感", "Pixel grain and retro game feel", "像素 复古 pixel"],
  glassmorphism: ["毛玻璃层叠与透光边界", "Frosted glass layers and light edges", "玻璃 毛玻璃 glass"],
  gothic: ["暗黑、尖锐与仪式感", "Dark, sharp and ceremonial", "哥特 暗黑 gothic"],
  "retro-futurism": ["复古想象中的未来", "The future as imagined in the past", "复古未来 retro future"],
  "dark-academia": ["深色书卷、古典与忧郁", "Dark scholarly classicism with melancholy", "暗黑学院 古典 academia"],
  mingei: ["民艺日常之美，朴素耐用", "Everyday folk-craft beauty", "民艺 朴素 mingei"],
  "fluent-design": ["亚克力光影与系统流畅感", "Acrylic light and system fluency", "fluent 亚克力"],
  "material-you": ["动态取色与大圆角个性化", "Dynamic colour and personalised large radii", "material you 取色"],
  "retro-web": ["早期网页的直白与链接感", "Early-web directness and link honesty", "复古网页 链接 retro web"],
  skeuomorphism: ["拟物材质与真实隐喻", "Real-material metaphors", "拟物 材质 skeuomorphic"],
  "de-stijl": ["红黄蓝黑白的格子构成", "Red-yellow-blue grid composition", "风格派 格子 mondrian"],
  y2k: ["千禧年铬色与气泡未来感", "Y2K chrome and bubble futurism", "千禧 铬色 y2k chrome"],
  "frutiger-aero": ["水润高光与自然科技感", "Glossy aqua nature-tech", "水润 高光 aero"],
  solarpunk: ["绿色乌托邦与植物科技", "Green utopia and plant technology", "太阳朋克 绿色 solarpunk"],
  impressionism: ["光影笔触与氛围色", "Light, brushwork and atmosphere", "印象派 光影 impressionist"],
  "isometric-illustration": ["等距视角的立体插画", "Isometric 3D illustration", "等距 立体 isometric"],
  "liquid-glass": ["液态玻璃的折射与流动", "Liquid glass refraction and flow", "液态玻璃 liquid glass"],
  futurism: ["速度、斜线与机器美学", "Speed, diagonals and machine aesthetics", "未来 速度 futurism"],
  "chinese-landscape": ["山水留白与东方意境", "Landscape whitespace and eastern mood", "山水 东方 留白"],
  "art-nouveau": ["曲线藤蔓与装饰性线条", "Curving vines and decorative lines", "新艺术 曲线 nouveau"],
  "ukiyo-e": ["浮世绘版画线条与平涂", "Woodblock lines and flat colour", "浮世绘 版画 ukiyo"],
  "ugly-design": ["反精致的直白可用", "Anti-polish directness that just works", "反精致 直白 ugly"],
};
const moodOf = (id) => MOODS[id] || ["从配方库收录的真实风格", "A real style from the recipe library", ""];

// ---------- 风格库 ----------
const byStyle = new Map();
for (const recipe of RECIPE_LIBRARY) {
  for (const style of recipe.styles || []) {
    if (!byStyle.has(style)) byStyle.set(style, []);
    byStyle.get(style).push(recipe);
  }
}
const usedDomains = new Set();
const styleLibrary = [];
for (const [style, list] of [...byStyle.entries()].sort((a, b) => a[1].length - b[1].length)) {
  const candidates = [...list].sort((a, b) =>
    ((b.tier === "core") - (a.tier === "core")) ||
    ((b.styles[0] === style) - (a.styles[0] === style)) ||
    a.entry - b.entry);
  const rep = candidates.find((recipe) => !usedDomains.has(recipe.domain));
  if (!rep) continue;
  usedDomains.add(rep.domain);
  const label = LABELS[style] || { zh: style, en: style };
  const [moodZh, moodEn, keywords] = moodOf(style);
  styleLibrary.push({
    id: style,
    zh: label.zh,
    en: label.en,
    mood_zh: moodZh,
    mood_en: moodEn,
    keywords: `${style} ${label.zh} ${label.en} ${keywords} ${rep.site} ${rep.industry}`.toLowerCase(),
    count: list.length,
    representative: { site: rep.site, url: `https://${rep.domain}`, entry: rep.entry },
  });
}
styleLibrary.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

// ---------- 配色库 ----------
const hexesOf = (text) => [...String(text).matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toLowerCase());
const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const saturation = (hex) => { const p = rgb(hex).map((v) => v / 255); return Math.max(...p) - Math.min(...p); };
const blend = (a, b, t) => `#${rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
function hueOf(hex) {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return 0;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return ((h * 60) + 360) % 360;
}
const HUES = [
  [15, "朱红", "vermillion"], [45, "琥珀", "amber"], [70, "柠檬黄", "lemon"],
  [110, "嫩绿", "sprout green"], [155, "青绿", "teal green"], [195, "湖蓝", "lake blue"],
  [235, "靛蓝", "indigo"], [275, "紫罗兰", "violet"], [320, "品红", "magenta"],
  [361, "绯红", "crimson"],
];
const hueName = (hex) => HUES.find(([limit]) => hueOf(hex) < limit) || HUES[HUES.length - 1];

function derivePalette(background, accent) {
  const dark = contrastRatio(background, "#000000") < 2.2;
  const text = dark ? blend("#ffffff", accent, 0.06) : blend("#111111", accent, 0.1);
  let t = 0.42;
  let muted = blend(text, background, t);
  while (contrastRatio(background, muted) < 4.5 && t > 0) { t -= 0.04; muted = blend(text, background, t); }
  return { background, text, muted, accent, border: blend(background, text, 0.16), mode: dark ? "dark" : "light" };
}

const SEMANTIC = new Set(["background", "bg", "canvas", "paper", "base", "shell", "page_bg", "light_section", "light_ground", "page", "surface", "card", "ink", "text", "accent", "link_blue", "link", "brand", "secondary_text", "secondary", "muted", "hairline", "border", "dark_section", "dark"]);
function semanticColors(recipe) {
  let parsed;
  try { parsed = JSON.parse(recipe.visual?.color || ""); } catch { return null; }
  const byKey = {};
  const walk = (node, key) => {
    if (typeof node === "string") {
      const found = hexesOf(node);
      if (found.length && !(key in byKey)) byKey[key] = found[0];
    } else if (Array.isArray(node)) node.forEach((item) => walk(item, key));
    else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        if (k === "role" || k === "precision") continue;
        walk(v, SEMANTIC.has(k) ? k : (node.role === "primary" ? "text" : node.role === "secondary" ? "secondary" : key));
      }
    }
  };
  walk(parsed, "root");
  const pick = (keys) => { for (const k of keys) if (byKey[k]) return byKey[k]; return null; };
  const background = pick(["background", "bg", "canvas", "paper", "base", "shell", "page_bg", "light_ground", "page", "light_section", "surface", "card", "dark_section", "dark"]);
  const accent = pick(["accent", "link_blue", "link", "brand"]);
  if (!background || !accent || background === accent) return null;
  const palette = derivePalette(background, accent);
  const text = pick(["ink", "text"]);
  if (text && contrastRatio(background, text) >= 4.5) palette.text = text;
  const muted = pick(["secondary_text", "secondary", "muted"]);
  if (muted && contrastRatio(background, muted) >= 4.5) palette.muted = muted;
  const border = pick(["hairline", "border"]);
  if (border) palette.border = border;
  return validPalette(palette) ? palette : null;
}

function scannedColors(recipe) {
  const all = [...new Set(hexesOf(recipe.visual?.color || ""))];
  const backgrounds = all.filter((h) => saturation(h) < 0.18 && (contrastRatio(h, "#000000") > 12 || contrastRatio(h, "#000000") < 1.6));
  const accents = all.filter((h) => saturation(h) > 0.28).sort((a, b) => saturation(b) - saturation(a));
  if (!backgrounds.length || !accents.length) return null;
  const background = backgrounds.sort((a, b) => Math.abs(contrastRatio(b, "#000000") - 10) - Math.abs(contrastRatio(a, "#000000") - 10))[0];
  const palette = derivePalette(background, accents[0]);
  return validPalette(palette) ? palette : null;
}

const paletteLibrary = Object.entries(PALETTES).map(([id, palette]) => ({
  id, name_zh: palette.name, name_en: palette.name, mode: palette.mode,
  hue: Math.round(hueOf(palette.accent)), source_site: null, source_entry: null,
  background: palette.background, text: palette.text, muted: palette.muted, accent: palette.accent, border: palette.border,
}));
const seenExact = new Set(paletteLibrary.map((p) => `${p.background}|${p.accent}`));
const seenBucket = new Set(paletteLibrary.map((p) => `${p.mode}|${Math.floor(hueOf(p.accent) / 24)}|${contrastRatio(p.background, "#000000") > 12 ? "paper" : "deep"}`));
const extracted = [];
for (const recipe of RECIPE_LIBRARY.filter((item) => item.tier === "core")) {
  const semantic = semanticColors(recipe);
  const palette = semantic || scannedColors(recipe);
  if (palette) extracted.push({ recipe, palette, quality: semantic ? 0 : 1 });
}
extracted.sort((a, b) => a.quality - b.quality || a.recipe.entry - b.recipe.entry);
for (const { recipe, palette } of extracted) {
  const exact = `${palette.background}|${palette.accent}`;
  const bucket = `${palette.mode}|${Math.floor(hueOf(palette.accent) / 24)}|${contrastRatio(palette.background, "#000000") > 12 ? "paper" : "deep"}`;
  if (seenExact.has(exact) || seenBucket.has(bucket)) continue;
  seenExact.add(exact); seenBucket.add(bucket);
  const [, hueZh, hueEn] = hueName(palette.accent);
  let groundZh = palette.mode === "dark" ? "深夜" : contrastRatio(palette.background, "#000000") > 16 ? "纸白" : "暖纸";
  let groundEn = palette.mode === "dark" ? "Midnight" : contrastRatio(palette.background, "#000000") > 16 ? "Paper white" : "Warm paper";
  if (paletteLibrary.some((item) => item.name_zh === `${groundZh}${hueZh}`)) {
    groundZh = palette.background === "#000000" ? "纯黑" : palette.mode === "dark" ? "墨色" : "米白";
    groundEn = palette.background === "#000000" ? "Pure black" : palette.mode === "dark" ? "Ink" : "Cream";
  }
  paletteLibrary.push({
    id: `lib-${recipe.entry}`,
    name_zh: `${groundZh}${hueZh}`,
    name_en: `${groundEn} ${hueEn}`,
    mode: palette.mode,
    hue: Math.round(hueOf(palette.accent)),
    source_site: recipe.site,
    source_entry: recipe.entry,
    background: palette.background, text: palette.text, muted: palette.muted, accent: palette.accent, border: palette.border,
  });
}

const body = `// 由 worker/scripts/build-design-library.mjs 从 306 站配方库生成，请勿手改。
// 风格 ${styleLibrary.length} 种（去重、代表站不重复）；配色 ${paletteLibrary.length} 套（受控 8 套 + 配方提取校验）。
export const STYLE_LIBRARY = ${JSON.stringify(styleLibrary)};
export const PALETTE_LIBRARY = ${JSON.stringify(paletteLibrary)};
`;
writeFileSync(join(ROOT, "worker/src/design-library-data.js"), body);
console.log(`design-library-data.js: ${styleLibrary.length} styles, ${paletteLibrary.length} palettes (${paletteLibrary.filter((p) => p.mode === "dark").length} dark), ${(body.length / 1024).toFixed(0)} KiB`);
