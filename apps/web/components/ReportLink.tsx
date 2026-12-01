'use client';

import { useEffect, useState } from 'react';

/** "Download PDF" link; the report shows times in the reader's own time zone. */
export function ReportLink({ href, label = 'Download PDF' }: { href: string; label?: string }) {
  const [url, setUrl] = useState(href);
  useEffect(() => {
    try { setUrl(`${href}?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`); } catch { /* keep the plain link */ }
  }, [href]);
  return <a className="btn" href={url} download>{label}</a>;
}
