// 智能路径只能从受控目录挑选风格与完整配色；任意 HEX 不进入默认路径。
export const STYLE_CATALOG = {
  minimalism: "极简主义",
  "swiss-style": "瑞士国际主义",
  "apple-hig-style": "Apple HIG 风格",
  "dark-mode-ui": "深色界面",
  "bento-grid": "Bento 网格",
  glassmorphism: "玻璃拟态",
  bauhaus: "包豪斯",
  "art-deco": "装饰艺术",
  brutalism: "粗野主义",
  neubrutalism: "新粗野主义",
  "chinese-landscape": "中国山水",
  "collage-zine": "拼贴杂志",
  "dark-academia": "暗黑学院",
  "light-academia": "明亮学院",
  "flat-design": "扁平设计",
  "line-illustration": "线性插画",
  futurism: "未来主义",
  "retro-futurism": "复古未来主义",
  "kinetic-typography": "动态字体",
  "material-design": "Material Design",
  maximalism: "极繁主义",
  memphis: "孟菲斯",
  mingei: "民艺",
  scrollytelling: "滚动叙事",
  "pop-art": "波普艺术",
  postmodernism: "后现代主义",
  solarpunk: "太阳朋克",
  "wabi-sabi": "侘寂",
};

export const MOODS = {
  calm: { name: "冷静专业", styles: ["dark-mode-ui", "swiss-style", "minimalism", "apple-hig-style", "material-design"] },
  warm: { name: "温暖亲和", styles: ["mingei", "wabi-sabi", "light-academia", "line-illustration", "chinese-landscape"] },
  minimal: { name: "极简高端", styles: ["minimalism", "swiss-style", "apple-hig-style", "art-deco", "dark-academia"] },
  playful: { name: "年轻活泼", styles: ["memphis", "pop-art", "flat-design", "bauhaus", "neubrutalism"] },
  experimental: { name: "大胆实验", styles: ["brutalism", "maximalism", "postmodernism", "collage-zine", "kinetic-typography", "futurism", "retro-futurism", "solarpunk"] },
};

export const PALETTES = {
  "linear-dark": { name: "工程师深夜", mode: "dark", background: "#08090a", text: "#f7f8f8", muted: "#8a8f98", accent: "#5e6ad2", border: "#2a2c31" },
  "warm-natural": { name: "自然暖纸", mode: "light", background: "#f7f2e9", text: "#28231d", muted: "#6b6257", accent: "#a34a2a", border: "#d8cbb9" },
  "minimal-paper": { name: "克制纸白", mode: "light", background: "#f7f7f5", text: "#171715", muted: "#62625c", accent: "#315c4c", border: "#d7d7d0" },
  "young-pop": { name: "明快莓果", mode: "light", background: "#fff8e7", text: "#221c35", muted: "#655c72", accent: "#c13070", border: "#e5d5bc" },
  "bold-night": { name: "夜幕亮粉", mode: "dark", background: "#0b0b10", text: "#f5f3ff", muted: "#9993aa", accent: "#e44c9a", border: "#302c3d" },
  "cool-light": { name: "清晰雾蓝", mode: "light", background: "#f3f6f8", text: "#17232d", muted: "#5d6b75", accent: "#245f91", border: "#ced8df" },
  "forest-light": { name: "植物青绿", mode: "light", background: "#f2f5ed", text: "#1c2921", muted: "#5e6c61", accent: "#327052", border: "#ccd6c7" },
  "ink-light": { name: "编辑墨黑", mode: "light", background: "#f4f1eb", text: "#1e1d1a", muted: "#65615a", accent: "#8f382b", border: "#d5cec2" },
};

function luminance(hex) {
  const values = hex.slice(1).match(/.{2}/g).map((value) => Number.parseInt(value, 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}

export function contrastRatio(a, b) {
  const left = luminance(a); const right = luminance(b);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

export function validPalette(palette) {
  const roles = ["background", "text", "muted", "accent", "border"];
  if (!palette || roles.some((role) => !/^#[0-9a-f]{6}$/i.test(palette[role] || ""))) return false;
  return contrastRatio(palette.background, palette.text) >= 4.5 && contrastRatio(palette.background, palette.muted) >= 4.5;
}

for (const palette of Object.values(PALETTES)) {
  if (!validPalette(palette)) throw new Error(`invalid_design_palette:${palette.name}`);
}

export function styleAllowed(style) {
  return Object.prototype.hasOwnProperty.call(STYLE_CATALOG, style);
}

export function catalogPrompt() {
  return `可用风格 ID：${Object.keys(STYLE_CATALOG).join(", ")}。\n可用调色板 ID：${Object.keys(PALETTES).join(", ")}。\n风格气质映射：${Object.entries(MOODS).map(([id, mood]) => `${id}=${mood.name}:${mood.styles.join("/")}`).join("；")}。`;
}
