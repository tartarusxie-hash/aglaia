// 工作台私有素材：上传、格式识别、正文提取、签名图片与生命周期。
// 原件与提取文本只写入私有对象存储的 studio/ 前缀；公开 /media/* 路由会拒绝此前缀。
import { unzipSync, strFromU8 } from "fflate";
import { rateLimited } from "./security.js";
import { getObjectStore, studioStorageAvailable } from "./object-storage.js";

export const ASSET_LIMITS = Object.freeze({
  maxImages: 20,
  maxDocuments: 10,
  maxImageBytes: 25 * 1024 * 1024,
  maxDocumentBytes: 100 * 1024 * 1024,
  maxTotalBytes: 300 * 1024 * 1024,
  maxParseBytes: 20 * 1024 * 1024,
  maxExtractedCharacters: 250_000,
  maxPromptCharacters: 60_000,
});
const DRAFT_TTL_SECONDS = 24 * 3600;
const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif", "svg", "bmp", "tif", "tiff", "heic", "heif"]);
const DOCUMENT_EXTENSIONS = new Set(["docx", "pptx", "xlsx", "pdf", "txt", "md", "markdown", "csv", "tsv", "json", "html", "htm", "xml", "rtf", "odt", "ods", "odp", "epub", "doc", "ppt", "xls", "pages", "key", "numbers"]);
const ZIP_EXTENSIONS = new Set(["docx", "pptx", "xlsx", "odt", "ods", "odp", "epub", "pages", "key", "numbers"]);
const PLAIN_EXTENSIONS = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "html", "htm", "xml", "rtf"]);
const LEGACY_EXTENSIONS = new Set(["doc", "ppt", "xls", "pages", "key", "numbers"]);
const MIME_BY_EXTENSION = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif", svg: "image/svg+xml", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", heic: "image/heic", heif: "image/heif",
  pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  doc: "application/msword", ppt: "application/vnd.ms-powerpoint", xls: "application/vnd.ms-excel", txt: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values", json: "application/json", html: "text/html", htm: "text/html", xml: "application/xml", rtf: "application/rtf",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation", epub: "application/epub+zip", pages: "application/vnd.apple.pages", key: "application/vnd.apple.keynote", numbers: "application/vnd.apple.numbers",
};
const IMAGE_PURPOSES = new Set(["auto", "logo", "product", "team", "case", "background", "reference"]);
const ID_RE = /^ast_[A-Za-z0-9-]+$/;
const textEncoder = new TextEncoder();

