import { HAZARD_TYPES } from '@/lib/hazards/findings';
import { DISMISS_REASONS, type HazardCheckRow, type HazardSuggestionRow } from '@/lib/services/hazards';
import { HazardCheckButton } from './HazardCheckButton';

const RISK: Record<string, string> = { high: 'High risk', medium: 'Medium risk', low: 'Low risk' };
const typeLabel = (t: string) => (HAZARD_TYPES as Record<string, string>)[t] ?? t;
const dismissLabel = (r: string) => {
  const [k, ...rest] = r.split(':');
  const label = (DISMISS_REASONS as Record<string, string>)[k] ?? k;
  return rest.length ? `${label} (${rest.join(':').trim()})` : label;
};

/**
 * The AI hazard check on a record's photos (supervisors only). Shows each finding
 * on its photo, and says plainly that "nothing found" is not "safe".
 */
export function HazardFindings({ recordId, photos, checks, suggestions, checksOn }: {
  recordId: string;
  photos: Array<{ id: string; url: string | null }>;
  checks: HazardCheckRow[];
  suggestions: HazardSuggestionRow[];
  checksOn: boolean;
}) {
  const checked = new Set(checks.filter((c) => c.status === 'done').map((c) => c.evidence_id));
  const unchecked = photos.filter((p) => !checked.has(p.id));
  const failed = checks.filter((c) => c.status === 'failed' && !checked.has(c.evidence_id));
  if (!checks.length && !checksOn) return null;
  const url = new Map(photos.map((p) => [p.id, p.url]));
  const modelOf = new Map(checks.map((c) => [c.id, c.model]));
  const models = [...new Set(checks.filter((c) => c.status === 'done').map((c) => (c.model_version === '1' ? c.model : `${c.model} (${c.model_version})`)))];
  return (
    <section className="card section hazard-check">
      <div className="hazard-head">
        <h2>AI hazard check</h2>
        <span className="pill ai">AI suggestions · supervisors only</span>
      </div>
      {suggestions.length > 0 ? (
        <div className="hazard-list">
          {suggestions.map((s) => {
            const src = url.get(s.evidence_id);
            return (
              <div key={s.id} className={`hazard-item risk-${s.risk_level}`}>
                {src && (
                  <div className="hazard-photo">
                    <img src={src} alt="" />
                    {s.box && <div className="hazard-box" style={{ left: `${s.box.x * 100}%`, top: `${s.box.y * 100}%`, width: `${s.box.w * 100}%`, height: `${s.box.h * 100}%` }} />}
                  </div>
                )}
                <div>
                  <div className="hazard-title"><span className={`pill risk ${s.risk_level}`}>{RISK[s.risk_level]}</span> {typeLabel(s.hazard_type)}</div>
                  <p>{s.reason}</p>
                  <p className="hint">
                    {s.certainty === 'likely' ? 'Likely' : 'Possible'} · {modelOf.get(s.check_id) ?? 'unknown model'} ·{' '}
                    {s.status === 'accepted'
                      ? <>reported{s.record_id && <> · <a href={`/records/${s.record_id}`}>{s.record_id === recordId ? 'this record' : 'open its record'}</a></>}</>
                      : s.status === 'dismissed'
                        ? <>not reported{s.dismiss_reason ? `: ${dismissLabel(s.dismiss_reason)}` : ''}</>
                        : <>waiting for a supervisor (<a href={`/p/${s.project_id}/ai`}>AI suggestions</a>)</>}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      ) : checked.size > 0 ? (
        <p className="hint">The AI found nothing on {checked.size === 1 ? 'this photo' : `these ${checked.size} photos`}. This does not mean it is safe.</p>
      ) : null}
      {failed.length > 0 && <p className="hint bad-text">The check failed on {failed.length} photo{failed.length === 1 ? '' : 's'}.</p>}
      {checksOn && unchecked.length > 0 && (
        <HazardCheckButton recordId={recordId} label={checks.length ? `Check ${unchecked.length} more photo${unchecked.length === 1 ? '' : 's'}` : 'Check photos for hazards'} />
      )}
      {models.length > 0 && <p className="hint small">Checked by {models.join(', ')}. The AI only suggests: a person decides.</p>}
    </section>
  );
}
