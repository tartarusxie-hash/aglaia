// 服务端草稿与素材引用。输入大小有界，所有记录按用户隔离。
import { clean } from "./llm.js";

function parse(value, fallback = {}) {
  try { return JSON.parse(value || ""); } catch { return fallback; }
}

export function publicDraft(row) {
  return {
    id: row.id,
    title: row.title,
    input: parse(row.input_json),
    direction: parse(row.direction_json),
    parent_generation_id: row.parent_generation_id || null,
    submitted_generation_id: row.submitted_generation_id || null,
    created_at: new Date(row.created_at * 1000).toISOString(),
    updated_at: new Date(row.updated_at * 1000).toISOString(),
  };
}

function validPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const input = body.input && typeof body.input === "object" && !Array.isArray(body.input) ? body.input : body;
  const direction = body.direction && typeof body.direction === "object" && !Array.isArray(body.direction) ? body.direction : {};
  const inputJson = JSON.stringify(input);
  const directionJson = JSON.stringify(direction);
  if (inputJson.length > 30_000 || directionJson.length > 12_000) return null;
  return { input, direction, inputJson, directionJson };
}

async function syncDraftAssets(env, draftId, userId, ids) {
  const unique = [...new Set(Array.isArray(ids) ? ids : [])].slice(0, 30);
  for (const id of unique) {
    if (typeof id !== "string" || !/^ast_[A-Za-z0-9-]+$/.test(id)) throw new Error("draft_assets_invalid");
    const row = await env.DB.prepare("SELECT id FROM studio_assets WHERE id = ? AND user_id = ?").bind(id, userId).first();
    if (!row) throw new Error("draft_assets_invalid");
  }
  await env.DB.prepare("DELETE FROM draft_assets WHERE draft_id = ?").bind(draftId).run();
  for (const id of unique) {
    await env.DB.prepare("INSERT INTO draft_assets (draft_id, asset_id) VALUES (?, ?)").bind(draftId, id).run();
    await env.DB.prepare("UPDATE studio_assets SET in_draft = 1, expires_at = 0 WHERE id = ? AND user_id = ?").bind(id, userId).run();
  }
}

export async function saveDraft(env, session, body, draftId = null) {
  const payload = validPayload(body);
  if (!payload) throw new Error("draft_invalid");
  const now = Math.floor(Date.now() / 1000);
  let row;
  if (draftId) {
    row = await env.DB.prepare("SELECT * FROM studio_drafts WHERE id = ? AND user_id = ?").bind(draftId, session.userId).first();
    if (!row) return null;
    const title = clean(payload.input.brand, 80) || row.title || "未命名网站";
    await env.DB.prepare("UPDATE studio_drafts SET title = ?, input_json = ?, direction_json = ?, parent_generation_id = ?, updated_at = ? WHERE id = ? AND user_id = ?")
      .bind(title, payload.inputJson, payload.directionJson, clean(body.parent_generation_id, 100) || null, now, draftId, session.userId).run();
  } else {
    draftId = `dft_${crypto.randomUUID()}`;
    const title = clean(payload.input.brand, 80) || "未命名网站";
    await env.DB.prepare("INSERT INTO studio_drafts (id, user_id, title, input_json, direction_json, parent_generation_id, submitted_generation_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)")
      .bind(draftId, session.userId, title, payload.inputJson, payload.directionJson, clean(body.parent_generation_id, 100) || null, now, now).run();
  }
  await syncDraftAssets(env, draftId, session.userId, payload.input.asset_ids);
  row = await env.DB.prepare("SELECT * FROM studio_drafts WHERE id = ? AND user_id = ?").bind(draftId, session.userId).first();
  return row;
}