function clean(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function safeFilename(value) {
  const name = clean(value, 180).replace(/[\\/\u0000-\u001f\u007f]/g, "_");
  return name || "untitled";
}

function extensionOf(filename) {
  const parts = filename.toLowerCase().split(".");
  return parts.length > 1 ? parts.pop() : "";
}

function bytesToBase64(bytes) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 0x8000) value += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlToBytes(value) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function assetSecret(env) {
  const secret = env.ASSET_URL_SECRET || env.LLM_CONFIG_ENCRYPTION_KEY;
  if (!secret) throw new Error("missing_asset_url_secret");
  return crypto.subtle.importKey("raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signatureFor(env, id, expires, variant) {
  const data = textEncoder.encode(`${id}.${expires}.${variant}`);
  return bytesToBase64(new Uint8Array(await crypto.subtle.sign("HMAC", await assetSecret(env), data)));
}

export async function signedAssetUrl(env, row, variant = "original", ttlSeconds = 3600) {
  const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
  const signature = await signatureFor(env, row.id, expires, variant);
  return `/studio-media/${row.id}?expires=${expires}&signature=${encodeURIComponent(signature)}${variant === "preview" ? "&preview=1" : ""}`;
}

function timingSafeEqual(a, b) {
  const left = textEncoder.encode(a);
  const right = textEncoder.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export async function serveStudioAsset(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  if (!env.DB) return new Response("Not Found", { status: 404 });
  const store = getObjectStore(env);
  if (!store) return new Response("Not Found", { status: 404 });
  const url = new URL(request.url);
  const id = url.pathname.slice("/studio-media/".length);
  const expires = Number(url.searchParams.get("expires"));
  const signature = url.searchParams.get("signature") || "";
  const variant = url.searchParams.get("preview") === "1" ? "preview" : "original";
  if (!ID_RE.test(id) || !Number.isInteger(expires) || expires < Math.floor(Date.now() / 1000) || expires > Math.floor(Date.now() / 1000) + 86400 || !signature) return new Response("Not Found", { status: 404 });
  let expected;
  try { expected = await signatureFor(env, id, expires, variant); } catch { return new Response("Not Found", { status: 404 }); }
  if (!timingSafeEqual(signature, expected)) return new Response("Not Found", { status: 404 });
  const row = await env.DB.prepare("SELECT id, kind, filename, mime, r2_key, preview_key FROM studio_assets WHERE id = ?").bind(id).first();
  if (!row || row.kind !== "image") return new Response("Not Found", { status: 404 });
  const key = variant === "preview" && row.preview_key ? row.preview_key : row.r2_key;
  const object = await store.get(key);
  if (!object) return new Response("Not Found", { status: 404 });
  const headers = new Headers({
    "Content-Type": row.mime || "application/octet-stream",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
    "Cache-Control": "private, max-age=300",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    Vary: "Cookie",
  });
  if (object.etag) headers.set("ETag", object.etag);
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}

function startsWithBytes(bytes, values) {
  return values.every((value, index) => bytes[index] === value);
}

function detectImageMime(bytes, extension) {
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && strFromU8(bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  if (startsWithBytes(bytes, [0x42, 0x4d])) return "image/bmp";
  if (startsWithBytes(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWithBytes(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return "image/tiff";
  const prefix = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart().toLowerCase();
  if (extension === "svg" && (prefix.startsWith("<svg") || (prefix.startsWith("<?xml") && prefix.includes("<svg")))) return "image/svg+xml";
  if (strFromU8(bytes.subarray(4, 8)) === "ftyp") {
    const brand = strFromU8(bytes.subarray(8, 12)).toLowerCase();
    if (["avif", "avis"].includes(brand)) return "image/avif";
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"].includes(brand)) return extension === "heif" ? "image/heif" : "image/heic";
  }
  return "";
}

function decodeEntities(value) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16) || 32);
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10) || 32);
    return named[entity.toLowerCase()] || match;
  });
}

