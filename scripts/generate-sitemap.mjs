import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = "dist";
const base = "https://aglaia.design";
const urls = [];

function walk(directory) {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name.endsWith(".html")) urls.push(path);
  }
}
walk(root);

const entries = urls.flatMap((file) => {
  const html = readFileSync(file, "utf8");
  if (/name="robots"\s+content="[^"]*noindex/i.test(html) || file.endsWith(join("dist", "404.html"))) return [];
  const canonical = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i)?.[1];
  if (canonical) return [{ loc: canonical.replace(/&amp;/g, "&") }];
  const route = relative(root, file).split(sep).join("/").replace(/index\.html$/, "").replace(/\.html$/, "");
  return [{ loc: `${base}/${route}` }];
}).sort((a, b) => a.loc.localeCompare(b.loc));

const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.map(({ loc }) => `  <url><loc>${loc}</loc></url>`).join("\n")}\n</urlset>\n`;
writeFileSync(join(root, "sitemap.xml"), xml);
console.log(`sitemap: ${entries.length} canonical URLs`);
