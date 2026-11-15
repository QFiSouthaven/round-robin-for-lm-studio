import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import {
  buildChatRequestBody,
  createStreamAccumulator,
  finalizeStream,
  normalizeChatCompletion,
  ReasoningEffort,
} from './src/services/lmResponse';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

/**
 * Local GPU inference is slow on consumer cards (~20 tok/s on an RTX 4070). A 500-token
 * reasoning turn can legitimately take a couple of minutes, so the upstream timeout is
 * generous and configurable. The old hard-coded 40s aborted real turns and then silently
 * substituted canned simulation text.
 */
const LMSTUDIO_TIMEOUT_MS = Number(process.env.LMSTUDIO_TIMEOUT_MS) || 300_000;

app.use(express.json({ limit: '10mb' }));

// --- RTX4070 State (single-GPU simulation) ---
let rtx4070State = {
  activeModel: null as string | null,
  lastEjectedAt: 0,
};

/**
 * Extract a human-readable message out of an OpenAI-compatible error payload.
 * Structurally typed so it accepts the upstream fetch Response, not the Express one.
 */
async function describeUpstreamError(res: {
  status: number;
  statusText?: string;
  text: () => Promise<string>;
}): Promise<string> {
  const label = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
  const raw = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(raw);
    return parsed?.error?.message || parsed?.message || raw || label;
  } catch {
    return raw || label;
  }
}

// Endpoint: Health & System Status
app.get('/api/status', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    timeoutMs: LMSTUDIO_TIMEOUT_MS,
    rtx4070: { ...rtx4070State },
  });
});

