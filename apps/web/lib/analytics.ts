type EventName = '$pageview' | '$exception' | 'sign_in_started' | 'assistant_turn_started' |
  'assistant_turn_completed' | 'evidence_saved' | 'report_started' | 'report_submitted' | 'record_decision_completed';
type Properties = { input_mode?: 'text' | 'voice' | 'qr'; evidence_kind?: 'photo' | 'voice_note';
  action?: string; duration_ms?: number; error_code?: 'sign_in_failed' | 'assistant_failed' |
  'assistant_unavailable' | 'decision_failed' };

/** Never pass model messages, evidence, URLs, user/project/record IDs, or free text. */
export function track(name: EventName, properties: Properties = {}) {
  if (typeof window === 'undefined') return;
  try { window.dispatchEvent(new CustomEvent('safesight:analytics', { detail: { name, properties } })); } catch { /* Best effort. */ }
}
