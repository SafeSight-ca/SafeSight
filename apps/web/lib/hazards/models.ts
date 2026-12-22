import { generateText, Output } from 'ai';
import { z } from 'zod';
import { HAZARD_TYPES, LEVELS, normalizeFindings, type Finding, type HazardLevel } from './findings';

/**
 * Hazard models behind one small interface, at three speed levels:
 *   fast      about 2 s   (Jev or the small VLM)        on the glasses, both modes
 *   standard  about 10 s  (fine-tuned Qwen3-VL)          "check this area", the dashboard
 *   deep      minutes     (Spark models, worker)         every 5 min
 *
 * Settings (.env / Vercel):
 *   HAZARD_CHECKS=on                 turns photo checks on (off by default: each check costs a model call)
 *   HAZARD_<LEVEL>_URL               a model server for that level (FAST, STANDARD, DEEP), for example on the Spark
 *   HAZARD_<LEVEL>_NAME / _VERSION   its name and version, saved with every finding
 *   HAZARD_MODEL_TOKEN               sent as "Authorization: Bearer" to the model servers
 *   HAZARD_BASELINE_MODEL            the Claude model used where no server is set (an AI Gateway id)
 * With no server set, fast and standard use the Claude baseline, and deep is off.
 */
export interface Photo { data: ArrayBuffer; contentType: string }

export interface HazardModel {
  name: string;
  version: string;
  check(photo: Photo, opts?: { note?: string }): Promise<Finding[]>;
}
export type HazardModels = Partial<Record<HazardLevel, HazardModel>>;

export const DEFAULT_BASELINE_MODEL = 'anthropic/claude-haiku-5.5';

const typeList = Object.entries(HAZARD_TYPES).map(([k, v]) => `${k} (${v})`).join(', ');

/** The baseline's instructions. Careful by design: see the plan's "Safety rules". */
export const HAZARD_PROMPT = `You review one photo from a construction site and list possible safety hazards you can SEE in it.
Rules:
- Only list hazards that are visible in the photo. Do not guess about things outside the frame.
- hazardType is one of: ${typeList}.
- riskLevel: high = could cause serious injury or death soon (for example an unprotected edge, exposed live wires, a person under a suspended load); medium = could cause injury; low = minor.
- certainty: "likely" only when the hazard is clearly visible; otherwise "possible".
- reason: ONE short plain sentence a worker understands, about what you see (for example "Open edge at the stair with no guardrail").
- box: where it is, as fractions 0 to 1 of the photo width and height (x, y = top left corner). Leave it out if unsure.
- At most 5 findings, most serious first. If you see no hazard, return an empty list.
- Never say the area or photo is safe. An empty list only means you found nothing.`;

const ClaudeAnswer = z.object({
  findings: z.array(z.object({
    hazardType: z.enum(Object.keys(HAZARD_TYPES) as [string, ...string[]]),
    riskLevel: z.enum(['low', 'medium', 'high']),
    certainty: z.enum(['possible', 'likely']),
    reason: z.string(),
    box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).nullable(),
  })),
});

/** The Claude model Safi already uses, as a starting point and the yardstick research models must beat. */
export function claudeHazardModel(modelId = process.env.HAZARD_BASELINE_MODEL || DEFAULT_BASELINE_MODEL): HazardModel {
  return {
    name: 'claude-baseline',
    version: modelId,
    async check(photo, opts) {
      const { output } = await generateText({
        model: modelId,
        system: HAZARD_PROMPT,
        output: Output.object({ schema: ClaudeAnswer }),
        messages: [{
          role: 'user',
          content: [
            { type: 'image', image: new Uint8Array(photo.data), mediaType: photo.contentType },
            { type: 'text', text: opts?.note ? `What the worker said: ${opts.note}` : 'List the hazards you can see.' },
          ],
        }],
        abortSignal: AbortSignal.timeout(60_000),
      });
      return normalizeFindings(output);
    },
  };
}

/**
 * A research model served over HTTP (for example from the DGX Spark).
 * Request:  POST { image: <base64>, contentType, level, note? }
 * Answer:   { findings: [{ hazardType, riskLevel, certainty, reason, box? }] }  (see findings.ts)
 */
export function httpHazardModel(url: string, level: HazardLevel, opts: { name?: string; version?: string; token?: string; timeoutMs?: number } = {}): HazardModel {
  return {
    name: opts.name || `research-${level}`,
    version: opts.version || '1',
    async check(photo, o) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
        body: JSON.stringify({ image: Buffer.from(photo.data).toString('base64'), contentType: photo.contentType, level, note: o?.note }),
        signal: AbortSignal.timeout(opts.timeoutMs ?? (level === 'deep' ? 600_000 : level === 'standard' ? 60_000 : 20_000)),
      });
      if (!res.ok) throw new Error(`hazard model ${url} answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
      return normalizeFindings(await res.json());
    },
  };
}

let override: HazardModels | undefined;
/** Tests use fake models. */
export function setHazardModelsForTests(m: HazardModels | undefined) { override = m; }

/** The models in use, from the settings above. Empty when photo checks are off. */
export function hazardModels(): HazardModels {
  if (override) return override;
  if (process.env.HAZARD_CHECKS !== 'on') return {};
  const out: HazardModels = {};
  let baseline: HazardModel | undefined;
  for (const level of LEVELS) {
    const key = level.toUpperCase();
    const url = process.env[`HAZARD_${key}_URL`];
    if (url) {
      out[level] = httpHazardModel(url, level, {
        name: process.env[`HAZARD_${key}_NAME`], version: process.env[`HAZARD_${key}_VERSION`], token: process.env.HAZARD_MODEL_TOKEN,
      });
    } else if (level !== 'deep') {
      out[level] = baseline ??= claudeHazardModel();
    }
  }
  return out;
}
