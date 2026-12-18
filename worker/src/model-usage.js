// 模型调用成本账：每次调用一行，简报与整站分开记，含失败与重试尝试。
// 记录失败不阻塞生成（尽力而为），收费前以此账核真实单站/单改成本。
export async function recordModelUsage(env, entry) {
  try {
    await env.DB.prepare(
      `INSERT INTO model_usage (id, user_id, generation_id, kind, provider, model, prompt_tokens, completion_tokens, cached_tokens, attempt, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      crypto.randomUUID(),
      entry.userId || null,
      entry.generationId || null,
      entry.kind,
      entry.provider || "",
      entry.model || "",
      Math.max(0, Number(entry.promptTokens) || 0),
      Math.max(0, Number(entry.completionTokens) || 0),
      Math.max(0, Number(entry.cachedTokens) || 0),
      Math.max(1, Number(entry.attempt) || 1),
      entry.status || "succeeded",
      Math.floor(Date.now() / 1000),
    ).run();
  } catch {
    // 成本账写入失败不影响生成结果
  }
}
