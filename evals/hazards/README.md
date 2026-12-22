# Hazard model test

Tells you, for one model, **how often its suggestions are right** and **how many hazards it misses**,
on photos where a person has already marked the hazards. Use it before you turn a model on, and to
compare the Claude baseline with the research models (Jev, the small VLM, the fine-tuned Qwen3-VL,
the multi-agent VLM).

```bash
npm run eval:hazards                                  # standard level, photos in evals/hazards/photos
npm run eval:hazards -- --level fast --limit 50       # the fast model, first 50 photos
npm run eval:hazards -- --set "D:/data/site-photos"   # another folder with a labels.json
HAZARD_STANDARD_URL=http://<spark>:8787 HAZARD_MODEL_TOKEN=<its TOKEN> npm run eval:hazards   # a research model
```

The models come from the same settings as the app (`apps/web/lib/hazards/models.ts`). With no
model server set, it tests the Claude baseline, which needs `AI_GATEWAY_API_KEY` in `.env`.
Results are saved in `evals/results/` (not committed).

## Photo set format

A folder of photos (`.jpg`, `.png`, `.webp`) and a `labels.json`:

```json
[
  { "photo": "stair-edge-01.jpg", "hazards": [{ "type": "fall", "risk": "high" }] },
  { "photo": "corridor-03.jpg",   "hazards": [{ "type": "slip_trip", "risk": "low" }, { "type": "housekeeping" }] },
  { "photo": "door-clean-07.jpg", "hazards": [] }
]
```

- `type` is one of: `fall`, `struck_by`, `caught_between`, `electrical`, `slip_trip`, `fire`,
  `housekeeping`, `ppe`, `other` (the same list as the safety observation workflow).
- `risk` (`low`, `medium`, `high`) is optional. It is used to count high-risk misses.
- Include photos with **no** hazard (`"hazards": []`). They show how often the model raises a false alarm.

Photos are not committed (`evals/hazards/photos/` is in `.gitignore`). A small script can turn
ConstructionSite10K labels into this format; our own site photos are labelled by hand.

## Reading the result

| Line | Meaning |
| --- | --- |
| Suggestions that are right | Of everything the model suggested, how much was a real, labelled hazard |
| Hazards missed | Of the labelled hazards, how many the model said nothing about |
| High-risk hazards missed | The number to watch most |
| Photos with no hazard that got a suggestion | False alarms on clean photos: what makes workers ignore Safi |

A model server for a research model answers `POST { image: <base64>, contentType, level, note? }`
with `{ "findings": [{ "hazardType", "riskLevel", "certainty", "reason", "box"? }] }`.
`scripts/hazard-model-server.mjs` turns any vLLM or Ollama vision model into such a server:
see `docs/hazard-models-on-spark.md`.

## The overnight check

`scripts/hazard-worker.mjs` runs on the machine with the slow model (for example the DGX Spark).
Every night it asks SafeSight for the day's photos, sends each one to the local model server
(same request and answer as above), and sends the findings back. They appear in the dashboard
under **Work → AI suggestions**, and the Today page says how many came from the overnight check.

```bash
SAFESIGHT_URL=https://app.safesight.ca HAZARD_WORKER_TOKEN=<same as in Vercel> \
MODEL_URL=http://localhost:8787 MODEL_TOKEN=<its TOKEN> MODEL_NAME=multi-agent-vlm MODEL_VERSION=2026-12 \
node scripts/hazard-worker.mjs            # add to cron: 0 2 * * *
```

`HAZARD_WORKER_TOKEN` must be set in Vercel too (32 or more random characters).
