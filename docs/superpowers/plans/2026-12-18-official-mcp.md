# Aglaia Official MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This session uses inline execution because the workspace forbids subagents unless explicitly requested.

**Goal:** Publish `https://aglaia.design/mcp` as a real dual-era, read-only MCP endpoint and verify `list_facets`, `search_recipes`, and `mix_recipes` against production.

**Architecture:** Keep the existing Cloudflare Pages Advanced Mode Worker. Share the existing 12 editorial reference summaries between Astro and the Worker, add a stateless JSON-RPC/Streamable HTTP handler, and return deterministic structured recipe data without an LLM. The service is public and read-only: no token is issued, no source-site protected assets are returned, and D1-backed anonymous rate limiting is applied.

**Tech Stack:** Cloudflare Pages/Workers, D1, Astro, native JavaScript ESM, Node `node:test`, JSON-RPC 2.0, MCP `2026-07-28` plus legacy `2025-11-25`/`2025-06-18`/`2025-03-26`.

## Global Constraints

- Official endpoint only: `https://aglaia.design/mcp` (accept `/mcp/` as an alias).
- Never claim the 12 public summaries are full page/component/motion reverse engineering; expose `research_scope: "editorial_summary"`.
- Do not publish or imply a total collection size in marketing copy.
- No API keys, tokens, cookies, account data, or generation data enter this public MCP path.
- No LLM calls and no third-party recipe sources.
- MCP POST bodies are limited to 256 KiB; requests are rate-limited to 120/hour/IP using the existing D1 `rate_limits` table.
- Validate `Origin` when present: only the request origin itself is accepted; normal native MCP clients without `Origin` remain supported.
- Modern requests validate protocol/version and `Mcp-Method`/`Mcp-Name` headers; legacy clients retain `initialize` and `notifications/initialized` support.
- No persistent sessions or `Mcp-Session-Id`; no standalone SSE stream. JSON responses are used for requests, HTTP 202 for notifications, and HTTP 405 for GET/DELETE.
- Do not overwrite unrelated working-tree changes. Do not commit unless the user explicitly requests it.

---

### Task 1: Shared recipe catalog and deterministic recipe operations

**Files:**
- Create: `shared/references.mjs`
- Create: `worker/src/recipes.js`
- Modify: `src/lib/references.ts`
- Test: `worker/test/api.test.mjs`

**Interfaces:**
- Consumes: the exact 12 records currently in `src/lib/references.ts`.
- Produces: `listFacets()`, `searchRecipes(arguments)`, `mixRecipes(arguments)`, and `recipeTools` for the MCP handler.

- [ ] **Step 1: Move the records without changing content**

Create `shared/references.mjs` exporting `REFERENCES`. In `src/lib/references.ts`, retain `ReferenceEntry`, `referenceById`, `referenceHref`, `referenceText`, and `variablePrompt`, but import and type the shared array:

```ts
import { REFERENCES as SHARED_REFERENCES } from "../../shared/references.mjs";
export const REFERENCES = SHARED_REFERENCES as ReferenceEntry[];
```

- [ ] **Step 2: Write failing catalog tests**

Add tests asserting:
- `listFacets()` contains `technology`, `systematic`, `core`, and all eight existing palette IDs.
- `searchRecipes({ industry: "technology", style: "systematic", query: "SaaS", collection: "all" })` returns Linear and each result has `research_scope`.
- `mixRecipes({ brand: "Northstar", primary_recipe_id: "linear", industry: "SaaS", audience: "small teams", language: "English", need: "A landing page" })` returns `generation_prompt`, `conflict_rules`, `acceptance_criteria`, and `do_not_copy`, with the brand and Linear summary included.
- Unknown recipe IDs, unknown auxiliary IDs, duplicate primary/auxiliary IDs, more than two auxiliaries, missing brand, and missing need throw a validation error.
- Search never returns more than the requested limit and never invents a result for an unmatched query.

Run: `npm run test:worker`
Expected before implementation: FAIL because `worker/src/recipes.js` does not exist.

- [ ] **Step 3: Implement minimal deterministic operations**

Use exact-ID filters and normalized substring matching over name, bilingual industry/style labels, and lessons. Rank exact industry/style matches before lesson/query matches; preserve source order for ties. `mixRecipes` must only interpolate supplied variables and stored summaries. Its prompt must instruct the AI to create an original composition and preserve the complete `do_not_copy` boundary.

Run: `npm run test:worker`
Expected: all existing and new tests PASS.

### Task 2: Dual-era MCP protocol endpoint

**Files:**
- Create: `worker/src/mcp.js`
- Modify: `worker/src/index.js`
- Test: `worker/test/api.test.mjs`
- Modify if required by generated routing assertions: `worker/scripts/build-worker.mjs`

**Interfaces:**
- Consumes: `recipeTools`, `listFacets()`, `searchRecipes()`, `mixRecipes()`, `ensureDb`, `rateLimited`, and the existing Worker `clientIp` value.
- Produces: `handleMcp(request, env, ip): Promise<Response>` routed before static-asset fallback and before the generic same-origin API mutation guard.

- [ ] **Step 1: Write failing transport tests**

