/**
 * Hazard model test: runs a model on a set of labelled photos and says how often it
 * is right and how much it misses (plan: "Measuring mistakes").
 *
 *   npm run eval:hazards                                   standard level, photos in evals/hazards/photos
 *   npm run eval:hazards -- --level fast                   another level (fast, standard, deep)
 *   npm run eval:hazards -- --set D:/data/site-photos      another photo folder (it needs a labels.json)
 *   npm run eval:hazards -- --limit 50                     only the first 50 photos
 *   HAZARD_STANDARD_URL=http://spark:8000/check npm run eval:hazards   a research model instead of the baseline
 *
 * The models come from the same settings as the app (see apps/web/lib/hazards/models.ts),
 * so the baseline and a research model are tested the same way. Results: evals/results/.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { HAZARD_TYPES, LEVELS, type Finding, type HazardLevel } from '../../apps/web/lib/hazards/findings';
import { hazardModels } from '../../apps/web/lib/hazards/models';

const root = join(import.meta.dirname, '..', '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
process.env.HAZARD_CHECKS = 'on';

const args = process.argv.slice(2);
const arg = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const level = (arg('level') ?? 'standard') as HazardLevel;
if (!LEVELS.includes(level)) { console.error(`--level must be one of ${LEVELS.join(', ')}`); process.exit(1); }
const set = resolve(arg('set') ?? join(import.meta.dirname, 'photos'));
const limit = Number(arg('limit') ?? Infinity);

interface Label { photo: string; hazards: { type: string; risk?: string }[] }
const labelsFile = join(set, 'labels.json');
if (!existsSync(labelsFile)) {
  console.error(`No labels.json in ${set}. See evals/hazards/README.md for the format.`);
  process.exit(1);
}
const labels = (JSON.parse(readFileSync(labelsFile, 'utf8')) as Label[]).slice(0, limit);
const model = hazardModels()[level];
if (!model) { console.error(`No ${level} model is set up (deep needs HAZARD_DEEP_URL).`); process.exit(1); }
if (model.name === 'claude-baseline' && !process.env.AI_GATEWAY_API_KEY && !process.env.VERCEL_OIDC_TOKEN) {
  console.error('The Claude baseline needs AI_GATEWAY_API_KEY in the .env file at the repo root.');
  process.exit(1);
}
const TYPES = new Set(Object.keys(HAZARD_TYPES));
for (const l of labels) for (const h of l.hazards) {
  if (!TYPES.has(h.type)) { console.error(`${l.photo}: unknown hazard type "${h.type}". Use one of: ${[...TYPES].join(', ')}`); process.exit(1); }
}

const MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

interface Result { photo: string; expected: string[]; found: Finding[]; ms: number; error?: string }
const results: Result[] = [];

async function runOne(l: Label): Promise<Result> {
  const file = join(set, l.photo);
  const expected = [...new Set(l.hazards.map((h) => h.type))];
  const started = Date.now();
  try {
    const buf = readFileSync(file);
    const found = await model!.check({ data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, contentType: MIME[extname(file).toLowerCase()] ?? 'image/jpeg' });
    return { photo: l.photo, expected, found, ms: Date.now() - started };
  } catch (e) {
    return { photo: l.photo, expected, found: [], ms: Date.now() - started, error: e instanceof Error ? e.message : String(e) };
  }
}

console.log(`Checking ${labels.length} photos with ${model.name} ${model.version} (${level})…`);
const queue = [...labels];
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let l = queue.shift(); l; l = queue.shift()) {
    const r = await runOne(l);
    results.push(r);
    const got = [...new Set(r.found.map((f) => f.hazardType))];
    const mark = r.error ? 'ERROR' : r.expected.every((t) => got.includes(t)) && got.every((t) => r.expected.includes(t)) ? 'ok   ' : 'diff ';
    console.log(`${mark} ${r.photo}  expected [${r.expected.join(', ')}]  found [${got.join(', ')}]${r.error ? `  ${r.error}` : ''}`);
  }
}));

// Per hazard type: right (found and labelled), false alarm (found, not labelled), missed (labelled, not found).
const per = new Map<string, { right: number; falseAlarm: number; missed: number }>();
const row = (t: string) => per.get(t) ?? (per.set(t, { right: 0, falseAlarm: 0, missed: 0 }), per.get(t)!);
let highMissed = 0, cleanPhotos = 0, cleanFlagged = 0;
const ok = results.filter((r) => !r.error);
for (const r of ok) {
  const got = new Set(r.found.map((f) => f.hazardType));
  for (const t of got) (r.expected.includes(t) ? row(t).right++ : row(t).falseAlarm++);
  for (const t of r.expected) if (!got.has(t)) {
    row(t).missed++;
    const label = labels.find((l) => l.photo === r.photo);
    if (label?.hazards.some((h) => h.type === t && h.risk === 'high')) highMissed++;
  }
  if (!r.expected.length) { cleanPhotos++; if (got.size) cleanFlagged++; }
}
const sum = [...per.values()].reduce((a, b) => ({ right: a.right + b.right, falseAlarm: a.falseAlarm + b.falseAlarm, missed: a.missed + b.missed }), { right: 0, falseAlarm: 0, missed: 0 });
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '—');

console.log('\nType              Right  False alarm  Missed');
for (const [t, v] of [...per.entries()].sort()) console.log(`${t.padEnd(17)} ${String(v.right).padStart(5)}  ${String(v.falseAlarm).padStart(11)}  ${String(v.missed).padStart(6)}`);
console.log(`\nSuggestions that are right: ${pct(sum.right, sum.right + sum.falseAlarm)}  (${sum.right} of ${sum.right + sum.falseAlarm})`);
console.log(`Hazards missed:             ${pct(sum.missed, sum.right + sum.missed)}  (${sum.missed} of ${sum.right + sum.missed})`);
console.log(`High-risk hazards missed:   ${highMissed}`);
console.log(`Photos with no hazard that got a suggestion: ${cleanFlagged} of ${cleanPhotos}`);
console.log(`Errors: ${results.length - ok.length}. Average time per photo: ${Math.round(ok.reduce((a, r) => a + r.ms, 0) / Math.max(ok.length, 1))} ms`);
console.log('Nothing found never means safe: the "missed" line is the one to watch.');

const outDir = join(root, 'evals', 'results');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `hazards-${level}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(out, JSON.stringify({ model: model.name, version: model.version, level, set, perType: Object.fromEntries(per), totals: { ...sum, highMissed, cleanPhotos, cleanFlagged }, results }, null, 2));
console.log(`Saved ${out}`);