// Endpoint: Probe LM Studio endpoint (proxy probe to avoid browser mixed content issues)
app.post('/api/lmstudio/probe', async (req: Request, res: Response) => {
  const { baseUrl = 'http://localhost:1234/v1' } = req.body;
  const cleanUrl = baseUrl.replace(/\/+$/, '');

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    const response = await fetch(`${cleanUrl}/models`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (response.ok) {
      const data = await response.json();
      return res.json({
        online: true,
        models: data?.data?.map((m: { id: string }) => m.id) || [],
        raw: data,
      });
    }

    return res.json({
      online: false,
      error: `HTTP ${response.status}: ${response.statusText}`,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return res.json({
      online: false,
      error: errorMsg,
      hint: 'Start the LM Studio local server, or check the endpoint URL in Settings.',
    });
  }
});

// --- RTX4070 Eject endpoint ---
// Simulates unloading the currently loaded model to free VRAM.
// Returns after a configurable delay to mimic GPU memory release.
app.post('/api/rtx4070/eject', async (req: Request, res: Response) => {
  const { activeModel, ejectDelayMs = 1500 } = req.body;

  if (!activeModel) {
    return res.json({ ejected: false, reason: 'No model currently loaded.' });
  }

  // Simulate VRAM release delay (RTX4070 has ~12GB — takes a moment to free)
  await new Promise((resolve) => setTimeout(resolve, ejectDelayMs));

  rtx4070State.activeModel = null;
  rtx4070State.lastEjectedAt = Date.now();

  return res.json({ ejected: true, model: activeModel });
});

// --- RTX4070 Load endpoint ---
// Simulates loading a new model into VRAM.
app.post('/api/rtx4070/load', async (req: Request, res: Response) => {
  const { targetModel, loadDelayMs = 2500 } = req.body;

  // If another model is active, eject it first
  if (rtx4070State.activeModel && rtx4070State.activeModel !== targetModel) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    rtx4070State.activeModel = null;
  }

  // Simulate model load time (RTX4070: ~2-3s for 8B models)
  await new Promise((resolve) => setTimeout(resolve, loadDelayMs));

  rtx4070State.activeModel = targetModel;

  return res.json({ loaded: true, model: targetModel });
});

// --- Shared request shape for both generate endpoints ---
interface GenerateRequest {
  provider: 'lmstudio' | 'simulation' | 'auto';
  lmStudioUrl: string;
  model: string;
  messages: Array<{ role: string; content: string }>;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  agentName: string;
  reasoningEffort?: ReasoningEffort;
}

function parseGenerateRequest(body: any): GenerateRequest {
  return {
    provider: body?.provider ?? 'auto',
    lmStudioUrl: body?.lmStudioUrl ?? 'http://localhost:1234/v1',
    model: body?.model ?? 'default',
    messages: Array.isArray(body?.messages) ? body.messages : [],
    temperature: Number(body?.temperature ?? 0.7),
    maxTokens: Number(body?.maxTokens ?? 600),
    systemPrompt: body?.systemPrompt ?? '',
    agentName: body?.agentName ?? 'Agent',
    reasoningEffort: (body?.reasoningEffort ?? 'auto') as ReasoningEffort,
  };
}

function withSystemPrompt(req: GenerateRequest) {
  return [
    ...(req.systemPrompt ? [{ role: 'system', content: req.systemPrompt }] : []),
    ...req.messages,
  ];
}

const SIMULATION_LINES = [
  `Analyzing this from the perspective of {agent}: when we evaluate the core parameters of this inquiry, structural efficiency and empirical consistency are paramount. What specific telemetry or trade-off benchmarks are you weighting most heavily here?`,
  `I appreciate that framing. However, looking at the practical deployment constraints, we cannot overlook the latency overhead and runtime variability. How would you propose balancing that against the ideal theoretical model?`,
  `Building upon your observation, I would emphasize that modularity enables much faster iteration cycles. If we decouple the consensus layer from the execution phase, we eliminate a major bottleneck.`,
  `That is a salient point. Let's stress-test the boundary conditions: in edge cases where throughput surges or contextual ambiguity increases, does this approach retain deterministic guarantees?`,
];

function simulationText(agentName: string): string {
  const pick = SIMULATION_LINES[Math.floor(Math.random() * SIMULATION_LINES.length)];
  return `[Offline Simulation / ${agentName}]: ${pick.replace('{agent}', agentName)}`;
}

// Endpoint: Generate one turn (non-streaming).
//
// Contract with the client:
//   { text, thinking, finishReason, warning?, provider, model, usage }
// `warning` is present whenever the completion is empty or truncated so the UI can
// explain itself instead of showing a blank bubble.
app.post('/api/round-robin/generate', async (req: Request, res: Response) => {
  const parsed = parseGenerateRequest(req.body);

  if (parsed.provider !== 'simulation') {
    const cleanUrl = parsed.lmStudioUrl.replace(/\/+$/, '');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), LMSTUDIO_TIMEOUT_MS);

    try {
      const lmRes = await fetch(`${cleanUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildChatRequestBody({
            model: parsed.model,
            messages: withSystemPrompt(parsed),
            temperature: parsed.temperature,
            maxTokens: parsed.maxTokens,
            stream: false,
            reasoningEffort: parsed.reasoningEffort,
          })
        ),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (lmRes.ok) {
        const data = await lmRes.json();
        const turn = normalizeChatCompletion(data);
        return res.json({
          ...turn,
          provider: 'lmstudio',
          model: data?.model || parsed.model,
          usage: data?.usage,
        });
      }

      // LM Studio answered, but rejected the request (bad model id, context too long…).
      // Surface that verbatim — silently substituting canned text is worse than failing.
      const message = await describeUpstreamError(lmRes);
      return res.status(502).json({
        error: `LM Studio rejected the request (${lmRes.status}): ${message}`,
        provider: 'lmstudio',
        model: parsed.model,
      });
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);

      if (parsed.provider === 'lmstudio') {
        return res.status(502).json({
          error: `Failed to reach LM Studio at ${parsed.lmStudioUrl}: ${errorMsg}. Is the local server running?`,
          provider: 'lmstudio',
        });
      }
      // provider === 'auto' → fall through to simulation, clearly labelled.
    }
  }

  return res.json({
    text: simulationText(parsed.agentName),
    thinking: undefined,
    finishReason: 'stop',
    provider: 'simulation',
    model: parsed.model || 'simulation-v1',
  });
});

// Endpoint: Streaming generate (SSE).
//
// Emits JSON events so the browser can paint tokens as they are produced instead of
// waiting ~30s for a whole turn:
//   { type:'delta', content }        visible answer token(s)
//   { type:'reasoning', content }    hidden chain-of-thought token(s)
//   { type:'done', ...NormalizedTurn, provider, model }
//   { type:'error', message }
app.post('/api/round-robin/generate/stream', async (req: Request, res: Response) => {
  const parsed = parseGenerateRequest(req.body);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const send = (event: unknown) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  // Client went away — stop burning GPU time.
  // NOTE: this must watch the *response*. `req` emits 'close' as soon as the request body
  // has been consumed (express.json already did that), which would cancel every stream.
  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
  });

  if (parsed.provider === 'simulation') {
    const simText = simulationText(parsed.agentName);
    send({ type: 'delta', content: simText });
    send({
      type: 'done',
      text: simText,
      finishReason: 'stop',
      provider: 'simulation',
      model: parsed.model || 'simulation-v1',
    });
    return res.end();
  }

  const cleanUrl = parsed.lmStudioUrl.replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LMSTUDIO_TIMEOUT_MS);

  try {
    const upstream = await fetch(`${cleanUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        buildChatRequestBody({
          model: parsed.model,
          messages: withSystemPrompt(parsed),
          temperature: parsed.temperature,
          maxTokens: parsed.maxTokens,
          stream: true,
          reasoningEffort: parsed.reasoningEffort,
        })
      ),
      signal: controller.signal,
    });

    if (!upstream.ok || !upstream.body) {
      const message = await describeUpstreamError(upstream);
      send({ type: 'error', message: `LM Studio rejected the request (${upstream.status}): ${message}` });
      return res.end();
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    const acc = createStreamAccumulator();
    let buffer = '';

    while (true) {
      if (aborted) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        let chunk: any;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue; // keep-alive comment or partial frame
        }

        if (chunk.usage) acc.usage = chunk.usage;

        const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
        if (!choice) continue;

        if (choice.finish_reason) acc.finishReason = choice.finish_reason;

        const deltaContent = choice.delta?.content;
        // LM Studio puts chain-of-thought in reasoning_content, never in content.
        const deltaReasoning = choice.delta?.reasoning_content ?? choice.delta?.reasoning;

        if (typeof deltaReasoning === 'string' && deltaReasoning.length > 0) {
          acc.reasoning += deltaReasoning;
          send({ type: 'reasoning', content: deltaReasoning });
        }
        if (typeof deltaContent === 'string' && deltaContent.length > 0) {
          acc.content += deltaContent;
          send({ type: 'delta', content: deltaContent });
        }
      }
    }

    clearTimeout(timeout);
    const turn = finalizeStream(acc);
    send({ ...turn, text: turn.text || '', provider: 'lmstudio', model: parsed.model, type: 'done' });
    return res.end();
  } catch (err) {
    clearTimeout(timeout);
    const errorMsg = err instanceof Error ? err.message : String(err);

    if (parsed.provider === 'lmstudio') {
      send({
        type: 'error',
        message: `Failed to reach LM Studio at ${cleanUrl}: ${errorMsg}. Is the local server running?`,
      });
    } else {
      // provider === 'auto' with an unreachable endpoint → labelled simulation.
      const text = simulationText(parsed.agentName);
      send({ type: 'delta', content: text });
      send({ type: 'done', text, provider: 'simulation', model: parsed.model || 'simulation-v1' });
    }
    return res.end();
  }
});

// Vite middleware for dev or static serving for prod
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static('dist'));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile('dist/index.html', { root: '.' });
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Round Robin server running on http://0.0.0.0:${PORT}`);
    console.log(`Upstream LM Studio timeout: ${LMSTUDIO_TIMEOUT_MS} ms`);
  });
}

startServer();
