import { getObjectStore } from "./object-storage.js";

function bytesToBase64(bytes) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    value += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(value);
}

export async function storeImage(env, scope, bytes, mime) {
  const store = getObjectStore(env);
  if (!store) return `data:${mime};base64,${bytesToBase64(bytes)}`;
  const extension = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
  const key = `${scope}/${crypto.randomUUID()}.${extension}`;
  await store.put(key, bytes, { httpMetadata: { contentType: mime } });
  return `/media/${key}`;
}

export async function serveImage(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const store = getObjectStore(env);
  if (!store) return new Response("Not Found", { status: 404 });
  const key = new URL(request.url).pathname.slice("/media/".length);
  if (!key || key.includes("..") || key.startsWith("/") || key.startsWith("studio/")) return new Response("Not Found", { status: 404 });
  const object = await store.get(key);
  if (!object) return new Response("Not Found", { status: 404 });
  const headers = new Headers({
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  });
  if (object.httpMetadata?.contentType) headers.set("Content-Type", object.httpMetadata.contentType);
  if (object.etag) headers.set("ETag", object.etag);
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}
