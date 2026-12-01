'use client';

/** Shows a time in the viewer's own time zone. */
export function Time({ value, mode = 'datetime' }: { value: string | Date | null | undefined; mode?: 'datetime' | 'date' | 'day' | 'time' | 'relative' }) {
  if (!value) return <span>—</span>;
  const d = new Date(value);
  let text: string;
  // 'day' is a calendar date with no time (a due date): never shift it by time zone.
  if (mode === 'day') text = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  else if (mode === 'date') text = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  else if (mode === 'time') text = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  else if (mode === 'relative') text = relative(d);
  else text = d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return <time dateTime={d.toISOString()} title={d.toLocaleString()} suppressHydrationWarning>{text}</time>;
}

function relative(d: Date): string {
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
