#!/usr/bin/env node
// SafeSight hazard model server: puts a research vision model (on the DGX Spark) behind
// the small API SafeSight calls for hazard checks. No packages needed (Node 18+).
//
//   SafeSight ──POST {image, contentType, level, note?}──▶ this server
//   this server ──OpenAI-style chat request with the photo──▶ your model (vLLM, Ollama, SGLang…)
//   this server ◀── text ── model;  SafeSight ◀── {findings:[…]}
//
// Settings (environment variables):
//   MODEL_API     OpenAI-compatible base URL of your model, e.g. http://localhost:8000/v1 (vLLM)
//                 or http://localhost:11434/v1 (Ollama). Required.
//   MODEL_NAME    the model name that server knows, e.g. Qwen/Qwen3-VL-8B-Instruct. Required.
//   MODELS       optional: more model names a request may choose with "model", e.g. a,b
//   MODEL_KEY     API key for MODEL_API, if it needs one.
//   PORT          where this server listens (default 8787).
//   HOST         who can connect (default 127.0.0.1: only this machine).
//   TOKEN         SafeSight must send "Authorization: Bearer <TOKEN>" (same value as
//                 HAZARD_MODEL_TOKEN in Vercel). Strongly recommended when the port is public.
//   PROMPT_FILE   optional text file with your own instructions (your research prompt).
//                 The answer format below is always added after it.
//   MAX_TOKENS    default 1200.   TEMPERATURE  default 0.
//
// Test without SafeSight:  node scripts/hazard-model-server.mjs --test photo.jpg

import http from 'node:http';
import { readFileSync } from 'node:fs';

const TYPES = {
  fall: 'Fall from height', struck_by: 'Struck by', caught_between: 'Caught in or between',
  electrical: 'Electrical', slip_trip: 'Slip or trip', fire: 'Fire or hot work',
  housekeeping: 'Housekeeping', ppe: 'Missing PPE', other: 'Other',
};
const typeList = Object.entries(TYPES).map(([k, v]) => `${k} (${v})`).join(', ');

// Same rules as SafeSight's Claude baseline (apps/web/lib/hazards/models.ts), so results compare fairly.
const DEFAULT_RULES = `You review one photo from a construction site and list possible safety hazards you can SEE in it.
Rules:
- Only list hazards that are visible in the photo. Do not guess about things outside the frame.
- riskLevel: high = could cause serious injury or death soon (for example an unprotected edge, exposed live wires, a person under a suspended load); medium = could cause injury; low = minor.
- certainty: "likely" only when the hazard is clearly visible; otherwise "possible".
- reason: ONE short plain sentence a worker understands, about what you see (for example "Open edge at the stair with no guardrail").
- At most 5 findings, most serious first. If you see no hazard, return an empty list.
- Never say the area or photo is safe. An empty list only means you found nothing.`;

const FORMAT = `Answer with JSON only, no other text:
{"findings":[{"hazardType":"<one of: ${typeList}>","riskLevel":"low|medium|high","certainty":"possible|likely","reason":"<one short sentence>","box":{"x":0.0,"y":0.0,"w":0.0,"h":0.0}}]}
box is where the hazard is, as fractions 0 to 1 of the photo width and height (x, y = top left corner); leave box out if unsure.`;

const env = process.env;
const RULES = env.PROMPT_FILE ? readFileSync(env.PROMPT_FILE, 'utf8').trim() : DEFAULT_RULES;
const LEVEL_HINT = {
  fast: 'Be quick: list only the clearest hazards.',
  standard: '',
  deep: 'Take your time and look at every part of the photo.',
};