Exercise the actual exported Worker with these requests:
- Legacy `initialize` returns `protocolVersion`, `capabilities.tools`, and `serverInfo`; `notifications/initialized` returns 202 with an empty body.
- `tools/list` returns exactly `list_facets`, `search_recipes`, `mix_recipes`, each with a closed JSON Schema and read-only annotations.
- Legacy `tools/call` executes all three tools and returns both text content and `structuredContent`.
- Modern `server/discover` returns `supportedVersions`, `resultType: "complete"`, `ttlMs`, `cacheScope: "public"`, and server metadata.
- Modern `tools/list` includes cache hints; modern `tools/call` succeeds only when `MCP-Protocol-Version`, body `_meta`, `Mcp-Method`, and `Mcp-Name` agree.
- Unsupported modern versions return HTTP 400 / JSON-RPC `-32022`; header mismatches return HTTP 400 / `-32020`; unknown methods return `-32601`; malformed JSON returns `-32700`.
- Invalid tool arguments return a successful JSON-RPC envelope with tool result `isError: true`, not an HTTP 500.
- GET and DELETE return 405; cross-origin `Origin` returns 403; bodies over 256 KiB return 413.
- The 121st request from one test IP in one hour returns HTTP 429, while another IP can still connect.
- Responses contain `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and never emit a session ID.

Run: `npm run test:worker`
Expected before implementation: `/mcp` falls through to static handling and tests FAIL.

- [ ] **Step 2: Implement the MCP handler**

Route both `/mcp` and `/mcp/` in `worker/src/index.js`:

```js
if (path === "/mcp" || path === "/mcp/") {
  return withSecurityHeaders(await handleMcp(request, env, clientIp(request)));
}
```

Implement one POST message per request. Modern results include:

```js
{
  resultType: "complete",
  _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO }
}
```

Discovery and list results additionally include `ttlMs: 300000` and `cacheScope: "public"`. Tool results use:

```js
{
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  structuredContent: data,
  isError: false
}
```

Run: `npm run test:worker`
Expected: all protocol, validation, security, and regression tests PASS.

### Task 3: Publish official installation instructions and truthful account state

**Files:**
- Modify: `src/views/ConnectPage.astro`
- Modify: `src/views/AccountPage.astro`
- Modify: `src/views/LegalPage.astro`
- Test: `test/production.test.mjs`

**Interfaces:**
- Consumes: the deployed public endpoint and three verified tool names.
- Produces: copyable official configuration and updated public/anonymous privacy wording.

- [ ] **Step 1: Replace the old availability assertions with failing live-service assertions**

Assert the connect page contains `https://aglaia.design/mcp`, `mcpServers`, `"type": "http"`, all three tool names, a copyable JSON configuration, and a statement that no token is required. Assert it no longer says `连通验收中` or `正式安装地址尚未发布`. Assert the account page says public read-only access needs no token and does not promise personal MCP usage.

Run: `npm run test:production`
Expected before implementation: FAIL on old copy and absent configuration.

- [ ] **Step 2: Update copy without changing the continuous-table design**

Publish this configuration as text, not as a claim that every client uses the same UI:

```json
{
  "mcpServers": {
    "aglaia": {
      "type": "http",
      "url": "https://aglaia.design/mcp"
    }
  }
}
```

Explain that clients supporting remote Streamable HTTP can paste this into their MCP configuration; clients with a native remote-server form only need the URL. Keep the original verification prompt available. Update legal text to describe anonymous security/rate-limit logs rather than personal tokens or per-account MCP metering.

Run: `npm run test:production && npm run build`
Expected: all checks PASS and the Worker bundle plus `_routes.json` build successfully.

### Task 4: Production deployment and independent protocol/client acceptance

**Files:**
- Create: `scripts/qa-mcp-production.mjs`
- Create only as a final QA output: `qa/mcp-production/report.json`
- No production data migration is required.

**Interfaces:**
- Consumes: `https://aglaia.design/mcp`.
- Produces: recorded legacy and modern tool-list/call results and a real recipe for a sample SaaS site.

- [ ] **Step 1: Deploy the exact verified build**

Run: `npx wrangler pages deploy dist --project-name aglaia --branch main`
Expected: deployment succeeds; then verify the production hostname, not only the preview deployment URL.

- [ ] **Step 2: Verify both protocol eras against production**

The script must perform real POSTs for modern discovery and legacy initialize, then call:

```js
{ name: "list_facets", arguments: {} }
{ name: "search_recipes", arguments: { industry: "technology", style: "systematic", query: "SaaS product landing page", collection: "all", limit: 5 } }
{ name: "mix_recipes", arguments: { brand: "Northstar", primary_recipe_id: "linear", industry: "SaaS", audience: "small product teams", language: "English", style: "systematic", palette_id: "linear-dark", need: "A single-page product landing page with a clear demo CTA", content: "Product overview, three features, changelog, two testimonials marked as placeholders, final CTA" } }
```

Expected: all responses are valid JSON-RPC, search contains Linear, and mix contains a complete original-design prompt and copy boundary. Save only non-sensitive responses in the QA report.

- [ ] **Step 3: Connect the current Kimi client through its supported remote-MCP UI**

Use the official URL only. If this client build exposes no user-controlled remote MCP addition flow, report that limitation explicitly and keep the independent official-protocol acceptance results; do not claim client registration. If registration succeeds, reload the exposed tools and make the same three calls through the registered Aglaia tools.

- [ ] **Step 4: Final regression and cleanup**

Run `npm run test:worker`, `npm run test:production`, and `npm run build`; inspect the production connect page on desktop/mobile if changed visually. Do not leave temporary development servers, authentication sessions, or diagnostic secrets. Report exact test counts and distinguish protocol verification from in-client registration.
