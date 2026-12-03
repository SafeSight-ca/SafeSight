'use client';
import Script from 'next/script';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { track } from '@/lib/analytics';

export function Analytics() {
  const pathname = usePathname();
  const [ready, setReady] = useState(false);
  useEffect(() => { if (ready) track('$pageview'); }, [pathname, ready]);
  return <Script id="safesight-analytics" src="/safesight-analytics.js" strategy="afterInteractive" onReady={() => setReady(true)} />;
}
