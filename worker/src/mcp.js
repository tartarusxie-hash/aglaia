import { ensureDb, publicUser } from "./db.js";
import { userForApiToken } from "./billing.js";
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
  description: "Website design recipes (public, read-only) plus authenticated workspace generation with the same credits pool as aglaia.design.",
  websiteUrl: "https://aglaia.design/connect/",
};
const INSTRUCTIONS = "Recipe tools (list_facets, search_recipes, mix_recipes) are public and read-only: inspect real filters, compare public editorial summaries, then mix with real brand variables; preserve every do_not_copy boundary. Workspace tools (generate_website, edit_website, get_generation, list_history, download_website) require a personal token from the Aglaia account page sent as Authorization: Bearer <token>; they share the web workspace credits pool (new site 5 credits including up to 4 pages, +1 per extra page; edit 1; repeat download 0). Generation is asynchronous: submit, then poll get_generation.";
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

// 执行型工具：与网页工作台同权、同 credits 池。鉴权为个人 Token
// （Authorization: Bearer aglaia_…，账号页生成/吊销）；匿名调用返回
// 明确错误。实现上复用 studio handler，保证校验/队列/扣费完全一致。
export const executeTools = [
  {
    name: "generate_website",
    title: "Generate a multi-page website (5 credits, up to 4 pages)",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Submit a multi-page website generation job (recipe-injected design language + motion layer) to the Aglaia workspace queue. Costs 5 credits including up to 4 pages (home + 3 subpages); each extra page +1 credit. Frozen on submit, deducted on success, released on permanent failure. Requires a personal token. Poll get_generation for the result; download ZIP for the full site.",
    inputSchema: {
      type: "object",
      properties: {
        brand: { type: "string", description: "Brand or site name" },
        industry: { type: "string", description: "Industry" },
        audience: { type: "string", description: "Target audience" },
        need: { type: "string", description: "What the website must do: purpose, structure, key actions" },
        style: { type: "string", description: "Style id, e.g. minimalism, swiss-style, dark-mode-ui (default minimalism)" },
        color: { type: "string", description: "Accent colour hex, e.g. #5e6ad2 (default #5e6ad2)" },
        language: { type: "string", description: "Output language (default 中文）" },
        content: { type: "string", description: "Real brand facts and copy; unknown facts stay marked as placeholders" },
        page_count: { type: "integer", minimum: 1, maximum: 8, description: "Total pages including home (default 4; 5 credits cover up to 4, +1 credit per extra page)" },
        pages: { type: "array", description: "Optional page plan [{path,title,purpose}], paths like services.html", items: { type: "object", properties: { path: { type: "string" }, title: { type: "string" }, purpose: { type: "string" } }, additionalProperties: false } },
        preferences: { type: "object", description: "Optional hard constraints: {style_id, palette_id} from the Aglaia style/palette library, or {style_id, custom_palette:{bg,text,muted,accent,border}} with exact hex colours. palette_id and custom_palette are mutually exclusive. Server-enforced; unknown ids or invalid hex are rejected.", properties: { style_id: { type: "string" }, palette_id: { type: "string" }, custom_palette: { type: "object", description: "Custom five-role palette, all hex like #f7f2e9", properties: { bg: { type: "string" }, text: { type: "string" }, muted: { type: "string" }, accent: { type: "string" }, border: { type: "string" } }, required: ["bg", "text", "muted", "accent", "border"], additionalProperties: false } }, additionalProperties: false },
        idempotency_key: { type: "string", description: "Optional 8-200 char key; resubmitting with the same key returns the same job without double charge" },
      },
      required: ["brand", "industry", "need"],
      additionalProperties: false,
    },
  },
  {
    name: "edit_website",
    title: "Edit a generated website (1 credit)",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Create a new version from a completed generation with a revision instruction. Costs 1 credit. Requires a personal token.",
    inputSchema: {
      type: "object",
      properties: {
        generation_id: { type: "string" },
        instruction: { type: "string", description: "What to change" },
        idempotency_key: { type: "string" },
      },
      required: ["generation_id", "instruction"],
      additionalProperties: false,
    },
  },
  {
    name: "get_generation",
    title: "Get generation status and result",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Poll a generation job. When succeeded, returns the full HTML unless include_html is false. Requires a personal token.",
    inputSchema: {
      type: "object",
      properties: {
        generation_id: { type: "string" },
        include_html: { type: "boolean", description: "Default true" },
      },
      required: ["generation_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_history",
    title: "List workspace history",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "List drafts and generations for the token owner. Requires a personal token.",
    inputSchema: {
      type: "object",
      properties: {
        filter: { type: "string", enum: ["all", "draft", "active", "failed", "completed"] },
      },
      additionalProperties: false,
    },
  },
  {
    name: "download_website",
    title: "Download a generated website",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Download a completed version as base64 HTML or ZIP. Repeat downloads are free; free-preview downloads unlock after the first purchase. Requires a personal token.",
    inputSchema: {
      type: "object",
      properties: {
        generation_id: { type: "string" },
        format: { type: "string", enum: ["html", "zip"], description: "Default html" },
      },
      required: ["generation_id"],
      additionalProperties: false,
    },
  },
];

const EXECUTE_TOOL_NAMES = new Set(executeTools.map((tool) => tool.name));

function base64Of(bytes) {
  let value = "";
  for (let i = 0; i < bytes.length; i += 0x8000) value += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(value);
}

async function callStudio(handleStudio, env, session, method, path, body, idempotencyKey) {
  const headers = { "Content-Type": "application/json" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const request = new Request(`https://aglaia.design${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handleStudio(request, env, session);
}

async function executeWorkspaceTool(name, args, env, session, handleStudio) {
  const input = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  let response;
  if (name === "generate_website") {
    response = await callStudio(handleStudio, env, session, "POST", "/api/studio/generations", {
      brand: input.brand, industry: input.industry,
      audience: input.audience || "网站访客",
      language: input.language || "中文",
      style: input.style || "minimalism",
      color: input.color || "#5e6ad2",
      need: input.need, content: input.content || "",
      page_count: input.page_count, pages: input.pages, preferences: input.preferences,
    }, input.idempotency_key);
  } else if (name === "edit_website") {
    response = await callStudio(handleStudio, env, session, "POST",
      `/api/studio/generations/${encodeURIComponent(String(input.generation_id || ""))}/revisions`,
      { instruction: input.instruction }, input.idempotency_key);
  } else if (name === "get_generation") {
    response = await callStudio(handleStudio, env, session, "GET",
      `/api/studio/generations/${encodeURIComponent(String(input.generation_id || ""))}`);
  } else if (name === "list_history") {
    const filter = ["all", "draft", "active", "failed", "completed"].includes(input.filter) ? input.filter : "all";
    response = await callStudio(handleStudio, env, session, "GET", `/api/studio/history?filter=${filter}`);
  } else if (name === "download_website") {
    const format = input.format === "zip" ? "zip" : "html";
    response = await callStudio(handleStudio, env, session, "GET",
      `/api/studio/generations/${encodeURIComponent(String(input.generation_id || ""))}/download?format=${format}`);
    if (response.ok) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      const disposition = response.headers.get("Content-Disposition") || "";
      const filename = decodeURIComponent(disposition.match(/filename\*=UTF-8''([^;]+)/)?.[1] || `aglaia-site.${format}`);
      return { filename, format, encoding: "base64", content_base64: base64Of(bytes), bytes: bytes.byteLength };
    }
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.message || `workspace request failed (${response.status})`);
    error.toolCode = data?.error || "workspace_error";
    error.toolStatus = response.status;
    throw error;
  }
  if (name === "get_generation" && input.include_html === false && data?.generation) {
    delete data.generation.html;
  }
  return data;
}

export async function handleMcp(request, env, ip, handleStudio) {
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
      return result(requestId, { ...(modern ? { ...modernFields(), ...cacheFields() } : {}), tools: [...recipeTools, ...executeTools] });
    }
    if (message.method === "tools/call") {
      const isRecipe = recipeTools.some((tool) => tool.name === params.name);
      const isExecute = EXECUTE_TOOL_NAMES.has(params.name);
      if (typeof params.name !== "string" || (!isRecipe && !isExecute)) {
        return rpcError(requestId, -32602, "Unknown tool or invalid tool name");
      }
      if (isExecute) {
        const bearer = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
        const userRow = bearer ? await userForApiToken(env, bearer) : null;
        if (!userRow) {
          return result(requestId, toolError(
            "This tool requires a personal Aglaia token. Create one on the account page (aglaia.design/account) and connect with header Authorization: Bearer <token>. Recipe tools remain free without a token.",
            modern,
          ));
        }
        if (!handleStudio) return rpcError(requestId, -32603, "Workspace tools are temporarily unavailable", 503);
        try {
          const session = { user: publicUser(userRow), userId: userRow.id };
          const data = await executeWorkspaceTool(
            params.name, params.arguments === undefined ? {} : params.arguments, env, session, handleStudio,
          );
          return result(requestId, toolResult(data, modern));
        } catch (error) {
          if (error?.toolCode) return result(requestId, toolError(`${error.toolCode}: ${error.message}`, modern));
          throw error;
        }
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
