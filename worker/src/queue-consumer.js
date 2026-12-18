// 队列消费者只负责调度。模型密钥与素材配置留在 Pages 服务端，通过共享密钥内部调用复用。
import { ensureDb } from "./db.js";
import { executeGeneration } from "./studio-generation.js";

async function executeRemotely(env, id) {
  if (!env.STUDIO_EXECUTION_URL || !env.STUDIO_EXECUTION_SECRET) throw new Error("studio_executor_unconfigured");
  const response = await fetch(env.STUDIO_EXECUTION_URL, {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.STUDIO_EXECUTION_SECRET}`, "Content-Type": "application/json" },
    body: JSON.stringify({ generation_id: id }),
  });
  const result = await response.json().catch(() => ({}));
  return { permanent: response.ok && result.permanent === true, deferred: !response.ok, attempts: Number(result.attempts) || 0 };
}

export default {
  async queue(batch, env) {
    // 无远程执行器的内存测试环境继续直接执行；生产消费者必须配置远程执行器。
    if (!env.STUDIO_EXECUTION_URL && env.LLM_CONFIG_ENCRYPTION_KEY) await ensureDb(env);
    for (const message of batch.messages) {
      try {
        const id = message.body?.generation_id;
        if (typeof id !== "string" || !/^gen_[A-Za-z0-9-]+$/.test(id)) {
          message.ack();
          continue;
        }
        if (env.STUDIO_EXECUTION_URL) {
          const result = await executeRemotely(env, id);
          if (result.permanent) message.ack();
          else if (result.deferred) message.retry({ delaySeconds: 2 });
          else message.ack();
        } else if (env.LLM_CONFIG_ENCRYPTION_KEY) {
          await executeGeneration(env, id);
          message.ack();
        } else {
          message.retry({ delaySeconds: 30 });
        }
      } catch (error) {
        if (error?.retryable === false) message.ack();
        else message.retry({ delaySeconds: Math.min(120, 2 ** Math.max(1, Number(error?.attempts) || 1)) });
      }
    }
  },
}
