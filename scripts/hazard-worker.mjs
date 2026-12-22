#!/usr/bin/env node
/**
 * Overnight hazard check (plan step 2). Runs on a machine with the slow model, for
 * example the DGX Spark: it asks SafeSight which photos still need a check, sends each
 * one to the local model server, and sends the findings back. SafeSight never waits for it.
 *
 *   SAFESIGHT_URL=https://app.safesight.ca \
 *   HAZARD_WORKER_TOKEN=<same value as in Vercel> \
 *   MODEL_URL=http://localhost:8787 MODEL_TOKEN=<its TOKEN> MODEL_NAME=multi-agent-vlm MODEL_VERSION=2026-12 \
 *   node scripts/hazard-worker.mjs [--level deep] [--since-hours 26] [--max 200]
 *
 * Run it every night with cron, for example "0 2 * * * cd ~/SafeSight && node scripts/hazard-worker.mjs".
 * The model server answers POST { image: <base64>, contentType, level } with
 * { findings: [{ hazardType, riskLevel, certainty, reason, box? }] } (see evals/hazards/README.md).
 * scripts/hazard-model-server.mjs is such a server for any vLLM / Ollama model (docs/hazard-models-on-spark.md).
 * Needs Node 20 or newer. No packages.
 */
const env = (k, d) => process.env[k] ?? d;
const args = process.argv.slice(2);
const arg = (name, d) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : d; };

const base = env('SAFESIGHT_URL', 'https://app.safesight.ca').replace(/\/$/, '');
const token = env('HAZARD_WORKER_TOKEN');
const modelUrl = env('MODEL_URL');
const model = env('MODEL_NAME');
const modelToken = env('MODEL_TOKEN'); // the TOKEN of scripts/hazard-model-server.mjs, if set
const version = env('MODEL_VERSION', '1');
const level = arg('level', env('LEVEL', 'deep'));
const sinceHours = Number(arg('since-hours', '26'));
const max = Number(arg('max', '200'));
const timeoutMs = Number(env('MODEL_TIMEOUT_MS', String(10 * 60 * 1000)));

for (const [k, v] of Object.entries({ HAZARD_WORKER_TOKEN: token, MODEL_URL: modelUrl, MODEL_NAME: model })) {
  if (!v) { console.error(`${k} is not set.`); process.exit(1); }
}
const auth = { authorization: `Bearer ${token}` };

async function queue() {
  const q = new URLSearchParams({ level, model, version, since_hours: String(sinceHours), limit: '20' });
  const res = await fetch(`${base}/api/hazards/queue?${q}`, { headers: auth });
  if (!res.ok) throw new Error(`queue: ${res.status} ${await res.text()}`);
  return (await res.json()).photos;
}

async function send(result) {
  const res = await fetch(`${base}/api/hazards/results`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(result) });
  if (!res.ok) throw new Error(`results: ${res.status} ${await res.text()}`);
  return res.json();
}

let done = 0, found = 0, failed = 0;
const skip = new Set(); // photos that failed this run: not retried until next night
console.log(`${new Date().toISOString()} ${model} ${version} (${level}) on photos from the last ${sinceHours} h`);
while (done + failed < max) {
  const photos = (await queue()).filter((p) => !skip.has(p.evidenceId));
  if (!photos.length) break;
  for (const p of photos) {
    if (done + failed >= max) break;
    const started = Date.now();
    try {
      const img = await fetch(new URL(p.url, base));
      if (!img.ok) throw new Error(`photo download ${img.status}`);
      const image = Buffer.from(await img.arrayBuffer()).toString('base64');
      const res = await fetch(modelUrl, {
        method: 'POST', headers: { 'content-type': 'application/json', ...(modelToken ? { authorization: `Bearer ${modelToken}` } : {}) },
        body: JSON.stringify({ image, contentType: p.contentType, level }), signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`model ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const { findings = [] } = await res.json();
      const out = await send({ evidenceId: p.evidenceId, level, model, version, findings, durationMs: Date.now() - started });
      done++; found += out.suggestions;
      console.log(`  ok   ${p.evidenceId}  ${out.suggestions} finding(s)  ${Date.now() - started} ms`);
    } catch (e) {
      failed++; skip.add(p.evidenceId);
      const error = e instanceof Error ? e.message : String(e);
      console.log(`  fail ${p.evidenceId}  ${error}`);
      // A failed check is saved too, so it shows on the accuracy page.
      await send({ evidenceId: p.evidenceId, level, model, version, error, durationMs: Date.now() - started }).catch(() => {});
    }
  }
}
console.log(`Done: ${done} checked, ${found} finding(s), ${failed} failed.`);
