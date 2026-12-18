// 队列运行配置与原子认领。配置只含运营参数，不包含密钥或用户内容。
export const DEFAULT_QUEUE_SETTINGS = { concurrency: 3, paused: false };

function boundedConcurrency(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 10 ? number : DEFAULT_QUEUE_SETTINGS.concurrency;
}

export async function queueSettings(env) {
  const row = await env.DB.prepare("SELECT value_json FROM site_settings WHERE key = 'generation_queue'").first();
  try {
    const value = JSON.parse(row?.value_json || "{}");
    return { concurrency: boundedConcurrency(value.concurrency), paused: value.paused === true };
  } catch {
    return { ...DEFAULT_QUEUE_SETTINGS };
  }
}

export async function saveQueueSettings(env, input) {
  const concurrency = Number(input?.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
    const error = new Error("queue_concurrency_invalid"); error.field = "concurrency"; throw error;
  }
  const settings = { concurrency, paused: input?.paused === true };
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("INSERT INTO site_settings (key, value_json, updated_at) VALUES ('generation_queue', ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
    .bind(JSON.stringify(settings), now).run();
  return settings;
}

export async function claimGeneration(env, generationId) {
  const row = await env.DB.prepare("SELECT id, user_id, status, stage FROM generation_runs WHERE id = ?").bind(generationId).first();
  if (!row || row.status !== "pending" || row.stage !== "queued") return { claimed: false, duplicate: true };
  const settings = await queueSettings(env);
  const now = Math.floor(Date.now() / 1000);
  // 单个 D1 UPDATE 原子检查全站运行数与本人运行数，避免多个消费者穿过提交时检查。
  const claimed = await env.DB.prepare(`UPDATE generation_runs
    SET stage = 'preparing', started_at = COALESCE(started_at, ?), updated_at = ?, attempts = attempts + 1
    WHERE id = ? AND status = 'pending' AND stage = 'queued'
      AND (SELECT COUNT(*) FROM generation_runs WHERE status = 'pending' AND stage != 'queued') < ?
      AND NOT EXISTS (
        SELECT 1 FROM generation_runs WHERE user_id = ? AND id != ? AND status = 'pending' AND stage != 'queued'
      ) RETURNING id`)
    .bind(now, now, generationId, settings.concurrency, row.user_id, generationId).first();
  if (claimed) return { claimed: true };
  return { claimed: false, deferred: true };
}
