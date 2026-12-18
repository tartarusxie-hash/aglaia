// 模型服务配置与密钥边界。API Key 只在 Worker 内解密并用于上游请求。
export const PROVIDERS = {
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4.1-mini", models: ["gpt-4.1-mini"] },
  deepseek: { label: "DeepSeek", baseUrl: "https://api.deepseek.com", defaultModel: "deepseek-flash", models: ["deepseek-flash", "deepseek-v4-pro"] },
  moonshot: { label: "Moonshot AI", baseUrl: "https://api.moonshot.cn/v1", defaultModel: "kimi-k2-0905-preview", models: ["kimi-k2-0905-preview"] },
};

export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

export function clean(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function b64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromB64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function encryptionKey(env) {
  if (!env.LLM_CONFIG_ENCRYPTION_KEY) throw new Error("missing_encryption_key");
  return crypto.subtle.importKey("raw", fromB64(env.LLM_CONFIG_ENCRYPTION_KEY), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptApiKey(env, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await encryptionKey(env), new TextEncoder().encode(value));
  return `v1.${b64(iv)}.${b64(new Uint8Array(encrypted))}`;
}

async function decryptApiKey(env, stored) {
  const [version, iv, encrypted] = String(stored || "").split(".");
  if (version !== "v1" || !iv || !encrypted) throw new Error("invalid_encrypted_key");
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await encryptionKey(env), fromB64(encrypted));
  return new TextDecoder().decode(decrypted);
}

export async function storedSettings(env) {
  const row = await env.DB.prepare("SELECT value_json FROM site_settings WHERE key = 'llm'").first();
  if (!row) return null;
  try { return JSON.parse(row.value_json); } catch { return null; }
}

export function publicSettings(settings) {
  const provider = PROVIDERS[settings?.provider] ? settings.provider : "openai";
  return {
    provider,
    provider_label: PROVIDERS[provider].label,
    base_url: PROVIDERS[provider].baseUrl,
    model: clean(settings?.model, 100) || PROVIDERS[provider].defaultModel,
    enabled: Boolean(settings?.enabled && settings?.api_key_encrypted),
    has_api_key: Boolean(settings?.api_key_encrypted),
    updated_at: settings?.updated_at ? new Date(settings.updated_at * 1000).toISOString() : null,
  };
}

export async function resolvedSettings(env) {
  const settings = await storedSettings(env);
  const safe = publicSettings(settings);
  if (!safe.has_api_key) return { safe, apiKey: "" };
  return { safe, apiKey: await decryptApiKey(env, settings.api_key_encrypted) };
}

export async function requestModel(env, settings, apiKey, messages, maxTokens = 16_000, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 180_000);
  const fetcher = env.LLM_FETCH || fetch;
  try {
    const payload = { model: settings.model, messages, temperature: options.temperature ?? 0.4, max_tokens: maxTokens };
    if (options.responseFormat) payload.response_format = options.responseFormat;
    if (settings.provider === "deepseek") payload.thinking = { type: "disabled" };
    const response = await fetcher(`${settings.base_url}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error(`provider_http_${response.status}`);
      error.providerStatus = response.status;
      throw error;
    }
    const data = await response.json();
    const choice = data?.choices?.[0];
    const content = choice?.message?.content;
    const promptTokens = Math.max(0, Number(data?.usage?.prompt_tokens) || 0);
    const completionTokens = Math.max(0, Number(data?.usage?.completion_tokens) || 0);
    const cachedTokens = Math.max(0, Number(data?.usage?.prompt_cache_hit_tokens ?? data?.usage?.prompt_tokens_details?.cached_tokens) || 0);
    if (choice?.finish_reason === "length" || typeof content !== "string" || !content.trim()) {
      const error = new Error(choice?.finish_reason === "length" ? "provider_output_limit" : "provider_empty_response");
      error.promptTokens = promptTokens;
      error.completionTokens = completionTokens;
      error.cachedTokens = cachedTokens;
      throw error;
    }
    return { content, promptTokens, completionTokens, cachedTokens };
  } finally {
    clearTimeout(timeout);
  }
}

export function generationFailureReason(error) {
  if (error?.name === "AbortError") return "模型响应超时，请重试";
  if (error?.message === "provider_output_limit") return "模型达到输出长度上限，网页未完整生成，请重试";
  if (error?.message === "provider_empty_response") return "模型返回了空内容，请稍后重试";
  const status = Number(error?.providerStatus) || 0;
  if ([401, 403].includes(status)) return "模型服务拒绝了 API Key，请站长检查密钥与权限";
  if (status === 402) return "模型服务账户余额不足，请充值后重试";
  if (status === 404) return "模型名称或接口地址无效，请站长检查配置";
  if (status === 429) return "模型服务请求较频繁，系统会自动重试";
  if (status >= 500) return "模型服务暂时不可用，系统会自动重试";
  if (error?.message === "provider_invalid_html") return "模型返回的内容不是完整网页，请重试";
  if (error?.message === "generation_unavailable") return "站长尚未配置或启用生成服务";
  return "模型未能返回有效网页，请检查配置或稍后重试";
}

export function isRetryableModelError(error) {
  const status = Number(error?.providerStatus) || 0;
  return error?.name === "AbortError" || status === 429 || status >= 500;
}
