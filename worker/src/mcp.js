import { ensureDb } from "./db.js";
import { rateLimited } from "./security.js";
import { executeRecipeTool, recipeTools } from "./recipes.js";

const MODERN_VERSION = "2026-07-28";
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SUPPORTED_VERSIONS = [MODERN_VERSION, ...LEGACY_VERSIONS];
const MAX_BODY_BYTES = 256 * 1024;
const SERVER_INFO = {
  name: "aglaia",
  title: "Aglaia Design Recipes",
  version: "1.0.0",
  description: "Read-only website design recipes from Aglaia's public editorial summaries.",
  websiteUrl: "https://aglaia.design/connect/",
};
const INSTRUCTIONS = "Use list_facets to inspect real filters, search_recipes to compare public editorial summaries, then mix_recipes with real brand variables. Results contain editorial principles only, not full reverse engineering. Preserve every do_not_copy boundary and create an original composition.";
const CAPABILITIES = { tools: { listChanged: false } };

function rpcResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}
const result = (id, value) => rpcResponse({ jsonrpc: "2.0", id, result: value });
const rpcError = (id, code, message, status = 200, data) => rpcResponse({
  jsonrpc: "2.0",
  ...(id === undefined ? {} : { id }),
  error: { code, message, ...(data === undefined ? {} : { data }) },
}, status);
const methodNotFound = (id) => rpcError(id, -32601, "Method not found", 404);
const modernFields = () => ({ resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO } });
const cacheFields = () => ({ ttlMs: 300000, cacheScope: "public" });

function validId(id) {
  return typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

function validOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}

function toolResult(data, modern) {
  return {
    ...(modern ? modernFields() : {}),
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    isError: false,
  };
}

function toolError(message, modern) {
  return {
    ...(modern ? modernFields() : {}),
    content: [{ type: "text", text: message }],
    structuredContent: { error: "recipe_validation_error", message },
    isError: true,
  };
}

function headerMismatch(id, message) {
  return rpcError(id, -32020, `Header mismatch: ${message}`, 400);
}

export async function handleMcp(request, env, ip) {
  const id = null;
  try {
    if (request.method !== "POST") {
      return rpcResponse({ jsonrpc: "2.0", id, error: { code: -32600, message: "MCP endpoint accepts POST requests only" } }, 405, { Allow: "POST" });
    }
    if (!validOrigin(request)) return rpcError(id, -32600, "Origin is not allowed", 403);
    const declared = Number(request.headers.get("Content-Length") || 0);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return rpcError(id, -32600, "Request body exceeds 256 KiB", 413);
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return rpcError(id, -32600, "Request body exceeds 256 KiB", 413);
    if (!(await ensureDb(env))) return rpcError(id, -32603, "MCP service is temporarily unavailable", 503);
    if (await rateLimited(env, "mcp", ip || "unknown", 120, 3600_000)) {
      return rpcError(id, -32000, "Rate limit exceeded; retry later", 429);
    }

    let message;
    try { message = JSON.parse(text); } catch { return rpcError(id, -32700, "Parse error", 400); }
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return rpcError(null, -32600, "Invalid JSON-RPC request", 400);
    }
    const isNotification = message.id === undefined;
    if (!isNotification && !validId(message.id)) return rpcError(null, -32600, "Invalid request ID", 400);
    const requestId = isNotification ? null : message.id;
    const params = message.params === undefined ? {} : message.params;
    if (!params || typeof params !== "object" || Array.isArray(params)) return rpcError(requestId, -32602, "Invalid params", 200);
    const meta = params._meta && typeof params._meta === "object" && !Array.isArray(params._meta) ? params._meta : {};
    const bodyVersion = meta["io.modelcontextprotocol/protocolVersion"];
    const modern = typeof bodyVersion === "string";
    const headerVersion = request.headers.get("MCP-Protocol-Version");
    const requestedVersion = modern ? bodyVersion : (headerVersion || (message.method === "initialize" ? params.protocolVersion : "2025-03-26"));

    if (modern) {
      if (!SUPPORTED_VERSIONS.includes(bodyVersion) || bodyVersion !== MODERN_VERSION) {
        return rpcError(requestId, -32022, "Unsupported protocol version", 400, { supported: SUPPORTED_VERSIONS, requested: bodyVersion });
      }
      if (!headerVersion) return headerMismatch(requestId, "MCP-Protocol-Version is required");
      if (headerVersion !== bodyVersion) return headerMismatch(requestId, "protocol version header and body differ");
      if (!meta["io.modelcontextprotocol/clientCapabilities"] || typeof meta["io.modelcontextprotocol/clientCapabilities"] !== "object") {
        return rpcError(requestId, -32600, "Modern client capabilities are required", 400);
      }
      if (!request.headers.get("Mcp-Method")) return headerMismatch(requestId, "Mcp-Method is required");
      if (request.headers.get("Mcp-Method") !== message.method) return headerMismatch(requestId, "Mcp-Method does not match the body method");
      if (message.method === "tools/call") {
        if (!request.headers.get("Mcp-Name")) return headerMismatch(requestId, "Mcp-Name is required for tools/call");
        if (request.headers.get("Mcp-Name") !== params.name) return headerMismatch(requestId, "Mcp-Name does not match params.name");
      }
    } else if (headerVersion && !SUPPORTED_VERSIONS.includes(headerVersion)) {
      return rpcError(requestId, -32022, "Unsupported protocol version", 400, { supported: SUPPORTED_VERSIONS, requested: headerVersion });
    }

    if (isNotification) {
      if (message.method === "notifications/initialized" || message.method === "notifications/cancelled") return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
      return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
    }

    if (message.method === "initialize" && !modern) {
      const protocolVersion = LEGACY_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : "2025-11-25";
      return result(requestId, { protocolVersion, capabilities: CAPABILITIES, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    if (message.method === "server/discover" && modern) {
      return result(requestId, { ...modernFields(), ...cacheFields(), supportedVersions: SUPPORTED_VERSIONS, capabilities: CAPABILITIES, instructions: INSTRUCTIONS });
    }
    if (message.method === "ping") return result(requestId, modern ? modernFields() : {});
    if (message.method === "tools/list") {
      return result(requestId, { ...(modern ? { ...modernFields(), ...cacheFields() } : {}), tools: recipeTools });
    }
    if (message.method === "tools/call") {
      if (typeof params.name !== "string" || !recipeTools.some((tool) => tool.name === params.name)) {
        return rpcError(requestId, -32602, "Unknown tool or invalid tool name");
      }
      try {
        const data = executeRecipeTool(params.name, params.arguments === undefined ? {} : params.arguments);
        return result(requestId, toolResult(data, modern));
      } catch (error) {
        if (error?.recipeValidation) return result(requestId, toolError(error.message, modern));
        throw error;
      }
    }
    return methodNotFound(requestId);
  } catch (error) {
    console.error("MCP request failed", error?.message || error);
    return rpcError(id, -32603, "Internal error", 500);
  }
}
