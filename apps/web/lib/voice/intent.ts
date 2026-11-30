/**
 * Fixed voice commands for phase 2 (the agent replaces this in phase 4).
 * Kept small on purpose: the wearer presses a button that already says what
 * they want (capture or ask), and the words only fill in the details.
 */
export type Intent = 'capture' | 'open_items' | 'my_tasks' | 'answer' | 'unknown';

/**
 * Whisper sometimes "hears" these in silence or site noise. Treat them as nothing said.
 * (Known Whisper behaviour; extend the list from real field recordings.)
 */
const HALLUCINATIONS = [
  /^(thank you|thanks|thanks for watching|thank you for watching|you|bye|okay|ok|hmm+|uh+|um+)[.!?]*$/i,
  /^(please )?subscribe[.!]*$/i,
  /^\W*$/,
];

export function cleanTranscript(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim();
  if (t.length < 3 || HALLUCINATIONS.some((r) => r.test(t))) return '';
  return t;
}

/** "Capture this. The closer is missing." -> "The closer is missing" */
export function descriptionFrom(text: string): string {
  let d = text
    .replace(/^(hey[, ]+\w+[,.]?\s*)/i, '')
    .replace(/^((please )?(capture|log|record|note|report|take a (photo|picture)( of)?|photo)( this| that| it)?( one)?)[\s,.:;!-]*/i, '')
    .trim()
    .replace(/[.!\s]+$/, '');
  if (d) d = d[0].toUpperCase() + d.slice(1);
  return d;
}

export function askIntent(text: string): Intent {
  const t = text.toLowerCase();
  if (/\b(what('?s| is| are)? (still )?open|open items?|anything open|what('?s| is) left|outstanding)\b/.test(t)) return 'open_items';
  if (/\b(what do i (need|have) to do|my tasks?|what are my|assigned to me|my work)\b/.test(t)) return 'my_tasks';
  return 'unknown';
}