function xmlText(xml) {
  return decodeEntities(xml
    .replace(/<(?:w:tab|a:tab)[^>]*\/?>/g, "\t")
    .replace(/<(?:w:br|a:br)[^>]*\/?>/g, "\n")
    .replace(/<\/(?:w:p|a:p|text:p|text:h|p|div|h[1-6]|li|tr)>/g, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[\t ]+/g, " ")
    .replace(/ *\n+ */g, "\n")
    .trim();
}

function safeZipEntries(bytes, matcher) {
  let count = 0;
  let expanded = 0;
  return unzipSync(bytes, {
    filter(file) {
      if (!matcher(file.name) || count >= 300 || ![0, 8].includes(file.compression)) return false;
      if (!Number.isFinite(file.originalSize) || file.originalSize < 0 || file.originalSize > 12 * 1024 * 1024) return false;
      if (expanded + file.originalSize > 50 * 1024 * 1024) return false;
      count++; expanded += file.originalSize;
      return true;
    },
  });
}

function zipText(entries, path) {
  return entries[path] ? strFromU8(entries[path]) : "";
}

function numericPaths(paths, expression) {
  return paths.filter((path) => expression.test(path)).sort((a, b) => {
    const left = Number(a.match(/(\d+)(?!.*\d)/)?.[1] || 0);
    const right = Number(b.match(/(\d+)(?!.*\d)/)?.[1] || 0);
    return left - right || a.localeCompare(b);
  });
}

function parseOfficeZip(bytes, extension) {
  if (["pages", "key", "numbers"].includes(extension)) return { text: "", pages: 0, unsupported: true };
  if (["odt", "ods", "odp"].includes(extension)) {
    const entries = safeZipEntries(bytes, (name) => name === "content.xml");
    const xml = zipText(entries, "content.xml");
    if (!xml) throw new Error("document_content_missing");
    return { text: xmlText(xml), pages: 0 };
  }
  if (extension === "epub") {
    const entries = safeZipEntries(bytes, (name) => /\.x?html?$/i.test(name));
    const paths = Object.keys(entries).sort();
    if (!paths.length) throw new Error("document_content_missing");
    return { text: paths.map((path) => `## ${path}\n${xmlText(strFromU8(entries[path]))}`).join("\n\n"), pages: paths.length };
  }
  if (extension === "docx") {
    const entries = safeZipEntries(bytes, (name) => name === "word/document.xml");
    const xml = zipText(entries, "word/document.xml");
    if (!xml) throw new Error("document_content_missing");
    return { text: xmlText(xml), pages: 0 };
  }
  if (extension === "pptx") {
    const entries = safeZipEntries(bytes, (name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name));
    const paths = numericPaths(Object.keys(entries), /^ppt\/slides\/slide\d+\.xml$/i);
    if (!paths.length) throw new Error("document_content_missing");
    return { text: paths.map((path, index) => `## 第 ${index + 1} 张幻灯片\n${xmlText(strFromU8(entries[path]))}`).join("\n\n"), pages: paths.length };
  }
  if (extension === "xlsx") {
    const entries = safeZipEntries(bytes, (name) => name === "xl/sharedStrings.xml" || name === "xl/workbook.xml" || /^xl\/worksheets\/sheet\d+\.xml$/i.test(name));
    const sharedXml = zipText(entries, "xl/sharedStrings.xml");
    const shared = [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)].map((match) => xmlText(match[1]));
    const paths = numericPaths(Object.keys(entries), /^xl\/worksheets\/sheet\d+\.xml$/i);
    if (!paths.length) throw new Error("document_content_missing");
    const sheets = paths.map((path, index) => {
      const xml = strFromU8(entries[path]);
      const rows = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)].slice(0, 2000).map((row) => {
        return [...row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)].map((cell) => {
          const type = cell[1].match(/\bt=["']([^"']+)/i)?.[1] || "";
          const raw = cell[2].match(/<v[^>]*>([\s\S]*?)<\/v>/i)?.[1] || cell[2].match(/<is[^>]*>([\s\S]*?)<\/is>/i)?.[1] || "";
          if (type === "s") return shared[Number(decodeEntities(raw))] || "";
          if (type === "inlineStr") return xmlText(raw);
          return decodeEntities(raw).trim();
        }).join("\t");
      }).filter(Boolean).join("\n");
      return `## 工作表 ${index + 1}\n${rows}`;
    });
    return { text: sheets.join("\n\n"), pages: paths.length };
  }
  throw new Error("unsupported_document");
}

function decodePlain(bytes, extension) {
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = new Uint8Array(bytes.subarray(2));
    for (let i = 0; i + 1 < swapped.length; i += 2) [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
    text = new TextDecoder("utf-16le").decode(swapped);
  } else text = new TextDecoder("utf-8").decode(bytes);
  if (["html", "htm", "xml"].includes(extension)) return xmlText(text.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi, ""));
  if (extension === "rtf") {
    return text.replace(/\\'[0-9a-f]{2}/gi, " ").replace(/\\u(-?\d+)\s?/g, (_, code) => String.fromCharCode(Number(code) < 0 ? Number(code) + 65536 : Number(code))).replace(/\\par[d]?|\\line/g, "\n").replace(/\\[a-z]+-?\d*\s?|[{}]/gi, " ").replace(/[\t ]+/g, " ").trim();
  }
  return text.replace(/^\uFEFF/, "").trim();
}

