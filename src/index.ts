// Round-Robin for LM Studio — Cloudflare Workers deployment
// Handles all API endpoints + serves static assets from the dist/ folder

// --- RTX4070 State (single-GPU simulation) ---
let rtx4070State: { activeModel: string | null; lastEjectedAt: number } = {
  activeModel: null,
  lastEjectedAt: 0,
};

// --- Helper: read a file from the assets manifest ---
async function getAsset(key: string): Promise<string | null> {
  try {
    const res = await fetch(key)
    if (res.ok) return await res.text()
  } catch {
    // ignore
  }
  return null
}

// --- Handler: GET /api/status ---
async function handleStatus(): Promise<Response> {
  return new Response(JSON.stringify({
    status: 'ok',
    timestamp: new Date().toISOString(),
    rtx4070: { ...rtx4070State },
  }), {
    headers: { 'Content-Type': 'application/json' },
  })
}

// --- Handler: POST /api/lmstudio/probe ---
async function handleProbe(body: unknown): Promise<Response> {
  const { baseUrl = 'http://localhost:1234/v1' } = body as Record<string, unknown> || {}
  const cleanUrl = String(baseUrl).replace(/\/+$/, '')

  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 2500)

    const response = await fetch(`${cleanUrl}/models`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    })
    clearTimeout(timeout)

    if (response.ok) {
      const data = await response.json()
      return new Response(JSON.stringify({
        online: true,
        models: (data?.data as { id: string }[] | undefined)?.map((m) => m.id) || [],
        raw: data,
      }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }

    return new Response(JSON.stringify({
      online: false,
      error: `HTTP ${response.status}: ${response.statusText}`,
    }), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err)
    return new Response(JSON.stringify({
      online: false,
      error: errorMsg,
      hint: 'If running LM Studio locally while viewing a remote web app, enable CORS in LM Studio Settings > Local Server > CORS.',
    }), {
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

// --- Handler: POST /api/rtx4070/eject ---
async function handleEject(body: unknown): Promise<Response> {
  const { activeModel, ejectDelayMs = 1500 } = body as Record<string, unknown> || {}

  if (!activeModel) {
    return new Response(JSON.stringify({ ejected: false, reason: 'No model currently loaded.' }), {
      headers: { 'Content-Type': 'application/json' },
    })
  }

  await new Promise((resolve) => setTimeout(resolve, Number(ejectDelayMs) || 1500))

  rtx4070State.activeModel = null
  rtx4070State.lastEjectedAt = Date.now()

  return new Response(JSON.stringify({ ejected: true, model: activeModel }), {
    headers: { 'Content-Type': 'application/json' },
  })
}

// --- Handler: POST /api/rtx4070/load ---
async function handleLoad(body: unknown): Promise<Response> {
  const { targetModel, loadDelayMs = 2500 } = body as Record<string, unknown> || {}

  // If another model is active, eject it first
  if (rtx4070State.activeModel && rtx4070State.activeModel !== targetModel) {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    rtx4070State.activeModel = null
  }

  // Simulate model load time (RTX4070: ~2-3s for 8B models)
  await new Promise((resolve) => setTimeout(resolve, Number(loadDelayMs) || 2500))

  rtx4070State.activeModel = String(targetModel)

  return new Response(JSON.stringify({ loaded: true, model: targetModel }), {
    headers: { 'Content-Type': 'application/json' },
  })
}

// --- Handler: POST /api/round-robin/generate ---
async function handleGenerate(body: unknown): Promise<Response> {
  const {
    provider = 'auto',
    lmStudioUrl = 'http://localhost:1234/v1',
    model = 'lmstudio-community',
    messages = [],
    temperature = 0.7,
    maxTokens = 600,
    systemPrompt = '',
    agentName = 'Agent',
  } = body as Record<string, unknown> || {}

  const cleanUrl = String(lmStudioUrl).replace(/\/+$/, '')

  // 1. Try LM Studio if provider is 'lmstudio' or 'auto'
  if (provider === 'lmstudio' || provider === 'auto') {
    try {
      const formattedMessages = [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        ...(messages as Array<{ role: string; content: string }>),
      ]

      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 40000)

      const lmRes = await fetch(`${cleanUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: String(model) || 'default',
          messages: formattedMessages,
          temperature: Number(temperature) || 0.7,
          max_tokens: Number(maxTokens) || 600,
          stream: false,
        }),
        signal: controller.signal,
      })
      clearTimeout(timeout)

      if (lmRes.ok) {
        const data = await lmRes.json()
        const text = (data?.choices?.[0]?.message?.content as string) || ''
        return new Response(JSON.stringify({
          text,
          provider: 'lmstudio',
          model: (data?.model as string) || String(model),
          usage: data?.usage,
        }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }
    } catch (err) {
      // If auto, fall through to Simulation
      if (provider === 'lmstudio') {
        const errorMsg = err instanceof Error ? err.message : String(err)
        return new Response(JSON.stringify({
          error: `Failed to connect to LM Studio at ${lmStudioUrl}: ${errorMsg}`,
        }), {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        })
      }
    }
  }

  // 3. Fallback: Intelligent Simulation
  const sampleResponses = [
    `Analyzing this from the perspective of ${agentName}: when we evaluate the core parameters of this inquiry, structural efficiency and empirical consistency are paramount. What specific telemetry or trade-off benchmarks are you weighting most heavily here?`,
    `I appreciate that framing. However, looking at the practical deployment constraints, we cannot overlook the latency overhead and runtime variability. How would you propose balancing that against the ideal theoretical model?`,
    `Building upon your observation, I would emphasize that modularity enables much faster iteration cycles. If we decouple the consensus layer from the execution phase, we eliminate a major bottleneck.`,
    `That is a salient point. Let's stress-test the boundary conditions: in edge cases where throughput surges or contextual ambiguity increases, does this approach retain deterministic guarantees?`,
  ]

  const pick = sampleResponses[Math.floor(Math.random() * sampleResponses.length)]
  return new Response(JSON.stringify({
    text: `[Offline Simulation / ${agentName}]: ${pick}`,
    provider: 'simulation',
    model: model || 'simulation-v1',
  }), {
    headers: { 'Content-Type': 'application/json' },
  })
}

// --- Routing ---
async function handleRequest(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname

  // API routes
  if (path === '/api/status') return handleStatus()
  if (path === '/api/lmstudio/probe') return handleProbe(await request.json().catch(() => ({})))
  if (path === '/api/rtx4070/eject') return handleEject(await request.json().catch(() => ({})))
  if (path === '/api/rtx4070/load') return handleLoad(await request.json().catch(() => ({})))
  if (path === '/api/round-robin/generate') return handleGenerate(await request.json().catch(() => ({})))

  // SPA fallback: serve static assets (index.html)
  const indexHtml = await getAsset('/')
  if (indexHtml) {
    return new Response(indexHtml, {
      headers: { 'Content-Type': 'text/html' },
    })
  }

  return new Response('Not found', { status: 404 })
}

// --- Entry point ---
// The Worker runtime supplies a FetchEvent; the DOM lib types only expose a bare Event.
type WorkerFetchEvent = {
  respondWith(response: Promise<Response> | Response): void;
  request: Request;
};

addEventListener('fetch', (event) => {
  const fetchEvent = event as unknown as WorkerFetchEvent;
  fetchEvent.respondWith(handleRequest(fetchEvent.request));
});
