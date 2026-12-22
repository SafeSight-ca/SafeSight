import { z } from 'zod';

/**
 * The one answer format every hazard model gives (plan: "The AI models").
 * Models can be swapped without changing the app, because they all answer this.
 * An empty list means "nothing found", never "safe".
 */

/** The same hazard types as the safety observation workflow (a test keeps them equal). */
export const HAZARD_TYPES = {
  fall: 'Fall from height',
  struck_by: 'Struck by',
  caught_between: 'Caught in or between',
  electrical: 'Electrical',
  slip_trip: 'Slip or trip',
  fire: 'Fire or hot work',
  housekeeping: 'Housekeeping',
  ppe: 'Missing PPE',
  other: 'Other',
} as const;
export type HazardType = keyof typeof HAZARD_TYPES;

export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
export const CERTAINTY = ['possible', 'likely'] as const;
export type Certainty = (typeof CERTAINTY)[number];
export const LEVELS = ['fast', 'standard', 'deep'] as const;
export type HazardLevel = (typeof LEVELS)[number];

export interface Box { x: number; y: number; w: number; h: number }

export interface Finding {
  hazardType: HazardType;
  riskLevel: RiskLevel;
  certainty: Certainty;
  /** One plain sentence: what the model sees. */
  reason: string;
  /** Where on the photo, as fractions (0 to 1) of its width and height. */
  box?: Box;
}

/** What a model returns. A model server (for example on the DGX Spark) sends exactly this JSON. */
export const FindingSchema = z.object({
  hazardType: z.string(),
  riskLevel: z.string(),
  certainty: z.string().optional(),
  reason: z.string(),
  box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).nullable().optional(),
});
export const AnswerSchema = z.object({ findings: z.array(FindingSchema) });

const clamp = (n: number) => Math.min(1, Math.max(0, n));

/**
 * Makes a model's answer safe to store: unknown hazard types become "other",
 * an unclear risk or certainty takes the careful choice (risk "medium", certainty
 * "possible"), long sentences are cut, and a box outside the photo is dropped.
 * At most 5 findings: the plan's "don't nag" rule.
 */
export function normalizeFindings(raw: unknown): Finding[] {
  const parsed = AnswerSchema.safeParse(raw);
  if (!parsed.success) throw new Error('the model answer is not in the hazard answer format');
  return parsed.data.findings.slice(0, 5).flatMap((f) => {
    const reason = f.reason.trim().replace(/\s+/g, ' ');
    if (!reason) return [];
    const type = f.hazardType.trim().toLowerCase().replace(/[\s-]+/g, '_');
    const risk = f.riskLevel.trim().toLowerCase();
    const sure = (f.certainty ?? '').trim().toLowerCase();
    const b = f.box;
    const box = b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w > 0 && b.h > 0
      ? { x: clamp(b.x), y: clamp(b.y), w: clamp(b.w), h: clamp(b.h) }
      : undefined;
    return [{
      hazardType: (type in HAZARD_TYPES ? type : 'other') as HazardType,
      riskLevel: (RISK_LEVELS as readonly string[]).includes(risk) ? (risk as RiskLevel) : 'medium',
      certainty: sure === 'likely' ? 'likely' : 'possible',
      reason: reason.length > 240 ? `${reason.slice(0, 239).trimEnd()}…` : reason,
      ...(box ? { box } : {}),
    }];
  });
}
