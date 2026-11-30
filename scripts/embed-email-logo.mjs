/**
 * Puts the company logo inside the campaign email template, as a data URI.
 *
 *   npm run email:embed-logo
 *
 * A campaign cannot *link* to the logo. This CRM answers on `crm.recman.com`, which does not
 * resolve outside the office network, so `<img src="https://crm.recman.com/logo.png">` is a
 * broken image in every inbox — the same reason the unsubscribe link is Brevo's rather than
 * ours. The mailbox signature already carries its logo the way this script does: base64 inside
 * the HTML, so the picture travels with the message and no server has to answer for it.
 *
 * Reads `public/logo.png` — the supplied lock-up, 1024 × 305 with empty margin around the mark —
 * and writes `lib/email/brand-logo.ts`, which is committed. `public/` is not part of the module
 * graph, and the composer previews in the browser, where a file path means nothing, so the
 * bytes have to live in a module.
 *
 * Three things happen to the picture on the way in, and each one earns its place:
 *
 * - **the empty margin is cropped off.** The ink sits at 1009 × 201 inside those 1024 × 305
 *   pixels and the rest is transparent, so embedding the file as it stands would put 50 pixels
 *   of nothing above the mark and leave the height the `<img>` reserves a lie. The box is
 *   measured from the alpha channel here instead of being taken on trust, so a new logo needs
 *   no hand-measuring either;
 * - **it is drawn at twice the printed size** — 400 × 80 for a mark the letterhead prints at
 *   200 × 40. A wordmark is hard-edged, and a retina screen asked for a 200-pixel-wide one has
 *   no pixels to spend; at twice the size it can halve them and the edges stay clean;
 * - **it is quantised to 256 colours.** This mark is two greens and the blends between them, so
 *   the palette version is the same picture — measured against the 24-bit one at the same size:
 *   mean error 0.12 of a level out of 255, worst channel 4, on a gradient that shows no banding —
 *   for 19.5 KB of base64 instead of 37. That saving matters because the picture rides in every
 *   campaign's `htmlContent`, and Gmail clips a message whose HTML passes about 102 KB.
 *
 * Run it again whenever `public/logo.png` changes, and commit the result. Nothing reads
 * `public/logo.png` at runtime.
 */
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const SOURCE = 'public/logo.png';
const TARGET = 'lib/email/brand-logo.ts';

/** The width the letterhead prints — what `BRAND_LOGO_WIDTH` comes out as. */
const PRINT_WIDTH = 200;

/** The bitmap is this many times the printed size, so a retina screen has pixels to spare. */
const SCALE = 2;

/** At or below this alpha a pixel is margin, not ink. */
const INK_ALPHA = 8;

/** A soft ceiling: the picture rides in every campaign, and Gmail clips past ~102 KB of HTML. */
const BUDGET_KB = 24;

// --- measure the ink, so the empty margin can be dropped --------------------

const { data, info } = await sharp(SOURCE).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

let left = info.width;
let top = info.height;
let right = -1;
let bottom = -1;

for (let y = 0; y < info.height; y += 1) {
  for (let x = 0; x < info.width; x += 1) {
    if (data[(y * info.width + x) * 4 + 3] <= INK_ALPHA) continue;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
}

if (right < left || bottom < top) {
  throw new Error(`${SOURCE} is entirely transparent, so there is no logo in it to embed.`);
}

const box = { left, top, width: right - left + 1, height: bottom - top + 1 };

// --- draw it twice the printed size, in a palette PNG -----------------------

const bitmapWidth = PRINT_WIDTH * SCALE;
// Keep the lock-up's own proportions rather than trusting a height typed in here.
const bitmapHeight = Math.round((box.height / box.width) * bitmapWidth);

const png = await sharp(SOURCE)
  .extract(box)
  .resize({ width: bitmapWidth, height: bitmapHeight, kernel: 'lanczos3' })
  .png({ compressionLevel: 9, palette: true, colours: 256 })
  .toBuffer();

// Read the size back out of the bytes that were just produced, rather than trusting what was
// asked for: the `<img>` prints these numbers, so they have to describe the file that ships.
if (png.subarray(1, 4).toString('latin1') !== 'PNG' || png.subarray(12, 16).toString('latin1') !== 'IHDR') {
  throw new Error(`sharp did not produce a PNG for ${SOURCE}, so its size cannot be read back.`);
}

const encodedWidth = png.readUInt32BE(16);
const encodedHeight = png.readUInt32BE(20);

if (encodedWidth !== bitmapWidth || encodedHeight !== bitmapHeight) {
  throw new Error(
    `asked sharp for ${bitmapWidth} × ${bitmapHeight}, got ${encodedWidth} × ${encodedHeight}.`,
  );
}

const printedWidth = encodedWidth / SCALE;
const printedHeight = encodedHeight / SCALE;
const base64 = png.toString('base64');
const base64Kb = base64.length / 1024;

const file = `/**
 * The company logo, inside the module graph.
 *
 * Generated by \`scripts/embed-email-logo.mjs\` from \`${SOURCE}\` — do not edit by hand; run \`npm run email:embed-logo\` instead. The picture is ${encodedWidth} × ${encodedHeight} pixels, ${png.byteLength} bytes, ${base64Kb.toFixed(1)} KB of base64: the mark from that file with the empty margin cropped off — it sits at ${box.left}, ${box.top} in a ${box.width} × ${box.height} box — drawn at twice the size the letterhead prints and quantised to 256 colours.
 *
 * It is a data URI and not a path for one reason: a campaign is read outside this network, where
 * \`crm.recman.com\` does not resolve, so a URL back to this application would be a broken image in
 * every inbox. Base64 puts the letterhead in the message itself, which is what the mailbox signature
 * already does.
 *
 * The width and height below are the size the \`<img>\` in \`lib/email/render.ts\` prints, so a client
 * that has not decoded the image yet still lays the header out correctly. They are half the pixels
 * above on purpose: the extra ones are there for a retina screen to draw, not to make the mark
 * bigger.
 */
export const BRAND_LOGO_DATA_URI =
  'data:image/png;base64,${base64}';

/** The width the letterhead prints, in CSS pixels — half the bitmap's own. */
export const BRAND_LOGO_WIDTH = ${printedWidth};

/** The height the letterhead prints, in CSS pixels — half the bitmap's own. */
export const BRAND_LOGO_HEIGHT = ${printedHeight};
`;

await writeFile(TARGET, file, 'utf8');

console.log(
  `✅ ${TARGET} — ${encodedWidth} × ${encodedHeight} printed at ${printedWidth} × ${printedHeight}, ` +
    `${(png.byteLength / 1024).toFixed(1)} KB of PNG, ${base64Kb.toFixed(1)} KB of base64`,
);

if (base64Kb > BUDGET_KB) {
  console.warn(
    `⚠️  ${base64Kb.toFixed(1)} KB of base64 is past the ${BUDGET_KB} KB this letterhead is meant to ` +
      'cost. Gmail clips a message whose HTML passes about 102 KB and this picture is in every ' +
      'campaign, so print it narrower (PRINT_WIDTH) or quantise it harder before committing it.',
  );
}
