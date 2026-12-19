// 工作台 HTTP：认证后的任务创建、幂等入队、历史读取与站长模型配置。
import { objectStorageProvider, studioStorageAvailable } from "./object-storage.js";
import { rateLimited } from "./security.js";
import { createDesignBrief } from "./studio-brief.js";
import { PALETTES, styleAllowed } from "./design-catalog.js";
import { applyPreferences, paletteForDirection, resolvePreferences } from "./design-library.js";
import { publicDraft, saveDraft } from "./studio-drafts.js";
import { downloadGeneration } from "./studio-download.js";
import { normalizePages, pageCost, rewritePreviewLinks, inlinePreviewStyles } from "./site-files.js";
import { removeAsset } from "./studio-assets.js";
import { queueSettings, saveQueueSettings } from "./studio-queue.js";
import {
  COST_EDIT, COST_NEW_SITE, InsufficientCredits, freezeForGeneration,
  hasDownloadEntitlement, releaseCharge,
} from "./billing.js";
import {
  assetsForGeneration,
  attachGenerationAssets,
  createStudioAssetHandlers,
  deleteGenerationWithAssets,
  materializeGenerationHtml,
  publicGenerationAssets,
} from "./studio-assets.js";
import {
  MODEL_RE,
  PROVIDERS,
  clean,
  encryptApiKey,
  publicSettings,
  requestModel,
  resolvedSettings,
  storedSettings,
} from "./llm.js";

export const STUDIO_OWNER_EMAIL = "tartarusxie@gmail.com";
export const isStudioOwner = (session) => Boolean(session?.user?.role === "admin" && session.user.email === STUDIO_OWNER_EMAIL);

