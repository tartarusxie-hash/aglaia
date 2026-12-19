// 可移植下载：不依赖签名 URL，不把任何服务端配置写入文件。
import { strToU8, zipSync } from "fflate";
import { getObjectStore } from "./object-storage.js";

function base64(bytes) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 0x8000) value += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(value);
}

function safeName(input, extension) {
  const raw = typeof input.brand === "string" ? input.brand : "aglaia-site";
  const name = raw.normalize("NFKC").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "-").replace(/^\.+/, "").trim().slice(0, 70) || "aglaia-site";
  return `${name}-v${input.version || 1}.${extension}`;
}

async function linkedImages(env, generationId) {
  const { results } = await env.DB.prepare("SELECT a.* FROM studio_assets a JOIN generation_assets g ON g.asset_id = a.id WHERE g.generation_id = ? AND a.kind = 'image' ORDER BY a.position, a.created_at").bind(generationId).all();
  return results || [];
}

async function portableHtml(env, row, images, inline) {
  const store = getObjectStore(env);
  let siteFiles = {};
  try { siteFiles = JSON.parse(row.pages_json || "{}").files || {}; } catch {}
  if (!Object.keys(siteFiles).length) siteFiles = { "index.html": row.html };
  let html = siteFiles["index.html"] || row.html;
  const files = {};
  for (const image of images) {
    if (!store) throw new Error("download_storage_unavailable");
    const object = await store.get(image.r2_key);
    if (!object) throw new Error("download_asset_missing");
    const bytes = new Uint8Array(await object.arrayBuffer());
    const extension = String(image.extension || "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "bin";
    const path = `assets/${image.id}.${extension}`;
    const replacement = inline ? `data:${image.mime || "application/octet-stream"};base64,${base64(bytes)}` : path;
    html = html.replaceAll(`asset://${image.id}`, replacement);
    for (const path of Object.keys(siteFiles)) {
      siteFiles[path] = siteFiles[path].replaceAll(`asset://${image.id}`, replacement);
    }
    if (!inline) files[path] = bytes;
  }
  if (html.includes("asset://") || Object.values(siteFiles).some((body) => body.includes("asset://"))) throw new Error("download_asset_missing");
  return { html, files, siteFiles };
}

export async function downloadGeneration(env, row, format) {
  let input = {}; let direction = {};
  try { input = JSON.parse(row.input_json || "{}"); } catch {}
  try { direction = JSON.parse(row.direction_json || "{}"); } catch {}
  const images = await linkedImages(env, row.id);
  const inline = format === "html";
  const { html, files, siteFiles } = await portableHtml(env, row, images, inline);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO generation_downloads (id, generation_id, user_id, created_at) VALUES (?, ?, ?, ?)")
    .bind(`dln_${crypto.randomUUID()}`, row.id, row.user_id, now).run();
  const downloadInput = { ...input, version: Number(row.version) || 1 };
  if (inline) {
    const bytes = strToU8(html);
    if (bytes.byteLength > 15 * 1024 * 1024) throw new Error("download_html_too_large");
    return new Response(bytes, { headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName(downloadInput, "html"))}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  }
  const brief = JSON.stringify({ input, direction, version: Number(row.version) || 1, parent_id: row.parent_id || null }, null, 2);
  const versionText = `Aglaia website export\nVersion: ${Number(row.version) || 1}\nGeneration: ${row.id}\nOpen index.html in a browser. Assets are stored locally in assets/.\n`;
  const siteEntries = Object.fromEntries(Object.entries(siteFiles).map(([path, body]) => [path, strToU8(path === "index.html" ? html : body)]));
  const archive = zipSync({ ...siteEntries, ...files, "brief.json": strToU8(brief), "VERSION.txt": strToU8(versionText) }, { level: 6 });
  return new Response(archive, { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName(downloadInput, "zip"))}`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  } });
}
