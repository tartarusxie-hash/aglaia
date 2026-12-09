import type { APIRoute } from "astro";
import { allItems } from "../lib/content";
import { itemHref } from "../lib/links";

// 预览与生产共用同一份内容索引；生产构建后由 finalize 补充 token-set。
export const GET: APIRoute = () => {
  const items = allItems
    .filter((item) => item.status === "published" || item.status === "stale")
    .map((item) => ({
      id: item.id,
      kind: item.kind,
      name_zh: item.name_zh || item.name_en || item.id,
      name_en: item.name_en || item.id,
      summary_zh: item.summary_zh || "",
      description: item.description || "",
      keywords: [
        ...(item.keywords || []),
        item.function || "",
        item.function_group || "",
      ].filter(Boolean),
      path: itemHref("zh", item),
    }));

  return new Response(JSON.stringify(items), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
