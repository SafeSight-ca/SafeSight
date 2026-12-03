import '@fontsource-variable/inter';
import './globals.css';
import type { Metadata, Viewport } from 'next';
import { Analytics } from '@/components/Analytics';

export const metadata: Metadata = {
  title: { default: 'SafeSight', template: '%s · SafeSight' },
  description: 'Wearable AI for construction safety. Safety Through Intelligence.',
  applicationName: 'SafeSight',
};

export const viewport: Viewport = { themeColor: '#000000' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}<p className="hint" style={{ textAlign: 'center', padding: '12px 20px' }}>SafeSight uses limited, cookieless usage analytics. Report content is excluded. <a href="https://safesight.ca/privacy/#analytics">Privacy details</a></p><Analytics /></body>
    </html>
  );
}
