import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

const root = process.cwd();
const pages = join(root, "src/pages");
const archive = join(root, "legacy-pages");
const keep = new Set([
  "index.astro", "connect.astro", "pick.astro", "account.astro", "privacy.astro", "terms.astro", "404.astro", "[...legacy].astro",
  "en/index.astro", "en/connect.astro", "en/pick.astro", "en/account.astro", "en/privacy.astro", "en/terms.astro",
]);
const keepRoutes = new Set(["", "connect", "pick", "account", "privacy", "terms", "en", "en/connect", "en/pick", "en/account", "en/privacy", "en/terms"]);

function walk(directory, extension, target = []) {
  if (!existsSync(directory)) return target;
  for (const entry of readdirSync(directory)) {
    const file = join(directory, entry);
    if (statSync(file).isDirectory()) walk(file, extension, target);
    else if (file.endsWith(extension)) target.push(file);
  }
  return target;
}

const routeSet = new Set();
for (const file of walk(join(root, "dist"), "index.html")) {
  const route = relative(join(root, "dist"), file).split(sep).join("/").replace(/(^|\/)index\.html$/, "").replace(/\/$/, "");
  if (!keepRoutes.has(route)) routeSet.add(route);
}
const routes = [...routeSet].sort();
writeFileSync(join(root, "src/lib/legacy-routes.json"), JSON.stringify(routes, null, 2) + "\n");

let moved = 0;
for (const file of walk(pages, ".astro")) {
  const route = relative(pages, file).split(sep).join("/");
  if (keep.has(route)) continue;
  const destination = join(archive, route);
  mkdirSync(dirname(destination), { recursive: true });
  if (existsSync(destination)) throw new Error(`Archive destination already exists: ${destination}`);
  renameSync(file, destination);
  moved++;
}
console.log(`Retired ${moved} page source files; recorded ${routes.length} legacy URLs.`);
