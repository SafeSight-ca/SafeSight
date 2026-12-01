import './globals.css';

export const metadata = { title: 'SafeSight', description: 'Site issues from the field, tracked to closure.' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
