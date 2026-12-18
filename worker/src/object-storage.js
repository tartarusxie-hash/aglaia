// 私有对象存储适配：R2 → S3 兼容存储 → 阿里云 OSS；浏览器只访问同源 Aglaia 接口。
const textEncoder = new TextEncoder();
const OSS_ENDPOINT_RE = /^oss-[a-z0-9-]+\.aliyuncs\.com$/;
const OSS_BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function s3Config(env) {
  const endpointValue = clean(env.S3_ENDPOINT);
  let endpoint;
  try { endpoint = new URL(endpointValue); } catch { return null; }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/") return null;
  const config = {
    accessKeyId: clean(env.S3_ACCESS_KEY_ID),
    accessKeySecret: clean(env.S3_ACCESS_KEY_SECRET),
    bucket: clean(env.S3_BUCKET),
    endpoint: endpoint.origin,
    region: clean(env.S3_REGION) || "us-east-1",
    fetcher: env.S3_FETCH || globalThis.fetch.bind(globalThis),
  };
  if (!config.accessKeyId || !config.accessKeySecret || !OSS_BUCKET_RE.test(config.bucket) || !/^[a-z0-9-]+$/.test(config.region)) return null;
  return config;
}

function ossConfig(env) {
  const config = {
    accessKeyId: clean(env.OSS_ACCESS_KEY_ID),
    accessKeySecret: clean(env.OSS_ACCESS_KEY_SECRET),
    bucket: clean(env.OSS_BUCKET),
    endpoint: clean(env.OSS_ENDPOINT).toLowerCase(),
    fetcher: env.OSS_FETCH || globalThis.fetch.bind(globalThis),
  };
  if (!config.accessKeyId || !config.accessKeySecret || !OSS_BUCKET_RE.test(config.bucket) || !OSS_ENDPOINT_RE.test(config.endpoint)) return null;
  return config;
}

export function objectStorageProvider(env) {
  if (env.IMAGES) return "r2";
  if (s3Config(env)) return "s3";
  return ossConfig(env) ? "oss" : "none";
}

export function studioStorageAvailable(env) {
  return objectStorageProvider(env) !== "none" && Boolean(env.ASSET_URL_SECRET || env.LLM_CONFIG_ENCRYPTION_KEY);
}

function base64(bytes) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 0x8000) value += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(value);
}

function encodeKey(key) {
  const encode = (value) => encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return String(key).split("/").map(encode).join("/");
}

function bodyBytes(body) {
  if (body === undefined || body === null) return new Uint8Array();
  if (typeof body === "string") return textEncoder.encode(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  return null;
}

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(data) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

async function hmac(key, data) {
  const bytes = typeof key === "string" ? textEncoder.encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, textEncoder.encode(data)));
}

async function s3Authorization(config, method, path, amzDate, payloadHash) {
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const host = new URL(config.endpoint).host;
  const canonicalRequest = [method, path, "", `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`, signedHeaders, payloadHash].join("\n");
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${config.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, hex(await sha256(textEncoder.encode(canonicalRequest)))].join("\n");
  const dateKey = await hmac(`AWS4${config.accessKeySecret}`, date);
  const regionKey = await hmac(dateKey, config.region);
  const serviceKey = await hmac(regionKey, "s3");
  const signingKey = await hmac(serviceKey, "aws4_request");
  const signature = hex(await hmac(signingKey, stringToSign));
  return `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

function createS3Store(config) {
  async function request(method, key, options = {}) {
    const bytes = bodyBytes(options.body);
    if (!bytes) throw new Error("s3_unsupported_body");
    const payloadHash = hex(await sha256(bytes));
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const path = `/${config.bucket}/${encodeKey(key)}`;
    const headers = new Headers({
      "x-amz-date": amzDate,
      "x-amz-content-sha256": payloadHash,
      Authorization: await s3Authorization(config, method, path, amzDate, payloadHash),
    });
    if (options.contentType) headers.set("Content-Type", options.contentType);
    const response = await config.fetcher(`${config.endpoint}${path}`, {
      method,
      headers,
      body: options.body,
      duplex: options.body ? "half" : undefined,
    });
    if (!response.ok && !(method === "DELETE" && response.status === 404)) {
      const error = new Error(`s3_http_${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response;
  }

  return {
    async put(key, body, options = {}) {
      const contentLength = Number.isInteger(options.sizeBytes) ? options.sizeBytes : bodyLength(body);
      if (contentLength === null) throw new Error("s3_missing_content_length");
      const response = await request("PUT", key, { body, contentType: options.httpMetadata?.contentType || "application/octet-stream" });
      return { key, etag: response.headers.get("ETag") || "" };
    },
    async get(key) {
      let response;
      try { response = await request("GET", key); } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
      return {
        key,
        body: response.body,
        etag: response.headers.get("ETag") || "",
        httpMetadata: { contentType: response.headers.get("Content-Type") || "application/octet-stream" },
        arrayBuffer: () => response.arrayBuffer(),
        text: () => response.text(),
      };
    },
    async delete(key) { await request("DELETE", key); },
  };
}

