import type { MetadataRoute } from 'next';

/**
 * The web app manifest: what Chrome, Edge and Android read when somebody installs this CRM, and the
 * only place a push notification's icon can come from on the platforms that require one.
 *
 * `display: 'standalone'` is the reason it exists at all: an installed window has no address bar and
 * no tabs, which is what makes a phone notification land back in the application rather than in a
 * browser tab. The icons are drawn by `scripts/gen-app-icons.mjs` — the emerald from `--accent` and
 * an envelope — so they are crisp at both sizes instead of an upscaled 133-pixel logo.
 *
 * Installed or not, the bell and the toasts work: nothing in this application requires the manifest.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Curo CRM',
    short_name: 'Curo',
    description: 'Customer communications dashboard',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    background_color: '#fafafa',
    theme_color: '#087f5b',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
