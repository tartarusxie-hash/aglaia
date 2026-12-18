import { lp, type Lang } from "./i18n";
import { REFERENCES as SHARED_REFERENCES } from "../../shared/references.mjs";

export interface ReferenceEntry {
  id: string;
  group: "luxury" | "system";
  name: string;
  core: boolean;
  industries: string[];
  styles: string[];
  industry: { zh: string; en: string };
  style: { zh: string; en: string };
  lesson: { zh: string; en: string };
}

// 首页与 MCP 共用公开的十二条策展摘要，不声称它们是完整整站深拆。
export const REFERENCES = SHARED_REFERENCES as ReferenceEntry[];

export const referenceById = (id: string) => REFERENCES.find((item) => item.id === id);
export const referenceHref = (lang: Lang, id: string) => lp(lang, `/references/${id}`);
export const referenceText = (item: ReferenceEntry, lang: Lang, key: "industry" | "style" | "lesson") => item[key][lang];

export const variablePrompt = (lang: Lang) => lang === "en"
  ? `Design a {{page_type}} for {{brand_name}} in the {{industry}} industry.\nUse the extracted principles: {{design_principles}}.\nAdapt the layout to our actual content: {{content_inventory}}.\nBrand constraints: {{brand_constraints}}.\n\ndo_not_copy:\n- Do not copy the reference site's layout, text, images, logo or brand assets.\n- Do not imitate its protected visual expression or imply affiliation.\n- Use the underlying design principles only; create an original composition.`
  : `为 {{brand_name}} 设计一个 {{industry}} 行业的 {{page_type}}。\n采用已提炼的设计规律：{{design_principles}}。\n根据真实内容调整结构：{{content_inventory}}。\n品牌约束：{{brand_constraints}}。\n\ndo_not_copy:\n- 不复制参考站的布局、文案、图片、Logo 或品牌资产。\n- 不模仿其受保护的视觉表达，不暗示任何授权或关联。\n- 只使用底层设计规律，重新组织原创版面。`;
