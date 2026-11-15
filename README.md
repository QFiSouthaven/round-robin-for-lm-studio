<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/dba1830c-c17c-434e-802f-8cd9481aeb42

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Run the app:
   `npm run dev`

## RTX4070 Mode (Single-GPU VRAM Constraint)

A simulation mode that mimics an **RTX 4070 GPU (~12GB VRAM)** running two different models alternately.

### How it works
- Only **one model is loaded in VRAM at a time**
- When switching agents, the current model is **auto-ejected (unloaded)** before loading the next agent's model
- Configurable **load delay**, **eject delay**, and **turn limit** (auto-stop after N turns)
- Visual indicators show `Loading...` / `Ejecting...` states between turns

### Enable it
1. Click **Settings** → find **RTX4070 Mode** section
2. Toggle ON, configure delays & turn limit
3. Press **Start** — the round-robin will now simulate single-GPU constraints

> 💡 The RTX 4070 can't hold two large models simultaneously in VRAM, so this mode forces a realistic "unload → load → unload → load" cycle between agents.
