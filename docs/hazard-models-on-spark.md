# Your research models in SafeSight (hazard step 4)

SafeSight can use your own vision models (the fine-tuned Qwen3-VL, the small VLM, the
multi-agent VLM) instead of Claude for hazard checks. They run on the DGX Spark.

```
SafeSight ──photo──▶ hazard model server (Spark, port 8787) ──▶ your model (vLLM / Ollama, port 8000)
SafeSight ◀──findings── hazard model server ◀──text── your model
```

`scripts/hazard-model-server.mjs` is the small server in the middle. It needs only Node 18+
(no packages). It sends the photo and the same rules as the Claude baseline to your model,
reads the JSON in the answer, cleans it, and returns it in SafeSight's format.

## Which level uses which model

| Level | When it runs | Time limit | Suggested model |
|---|---|---|---|
| fast | "check this area" on site (Safi answers right away) | 20 s (Safi waits 8 s) | small VLM |
| standard | AI check on new photos, AI check button | 60 s | fine-tuned Qwen3-VL |
| deep | new photos, from the Spark (`scripts/hazard-worker.mjs`) | 10 min | multi-agent VLM |

A level with no server set uses Claude. You can change one level at a time.

## 1. Start your model with an OpenAI-style API

vLLM (on the Spark):

```bash
vllm serve /path/to/your-finetuned-qwen3-vl --port 8000 --served-model-name qwen3vl-safety
```

Ollama also works: its API is `http://localhost:11434/v1`.

## 2. Start the hazard model server

```bash
cd SafeSight
export MODEL_API=http://localhost:8000/v1
export MODEL_NAME=qwen3vl-safety
export TOKEN=<a long random text, 32+ characters>
export PORT=8787
node scripts/hazard-model-server.mjs --test some-site-photo.jpg   # try one photo first
node scripts/hazard-model-server.mjs                              # then run the server
```

- Your own research prompt: put it in a text file and add `export PROMPT_FILE=/path/prompt.txt`.
  The answer format is always added after it.
- Check it is running: `curl http://localhost:8787/health`.
- To keep it running after you log out, use `pm2 start scripts/hazard-model-server.mjs --name hazards`
  or a systemd service (same as Open WebUI).

## 3. Test it before you turn it on

On labelled photos (see `evals/hazards/README.md`), compare it with Claude:

```bash
npm run eval:hazards                                                       # Claude
HAZARD_STANDARD_URL=http://localhost:8787 HAZARD_MODEL_TOKEN=<TOKEN> npm run eval:hazards   # your model
```

Turn it on only if it is right at least as often as Claude and misses fewer high-risk hazards.

## 4a. Check new photos from the Spark (nothing to open to the internet)

The worker runs on the Spark and talks to `localhost`:

```bash
SAFESIGHT_URL=https://app.safesight.ca HAZARD_WORKER_TOKEN=<same as in Vercel> \
MODEL_URL=http://localhost:8787 MODEL_TOKEN=<TOKEN> MODEL_NAME=multi-agent-vlm MODEL_VERSION=2026-12 \
node scripts/hazard-worker.mjs
```

Run it every 5 minutes with a systemd timer. With no new photos it stops at once.

More than one model: set `MODELS=small-model,big-model` for both the model server and the
worker. Each model checks every new photo, in this order.

**Turn models on or off:** in the app, Setup → AI models (admins, per project). A new Spark
model needs three things: the model in LM Studio / vLLM, its name in `MODELS`, and a line in
`apps/web/lib/hazards/catalog.ts` so it gets a switch. A model without a line has no switch
and checks every project. A failed photo is tried again after 30 minutes, at most 3 times.

## 4b. Fast or standard level (live in the app)

Vercel must reach the server, so give it an address, for example `hazards.safesight.ca`
through the same Cloudflare tunnel as `chat.safesight.ca`. Always set `TOKEN` in this case.

Then in Vercel → safe-sight → Settings → Environment Variables (Production):

| Name | Value |
|---|---|
| `HAZARD_STANDARD_URL` | `https://hazards.safesight.ca` |
| `HAZARD_STANDARD_NAME` | `qwen3vl-safety` |
| `HAZARD_STANDARD_VERSION` | e.g. `2026-12` (change it when you retrain: results are kept per version) |
| `HAZARD_MODEL_TOKEN` | the same `TOKEN` as on the Spark |

(`HAZARD_FAST_…` for the fast level.) Redeploy. The AI accuracy page then shows how this model
does, separately from Claude.

If the Spark is off or slow, the check fails quietly: no suggestion is made, nothing breaks,
and Safi says she could not check the photo.
