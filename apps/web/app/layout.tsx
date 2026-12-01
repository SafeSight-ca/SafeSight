import '@fontsource-variable/inter';
import './globals.css';
import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: { default: 'SafeSight', template: '%s · SafeSight' },
  description: 'Wearable AI for construction safety. Safety Through Intelligence.',
  applicationName: 'SafeSight',
};

export const viewport: Viewport = { themeColor: '#000000' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
