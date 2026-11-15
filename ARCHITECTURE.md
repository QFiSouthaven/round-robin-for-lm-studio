# Architecture — Round Robin for LM Studio

> **Purpose.** Run two local models in a structured argument so that each one carries half the
> cognitive load. One agent (LLM1) does the work; the other (LLM2) holds state, critiques, and
> redirects. The point is not "chat with two bots" — it is to surface angles neither model would
> reach alone, on hardware that cannot run one giant model.

Target runtime: **RTX 4070 (12 GB), LM Studio local server, ~20 tokens/sec.** Nearly every design
constraint below follows from those two facts: only one model fits in VRAM at a time, and a single
turn takes tens of seconds rather than milliseconds.

---

## 1. Topology

```
┌──────────────────────────── Browser (React / Vite) ───────────────────────────┐
│  App.tsx                FullChatPanel        AgentPanel ×2      HeaderBar     │
│  • agent configs        • transcript         • persona/model    • start/stop  │
│  • turn loop state      • streaming paint    • thinking budget  • topic       │
│  • Sub-Link toasts      • export md/json     • variables                       │
└───────────────┬───────────────────────────────────────────────────────────────┘
                │ same-origin HTTP/SSE (no CORS exposure)
┌───────────────▼──────────────── Express (server.ts, port 3000) ───────────────┐
│  /api/status             health + RTX4070 state                               │
│  /api/lmstudio/probe     GET upstream /models (proxy; avoids browser CORS)    │
│  /api/rtx4070/{eject,load}  single-GPU swap simulation                        │
│  /api/round-robin/generate          one turn, buffered                        │
│  /api/round-robin/generate/stream   one turn, SSE token-by-token              │
│  Vite middleware (dev) / static dist (prod)                                   │
└───────────────┬───────────────────────────────────────────────────────────────┘
                │ OpenAI-compatible HTTP, stream or not
┌───────────────▼──────────────── LM Studio (localhost:1234/v1) ────────────────┐
│  Model A (LLM1)  ⇄  eject/load  ⇄  Model B (LLM2)      [one resident in VRAM] │
└────────────────────────────────────────────────────────────────────────────────┘

Shared module: src/services/lmResponse.ts — imported by BOTH server and browser code.
```

**Why a backend at all?** Two reasons, both load-bearing: LM Studio's CORS posture makes direct
browser calls unreliable, and the server is the single place that can enforce one coherent policy
for timeouts, error translation, and (later) cross-machine coordination. The browser never talks to
LM Studio for inference — it goes through the proxy so failures are reported consistently.

---

## 2. Turn lifecycle (streaming, as implemented)

```
runLoop ──► pickNextSpeaker(messages)          // only real agent turns rotate the speaker
        ──► executeTurn(agent)
                ├─ build system prompt ({topic}/{opponent}/{vars} + Sub-Link feedback)
                ├─ context = last 6 non-system, non-empty messages
                ├─ append placeholder bubble { streaming: true }      ← visible immediately
                ├─ POST /api/round-robin/generate/stream
                │       server ──► LM Studio stream:true
                │       reasoning deltas ─► onStream({thinking})  ─► patch bubble ("thinking…")
                │       content  deltas ─► onStream({content})    ─► patch bubble (typing cursor)
                ├─ done event → normalize + diagnose
                ├─ text present  → finalize bubble { streaming:false, finishReason, warning? }
                └─ text empty    → remove bubble, insert System Notice explaining why
        ──► bumpTurnCount() ; hard failure ⇒ stop the loop (do not spam)
```

---

## 3. The reasoning-model token contract ⚠️

**This is the invariant that caused the original "no visible text but tokens are generating" bug.**

Reasoning models served by LM Studio (`qwen3.8-*`, DeepSeek-R1-distills, etc.) return:

```jsonc
{ "choices": [{ "message": {
      "content": "the visible answer",
      "reasoning_content": "hidden chain of thought"   // separate field
  }, "finish_reason": "length" }],
  "usage": { "completion_tokens_details": { "reasoning_tokens": 120 } } }
```

**Reasoning tokens are billed against `max_tokens`.** Measured on this machine:

| max_tokens | reasoning tokens | visible content | outcome |
|---|---|---|---|
| 120 | 120 (all of them) | **empty** | blank bubble — the bug |
| 400 | ~500 chars, then answer | 233 chars | fine |

Rules the code now enforces:

1. `content` may be a string, an array of parts, or null → always go through `lmResponse.ts`.
2. Reasoning lives in `reasoning_content`, `reasoning`, or inline `<think>…</think>`. Check all three.
3. **Never render an empty bubble.** An empty completion is replaced by a diagnostic naming the fix
   (raise max tokens / set Thinking Budget to Off). Codes: `REASONING_EXHAUSTED`, `EMPTY_COMPLETION`, `TRUNCATED`.
4. Surface `finish_reason` — `"length"` means "cut off", which is not the same as "done".
5. A reasoning-only turn still shows its thinking rather than nothing.
6. **Never fake success.** If LM Studio answers with an error (bad model id, context overflow), that
   error reaches the UI. Canned simulation text appears *only* when the endpoint is unreachable and
   execution mode is `auto`, and it is always labelled `SIM`.

---

## 4. Module map