async function parseDocument(bytes, extension) {
  if (LEGACY_EXTENSIONS.has(extension) && !ZIP_EXTENSIONS.has(extension)) return { text: "", pages: 0, unsupported: true };
  if (extension === "pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const result = await extractText(pdf, { mergePages: true });
    return { text: String(result.text || "").trim(), pages: Number(result.totalPages) || 0 };
  }
  if (ZIP_EXTENSIONS.has(extension)) return parseOfficeZip(bytes, extension);
  if (PLAIN_EXTENSIONS.has(extension)) return { text: decodePlain(bytes, extension), pages: 0 };
  return { text: "", pages: 0, unsupported: true };
}

function validateDocumentBytes(bytes, extension) {
  if (extension === "pdf" && strFromU8(bytes.subarray(0, 5)) !== "%PDF-") return "文件头与 PDF 格式不符";
  if (ZIP_EXTENSIONS.has(extension) && !startsWithBytes(bytes, [0x50, 0x4b])) return "文件头与 ZIP 办公文档格式不符";
  if (["doc", "ppt", "xls"].includes(extension) && !startsWithBytes(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "文件头与旧版 Office 文档格式不符";
  if (extension === "rtf" && !strFromU8(bytes.subarray(0, 5)).startsWith("{\\rtf")) return "文件头与 RTF 格式不符";
  return "";
}

async function assetDto(env, row) {
  return {
    id: row.id, kind: row.kind, filename: row.filename, extension: row.extension, mime: row.mime, size: Number(row.size_bytes) || 0,
    status: row.status, parse_status: row.parse_status, text_chars: Number(row.text_chars) || 0, page_count: Number(row.page_count) || 0,
    note: row.note || "", purpose: row.purpose || "auto", position: Number(row.position) || 0, error: row.error_message || "",
    url: row.kind === "image" && row.status === "ready" ? await signedAssetUrl(env, row) : "",
    created_at: new Date(row.created_at * 1000).toISOString(),
  };
}

async function ownedAsset(env, session, id) {
  if (!ID_RE.test(id)) return null;
  return env.DB.prepare("SELECT * FROM studio_assets WHERE id = ? AND user_id = ?").bind(id, session.userId).first();
}

async function deleteAssetObjects(env, row) {
  const store = getObjectStore(env);
  if (!store || !row) return;
  const keys = [row.r2_key, row.preview_key, row.text_key].filter(Boolean);
  await Promise.all(keys.map((key) => store.delete(key)));
}

export async function removeAsset(env, row) {
  await env.DB.prepare("DELETE FROM draft_assets WHERE asset_id = ?").bind(row.id).run();
  await env.DB.prepare("DELETE FROM generation_assets WHERE asset_id = ?").bind(row.id).run();
  await env.DB.prepare("DELETE FROM studio_assets WHERE id = ?").bind(row.id).run();
  await deleteAssetObjects(env, row);
}

export async function assetsForGeneration(env, userId, ids) {
  if (!Array.isArray(ids) || ids.length > 30 || ids.some((id) => typeof id !== "string" || !ID_RE.test(id)) || new Set(ids).size !== ids.length) return { error: "素材列表格式不正确" };
  const assets = [];
  for (const id of ids) {
    const row = await env.DB.prepare("SELECT * FROM studio_assets WHERE id = ? AND user_id = ?").bind(id, userId).first();
    if (!row) return { error: "素材不存在或不属于当前账号" };
    if (row.status !== "ready" || ["pending", "failed"].includes(row.parse_status)) return { error: `素材「${row.filename}」尚未处理完成，请重试或移除` };
    assets.push(row);
  }
  return { assets };
}

export async function buildAssetPrompt(env, assets) {
  if (!assets.length) return { prompt: "", includedCharacters: 0, totalCharacters: 0 };
  const imageLines = [];
  const documentParts = [];
  const store = getObjectStore(env);
  let totalCharacters = 0;
  let includedCharacters = 0;
  for (const row of assets) {
    if (row.kind === "image") {
      imageLines.push(`- ${row.id}｜${row.filename}｜用途：${row.purpose || "auto"}｜用户说明：${row.note || "无"}｜引用方式：src="asset://${row.id}"`);
      continue;
    }
    let text = "";
    if (row.text_key && store) {
      const object = await store.get(row.text_key);
      if (object) text = await object.text();
    }
    const characters = Number(row.text_chars) || text.length;
    totalCharacters += characters;
    const remaining = Math.max(0, ASSET_LIMITS.maxPromptCharacters - includedCharacters);
    const included = text.slice(0, remaining);
    includedCharacters += included.length;
    const state = row.parse_status === "unsupported" ? "原件已保存，当前格式未提取正文" : included.length < text.length ? `正文过长，仅包含前 ${included.length} 字` : "完整提取正文";
    documentParts.push(`### ${row.filename}（${state}）\n${included || "无可提取正文。"}${row.note ? `\n用户补充说明：${row.note}` : ""}`);
  }
  const prompt = `${imageLines.length ? `\n图片素材清单：\n${imageLines.join("\n")}\n图片使用规则：只能引用上述 asset:// 素材编号；按用途与用户说明选择，必须填写真实、具体的 alt；不得使用外部图片地址。若不需要图片，可不引用。\n` : ""}${documentParts.length ? `\n上传文档提取内容：\n${documentParts.join("\n\n")}\n` : ""}`;
  return { prompt, includedCharacters, totalCharacters };
}

export async function materializeGenerationHtml(env, generationId, html) {
  const matches = [...String(html || "").matchAll(/asset:\/\/(ast_[A-Za-z0-9-]+)/g)];
  let rendered = String(html || "");
  for (const match of matches) {
    const row = await env.DB.prepare("SELECT a.* FROM studio_assets a JOIN generation_assets g ON g.asset_id = a.id WHERE g.generation_id = ? AND a.id = ? AND a.kind = 'image'").bind(generationId, match[1]).first();
    if (!row) throw new Error("provider_unknown_asset");
    rendered = rendered.replaceAll(match[0], await signedAssetUrl(env, row));
  }
  if (rendered.includes("asset://")) throw new Error("provider_unknown_asset");
  return rendered;
}

export async function publicGenerationAssets(env, generationId) {
  const { results } = await env.DB.prepare("SELECT a.* FROM studio_assets a JOIN generation_assets g ON g.asset_id = a.id WHERE g.generation_id = ? ORDER BY a.position, a.created_at").bind(generationId).all();
  return Promise.all((results || []).map((row) => assetDto(env, row)));
}

export async function attachGenerationAssets(env, generationId, assets) {
  for (const row of assets) {
    await env.DB.prepare("INSERT INTO generation_assets (generation_id, asset_id) VALUES (?, ?)").bind(generationId, row.id).run();
    await env.DB.prepare("UPDATE studio_assets SET in_draft = CASE WHEN EXISTS (SELECT 1 FROM draft_assets WHERE asset_id = ?) THEN 1 ELSE 0 END, expires_at = 0 WHERE id = ?").bind(row.id, row.id).run();
  }
}

export async function deleteGenerationWithAssets(env, generationId) {
  const { results } = await env.DB.prepare("SELECT asset_id FROM generation_assets WHERE generation_id = ?").bind(generationId).all();
  await env.DB.prepare("DELETE FROM generation_assets WHERE generation_id = ?").bind(generationId).run();
  await env.DB.prepare("DELETE FROM generation_runs WHERE id = ?").bind(generationId).run();
  let deletedAssets = 0;
  for (const row of results || []) {
    const references = await env.DB.prepare("SELECT COUNT(*) AS total FROM generation_assets WHERE asset_id = ?").bind(row.asset_id).first();
    const asset = await env.DB.prepare("SELECT * FROM studio_assets WHERE id = ?").bind(row.asset_id).first();
    if (asset && !Number(references?.total) && !asset.in_draft) { await removeAsset(env, asset); deletedAssets++; }
  }
  return { deletedAssets };
}

export function createStudioAssetHandlers({ json, err, clientIp, isOwner }) {
  async function list(env, session) {
    const { results } = await env.DB.prepare("SELECT * FROM studio_assets WHERE user_id = ? AND in_draft = 1 ORDER BY position, created_at").bind(session.userId).all();
    return json({ assets: await Promise.all((results || []).map((row) => assetDto(env, row))), limits: ASSET_LIMITS });
  }

  async function upload(request, env, session) {
    const store = getObjectStore(env);
    if (!store || !studioStorageAvailable(env)) return err("storage_unavailable", "素材存储尚未配置", 503);
    if (await rateLimited(env, "studio-asset-upload", session.userId, 60, 3600_000)) return err("too_many_requests", "上传较频繁，请稍后再试", 429);
    const url = new URL(request.url);
    const kind = url.searchParams.get("kind") || "";
    if (!["image", "document"].includes(kind)) return err("validation_error", "素材类型不正确", 400, "kind");
    const encodedFilename = request.headers.get("X-Aglaia-Filename") || "";
    let decodedFilename = encodedFilename;
    try { decodedFilename = decodeURIComponent(encodedFilename); } catch {}
    const filename = safeFilename(decodedFilename);
    const extension = extensionOf(filename);
    const allowed = kind === "image" ? IMAGE_EXTENSIONS : DOCUMENT_EXTENSIONS;
    if (!allowed.has(extension)) return err("unsupported_format", `暂不支持 .${extension || "未知"} 格式`, 415, "file");
    const declaredSize = Number(request.headers.get("Content-Length"));
    const maxBytes = kind === "image" ? ASSET_LIMITS.maxImageBytes : ASSET_LIMITS.maxDocumentBytes;
    if (!request.body || !Number.isFinite(declaredSize) || declaredSize <= 0) return err("validation_error", "没有接收到有效文件", 400, "file");
    if (declaredSize > maxBytes) return err("payload_too_large", `文件不能超过 ${Math.round(maxBytes / 1024 / 1024)} MB`, 413, "file");
    const { results } = await env.DB.prepare("SELECT kind, size_bytes FROM studio_assets WHERE user_id = ? AND in_draft = 1").bind(session.userId).all();
    const existing = results || [];
    const count = existing.filter((row) => row.kind === kind).length;
    const total = existing.reduce((sum, row) => sum + Number(row.size_bytes || 0), 0);
    if (count >= (kind === "image" ? ASSET_LIMITS.maxImages : ASSET_LIMITS.maxDocuments)) return err("asset_limit", "素材数量已达上限，请先移除不需要的文件", 409);
    if (total + declaredSize > ASSET_LIMITS.maxTotalBytes) return err("asset_limit", "本次素材总大小不能超过 300 MB", 413);
    const id = `ast_${crypto.randomUUID()}`;
    const key = `studio/${session.userId}/${id}/original.${extension}`;
    const now = Math.floor(Date.now() / 1000);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength !== declaredSize) return err("validation_error", "文件大小与请求声明不一致，请重新上传", 400, "file");
    await store.put(key, bytes, { sizeBytes: declaredSize, httpMetadata: { contentType: MIME_BY_EXTENSION[extension] || "application/octet-stream" } });
    let row = { id, user_id: session.userId, kind, filename, extension, mime: MIME_BY_EXTENSION[extension], size_bytes: declaredSize, r2_key: key, preview_key: "", status: "processing", parse_status: "pending", text_key: "", text_chars: 0, page_count: 0, note: "", purpose: kind === "image" ? "auto" : "", position: now, in_draft: 1, error_message: "", created_at: now, expires_at: now + DRAFT_TTL_SECONDS };
    await env.DB.prepare("INSERT INTO studio_assets (id, user_id, kind, filename, extension, mime, size_bytes, r2_key, preview_key, status, parse_status, text_key, text_chars, page_count, note, purpose, position, in_draft, error_message, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(...Object.values(row)).run();
    try {
      if (declaredSize > ASSET_LIMITS.maxParseBytes) {
        row.status = "ready"; row.parse_status = "partial"; row.error_message = "文件较大，原件已保存；本次未自动提取内容";
      } else {
        if (bytes.length !== declaredSize) throw new Error("uploaded_size_mismatch");
        if (kind === "image") {
          const detected = detectImageMime(bytes, extension);
          if (!detected) throw new Error("invalid_image_signature");
          row.mime = detected; row.status = "ready"; row.parse_status = "parsed";
        } else {
          const mismatch = validateDocumentBytes(bytes, extension);
          if (mismatch) throw new Error(mismatch);
          const parsed = await parseDocument(bytes, extension);
          row.status = "ready";
          row.parse_status = parsed.unsupported ? "unsupported" : "parsed";
          row.page_count = parsed.pages || 0;
          if (parsed.unsupported) row.error_message = "原件已保存；此专有格式未提取正文，建议另存为新版 Office 或 PDF";
          const text = String(parsed.text || "").trim();
          if (text) {
            const truncated = text.length > ASSET_LIMITS.maxExtractedCharacters;
            const stored = text.slice(0, ASSET_LIMITS.maxExtractedCharacters);
            row.text_key = `studio/${session.userId}/${id}/content.md`;
            row.text_chars = text.length;
            if (truncated) row.parse_status = "partial";
            await store.put(row.text_key, stored, { httpMetadata: { contentType: "text/markdown; charset=utf-8" } });
          } else if (!parsed.unsupported) {
            row.parse_status = "partial"; row.error_message = "未发现可提取的文字；扫描件需要先在 PDF 工具中 OCR";
          }
        }
      }
    } catch (error) {
      row.status = "failed"; row.parse_status = "failed";
      row.error_message = clean(error?.message || "文件处理失败", 180);
      console.error("studio asset processing failed", row.error_message);
    }
    await env.DB.prepare("UPDATE studio_assets SET mime = ?, status = ?, parse_status = ?, text_key = ?, text_chars = ?, page_count = ?, error_message = ? WHERE id = ?").bind(row.mime, row.status, row.parse_status, row.text_key, row.text_chars, row.page_count, row.error_message, id).run();
    return json({ asset: await assetDto(env, row) }, row.status === "ready" ? 201 : 422);
  }

  async function update(request, env, session, id) {
    const row = await ownedAsset(env, session, id);
    if (!row) return err("not_found", "素材不存在", 404);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") return err("bad_request", "请求体不是合法 JSON", 400);
    const note = body.note === undefined ? row.note : clean(body.note, 500);
    const purpose = body.purpose === undefined ? row.purpose : clean(body.purpose, 30);
    const position = body.position === undefined ? row.position : Math.max(0, Math.min(1_000_000, Number(body.position) || 0));
    if (row.kind === "image" && !IMAGE_PURPOSES.has(purpose)) return err("validation_error", "图片用途不正确", 400, "purpose");
    await env.DB.prepare("UPDATE studio_assets SET note = ?, purpose = ?, position = ? WHERE id = ?").bind(note, purpose, position, id).run();
    return json({ asset: await assetDto(env, { ...row, note, purpose, position }) });
  }

  async function remove(env, session, id) {
    const row = await ownedAsset(env, session, id);
    if (!row) return err("not_found", "素材不存在", 404);
    const references = await env.DB.prepare("SELECT COUNT(*) AS total FROM generation_assets WHERE asset_id = ?").bind(id).first();
    if (Number(references?.total)) return err("asset_in_use", "素材已被生成记录使用，请先删除相关生成记录", 409);
    await removeAsset(env, row);
    return json({ ok: true });
  }

  async function content(env, session, id) {
    const row = await ownedAsset(env, session, id);
    if (!row || row.kind !== "document") return err("not_found", "文档不存在", 404);
    const store = getObjectStore(env);
    if (!row.text_key || !store) return json({ filename: row.filename, text: "", parse_status: row.parse_status });
    const object = await store.get(row.text_key);
    return json({ filename: row.filename, text: object ? await object.text() : "", parse_status: row.parse_status });
  }

  async function reparse(env, session, id) {
    const existing = await ownedAsset(env, session, id);
    const store = getObjectStore(env);
    if (!existing || existing.kind !== "document" || !store) return err("not_found", "文档不存在", 404);
    if (existing.size_bytes > ASSET_LIMITS.maxParseBytes) return err("payload_too_large", "大文件暂不支持重新在线解析", 413);
    if (existing.text_key) await store.delete(existing.text_key);
    await env.DB.prepare("UPDATE studio_assets SET status = 'processing', parse_status = 'pending', text_key = '', text_chars = 0, page_count = 0, error_message = '' WHERE id = ?").bind(id).run();
    const object = await store.get(existing.r2_key);
    const bytes = new Uint8Array(await object.arrayBuffer());
    const parsed = await parseDocument(bytes, existing.extension);
    const text = String(parsed.text || "").trim();
    const textKey = text ? `studio/${session.userId}/${id}/content.md` : "";
    if (text) await store.put(textKey, text.slice(0, ASSET_LIMITS.maxExtractedCharacters), { httpMetadata: { contentType: "text/markdown; charset=utf-8" } });
    const parseStatus = parsed.unsupported ? "unsupported" : text.length > ASSET_LIMITS.maxExtractedCharacters ? "partial" : text ? "parsed" : "partial";
    const message = parsed.unsupported ? "原件已保存；此专有格式未提取正文，建议另存为新版 Office 或 PDF" : text ? "" : "未发现可提取的文字；扫描件需要先在 PDF 工具中 OCR";
    const row = { ...existing, status: "ready", parse_status: parseStatus, text_key: textKey, text_chars: text.length, page_count: parsed.pages || 0, error_message: message };
    await env.DB.prepare("UPDATE studio_assets SET status = 'ready', parse_status = ?, text_key = ?, text_chars = ?, page_count = ?, error_message = ? WHERE id = ?").bind(row.parse_status, row.text_key, row.text_chars, row.page_count, row.error_message, id).run();
    return json({ asset: await assetDto(env, row) });
  }

  async function cleanup(env) {
    const now = Math.floor(Date.now() / 1000);
    const { results } = await env.DB.prepare("SELECT * FROM studio_assets WHERE ((in_draft = 1 AND expires_at > 0 AND expires_at < ?) OR (in_draft = 0 AND id NOT IN (SELECT asset_id FROM generation_assets))) AND id NOT IN (SELECT asset_id FROM draft_assets)").bind(now).all();
    for (const row of results || []) await removeAsset(env, row);
    return json({ ok: true, deleted: (results || []).length });
  }

  return async function handleAssets(request, env, session) {
    const path = new URL(request.url).pathname;
    if (path === "/api/studio/assets" && request.method === "GET") return list(env, session);
    if (path === "/api/studio/assets/upload" && request.method === "POST") return upload(request, env, session);
    if (path === "/api/studio/admin/assets/cleanup" && request.method === "POST") {
      if (!isOwner(session)) return err("forbidden", "没有站长权限", 403);
      return cleanup(env);
    }
    const match = path.match(/^\/api\/studio\/assets\/(ast_[A-Za-z0-9-]+)(\/content|\/reparse)?$/);
    if (!match) return err("not_found", "接口不存在", 404);
    if (match[2] === "/content" && request.method === "GET") return content(env, session, match[1]);
    if (match[2] === "/reparse" && request.method === "POST") return reparse(env, session, match[1]);
    if (!match[2] && request.method === "PATCH") return update(request, env, session, match[1]);
    if (!match[2] && request.method === "DELETE") return remove(env, session, match[1]);
    return err("not_found", "接口不存在", 404);
  };
}
