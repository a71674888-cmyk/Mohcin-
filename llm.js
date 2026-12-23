// Talks to any AI provider: Anthropic's own API, or anything OpenAI-compatible.
export const PROVIDERS = {
  anthropic: { url: "https://api.anthropic.com/v1", prefer: [/sonnet/] },
  openai: { url: "https://api.openai.com/v1", prefer: [/^gpt-5[.\d]*$/, /^gpt-4o$/, /^gpt-/] },
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai", prefer: [/^gemini-[\d.]+-flash$/, /flash/] },
  openrouter: { url: "https://openrouter.ai/api/v1", prefer: [/^openrouter\/auto$/], model: "openrouter/auto" },
  groq: { url: "https://api.groq.com/openai/v1", prefer: [/llama.*70b/, /llama/] },
  xai: { url: "https://api.x.ai/v1", prefer: [/^grok-\d/] },
  deepseek: { url: "https://api.deepseek.com/v1", prefer: [/chat/] },
  mistral: { url: "https://api.mistral.ai/v1", prefer: [/mistral-large-latest/, /latest/] },
  together: { url: "https://api.together.xyz/v1", prefer: [/llama.*instruct/i] },
  cerebras: { url: "https://api.cerebras.ai/v1", prefer: [/llama/] },
  nvidia: { url: "https://integrate.api.nvidia.com/v1", prefer: [/llama.*instruct/] },
  huggingface: { url: "https://router.huggingface.co/v1", prefer: [/llama.*instruct/i] },
  moonshot: { url: "https://api.moonshot.ai/v1", prefer: [/kimi/] },
  perplexity: { url: "https://api.perplexity.ai", prefer: [], model: "sonar" },
};

// Only unambiguous prefixes: guessing would send a key to the wrong company.
const PREFIXES = [
  ["sk-ant-", "anthropic"], ["sk-or-", "openrouter"], ["sk-proj-", "openai"], ["sk-svcacct-", "openai"],
  ["AIza", "gemini"], ["gsk_", "groq"], ["xai-", "xai"], ["csk-", "cerebras"], ["nvapi-", "nvidia"],
  ["hf_", "huggingface"], ["pplx-", "perplexity"],
];

export const detectProvider = (key) => PREFIXES.find(([p]) => key.startsWith(p))?.[1] ?? null;
export const looksLikeKey = (text) =>
  /^\S{20,}$/.test(text) && (detectProvider(text) !== null || text.startsWith("sk-"));

export function classify(status, body) {
  if (status === 402 || /insufficient_quota|credit balance is too low|insufficient[ _](balance|credits?|funds)|payment required|requires more credits/i.test(body))
    return "credit";
  if (status === 401 || status === 403 || /api[ _]key not valid|invalid api key/i.test(body)) return "invalid";
  if (status === 429) return "busy";
  return "other";
}

export class AiError extends Error {
  constructor(kind, status, message) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

async function request(key, path, body) {
  const headers = { "content-type": "application/json" };
  if (key.provider === "anthropic") {
    headers["x-api-key"] = key.key;
    headers["anthropic-version"] = "2023-06-01";
  } else headers.authorization = `Bearer ${key.key}`;
  const res = await fetch(key.url + path, {
    method: body ? "POST" : "GET",
    headers,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(300_000),
    redirect: "error",
  });
  const text = await res.text();
  if (!res.ok) {
    const safe = text.replaceAll(key.key, "***").slice(0, 300);
    throw new AiError(classify(res.status, text), res.status, safe);
  }
  return JSON.parse(text);
}

export async function listModels(key) {
  const data = await request(key, key.provider === "anthropic" ? "/models?limit=100" : "/models");
  return (data.data ?? data)
    .map((m) => m.id.replace(/^models\//, ""))
    .filter((id) => !/embed|whisper|tts|image|moderation|audio|dall|realtime|transcribe|guard|rerank/i.test(id));
}

export async function chat(key, system, messages) {
  if (key.provider === "anthropic") {
    const send = (max_tokens) => request(key, "/messages", { model: key.model, max_tokens, system, messages });
    const data = await send(16000).catch((e) => {
      if (e.status === 400 && /max_tokens/.test(e.message)) return send(4096);
      throw e;
    });
    return data.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  }
  const data = await request(key, "/chat/completions", {
    model: key.model,
    messages: [{ role: "system", content: system }, ...messages],
  });
  return data.choices?.[0]?.message?.content ?? "";
}

// Builds a key record and proves it works with one tiny request.
export async function connect(secret, hint) {
  let provider = hint && PROVIDERS[hint.toLowerCase()] ? hint.toLowerCase() : null;
  let url;
  if (hint?.startsWith("https://") || hint?.startsWith("http://")) {
    provider = "custom";
    url = hint.replace(/\/+$/, "");
  } else {
    if (hint && !provider) throw new AiError("unknown", 0, "unknown provider");
    provider ??= detectProvider(secret);
    if (!provider) throw new AiError("unknown", 0, "unknown provider");
    url = PROVIDERS[provider].url;
  }
  const info = PROVIDERS[provider] ?? { prefer: [] };
  const key = { key: secret, provider, url, model: info.model };
  if (!key.model) {
    const models = await listModels(key);
    key.model = info.prefer.map((re) => models.find((m) => re.test(m))).find(Boolean) ?? models[0];
    if (!key.model) throw new AiError("other", 0, "no chat models");
  }
  await chat(key, "Reply with: ok", [{ role: "user", content: "ok" }]);
  return key;
}