| Path | Responsibility |
|---|---|
| `server.ts` | Express + Vite host; API surface; SSE proxy; upstream timeout policy (`LMSTUDIO_TIMEOUT_MS`, default 300 s) |
| `src/services/lmResponse.ts` | **Shared** normalisation + diagnostics + request builder. Single source of truth for "what did the model say" |
| `src/services/api.ts` | Browser-side transport: probe, model discovery, streaming turn consumption, fallback chain |
| `src/App.tsx` | Agent configs, turn loop, speaker rotation, transcript state, Sub-Link toast wiring |
| `src/components/FullChatPanel.tsx` | Transcript rendering: live bubbles, reasoning disclosure, warnings, export |
| `src/components/AgentPanel.tsx` | Per-agent persona/model/temperature/thinking-budget/max-tokens |
| `src/orchestrator/**` | Sub-Link payload validation + handler registry (`tool`, `prompt`, `script`, `api`, `file`, `custom`) |
| `src/index.ts` | ⚠️ Legacy Cloudflare Worker re-implementation of the API (see §7) |

### State handling note
The turn loop runs for minutes across many `await`s, so it reads mutable inputs through refs
(`messagesRef`, `turnDelayRef`, `rtx4070Ref`, `totalTurnsRef`) rather than closing over React state.
Closing over state froze pacing/limits at the moment Start was clicked and made the global turn limit
never fire. Stop uses a synchronous ref flag (`_loopStoppedRef`) so it takes effect mid-await.

---

## 5. API contract

| Method | Endpoint | Notes |
|---|---|---|
| GET | `/api/status` | health, `timeoutMs`, RTX4070 state |
| POST | `/api/lmstudio/probe` | `{ baseUrl } → { online, models[] }` |
| POST | `/api/round-robin/generate` | `{ text, thinking, finishReason, warning?, provider, model }`; 502 + `error` on upstream rejection |
| POST | `/api/round-robin/generate/stream` | SSE: `{type:'delta'\|'reasoning',content}` → `{type:'done',…NormalizedTurn}` or `{type:'error',message}` |
| POST | `/api/rtx4070/eject` / `/load` | VRAM-swap simulation |

Request body (both generate routes): `provider`, `lmStudioUrl`, `model`, `messages[]`,
`temperature`, `maxTokens`, `systemPrompt`, `agentName`, `reasoningEffort`.

---

## 6. RTX4070 mode

Models the constraint that only one model is resident in VRAM: eject → fixed delay → load next, with
a global turn limit and a pre-flight check that the target model actually exists upstream. It is a
**simulation of the constraint**, not real VRAM control — LM Studio does not expose unload/load over
its OpenAI-compatible API today. Real swapping is an open item (§8).

---

## 7. Known gaps (honest inventory)

1. **Sub-Link has no emitter.** The full pipeline exists — types, validation, handler registry, toast
   UI, feedback injection into LLM2's next prompt — but nothing ever parses a Sub-Link out of LLM2's
   output (`setToastPayload` is only ever called with `null`). The feature is wired to nothing.
2. **No persistence.** Transcript, agent configs, and endpoint settings live in React state and die
   on refresh. This blocks the two-machine goal more than anything else.
3. **Two API implementations.** `server.ts` (Express, authoritative) and `src/index.ts` (Cloudflare
   Worker). The Worker copy has already drifted — it has no streaming route and no reasoning-aware
   normalisation. Pick one: delete it, or make it a thin client of shared modules.
4. **Handler safety unreviewed.** `script`/`file` handlers execute payload-driven actions; they are
   currently unreachable (see 1), which is the only reason this is not urgent.
5. **No automated tests.** Verification today is manual SSE probing plus `tsc --noEmit`.

---

## 8. Architecture for the actual goal: two machines, one hard problem

The stated aim is *collaboration across two machines on problems neither operator would solve alone*.
Current architecture is single-machine, single-process, in-memory. The path:

**Phase 1 — Durable sessions.** Persist transcript + agent configs to `sessions/*.json` (server-side),
keyed by session id, with a git-friendly format so transcripts can be committed and reviewed.

**Phase 2 — Shared state over git.** Treat the repo as the message bus: each machine runs its own
round-robin against its own GPU and appends structured turns to `sessions/<topic>/<machine>.jsonl`.
A merge step interleaves them into one dialogue. Git conflicts disappear if writes are append-only
JSONL with per-machine files — no shared mutable document.

**Phase 3 — Cross-machine agents.** LLM1 on machine A, LLM2 on machine B becomes a transport problem:
`POST /api/session/:id/turns` between peers (LAN) instead of alternating locally. The turn loop already
isolates "who speaks next" in `pickNextSpeaker`, which is the seam to replace.

**Phase 4 — Fan-out for hard tasks.** For a genuinely hard problem, run N parallel debates with
different personas/models and have a referee agent merge conclusions. Requires a scheduler that
respects the one-model-in-VRAM constraint (batch by model, not by task).

Sequencing rationale: Phase 1 is a prerequisite for everything else and independently useful — losing
a 40-minute debate to a page refresh makes the rest moot.

---

## 9. Working agreements

- `main` is the source of truth; feature branches prefixed `bionic/`.
- Commit transcripts (Phase 1) so both machines inherit the reasoning history, not just the code.
- Development state lives in Notion: **Round Robin for LM Studio — Engineering Hub** (backlog + ADRs).
- Any change to response handling goes through `src/services/lmResponse.ts` on both sides — never
  re-implement content extraction inline.