function bodyLength(body) {
  if (typeof body === "string") return textEncoder.encode(body).byteLength;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
  return null;
}

async function authorization(config, method, key, headers) {
  const ossHeaders = [];
  headers.forEach((value, name) => {
    if (name.startsWith("x-oss-")) ossHeaders.push([name, value.trim()]);
  });
  ossHeaders.sort(([left], [right]) => left.localeCompare(right));
  const canonicalHeaders = ossHeaders.map(([name, value]) => `${name}:${value}\n`).join("");
  const stringToSign = [
    method,
    "",
    headers.get("Content-Type") || "",
    headers.get("Date") || "",
    `${canonicalHeaders}/${config.bucket}/${key}`,
  ].join("\n");
  const secret = await crypto.subtle.importKey("raw", textEncoder.encode(config.accessKeySecret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", secret, textEncoder.encode(stringToSign));
  return `OSS ${config.accessKeyId}:${base64(new Uint8Array(signature))}`;
}

function createOssStore(config) {
  async function request(method, key, options = {}) {
    const headers = new Headers({ Date: new Date().toUTCString() });
    if (options.contentType) headers.set("Content-Type", options.contentType);
    if (Number.isInteger(options.contentLength) && options.contentLength >= 0) headers.set("Content-Length", String(options.contentLength));
    if (method === "PUT") {
      headers.set("x-oss-object-acl", "private");
      headers.set("x-oss-server-side-encryption", "AES256");
    }
    headers.set("Authorization", await authorization(config, method, key, headers));
    const response = await config.fetcher(`https://${config.bucket}.${config.endpoint}/${encodeKey(key)}`, {
      method,
      headers,
      body: options.body,
      duplex: options.body ? "half" : undefined,
    });
    if (!response.ok && !(method === "DELETE" && response.status === 404)) {
      const error = new Error(`oss_http_${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response;
  }

  return {
    async put(key, body, options = {}) {
      const contentLength = Number.isInteger(options.sizeBytes) ? options.sizeBytes : bodyLength(body);
      if (contentLength === null) throw new Error("oss_missing_content_length");
      const response = await request("PUT", key, {
        body,
        contentLength,
        contentType: options.httpMetadata?.contentType || "application/octet-stream",
      });
      return { key, etag: response.headers.get("ETag") || "" };
    },

    async get(key) {
      let response;
      try {
        response = await request("GET", key);
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
      return {
        key,
        body: response.body,
        etag: response.headers.get("ETag") || "",
        httpMetadata: { contentType: response.headers.get("Content-Type") || "application/octet-stream" },
        arrayBuffer: () => response.arrayBuffer(),
        text: () => response.text(),
      };
    },

    async delete(key) {
      await request("DELETE", key);
    },
  };
}

export function getObjectStore(env) {
  if (env.IMAGES) return env.IMAGES;
  const s3 = s3Config(env);
  if (s3) return createS3Store(s3);
  const config = ossConfig(env);
  return config ? createOssStore(config) : null;
}
