/**
 * Draws the application icons the web manifest and a notification need.
 *
 *   node scripts/gen-app-icons.mjs
 *
 * Two PNGs in `public/icons/`: 192 and 512 pixels square, which is what Android and Chrome ask for
 * when a site is installed or a notification names an icon. They are drawn rather than resized:
 * `public/quote/logo.png` is 133 × 100, and blowing it up to 512 would be a photograph of a
 * photograph. The drawing is the brand's — the emerald from `--accent` in `app/globals.css`, and an
 * envelope, because a mail bell is what this application is being installed for.
 *
 * Run it again if the brand colour changes. Nothing reads it at runtime.
 */
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';

const EMERALD = '#087f5b';

/** A rounded square with an envelope on it, sized 512 and scaled down for the smaller size. */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="${EMERALD}"/>
  <rect x="88" y="152" width="336" height="224" rx="40" fill="#ffffff"/>
  <path d="M120 190l136 100 136-100" fill="none" stroke="${EMERALD}" stroke-width="30"
        stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

await mkdir('public/icons', { recursive: true });

for (const size of [192, 512]) {
  const file = `public/icons/icon-${size}.png`;
  await sharp(Buffer.from(SVG)).resize(size, size).png().toFile(file);
  console.log(`✅ ${file}`);
}
