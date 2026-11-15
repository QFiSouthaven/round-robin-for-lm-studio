import { ExecutionProvider, LMStudioStatus } from '../types';

export const DEFAULT_LMSTUDIO_URL = 'http://localhost:1234/v1';

export const DEFAULT_MODELS = [
  'meta-llama-3.1-8b-instruct',
  'qwen2.5-7b-instruct',
  'mistral-7b-instruct-v0.3',
  'deepseek-r1-distill-qwen-7b',
  'phi-3-mini-4k-instruct',
];

/**
 * Checks connectivity to LM Studio.
 * Tries direct browser fetch first (if localhost/same-origin), then backend server probe.
 */
export async function probeLMStudio(baseUrl: string): Promise<LMStudioStatus> {
  const cleanUrl = baseUrl.replace(/\/+$/, '');
  const timestamp = new Date().toLocaleTimeString();

  // Try direct browser fetch first (fast if user is running locally and CORS is enabled)
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1800);
    const directRes = await fetch(`${cleanUrl}/models`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (directRes.ok) {
      const data = await directRes.json();
      const models = data?.data?.map((m: { id: string }) => m.id) || [];
      return {
        online: true,
        checkedAt: timestamp,
        endpoint: cleanUrl,
        models: models.length > 0 ? models : DEFAULT_MODELS,
      };
    }
  } catch {
    // Direct fetch might fail due to CORS or mixed content; fall back to server probe
  }

  // Fall back to server-side proxy probe
  try {
    const proxyRes = await fetch('/api/lmstudio/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: cleanUrl }),
    });

    if (proxyRes.ok) {
      const data = await proxyRes.json();
      return {
        online: Boolean(data.online),
        checkedAt: timestamp,
        error: data.error,
        endpoint: cleanUrl,
        models: (data.models && data.models.length > 0) ? data.models : DEFAULT_MODELS,
      };
    }
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return {
      online: false,
      checkedAt: timestamp,
      error: errorMsg,
      endpoint: cleanUrl,
      models: DEFAULT_MODELS,
    };
  }

  return {
    online: false,
    checkedAt: timestamp,
    error: 'Unable to reach LM Studio server.',
    endpoint: cleanUrl,
    models: DEFAULT_MODELS,
  };
}

/**
 * Checks whether a specific model is available in the currently loaded LM Studio instance.
 * Returns true if the model ID appears in the /models list (i.e., it's been loaded at least once).
 */
export async function checkModelLoaded(
  baseUrl: string,
  targetModel: string
): Promise<{ loaded: boolean; availableModels: string[] }> {
  const cleanUrl = baseUrl.replace(/\/+$/, '');

  // Try direct browser fetch first
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1800);
    const res = await fetch(`${cleanUrl}/models`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (res.ok) {
      const data = await res.json();
      const models = data?.data?.map((m: { id: string }) => m.id) || [];
      return { loaded: models.includes(targetModel), availableModels: models };
    }
  } catch { /* fall through to proxy */ }

  // Fall back to server-side proxy probe
  try {
    const proxyRes = await fetch('/api/lmstudio/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: cleanUrl }),
    });

    if (proxyRes.ok) {
      const data = await proxyRes.json();
      const models = (data.models && data.models.length > 0) ? data.models : DEFAULT_MODELS;
      return { loaded: models.includes(targetModel), availableModels: models };
    }
  } catch { /* fall through */ }

  // If we can't reach LM Studio at all, assume model is not loaded
  return { loaded: false, availableModels: [] };
}

/**
 * Generates an agent response turn via LM Studio or server fallback.
 * Returns a result object that includes whether the response came from real LM Studio or simulation.
 */
export async function generateTurn(params: {
  provider: ExecutionProvider;
  lmStudioUrl: string;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  agentName: string;
}): Promise<{ text: string; thinking?: string; modelUsed: string; fromSimulation: boolean }> {
  const {
    provider,
    lmStudioUrl,
    model,
    messages,
    temperature,
    maxTokens,
    systemPrompt,
    agentName,
  } = params;

  // If user selected direct LM Studio and it's reachable via browser
  if (provider === 'lmstudio') {
    try {
      const cleanUrl = lmStudioUrl.replace(/\/+$/, '');
      const formattedMessages = [
        ...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
        ...messages,
      ];

      const res = await fetch(`${cleanUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: formattedMessages,
          temperature,
          max_tokens: maxTokens,
          stream: false,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const rawContent = data?.choices?.[0]?.message?.content || '';
        return { text: parseThinkingAndContent(rawContent, data?.model || model).text, thinking: parseThinkingAndContent(rawContent, data?.model || model).thinking, modelUsed: data?.model || model, fromSimulation: false };
      } else {
        // Return a clear error message instead of silently falling back
        return { text: `[LM Studio Error (${res.status})]: Model "${model}" may not be loaded in LM Studio. Please load it first or check the endpoint URL.`, thinking: undefined, modelUsed: model, fromSimulation: false };
      }
    } catch (err) {
      // If direct fetch fails (e.g. CORS), fall back to server proxy with a note
      const errorMsg = err instanceof Error ? err.message : String(err);
      return generateTurnViaProxy({ ...params, lmStudioUrl }, errorMsg);
    }
  }

  // Use the backend proxy route
  return generateTurnViaProxy(params, null);
}

/**
 * Internal helper: sends request via server proxy with proper error handling.
 */
async function generateTurnViaProxy(
  params: {
    provider: ExecutionProvider;
    lmStudioUrl: string;
    model: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    temperature: number;
    maxTokens: number;
    systemPrompt: string;
    agentName: string;
  },
  directFetchError: string | null
): Promise<{ text: string; thinking?: string; modelUsed: string; fromSimulation: boolean }> {
  const serverRes = await fetch('/api/round-robin/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: params.provider,
      lmStudioUrl: params.lmStudioUrl,
      model: params.model,
      messages: params.messages,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      systemPrompt: params.systemPrompt,
      agentName: params.agentName,
    }),
  });

  if (!serverRes.ok) {
    const errorData = await serverRes.json().catch(() => ({}));
    return {
      text: `[LM Studio Error]: ${errorData.error || `Server returned ${serverRes.status}. Check that LM Studio is running at ${params.lmStudioUrl} and the model "${params.model}" is loaded.`}`,
      thinking: undefined,
      modelUsed: params.model,
      fromSimulation: false,
    };
  }

  const data = await serverRes.json();
  const parsed = parseThinkingAndContent(data.text || '', data.model || params.model);

  // If the proxy returned simulation text (no LM Studio connection), flag it clearly
  const isSimulation = data.provider === 'simulation' || data.text?.startsWith('[Offline Simulation');
  return {
    text: parsed.text,
    thinking: parsed.thinking,
    modelUsed: parsed.modelUsed,
    fromSimulation: isSimulation,
  };
}

/**
 * Extracts <think>...</think> tags if model is DeepSeek R1 or reasoning model.
 */
function parseThinkingAndContent(raw: string, modelUsed: string) {
  const thinkMatch = raw.match(/<think>([\s\S]*?)<\/think>/i);
  if (thinkMatch) {
    const thinking = thinkMatch[1].trim();
    const text = raw.replace(/<think>[\s\S]*?<\/think>/i, '').trim();
    return { text, thinking, modelUsed };
  }
  return { text: raw.trim(), modelUsed };
}