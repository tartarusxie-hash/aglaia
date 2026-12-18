import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const base = "https://aglaia.design";
const runId = randomUUID();
const brand = `Aglaia 验收 ${runId.slice(0, 8)}`;
const out = fileURLToPath(new URL("../qa/production-studio/", import.meta.url));
mkdirSync(out, { recursive: true });
const report = { base, brand, checks: [], stages: {}, downloads: {}, cleanup: false };
let cookie = "";
let sessionId = "";
let originalQueue = null;
const generationIds = [];
const draftIds = [];

async function d1(sql) {
  const { stdout } = await exec("npx", ["wrangler", "d1", "execute", "aglaia-db", "--remote", "--command", sql, "--json"], { cwd: root, maxBuffer: 10 * 1024 * 1024 });
  return JSON.parse(stdout);
}
async function api(path, { method = "GET", body, headers = {}, raw = false } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { Cookie: cookie, ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (raw) return { status: response.status, bytes, headers: response.headers, text: new TextDecoder().decode(bytes) };
  const text = new TextDecoder().decode(bytes);
  let data = null;
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: response.status, data, headers: response.headers, text };
}
async function waitGeneration(id, key) {
  const stages = [];
  const started = Date.now();
  while (Date.now() - started < 10 * 60_000) {
    const result = await api(`/api/studio/generations/${id}`);
    assert.equal(result.status, 200, result.text);
    const generation = result.data.generation;
    if (stages.at(-1) !== generation.stage) stages.push(generation.stage);
    if (generation.status === "succeeded") {
      assert.ok(generation.html.includes("<html") && generation.html.includes("</html>"));
      report.stages[key] = stages;
      return generation;
    }
    if (generation.status === "failed") throw new Error(`${key} failed: ${generation.error}`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error(`${key} timed out`);
}

try {
  const ownerQuery = await d1("SELECT id FROM users WHERE email = 'tartarusxie@gmail.com'");
  const ownerId = ownerQuery[0]?.results?.[0]?.id;
  assert.ok(ownerId, "owner account missing");
  const token = randomBytes(32).toString("base64url");
  sessionId = createHash("sha256").update(token).digest("hex");
  const now = Math.floor(Date.now() / 1000);
  await d1(`INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('${sessionId}', '${ownerId}', ${now + 3600}, ${now})`);
  cookie = `aglaia_session=${token}`;

  const status = await api("/api/studio/status");
  assert.equal(status.status, 200, status.text);
  assert.equal(status.data.owner, true);
  assert.equal(status.data.generation_available, true, status.text);
  report.checks.push("站长会话、模型、队列生产可用");

  const description = "一个面向独立创作者的作品集落地页，展示三个项目、服务范围和联系方式。需要克制、清楚、可移动端阅读，不编造客户或奖项。";
  const unsubmitted = await api("/api/studio/drafts", { method: "POST", body: { input: { brand, description } } });
  assert.equal(unsubmitted.status, 201, unsubmitted.text);
  const draftId = unsubmitted.data.draft.id;
  draftIds.push(draftId);
  const draftHistory = await api("/api/studio/history?filter=draft");
  assert.ok(draftHistory.data.items.some((item) => item.id === draftId));
  report.checks.push("未提交服务端草稿与历史分类");

  const brief = await api("/api/studio/briefs", { method: "POST", body: { brand, description, language: "中文" } });
  assert.equal(brief.status, 200, brief.text);
  assert.equal(brief.data.directions.length, 3);
  assert.ok(brief.data.directions.every((item) => item.palette && item.style && item.reason));
  const direction = brief.data.directions.find((item) => item.id === brief.data.recommended_direction_id) || brief.data.directions[0];
  const input = { ...brief.data.brief, style: direction.style, color: direction.palette.accent, palette: direction.palette, palette_id: direction.palette_id };
  const saved = await api(`/api/studio/drafts/${draftId}`, { method: "PUT", body: { input, direction } });
  assert.equal(saved.status, 200, saved.text);
  report.checks.push("真实模型返回三个受控设计方向与完整配色");

  const idempotencyKey = `production-${runId}`;
  const generationBody = { ...input, direction, palette_id: direction.palette_id, draft_id: draftId };
  const created = await api("/api/studio/generations", { method: "POST", body: generationBody, headers: { "Idempotency-Key": idempotencyKey } });
  assert.equal(created.status, 202, created.text);
  const firstId = created.data.generation.id;
  generationIds.push(firstId);
  const duplicate = await api("/api/studio/generations", { method: "POST", body: generationBody, headers: { "Idempotency-Key": idempotencyKey } });
  assert.equal(duplicate.status, 202, duplicate.text);
  assert.equal(duplicate.data.generation.id, firstId);
  assert.equal(duplicate.data.duplicate, true);
  const active = await api("/api/studio/history?filter=active");
  assert.ok(active.data.items.some((item) => item.id === firstId));
  report.checks.push("连续两次 202、幂等键复用同一任务、运行历史可见");

  const first = await waitGeneration(firstId, "version1");
  const htmlDownload = await api(`/api/studio/generations/${firstId}/download?format=html`, { raw: true });
  assert.equal(htmlDownload.status, 200, htmlDownload.text);
  assert.match(htmlDownload.headers.get("content-disposition") || "", /attachment/);
  assert.ok(htmlDownload.text.includes("</html>"));
  writeFileSync(`${out}version-1.html`, htmlDownload.bytes);
  const zipDownload = await api(`/api/studio/generations/${firstId}/download?format=zip`, { raw: true });
  assert.equal(zipDownload.status, 200);
  assert.equal(zipDownload.headers.get("content-type"), "application/zip");
  writeFileSync(`${out}version-1.zip`, zipDownload.bytes);
  const files = unzipSync(zipDownload.bytes);
  for (const name of ["index.html", "brief.json", "VERSION.txt"]) assert.ok(files[name], `ZIP missing ${name}`);
  assert.ok(strFromU8(files["index.html"]).includes("</html>"));
  const downloadEvents = await d1(`SELECT COUNT(*) AS total FROM generation_downloads WHERE generation_id = '${firstId}'`);
  assert.equal(Number(downloadEvents[0].results[0].total), 2);
  report.downloads = { html_bytes: htmlDownload.bytes.length, zip_bytes: zipDownload.bytes.length, zip_files: Object.keys(files), events: 2 };
  report.checks.push("HTML 与 ZIP 真实下载、离线文件完整、两次下载事件入库");

  const revisionDraft = await api("/api/studio/drafts", { method: "POST", body: { input, direction, parent_generation_id: firstId } });
  assert.equal(revisionDraft.status, 201, revisionDraft.text);
  draftIds.push(revisionDraft.data.draft.id);
  const revised = await api(`/api/studio/generations/${firstId}/revisions`, { method: "POST", body: { instruction: "把主标题改为“让作品被看见”，保持其余结构与配色，并在页脚增加一个清晰的联系按钮。", draft_id: revisionDraft.data.draft.id }, headers: { "Idempotency-Key": `revision-${runId}` } });
  assert.equal(revised.status, 202, revised.text);
  const secondId = revised.data.generation.id;
  generationIds.push(secondId);
  assert.equal(revised.data.generation.version, 2);
  const second = await waitGeneration(secondId, "version2");
  const parentAfter = await api(`/api/studio/generations/${firstId}`);
  assert.equal(parentAfter.data.generation.html, first.html);
  assert.equal(second.version, 2);
  assert.equal(second.parent_id, firstId);
  report.checks.push("版本 2 真实修改完成，版本 1 HTML 保持不变");

  await d1(`UPDATE generation_runs SET status = 'failed', stage = 'completed', error_message = '生产验收：模拟失败', completed_at = ${Math.floor(Date.now() / 1000)} WHERE id = '${secondId}'`);
  const retried = await api(`/api/studio/admin/generations/${secondId}/retry`, { method: "POST" });
  assert.equal(retried.status, 202, retried.text);
  assert.equal(retried.data.generation.id, secondId);
  assert.equal(retried.data.generation.version, 2);
  await waitGeneration(secondId, "version2Retry");
  report.checks.push("站长失败重试复用同任务同版本并重新生成成功");

  const completed = await api("/api/studio/history?filter=completed");
  assert.ok(completed.data.items.some((item) => item.id === firstId) && completed.data.items.some((item) => item.id === secondId));
  const overview = await api("/api/studio/admin/overview");
  assert.equal(overview.status, 200, overview.text);
  originalQueue = { concurrency: overview.data.queue.concurrency, paused: overview.data.queue.paused };
  for (const key of ["queued", "running", "average_wait_seconds", "average_generation_seconds", "rate_limit_errors", "timeout_errors", "truncation_errors"]) assert.ok(key in overview.data.queue);
  const paused = await api("/api/studio/admin/queue", { method: "PUT", body: { concurrency: originalQueue.concurrency, paused: true } });
  assert.equal(paused.status, 200, paused.text);
  const blocked = await api("/api/studio/generations", { method: "POST", body: generationBody });
  assert.equal(blocked.status, 503);
  assert.equal(blocked.data.error, "generation_queue_paused");
  const pausedStatus = await api("/api/studio/status");
  assert.equal(pausedStatus.data.generation_available, false);
  assert.equal(pausedStatus.data.queue_paused, true);
  await api("/api/studio/admin/queue", { method: "PUT", body: originalQueue });
  originalQueue = null;
  report.checks.push("完成历史、站长指标、暂停新任务与恢复生产配置");
  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  try {
    if (originalQueue && cookie) await api("/api/studio/admin/queue", { method: "PUT", body: originalQueue });
    if (cookie) {
      for (const id of [...generationIds].reverse()) await api(`/api/studio/generations/${id}`, { method: "DELETE" }).catch(() => {});
    }
    for (const id of generationIds) {
      await d1(`DELETE FROM generation_downloads WHERE generation_id = '${id}'; DELETE FROM generation_runs WHERE id = '${id}'`).catch(() => {});
    }
    for (const id of draftIds) await d1(`DELETE FROM draft_assets WHERE draft_id = '${id}'; DELETE FROM studio_drafts WHERE id = '${id}'`).catch(() => {});
    if (sessionId) await d1(`DELETE FROM sessions WHERE id = '${sessionId}'`).catch(() => {});
    report.cleanup = true;
  } finally {
    writeFileSync(`${out}report.json`, JSON.stringify(report, null, 2) + "\n");
  }
}
console.log(JSON.stringify(report, null, 2));