async function sha256(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function publicGeneration(row, includeHtml = true) {
  let input = {};
  let direction = {};
  try { input = JSON.parse(row.input_json || "{}"); } catch {}
  try { direction = JSON.parse(row.direction_json || "{}"); } catch {}
  const active = row.status === "pending";
  const status = active ? (row.stage === "queued" ? "queued" : "running") : row.status;
  return {
    id: row.id,
    status,
    stage: row.stage || (active ? "queued" : "completed"),
    input,
    direction,
    html: includeHtml && row.status === "succeeded" ? row.html : undefined,
    pages: (() => { try { return JSON.parse(row.pages_json || "{}").pages || [{ path: "index.html", title: "首页" }]; } catch { return [{ path: "index.html", title: "首页" }]; } })(),
    model: row.model || "",
    usage: { prompt_tokens: Number(row.prompt_tokens) || 0, completion_tokens: Number(row.completion_tokens) || 0 },
    error: row.error_message || "",
    parent_id: row.parent_id || null,
    root_id: row.root_id || row.id,
    version: Number(row.version) || 1,
    revision_instruction: row.revision_instruction || "",
    attempts: Number(row.attempts) || 0,
    created_at: new Date(row.created_at * 1000).toISOString(),
    updated_at: new Date((row.updated_at || row.created_at) * 1000).toISOString(),
    completed_at: row.completed_at ? new Date(row.completed_at * 1000).toISOString() : null,
  };
}

export function validateInput(body) {
  const input = {
    brand: clean(body.brand, 80),
    industry: clean(body.industry, 100),
    audience: clean(body.audience, 200),
    language: clean(body.language, 40) || "中文",
    style: clean(body.style, 100),
    color: clean(body.color, 7).toLowerCase(),
    palette: body.palette && typeof body.palette === "object" && !Array.isArray(body.palette) ? body.palette : undefined,
    need: clean(body.need, 4000),
    description: clean(body.description, 4000),
    content: clean(body.content, 5000),
    asset_ids: Array.isArray(body.asset_ids) ? [...new Set(body.asset_ids.filter((id) => typeof id === "string"))].slice(0, 30) : [],
    recipe_entry: Number.isInteger(Number(body.recipe_entry)) && Number(body.recipe_entry) > 0 ? Number(body.recipe_entry) : undefined,
  };
  input.pages = normalizePages(body.pages, body.page_count);
  input.page_count = input.pages.length;
  const required = ["brand", "industry", "audience", "style", "need"];
  for (const field of required) if (!input[field]) return { field, input: null };
  if (!/^#[0-9a-f]{6}$/.test(input.color)) return { field: "color", input: null };
  return { field: "", input };
}

async function idempotentExisting(request, env, session) {
  const key = request.headers.get("Idempotency-Key");
  if (!key) return { keyHash: null, existing: null };
  if (key.length < 8 || key.length > 200) return { invalid: true };
  const keyHash = await sha256(`${session.userId}:${key}`);
  const existing = await env.DB.prepare("SELECT * FROM generation_runs WHERE user_id = ? AND idempotency_key_hash = ?").bind(session.userId, keyHash).first();
  return { keyHash, existing };
}

async function capacityAvailable(env, userId) {
  const counts = await env.DB.prepare("SELECT SUM(CASE WHEN stage = 'queued' THEN 1 ELSE 0 END) AS queued, SUM(CASE WHEN stage != 'queued' THEN 1 ELSE 0 END) AS running FROM generation_runs WHERE user_id = ? AND status = 'pending'").bind(userId).first();
  return { queued: Number(counts?.queued) || 0, running: Number(counts?.running) || 0, available: (Number(counts?.running) || 0) < 1 && (Number(counts?.queued) || 0) < 2 };
}

async function insertQueuedGeneration(env, { id, userId, input, model, now, keyHash, rootId, parentId = null, version = 1, instruction = "", direction = {}, draftId = null }) {
  await env.DB.prepare(`INSERT INTO generation_runs (
    id, user_id, status, input_json, html, model, prompt_tokens, completion_tokens, error_message, created_at, completed_at,
    stage, parent_id, root_id, version, revision_instruction, direction_json, idempotency_key_hash, draft_id, attempts, queued_at, started_at, updated_at
  ) VALUES (?, ?, 'pending', ?, '', ?, 0, 0, '', ?, NULL, 'queued', ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?)`)
    .bind(id, userId, JSON.stringify(input), model, now, parentId, rootId, version, instruction, JSON.stringify(direction || {}), keyHash, draftId, now, now).run();
}

async function enqueue(env, id) {
  if (!env.GENERATION_QUEUE?.send) throw new Error("generation_queue_unavailable");
  await env.GENERATION_QUEUE.send({ generation_id: id, message_nonce: crypto.randomUUID() });
}

export function createStudioHandlers({ json, err, readJsonBody, clientIp }) {
  const handleAssets = createStudioAssetHandlers({ json, err, isOwner: isStudioOwner });

  async function status(env, session) {
    const { safe } = await resolvedSettings(env);
    const queue = await queueSettings(env);
    return json({
      generation_available: safe.enabled && safe.has_api_key && Boolean(env.GENERATION_QUEUE) && !queue.paused,
      storage_available: studioStorageAvailable(env),
      storage_provider: objectStorageProvider(env),
      model: safe.model,
      queue_paused: queue.paused,
      owner: isStudioOwner(session),
    });
  }

  async function createBrief(request, env, session) {
    if (await rateLimited(env, "studio-brief-user", session.userId, 12, 3600_000) || await rateLimited(env, "studio-brief-ip", clientIp(request), 40, 3600_000)) {
      return err("too_many_requests", "设计推荐请求较多，请稍后再试", 429);
    }
    const body = await readJsonBody(request);
    if (!body || !clean(body.brand, 80) || !clean(body.description || body.need, 4000)) return err("validation_error", "请填写品牌名和网站描述", 400, "description");
    try {
      return json(await createDesignBrief(env, body, { userId: session.userId }));
    } catch (error) {
      if (error?.message === "generation_unavailable") return err("generation_unavailable", "设计推荐服务尚未启用", 503);
      if (error?.message === "brief_invalid") return err("brief_invalid", "设计推荐未通过目录校验，请重试", 502);
      if (error?.message === "brief_preferences_invalid") return err("validation_error", "所选风格或配色无效，请重新选择", 400, "preferences");
      return err("brief_failed", "暂时无法整理设计方向，请稍后重试", 502);
    }
  }

  async function drafts(request, env, session, id = null) {
    if (request.method === "GET" && !id) {
      const { results } = await env.DB.prepare("SELECT * FROM studio_drafts WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100").bind(session.userId).all();
      return json({ drafts: (results || []).map(publicDraft) });
    }
    if (request.method === "GET") {
      const row = await env.DB.prepare("SELECT * FROM studio_drafts WHERE id = ? AND user_id = ?").bind(id, session.userId).first();
      return row ? json({ draft: publicDraft(row) }) : err("not_found", "草稿不存在", 404);
    }
    if (request.method === "DELETE") {
      const row = await env.DB.prepare("SELECT * FROM studio_drafts WHERE id = ? AND user_id = ?").bind(id, session.userId).first();
      if (!row) return err("not_found", "草稿不存在", 404);
      if (row.submitted_generation_id) return err("draft_submitted", "已提交草稿请通过生成历史管理", 409);
      const { results: assets } = await env.DB.prepare("SELECT a.* FROM studio_assets a JOIN draft_assets d ON d.asset_id = a.id WHERE d.draft_id = ?").bind(id).all();
      await env.DB.prepare("DELETE FROM draft_assets WHERE draft_id = ?").bind(id).run();
      await env.DB.prepare("DELETE FROM studio_drafts WHERE id = ? AND user_id = ?").bind(id, session.userId).run();
      for (const asset of assets || []) {
        const references = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM generation_assets WHERE asset_id = ?) AS generations, (SELECT COUNT(*) FROM draft_assets WHERE asset_id = ?) AS drafts").bind(asset.id, asset.id).first();
        if (!Number(references?.generations) && !Number(references?.drafts)) await removeAsset(env, asset);
      }
      return json({ ok: true });
    }
    try {
      const body = await readJsonBody(request);
      const row = await saveDraft(env, session, body, request.method === "POST" ? null : id);
      if (!row) return err("not_found", "草稿不存在", 404);
      return json({ draft: publicDraft(row) }, request.method === "POST" ? 201 : 200);
    } catch (error) {
      if (["draft_invalid", "draft_assets_invalid"].includes(error?.message)) return err("validation_error", "草稿内容或素材引用无效", 400);
      throw error;
    }
  }

  async function history(request, env, session) {
    const filter = new URL(request.url).searchParams.get("filter") || "all";
    if (!["all", "draft", "active", "failed", "completed"].includes(filter)) return err("validation_error", "历史筛选条件无效", 400, "filter");
    const [{ results: draftRows }, { results: generationRows }] = await Promise.all([
      env.DB.prepare("SELECT * FROM studio_drafts WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100").bind(session.userId).all(),
      env.DB.prepare("SELECT * FROM generation_runs WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100").bind(session.userId).all(),
    ]);
    const draftsItems = (draftRows || []).filter((row) => !row.submitted_generation_id).map((row) => ({ kind: "draft", status: "draft", ...publicDraft(row) }));
    const generationItems = (generationRows || []).map((row) => {
      const generation = publicGeneration(row, false);
      return { kind: "generation", id: row.id, title: generation.input.brand || "未命名网站", status: generation.status, generation };
    });
    let items = [...draftsItems, ...generationItems].sort((a, b) => {
      const aTime = a.kind === "draft" ? a.updated_at : a.generation.updated_at;
      const bTime = b.kind === "draft" ? b.updated_at : b.generation.updated_at;
      return bTime.localeCompare(aTime);
    });
    if (filter === "draft") items = items.filter((item) => item.kind === "draft");
    if (filter === "active") items = items.filter((item) => item.kind === "generation" && ["queued", "running"].includes(item.status));
    if (filter === "failed") items = items.filter((item) => item.kind === "generation" && item.status === "failed");
    if (filter === "completed") items = items.filter((item) => item.kind === "generation" && item.status === "succeeded");
    return json({ items: items.slice(0, 100) });
  }

  async function download(env, session, id, format) {
    if (!["html", "zip"].includes(format)) return err("validation_error", "下载格式只支持 html 或 zip", 400, "format");
    const row = await env.DB.prepare("SELECT * FROM generation_runs WHERE id = ?").bind(id).first();
    if (!row || (row.user_id !== session.userId && !isStudioOwner(session))) return err("not_found", "生成记录不存在", 404);
    if (row.status !== "succeeded") return err("generation_not_ready", "只有已完成的版本可以下载", 409);
    if (!isStudioOwner(session) && !(await hasDownloadEntitlement(env, session.userId, id))) {
      return err("download_locked", "免费预览的下载尚未解锁，购买任意套餐后即可下载", 402);
    }
    try {
      return await downloadGeneration(env, row, format);
    } catch (error) {
      if (error?.message === "download_html_too_large") return err("download_html_too_large", "内嵌图片后的 HTML 较大，请下载 ZIP 完整包", 413);
      return err("download_failed", "下载文件暂时无法生成，请稍后重试", 502);
    }
  }

  // credits 冻结：站长豁免；余额不足 402 且不创建任务。
  async function freezeOrError(env, session, generationId, version, amount) {
    if (isStudioOwner(session)) return null;
    try {
      await freezeForGeneration(env, { userId: session.userId, generationId, version, amount });
      return null;
    } catch (error) {
      if (error instanceof InsufficientCredits) {
        return err("insufficient_credits", `credits 不足：本次需要 ${amount}，当前余额 ${error.balance}`, 402);
      }
      throw error;
    }
  }

  async function createGeneration(request, env, session) {
    const body = await readJsonBody(request);
    if (!body) return err("bad_request", "请求体不是合法 JSON", 400);
    const idem = await idempotentExisting(request, env, session);
    if (idem.invalid) return err("validation_error", "Idempotency-Key 长度需为 8–200 个字符", 400, "Idempotency-Key");
    if (idem.existing) return json({ generation: publicGeneration(idem.existing, false), duplicate: true }, 202);
    if ((await queueSettings(env)).paused) return err("generation_queue_paused", "站长暂时暂停了新任务，请稍后再试", 503);
    const { field, input } = validateInput(body);
    if (field) return err("validation_error", "请完整填写品牌、行业、用户、语言、风格、主色与需求", 400, field);
    if (body.direction?.id || body.palette_id) {
      const palette = paletteForDirection(body.palette_id || body.direction?.palette_id);
      if (!palette || input.color !== palette.accent) return err("validation_error", "智能设计方向已失效，请重新选择", 400, "direction");
      input.palette = { ...palette };
      input.palette_id = body.palette_id || body.direction.palette_id;
      if (!input.recipe_entry && Number(body.direction?.recipe_entry) > 0) input.recipe_entry = Number(body.direction.recipe_entry);
    }
    // 专家偏好硬约束：库内风格/配色由服务端解析覆盖，客户端传什么都以库为准。
    const preferences = resolvePreferences(body.preferences);
    if (preferences?.error) return err("validation_error", "所选风格或配色无效，请重新选择", 400, "preferences");
    if (preferences) applyPreferences(input, preferences);
    const capacity = await capacityAvailable(env, session.userId);
    if (!capacity.available) return err("studio_capacity", "你已有任务正在生成或排队，请等待完成后再提交", 429);
    const assetResult = await assetsForGeneration(env, session.userId, input.asset_ids);
    if (assetResult.error) return err("invalid_assets", assetResult.error, 400, "asset_ids");
    const { safe, apiKey } = await resolvedSettings(env);
    if (!safe.enabled || !apiKey) return err("generation_unavailable", "站长尚未配置或启用生成服务", 503);
    if (!env.GENERATION_QUEUE) return err("generation_unavailable", "生成队列尚未配置", 503);
    const id = `gen_${crypto.randomUUID()}`;
    const now = Math.floor(Date.now() / 1000);
    const draftId = clean(body.draft_id, 100) || null;
    if (draftId) {
      const draft = await env.DB.prepare("SELECT id FROM studio_drafts WHERE id = ? AND user_id = ?").bind(draftId, session.userId).first();
      if (!draft) return err("validation_error", "草稿不存在或不属于当前账号", 400, "draft_id");
    }
    const freezeError = await freezeOrError(env, session, id, 1, pageCost(input.page_count));
    if (freezeError) return freezeError;
    try {
      await insertQueuedGeneration(env, { id, userId: session.userId, input, model: safe.model, now, keyHash: idem.keyHash, rootId: id, direction: body.direction, draftId });
    } catch (error) {
      await releaseCharge(env, id).catch(() => {});
      if (idem.keyHash) {
        const existing = await env.DB.prepare("SELECT * FROM generation_runs WHERE user_id = ? AND idempotency_key_hash = ?").bind(session.userId, idem.keyHash).first();
        if (existing) return json({ generation: publicGeneration(existing, false), duplicate: true }, 202);
      }
      throw error;
    }
    await attachGenerationAssets(env, id, assetResult.assets || []);
    try {
      await enqueue(env, id);
    } catch {
      await releaseCharge(env, id).catch(() => {});
      await env.DB.prepare("UPDATE generation_runs SET status = 'failed', stage = 'completed', error_message = '任务入队失败，请重新提交', completed_at = ?, updated_at = ? WHERE id = ?").bind(now, now, id).run();
      return err("generation_queue_unavailable", "任务暂时无法入队，请重新提交", 503);
    }
    const row = await env.DB.prepare("SELECT * FROM generation_runs WHERE id = ?").bind(id).first();
    if (draftId) await env.DB.prepare("UPDATE studio_drafts SET submitted_generation_id = ?, updated_at = ? WHERE id = ? AND user_id = ?").bind(id, Math.floor(Date.now() / 1000), draftId, session.userId).run();
    return json({ generation: publicGeneration(row, false), duplicate: false }, 202);
  }

  async function createRevision(request, env, session, parentId) {
    const body = await readJsonBody(request);
    if (!body) return err("bad_request", "请求体不是合法 JSON", 400);
    const instruction = clean(body.instruction || body.revision_instruction, 3000);
    if (!instruction) return err("validation_error", "请说明需要修改的内容", 400, "instruction");
    const idem = await idempotentExisting(request, env, session);
    if (idem.invalid) return err("validation_error", "Idempotency-Key 长度需为 8–200 个字符", 400, "Idempotency-Key");
    if (idem.existing) return json({ generation: publicGeneration(idem.existing, false), duplicate: true }, 202);
    if ((await queueSettings(env)).paused) return err("generation_queue_paused", "站长暂时暂停了新任务，请稍后再试", 503);
    const parent = await env.DB.prepare("SELECT * FROM generation_runs WHERE id = ?").bind(parentId).first();
    if (!parent || parent.user_id !== session.userId) return err("not_found", "父版本不存在", 404);
    if (parent.status !== "succeeded") return err("generation_not_ready", "只有已完成的版本可以继续修改", 409);
    const capacity = await capacityAvailable(env, session.userId);
    if (!capacity.available) return err("studio_capacity", "你已有任务正在生成或排队，请等待完成后再提交", 429);
    const { safe, apiKey } = await resolvedSettings(env);
    if (!safe.enabled || !apiKey || !env.GENERATION_QUEUE) return err("generation_unavailable", "生成服务暂不可用", 503);
    let input;
    try { input = JSON.parse(parent.input_json); } catch { return err("generation_parent_invalid", "父版本简报无效", 409); }
    const assetResult = await assetsForGeneration(env, session.userId, input.asset_ids || []);
    if (assetResult.error) return err("invalid_assets", assetResult.error, 400, "asset_ids");
    const rootId = parent.root_id || parent.id;
    const revisionDraftId = clean(body.draft_id, 100) || null;
    if (revisionDraftId) {
      const draft = await env.DB.prepare("SELECT id FROM studio_drafts WHERE id = ? AND user_id = ?").bind(revisionDraftId, session.userId).first();
      if (!draft) return err("validation_error", "修改草稿不存在或不属于当前账号", 400, "draft_id");
    }
    const versionRow = await env.DB.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM generation_runs WHERE root_id = ? AND user_id = ?").bind(rootId, session.userId).first();
    const id = `gen_${crypto.randomUUID()}`;
    const now = Math.floor(Date.now() / 1000);
    const version = (Number(versionRow?.version) || 0) + 1;
    const freezeError = await freezeOrError(env, session, id, version, COST_EDIT);
    if (freezeError) return freezeError;
    await insertQueuedGeneration(env, {
      id, userId: session.userId, input, model: safe.model, now, keyHash: idem.keyHash, rootId, parentId,
      version, instruction, direction: JSON.parse(parent.direction_json || "{}"), draftId: clean(body.draft_id, 100) || null,
    });
    await attachGenerationAssets(env, id, assetResult.assets || []);
    try {
      await enqueue(env, id);
    } catch {
      await releaseCharge(env, id).catch(() => {});
      await env.DB.prepare("UPDATE generation_runs SET status = 'failed', stage = 'completed', error_message = '任务入队失败，请重新提交', completed_at = ?, updated_at = ? WHERE id = ?").bind(now, now, id).run();
      return err("generation_queue_unavailable", "任务暂时无法入队，请重新提交", 503);
    }
    const row = await env.DB.prepare("SELECT * FROM generation_runs WHERE id = ?").bind(id).first();
    if (revisionDraftId) await env.DB.prepare("UPDATE studio_drafts SET submitted_generation_id = ?, updated_at = ? WHERE id = ? AND user_id = ?").bind(id, now, revisionDraftId, session.userId).run();
    return json({ generation: publicGeneration(row, false), duplicate: false }, 202);
  }

  async function getGeneration(env, session, id) {
    const row = await env.DB.prepare("SELECT * FROM generation_runs WHERE id = ?").bind(id).first();
    if (!row || (row.user_id !== session.userId && !isStudioOwner(session))) return err("not_found", "生成记录不存在", 404);
    const generation = publicGeneration(row);
    if (row.status === "succeeded") generation.html = await materializeGenerationHtml(env, id, row.html);
    generation.assets = await publicGenerationAssets(env, id);
    return json({ generation });
  }

  async function previewGeneration(env, session, id, pagePath = "index.html") {
    const row = await env.DB.prepare("SELECT * FROM generation_runs WHERE id = ?").bind(id).first();
    if (!row || (row.user_id !== session.userId && !isStudioOwner(session))) return err("not_found", "生成记录不存在", 404);
    if (row.status !== "succeeded" || !row.html) return err("generation_not_ready", "只有已完成的版本可以预览", 409);
    let files = {};
    try { files = JSON.parse(row.pages_json || "{}").files || {}; } catch {}
    if (!Object.keys(files).length) files = { "index.html": row.html };
    const raw = files[pagePath];
    if (!raw) return err("not_found", "预览页面不存在", 404);
    if (pagePath.endsWith(".css")) {
      return new Response(raw, { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    const materialized = await materializeGenerationHtml(env, id, raw);
    const html = inlinePreviewStyles(rewritePreviewLinks(materialized, id, Object.keys(files)), files["styles.css"]);
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "SAMEORIGIN",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline' 'self'; style-src 'unsafe-inline' 'self'; img-src data: blob: https:; font-src data:; connect-src 'none'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
      },
    });
  }

  async function deleteGeneration(env, session, id) {
    const row = await env.DB.prepare("SELECT id, user_id FROM generation_runs WHERE id = ?").bind(id).first();
    if (!row || (row.user_id !== session.userId && !isStudioOwner(session))) return err("not_found", "生成记录不存在", 404);
    const result = await deleteGenerationWithAssets(env, id);
    return json({ ok: true, deleted_assets: result.deletedAssets });
  }

  async function overview(env) {
    const users = await env.DB.prepare("SELECT COUNT(*) AS total FROM users").first();
    const stats = await env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed, COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens FROM generation_runs").first();
    const usageStats = await env.DB.prepare("SELECT COALESCE(SUM(CASE WHEN kind = 'brief' THEN prompt_tokens + completion_tokens END), 0) AS brief_tokens, COALESCE(SUM(CASE WHEN kind = 'website' THEN prompt_tokens + completion_tokens END), 0) AS website_tokens, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total_tokens, COUNT(*) AS model_calls FROM model_usage").first();
    const assetStats = await env.DB.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(size_bytes), 0) AS bytes, SUM(CASE WHEN parse_status IN ('parsed', 'partial') THEN 1 ELSE 0 END) AS parsed, SUM(CASE WHEN parse_status IN ('failed', 'unsupported') THEN 1 ELSE 0 END) AS issues FROM studio_assets").first();
    const { results } = await env.DB.prepare("SELECT g.*, u.email, u.nickname FROM generation_runs g JOIN users u ON u.id = g.user_id ORDER BY g.created_at DESC LIMIT 12").all();
    const queueStats = await env.DB.prepare(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'pending' AND stage = 'queued' THEN 1 ELSE 0 END) AS queued,
      SUM(CASE WHEN status = 'pending' AND stage != 'queued' THEN 1 ELSE 0 END) AS running,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
      AVG(CASE WHEN started_at IS NOT NULL AND queued_at IS NOT NULL THEN started_at - queued_at END) AS average_wait_seconds,
      AVG(CASE WHEN completed_at IS NOT NULL AND started_at IS NOT NULL THEN completed_at - started_at END) AS average_generation_seconds,
      SUM(CASE WHEN error_message LIKE '%频繁%' THEN 1 ELSE 0 END) AS rate_limit_errors,
      SUM(CASE WHEN error_message LIKE '%超时%' THEN 1 ELSE 0 END) AS timeout_errors,
      SUM(CASE WHEN error_message LIKE '%长度上限%' THEN 1 ELSE 0 END) AS truncation_errors
      FROM generation_runs`).first();
    const settings = await queueSettings(env);
    const queue = {
      ...settings,
      queued: Number(queueStats?.queued) || 0,
      running: Number(queueStats?.running) || 0,
      failed: Number(queueStats?.failed) || 0,
      succeeded: Number(queueStats?.succeeded) || 0,
      average_wait_seconds: Math.round(Number(queueStats?.average_wait_seconds) || 0),
      average_generation_seconds: Math.round(Number(queueStats?.average_generation_seconds) || 0),
      rate_limit_errors: Number(queueStats?.rate_limit_errors) || 0,
      timeout_errors: Number(queueStats?.timeout_errors) || 0,
      truncation_errors: Number(queueStats?.truncation_errors) || 0,
    };
    return json({
      stats: { users: Number(users?.total) || 0, generations: Number(stats?.total) || 0, succeeded: Number(stats?.succeeded) || 0, failed: Number(stats?.failed) || 0, prompt_tokens: Number(stats?.prompt_tokens) || 0, completion_tokens: Number(stats?.completion_tokens) || 0, brief_tokens: Number(usageStats?.brief_tokens) || 0, website_tokens: Number(usageStats?.website_tokens) || 0, total_tokens: Number(usageStats?.total_tokens) || 0, model_calls: Number(usageStats?.model_calls) || 0, assets: Number(assetStats?.total) || 0, asset_bytes: Number(assetStats?.bytes) || 0, parsed_assets: Number(assetStats?.parsed) || 0, asset_issues: Number(assetStats?.issues) || 0 },
      recent: (results || []).map((row) => ({ ...publicGeneration(row, false), email: row.email, nickname: row.nickname })),
      queue,
    });
  }

  async function updateQueue(request, env) {
    const body = await readJsonBody(request);
    try {
      const queue = await saveQueueSettings(env, body);
      return json({ queue });
    } catch (error) {
      if (error?.message === "queue_concurrency_invalid") return err("validation_error", "全站并发需为 1–10 的整数", 400, "concurrency");
      throw error;
    }
  }

  async function retryGeneration(env, id) {
    if ((await queueSettings(env)).paused) return err("generation_queue_paused", "请先恢复新任务接收，再重试失败任务", 503);
    const row = await env.DB.prepare("SELECT * FROM generation_runs WHERE id = ?").bind(id).first();
    if (!row) return err("not_found", "生成记录不存在", 404);
    if (row.status !== "failed") return err("generation_not_failed", "只有失败任务可以由站长重试", 409);
    const now = Math.floor(Date.now() / 1000);
    // 失败时冻结已释放；重试前重新冻结（余额不足不阻塞站长重试）。
    // 无收费记录（站长本人任务）不新建冻结。
    const priorCharge = await env.DB.prepare(
      "SELECT state FROM generation_charges WHERE generation_id = ?",
    ).bind(id).first();
    if (priorCharge?.state === "released") {
      let retryInput = {}; try { retryInput = JSON.parse(row.input_json || "{}"); } catch {}
      const chargeAmount = row.parent_id ? COST_EDIT : pageCost(retryInput.page_count || retryInput.pages?.length);
      await freezeForGeneration(env, {
        userId: row.user_id, generationId: id, version: Number(row.version) || 1, amount: chargeAmount,
      }).catch(() => {});
    }
    await env.DB.prepare(`UPDATE generation_runs SET status = 'pending', stage = 'queued', error_message = '',
      completed_at = NULL, started_at = NULL, queued_at = ?, updated_at = ?, attempts = 0 WHERE id = ? AND status = 'failed'`)
      .bind(now, now, id).run();
    try {
      await enqueue(env, id);
    } catch {
      await releaseCharge(env, id).catch(() => {});
      await env.DB.prepare("UPDATE generation_runs SET status = 'failed', stage = 'completed', error_message = '任务重试入队失败', completed_at = ?, updated_at = ? WHERE id = ?").bind(now, now, id).run();
      return err("generation_queue_unavailable", "任务暂时无法入队", 503);
    }
    const updated = await env.DB.prepare("SELECT * FROM generation_runs WHERE id = ?").bind(id).first();
    return json({ generation: publicGeneration(updated, false) }, 202);
  }

  async function updateSettings(request, env) {
    const body = await readJsonBody(request);
    if (!body) return err("bad_request", "请求体不是合法 JSON", 400);
    const existing = await storedSettings(env);
    const provider = clean(body.provider, 30) || existing?.provider || "openai";
    if (!PROVIDERS[provider]) return err("validation_error", "请选择受支持的模型服务商", 400, "provider");
    const model = clean(body.model, 100) || PROVIDERS[provider].defaultModel;
    if (!MODEL_RE.test(model)) return err("validation_error", "模型名称格式不正确", 400, "model");
    const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
    if (apiKey.length > 300) return err("validation_error", "API Key 长度不正确", 400, "api_key");
    let encrypted = existing?.api_key_encrypted || "";
    if (body.clear_api_key === true) encrypted = "";
    else if (apiKey) encrypted = await encryptApiKey(env, apiKey);
    const enabled = body.enabled === undefined ? Boolean(existing?.enabled) : body.enabled === true;
    if (enabled && !encrypted) return err("validation_error", "启用生成服务前请先配置 API Key", 400, "api_key");
    const settings = { provider, model, enabled, api_key_encrypted: encrypted, updated_at: Math.floor(Date.now() / 1000) };
    await env.DB.prepare("INSERT INTO site_settings (key, value_json, updated_at) VALUES ('llm', ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at").bind(JSON.stringify(settings), settings.updated_at).run();
    return json({ settings: publicSettings(settings) });
  }

  async function testSettings(env) {
    const { safe, apiKey } = await resolvedSettings(env);
    if (!apiKey) return err("generation_unavailable", "请先保存 API Key", 400);
    const started = Date.now();
    try {
      await requestModel(env, safe, apiKey, [{ role: "user", content: "Reply only with OK." }], 12);
      return json({ ok: true, latency_ms: Date.now() - started, model: safe.model, provider: safe.provider_label });
    } catch (error) {
      return err("provider_test_failed", error?.name === "AbortError" ? "连接超时，请检查服务商状态" : "连接失败，请检查 API Key、模型名称与服务商额度", 502);
    }
  }

  return async function handleStudio(request, env, session) {
    const path = new URL(request.url).pathname;
    if (path === "/api/studio/status" && request.method === "GET") return status(env, session);
    if (path === "/api/studio/briefs" && request.method === "POST") return createBrief(request, env, session);
    if (path === "/api/studio/history" && request.method === "GET") return history(request, env, session);
    if (path === "/api/studio/drafts" && ["GET", "POST"].includes(request.method)) return drafts(request, env, session);
    const draftMatch = path.match(/^\/api\/studio\/drafts\/(dft_[A-Za-z0-9-]+)$/);
    if (draftMatch && ["GET", "PUT", "DELETE"].includes(request.method)) return drafts(request, env, session, draftMatch[1]);
    if (path === "/api/studio/assets" || path === "/api/studio/assets/upload" || path.startsWith("/api/studio/assets/") || path === "/api/studio/admin/assets/cleanup") return handleAssets(request, env, session);
    if (path === "/api/studio/generations" && request.method === "POST") return createGeneration(request, env, session);
    const revisionMatch = path.match(/^\/api\/studio\/generations\/(gen_[A-Za-z0-9-]+)\/revisions$/);
    if (revisionMatch && request.method === "POST") return createRevision(request, env, session, revisionMatch[1]);
    const downloadMatch = path.match(/^\/api\/studio\/generations\/(gen_[A-Za-z0-9-]+)\/download$/);
    if (downloadMatch && request.method === "GET") return download(env, session, downloadMatch[1], new URL(request.url).searchParams.get("format") || "html");
    const previewMatch = path.match(/^\/api\/studio\/generations\/(gen_[A-Za-z0-9-]+)\/preview(?:\/([a-z0-9][a-z0-9-]*\.(?:html|css)))?$/);
    if (previewMatch && request.method === "GET") return previewGeneration(env, session, previewMatch[1], previewMatch[2] || "index.html");
    const generationMatch = path.match(/^\/api\/studio\/generations\/(gen_[A-Za-z0-9-]+)$/);
    if (generationMatch && request.method === "GET") return getGeneration(env, session, generationMatch[1]);
    if (generationMatch && request.method === "DELETE") return deleteGeneration(env, session, generationMatch[1]);
    if (path.startsWith("/api/studio/admin/")) {
      if (!isStudioOwner(session)) return err("forbidden", "没有站长权限", 403);
      if (path === "/api/studio/admin/overview" && request.method === "GET") return overview(env);
      if (path === "/api/studio/admin/queue" && request.method === "PUT") return updateQueue(request, env);
      const retryMatch = path.match(/^\/api\/studio\/admin\/generations\/(gen_[A-Za-z0-9-]+)\/retry$/);
      if (retryMatch && request.method === "POST") return retryGeneration(env, retryMatch[1]);
      if (path === "/api/studio/admin/llm" && request.method === "GET") {
        const { safe } = await resolvedSettings(env);
        return json({ settings: safe, providers: Object.entries(PROVIDERS).map(([value, item]) => ({ value, label: item.label, base_url: item.baseUrl, default_model: item.defaultModel, models: item.models })) });
      }
      if (path === "/api/studio/admin/llm" && request.method === "PUT") return updateSettings(request, env);
      if (path === "/api/studio/admin/llm/test" && request.method === "POST") return testSettings(env);
    }
    return err("not_found", "接口不存在", 404);
  };
}
