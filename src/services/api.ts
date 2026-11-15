import { ExecutionProvider, LMStudioStatus, ReasoningEffort, TurnWarning } from '../types';
import { normalizeChatCompletion } from './lmResponse';

export const DEFAULT_LMSTUDIO_URL = 'http://localhost:1234/v1';

/** Used only when LM Studio cannot be reached at all — never presented as real output. */
export const DEFAULT_MODELS = [
  'meta-llama-3.1-8b-instruct',
  'qwen2.5-7b-instruct',
  'mistral-7b-instruct-v0.3',
  'deepseek-r1-distill-qwen-7b',
  'phi-3-mini-4k-instruct',
];

export interface TurnResult {
  text: string;
  thinking?: string;
  modelUsed: string;
  fromSimulation: boolean;
  finishReason?: string;
  reasoningTokens?: number;
  warning?: TurnWarning;
  /** Populated when the turn genuinely failed. The UI shows this instead of fake dialogue. */
  error?: string;
}

export interface TurnParams {
  provider: ExecutionProvider;
  lmStudioUrl: string;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  agentName: string;
  reasoningEffort?: ReasoningEffort;
  /** Called for every token batch so the UI can paint a live turn. */
  onStream?: (partial: { content: string; thinking: string }) => void;
}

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
        // Only trust the real model list when LM Studio actually answered.
        models: data.online && Array.isArray(data.models) && data.models.length > 0 ? data.models : [],
      };
    }
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return {
      online: false,
      checkedAt: timestamp,
      error: errorMsg,
      endpoint: cleanUrl,
      models: [],
    };
  }

  return {
    online: false,
    checkedAt: timestamp,
    error: 'Unable to reach LM Studio server.',
    endpoint: cleanUrl,
    models: [],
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
      const models = Array.isArray(data.models) ? data.models : [];
      return { loaded: models.includes(targetModel), availableModels: models };
    }
  } catch { /* fall through */ }

  // If we can't reach LM Studio at all, assume model is not loaded
  return { loaded: false, availableModels: [] };
}

/**
 * Generates one agent turn.
 *
 * Streams by default so tokens appear as they are produced — on a ~20 tok/s local GPU a
 * full turn takes tens of seconds, and silence during that window is indistinguishable
 * from a hang. Falls back to the non-streaming route only if SSE itself fails.
 */
export async function generateTurn(params: TurnParams): Promise<TurnResult> {
  try {
    return await generateTurnViaStream(params);
  } catch (streamErr) {
    const reason = streamErr instanceof Error ? streamErr.message : String(streamErr);

    // The SSE route was unreachable (dev server restarting, proxy buffering, etc.)
    try {
      return await generateTurnNonStreaming(params);
    } catch {
      return {
        text: '',
        modelUsed: params.model,
        fromSimulation: false,
        error: `Could not generate a turn. Streaming failed (${reason}) and the fallback request failed too.`,
      };
    }
  }
}

function requestBody(params: TurnParams) {
  return JSON.stringify({
    provider: params.provider,
    lmStudioUrl: params.lmStudioUrl,
    model: params.model,
    messages: params.messages,
    temperature: params.temperature,
    maxTokens: params.maxTokens,
    systemPrompt: params.systemPrompt,
    agentName: params.agentName,
    reasoningEffort: params.reasoningEffort ?? 'auto',
  });
}

async function generateTurnViaStream(params: TurnParams): Promise<TurnResult> {
  const res = await fetch('/api/round-robin/generate/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: requestBody(params),
  });

  if (!res.ok || !res.body) {
    throw new Error(`stream endpoint returned HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let thinking = '';
  let finalEvent: any = null;
  let streamError: string | null = null;

  const dispatch = (rawFrame: string) => {
    for (const line of rawFrame.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;

      let event: any;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }

      if (event.type === 'delta' && typeof event.content === 'string') {
        content += event.content;
        params.onStream?.({ content, thinking });
      } else if (event.type === 'reasoning' && typeof event.content === 'string') {
        thinking += event.content;
        params.onStream?.({ content, thinking });
      } else if (event.type === 'done') {
        finalEvent = event;
      } else if (event.type === 'error') {
        streamError = event.message || 'Unknown streaming error';
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE frames are separated by a blank line.
    let separator: number;
    while ((separator = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      dispatch(frame);
    }
  }
  if (buffer.trim()) dispatch(buffer);

  if (streamError) {
    return { text: content, thinking: thinking || undefined, modelUsed: params.model, fromSimulation: false, error: streamError };
  }

  // Prefer the server's final diagnosis; fall back to whatever we accumulated.
  const text = typeof finalEvent?.text === 'string' && finalEvent.text ? finalEvent.text : content.trim();
  const resolvedThinking = (typeof finalEvent?.thinking === 'string' && finalEvent.thinking) || thinking.trim() || undefined;

  // A reasoning-only completion still deserves to be readable rather than blank.
  const displayText = text || (resolvedThinking ? resolvedThinking : '');

  return {
    text: displayText,
    thinking: resolvedThinking,
    modelUsed: finalEvent?.model || params.model,
    fromSimulation: finalEvent?.provider === 'simulation',
    finishReason: finalEvent?.finishReason,
    reasoningTokens: finalEvent?.reasoningTokens,
    warning: finalEvent?.warning,
  };
}

async function generateTurnNonStreaming(params: TurnParams): Promise<TurnResult> {
  const res = await fetch('/api/round-robin/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: requestBody(params),
  });

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    return {
      text: '',
      modelUsed: params.model,
      fromSimulation: false,
      error: data?.error || `Server returned HTTP ${res.status}.`,
    };
  }

  const turn = normalizeChatCompletion({
    choices: [
      {
        message: { role: 'assistant', content: data.text ?? '', reasoning_content: data.thinking ?? '' },
        finish_reason: data.finishReason,
      },
    ],
    usage: data.usage,
  });

  const warning = turn.warning ?? data.warning;
  const text = turn.text || (turn.thinking ? turn.thinking : '');

  return {
    text,
    thinking: turn.thinking,
    modelUsed: data.model || params.model,
    fromSimulation: data.provider === 'simulation',
    finishReason: turn.finishReason,
    reasoningTokens: turn.reasoningTokens,
    warning,
  };
}
