import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const base = process.env.AGLAIA_BASE_URL || "https://aglaia.design";
const endpoint = `${base.replace(/\/$/, "")}/mcp`;
const output = fileURLToPath(new URL("../qa/mcp-production/", import.meta.url));
mkdirSync(output, { recursive: true });

const report = {
  endpoint,
  started_at: new Date().toISOString(),
  checks: [],
  protocol: {},
  tools: {},
};

let nextId = 1;
async function rpc(method, params = {}, { modern = false, notification = false } = {}) {
  const id = notification ? undefined : nextId++;
  const version = modern ? "2026-07-28" : "2025-06-18";
  const meta = modern ? {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientInfo": { name: "aglaia-production-qa", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  } : {};
  const body = {
    jsonrpc: "2.0",
    ...(notification ? {} : { id }),
    method,
    params: { ...params, ...(modern ? { _meta: meta } : {}) },
  };
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": version,
      ...(modern ? { "Mcp-Method": method } : {}),
      ...(modern && method === "tools/call" ? { "Mcp-Name": params.name } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  return { status: response.status, headers: response.headers, data, text };
}

function successful(response) {
  assert.equal(response.status, 200, response.text);
  assert.equal(response.data?.jsonrpc, "2.0", response.text);
  assert.equal(response.data?.error, undefined, response.text);
  assert.ok(response.data?.result, response.text);
  return response.data.result;
}

try {
  const discovered = successful(await rpc("server/discover", {}, { modern: true }));
  assert.ok(discovered.supportedVersions.includes("2026-07-28"));
  assert.equal(discovered.resultType, "complete");
  assert.equal(discovered._meta["io.modelcontextprotocol/serverInfo"].name, "aglaia");
  report.protocol.modern_discovery = discovered;
  report.checks.push("现代协议 server/discover 与服务器身份");

  const modernTools = successful(await rpc("tools/list", {}, { modern: true }));
  assert.deepEqual(modernTools.tools.map((tool) => tool.name), ["list_facets", "search_recipes", "mix_recipes"]);
  assert.equal(modernTools.cacheScope, "public");
  report.protocol.modern_tools = modernTools.tools;
  report.checks.push("现代协议工具列表与公共缓存提示");

  const initialized = successful(await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "aglaia-production-qa", version: "1.0.0" },
  }));
  assert.equal(initialized.protocolVersion, "2025-06-18");
  assert.equal(initialized.serverInfo.name, "aglaia");
  report.protocol.legacy_initialize = initialized;
  const notice = await rpc("notifications/initialized", {}, { notification: true });
  assert.equal(notice.status, 202, notice.text);
  assert.equal(notice.text, "");
  const legacyTools = successful(await rpc("tools/list"));
  assert.deepEqual(legacyTools.tools.map((tool) => tool.name), ["list_facets", "search_recipes", "mix_recipes"]);
  report.checks.push("旧版 initialize、initialized 通知与工具列表");

  const facets = successful(await rpc("tools/call", { name: "list_facets", arguments: {} }, { modern: true }));
  assert.equal(facets.isError, false);
  assert.equal(facets.structuredContent.research_scope, "editorial_summary");
  for (const [key, value] of [["industries", "technology"], ["styles", "systematic"], ["palettes", "linear-dark"]]) {
    assert.ok(facets.structuredContent[key].some((item) => item.id === value), `${key} missing ${value}`);
  }
  report.tools.list_facets = facets.structuredContent;
  report.checks.push("list_facets 返回真实行业、风格与配色");

  const searchArguments = {
    industry: "technology",
    style: "systematic",
    query: "SaaS product landing page",
    collection: "all",
    limit: 5,
  };
  const searched = successful(await rpc("tools/call", { name: "search_recipes", arguments: searchArguments }, { modern: true }));
  assert.equal(searched.isError, false);
  assert.ok(searched.structuredContent.results.some((item) => item.id === "linear"));
  assert.ok(searched.structuredContent.results.every((item) => item.research_scope === "editorial_summary"));
  assert.ok(!searched.structuredContent.results.some((item) => JSON.stringify(item).includes("305")));
  report.tools.search_recipes = { arguments: searchArguments, result: searched.structuredContent };
  report.checks.push("search_recipes 返回 Linear 策展摘要且不冒充整站深拆");

  const mixArguments = {
    brand: "Northstar",
    primary_recipe_id: "linear",
    industry: "SaaS",
    audience: "small product teams",
    language: "English",
    style: "systematic",
    palette_id: "linear-dark",
    need: "A single-page product landing page with a clear demo CTA",
    content: "Product overview, three features, changelog, two testimonials marked as placeholders, final CTA",
  };
  const mixed = successful(await rpc("tools/call", { name: "mix_recipes", arguments: mixArguments }, { modern: true }));
  assert.equal(mixed.isError, false);
  const recipe = mixed.structuredContent;
  for (const key of ["generation_prompt", "conflict_rules", "acceptance_criteria", "do_not_copy"]) {
    assert.ok(recipe[key] && recipe[key].length > 0, `mix_recipes missing ${key}`);
  }
  assert.match(recipe.generation_prompt, /Northstar/);
  assert.match(recipe.generation_prompt, /Align product language/);
  assert.match(recipe.generation_prompt, /#08090a/);
  assert.equal(recipe.research_scope, "editorial_summary");
  report.tools.mix_recipes = { arguments: mixArguments, result: recipe };
  report.checks.push("mix_recipes 返回完整原创生成指令、冲突规则、验收标准与禁复制边界");

  const alias = successful(await rpc("tools/list"));
  assert.ok(alias.tools.length === 3);
  const crossOrigin = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://invalid.example" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 9001, method: "tools/list", params: {} }),
  });
  assert.equal(crossOrigin.status, 403);
  await crossOrigin.text();
  const getResponse = await fetch(endpoint);
  assert.equal(getResponse.status, 405);
  await getResponse.text();
  report.checks.push("公开只读访问、跨站来源拒绝与 GET 405");

  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = error instanceof Error ? error.stack || error.message : String(error);
  throw error;
} finally {
  report.finished_at = new Date().toISOString();
  writeFileSync(`${output}report.json`, `${JSON.stringify(report, null, 2)}\n`);
}

console.log(JSON.stringify({ ok: report.ok, endpoint, checks: report.checks }, null, 2));
