# Round Robin for LM Studio

Two local models arguing with each other on purpose-built roles — one executes, the other holds
state and pushes back. Built for a single RTX 4070, where only one model fits in VRAM at a time and
every turn costs real seconds.

The goal is not "chat with two bots". It is to get past the angles a single mind (or a single model)
would never reach, by making two agents interrogate each other.

**Docs:** [ARCHITECTURE.md](ARCHITECTURE.md) · development state lives in Notion → *Round Robin for
LM Studio — Engineering Hub*

---

## Quick start

```bash
npm install
npm run dev          # http://localhost:3000
```

Then, in **LM Studio**: Settings → Local Server → enable the server (default `http://localhost:1234`)
and **load at least one model**. The app probes `/v1/models` on startup and populates each agent's
model picker from what is actually loaded.

Open <http://localhost:3000>, set a topic, press **Start** (or **Step** for one turn).

## Configuration

| Where | Setting | Notes |
|---|---|---|
| Header | Topic | Available to prompts as `{topic}` |
| Agent panel → eager | **Thinking Budget** | `reasoning_effort` for reasoning models. **Off** = every token goes to the visible answer |
| Agent panel → turns | Response Max Tokens | 100–2400. Reasoning models need headroom — see below |
| Agent panel → eager | Eagerness | Sampling temperature |
| Settings | Execution Mode | `auto` (LM Studio, fall back to labelled simulation) · `lmstudio` only · `simulation` |
| Settings | Endpoint | Default `http://localhost:1234/v1` |
| Settings | RTX4070 Mode | Simulated single-model-in-VRAM swapping + global turn limit |
| `.env` | `LMSTUDIO_TIMEOUT_MS` | Upstream timeout, default `300000`. Raise it for big models on small GPUs |

## Troubleshooting

**A turn comes back empty, or says "cut off at the max-token limit".**
Reasoning models (Qwen3, DeepSeek-R1 style) return their answer in `message.content` and their chain
of thought in a **separate** `reasoning_content` field — and thinking is billed against `max_tokens`.
If thinking eats the whole budget you get an empty answer while the GPU is still generating tokens.
Fix: raise **Response Max Tokens**, or set that agent's **Thinking Budget → Off**. The transcript now
tells you which happened instead of showing a blank bubble.

**Nothing happens for 20–40 seconds.** Normal on ~20 tok/s hardware with thinking enabled. You should
now see `thinking… N chars` and then the answer appearing token-by-token; if you see neither, check
the LM Studio server is running (Settings → Test Ping).

**"LM Studio rejected the request … No matching loaded model found."** The selected model is not
loaded in LM Studio. Load it, or pick one from the dropdown that was detected at startup. This used to
be silently replaced with canned simulation text; it now reports the real error and stops the loop.

**Responses labelled `SIM`.** Those came from the offline simulator because LM Studio was unreachable
and execution mode is `auto`. Switch to **LM Studio Only** if you want failures instead of fallbacks.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Express + Vite dev server on :3000 |
| `npm run build` | Production bundle to `dist/` |
| `npm run lint` | `tsc --noEmit` typecheck |

## Notes

- The browser talks to LM Studio **only** through this app's proxy, so no CORS configuration is needed.
- RTX4070 mode simulates VRAM pressure; it does not actually unload models (LM Studio exposes no such API).
- `src/index.ts` is a legacy Cloudflare Worker copy of the API and is **not** what `npm run dev` runs — see [ARCHITECTURE.md §7](ARCHITECTURE.md).

---

<sub>Originally scaffolded as a Google AI Studio app ([source](https://ai.studio/apps/dba1830c-c17c-434e-802f-8cd9481aeb42)); now an independent local-first project.</sub>
