import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';


dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '10mb' }));



// --- RTX4070 State (single-GPU simulation) ---
let rtx4070State = {
  activeModel: null as string | null,
  lastEjectedAt: 0,
};

// Endpoint: Health & System Status
app.get('/api/status', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    rtx4070: { ...rtx4070State },
  });
});

// Endpoint: Probe LM Studio endpoint (proxy probe to avoid browser mixed content issues)
app.post('/api/lmstudio/probe', async (req: Request, res: Response) => {
  const { baseUrl = 'http://localhost:1234/v1' } = req.body;
  const cleanUrl = baseUrl.replace(/\/+$/, '');
  
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);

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
      hint: 'If running LM Studio locally while viewing a remote web app, enable CORS in LM Studio Settings > Local Server > CORS.',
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

// Endpoint: Generate turn (via LM Studio or intelligent simulation)
app.post('/api/round-robin/generate', async (req: Request, res: Response) => {
  const {
    provider = 'auto', // 'lmstudio' | 'simulation' | 'auto'
    lmStudioUrl = 'http://localhost:1234/v1',
    model = 'lmstudio-community',
    messages = [],
    temperature = 0.7,
    maxTokens = 600,
    systemPrompt = '',
    agentName = 'Agent',
  } = req.body;

  // 1. Try LM Studio if provider is 'lmstudio' or 'auto'
  if (provider === 'lmstudio' || provider === 'auto') {
    const cleanUrl = lmStudioUrl.replace(/\/+$/, '');
    try {
      const formattedMessages = [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        ...messages,
      ];

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 40000);

      const lmRes = await fetch(`${cleanUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model || 'default',
          messages: formattedMessages,
          temperature: Number(temperature) || 0.7,
          max_tokens: Number(maxTokens) || 600,
          stream: false,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (lmRes.ok) {
        const data = await lmRes.json();
        const text = data?.choices?.[0]?.message?.content || '';
        return res.json({
          text,
          provider: 'lmstudio',
          model: data?.model || model,
          usage: data?.usage,
        });
      }
    } catch (err) {
      // If auto, fall through to Simulation
      if (provider === 'lmstudio') {
        const errorMsg = err instanceof Error ? err.message : String(err);
        return res.status(502).json({
          error: `Failed to connect to LM Studio at ${lmStudioUrl}: ${errorMsg}`,
        });
      }
    }
  }

  // 3. Fallback: Intelligent Simulation
  const sampleResponses = [
    `Analyzing this from the perspective of ${agentName}: when we evaluate the core parameters of this inquiry, structural efficiency and empirical consistency are paramount. What specific telemetry or trade-off benchmarks are you weighting most heavily here?`,
    `I appreciate that framing. However, looking at the practical deployment constraints, we cannot overlook the latency overhead and runtime variability. How would you propose balancing that against the ideal theoretical model?`,
    `Building upon your observation, I would emphasize that modularity enables much faster iteration cycles. If we decouple the consensus layer from the execution phase, we eliminate a major bottleneck.`,
    `That is a salient point. Let's stress-test the boundary conditions: in edge cases where throughput surges or contextual ambiguity increases, does this approach retain deterministic guarantees?`,
  ];

  const pick = sampleResponses[Math.floor(Math.random() * sampleResponses.length)];
  return res.json({
    text: `[Offline Simulation / ${agentName}]: ${pick}`,
    provider: 'simulation',
    model: model || 'simulation-v1',
  });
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
  });
}

startServer();
