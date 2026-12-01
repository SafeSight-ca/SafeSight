import type { MetadataRoute } from 'next';

/** From the brand pack's 09_Web_App/PWA/manifest.webmanifest: the dashboard can be added to a home screen. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'SafeSight',
    short_name: 'SafeSight',
    description: 'Wearable AI for construction safety',
    start_url: '/',
    display: 'standalone',
    theme_color: '#000000',
    background_color: '#FFFFFF',
    icons: [
      { src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/brand/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/brand/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