/** Ask the model about one photo; returns the cleaned findings. */
export async function askModel({ image, contentType = 'image/jpeg', level = 'standard', note, model = env.MODEL_NAME }) {
  if (!env.MODEL_API || !env.MODEL_NAME) throw new Error('Set MODEL_API and MODEL_NAME.');
  const text = [RULES, LEVEL_HINT[level] || '', note ? `The worker said: "${String(note).slice(0, 300)}"` : '', FORMAT]
    .filter(Boolean).join('\n\n');
  const res = await fetch(env.MODEL_API.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(env.MODEL_KEY ? { Authorization: `Bearer ${env.MODEL_KEY}` } : {}) },
    body: JSON.stringify({
      model,
      temperature: Number(env.TEMPERATURE ?? 0),
      max_tokens: Number(env.MAX_TOKENS ?? 1200),
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: `data:${contentType};base64,${image}` } },
        { type: 'text', text },
      ] }],
    }),
    signal: AbortSignal.timeout(level === 'deep' ? 590_000 : level === 'standard' ? 55_000 : 18_000),
  });
  if (!res.ok) throw new Error(`model answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = await res.json();
  if (body.choices?.[0]?.finish_reason === 'length') throw new Error('the model answer was cut off (raise MAX_TOKENS)');
  return parseFindings(body.choices?.[0]?.message?.content ?? '');
}

/** Pulls the JSON out of the model's text (it may add ``` fences or a thinking block) and cleans it. */
export function parseFindings(raw) {
  let text = String(raw).replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('the model gave no JSON answer');
  let data;
  try { data = JSON.parse(text.slice(start, end + 1)); } catch { throw new Error('the model gave broken JSON'); }
  const list = Array.isArray(data) ? data : data.findings;
  if (Array.isArray(list) === false) throw new Error('the model answer has no findings list');
  const n01 = (v) => typeof v === 'number' && v >= 0 && v <= 1;
  return list.slice(0, 5).flatMap((f) => {
    if (!f || typeof f.reason !== 'string' || !f.reason.trim()) return [];
    const b = f.box;
    const box = b && n01(b.x) && n01(b.y) && n01(b.w) && n01(b.h) && b.w > 0 && b.h > 0 ? { x: b.x, y: b.y, w: b.w, h: b.h } : undefined;
    return [{
      hazardType: f.hazardType in TYPES ? f.hazardType : 'other',
      riskLevel: ['low', 'medium', 'high'].includes(f.riskLevel) ? f.riskLevel : 'medium',
      certainty: f.certainty === 'likely' ? 'likely' : 'possible',
      reason: f.reason.trim().slice(0, 300),
      ...(box ? { box } : {}),
    }];
  });
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function serve() {
  const port = Number(env.PORT || 8787);
  if (!env.TOKEN) console.warn('Warning: TOKEN is not set, so anyone who can reach this port can use the model.');
  http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true, model: env.MODEL_NAME });
    if (req.method !== 'POST') return send(res, 405, { error: 'POST a photo' });
    if (env.TOKEN && req.headers.authorization !== `Bearer ${env.TOKEN}`) return send(res, 401, { error: 'wrong token' });
    const chunks = []; let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 25_000_000) return send(res, 413, { error: 'photo too big' });
      chunks.push(c);
    }
    let input;
    try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'send JSON' }); }
    if (typeof input.image !== 'string' || !input.image) return send(res, 400, { error: 'image (base64) is missing' });
    const allowed = [env.MODEL_NAME, ...(env.MODELS ?? '').split(',').map((m) => m.trim())].filter(Boolean);
    if (input.model !== undefined && !allowed.includes(input.model)) return send(res, 400, { error: 'this server does not have that model' });
    const t0 = Date.now();
    try {
      const findings = await askModel(input);
      console.log(`${new Date().toISOString()} ${input.model ?? env.MODEL_NAME} ${input.level ?? 'standard'} ${findings.length} finding(s) in ${Date.now() - t0} ms`);
      send(res, 200, { findings });
    } catch (e) {
      console.error(`${new Date().toISOString()} failed: ${e.message}`);
      send(res, 502, { error: e.message });
    }
  }).listen(port, env.HOST || '127.0.0.1', () => console.log(`Hazard model server on port ${port}, model ${env.MODEL_NAME} at ${env.MODEL_API}`));
}

const testIdx = process.argv.indexOf('--test');
if (testIdx > 0) {
  const file = process.argv[testIdx + 1];
  const type = /\.png$/i.test(file) ? 'image/png' : 'image/jpeg';
  askModel({ image: readFileSync(file).toString('base64'), contentType: type, level: 'standard' })
    .then((f) => console.log(JSON.stringify({ findings: f }, null, 2)))
    .catch((e) => { console.error(e.message); process.exit(1); });
} else if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('hazard-model-server.mjs')) {
  serve();
}
