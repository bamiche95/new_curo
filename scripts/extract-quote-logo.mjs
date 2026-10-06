/**
 * One-off: pulls the Recycling Management logos out of a legacy quote PDF so the
 * print view (`components/quote-document.tsx`) can render the same letterhead
 * without depending on a scan.
 *
 *   node scripts/extract-quote-logo.mjs "C:/Users/peter.iteka/Downloads/RM2137.pdf" out
 *
 * The PDF's images are plain `FlateDecode` XObjects; each one is decoded and
 * re-encoded as a PNG (an image with an `/SMask` becomes a 32-bit RGBA PNG).
 * Nothing is written to the app: pick the file you want and copy it into
 * `public/quote/`.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { basename, extname, join } from 'node:path';

const [pdfPath, outDir = '.'] = process.argv.slice(2);
if (!pdfPath) {
  console.error('usage: node scripts/extract-quote-logo.mjs <file.pdf> [out-dir]');
  process.exit(1);
}

// --- minimal PNG writer (the script must run without extra dependencies) ------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** `pixels` is 8-bit RGB or RGBA, row-major, no padding. */
function toPng(width, height, pixels, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = rgba ? 6 : 2; // colour type
  const stride = width * (rgba ? 4 : 3);
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- PDF object walking ------------------------------------------------------

/**
 * Undoes the PNG predictors a lot of PDF writers use (`/Predictor 15`) so that the
 * decoded pixels can go straight into a PNG.
 */
function unfilter(data, colors, columns, bitsPerComponent) {
  const bytesPerPixel = Math.ceil((colors * bitsPerComponent) / 8);
  const stride = columns * colors * (bitsPerComponent / 8);
  const rows = Math.floor(data.length / (stride + 1));
  const out = Buffer.alloc(rows * stride);
  let previous = Buffer.alloc(stride);

  for (let y = 0; y < rows; y += 1) {
    const type = data[y * (stride + 1)];
    const row = Buffer.from(data.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride));

    for (let i = 0; i < stride; i += 1) {
      const left = i >= bytesPerPixel ? row[i - bytesPerPixel] : 0;
      const up = previous[i];
      const upLeft = i >= bytesPerPixel ? previous[i - bytesPerPixel] : 0;

      if (type === 1) row[i] = (row[i] + left) & 0xff;
      else if (type === 2) row[i] = (row[i] + up) & 0xff;
      else if (type === 3) row[i] = (row[i] + ((left + up) >> 1)) & 0xff;
      else if (type === 4) {
        const p = left + up - upLeft;
        const da = Math.abs(p - left);
        const db = Math.abs(p - up);
        const dc = Math.abs(p - upLeft);
        row[i] = (row[i] + (da <= db && da <= dc ? left : db <= dc ? up : upLeft)) & 0xff;
      } else if (type !== 0) {
        throw new Error(`unsupported PNG filter type ${type} on row ${y}`);
      }
    }

    row.copy(out, y * stride);
    previous = row;
  }

  return out;
}

const pdf = readFileSync(pdfPath);
const text = pdf.toString('latin1');
const objects = new Map();
const objectPattern = /(\d+)\s+0\s+obj\b([\s\S]*?)(?=endobj)/g;

let match;
while ((match = objectPattern.exec(text)) !== null) {
  const [, number, body] = match;
  const streamAt = body.search(/stream\r?\n/);
  if (streamAt === -1) continue;

  const dict = body.slice(0, streamAt);
  if (!/\/Subtype\s*\/Image/.test(dict)) continue;

  // `body` starts after the `N 0 obj` prefix, so shift by the prefix length.
  // `stream` is 6 characters, then exactly one EOL before the bytes.
  const bodyStart = match.index + match[0].length - body.length;
  const eol = /^\r?\n/.exec(body.slice(streamAt + 6))?.[0].length ?? 1;
  const start = bodyStart + streamAt + 6 + eol;
  const declared = /\/Length\s+(\d+)/.exec(dict);
  const length = declared
    ? Number(declared[1])
    : pdf.indexOf(Buffer.from('endstream'), start) - start;
  const stream = pdf.subarray(start, start + length);

  if (!/\/FlateDecode/.test(dict)) {
    console.log(`⏭  object ${number}: unsupported filter (${/\/Filter\s*(\/\w+)/.exec(dict)?.[1]})`);
    continue;
  }

  const parms = /\/DecodeParms\s*<<([^>]*)>>/.exec(dict)?.[1] ?? '';
  const predictor = Number(/\/Predictor\s+(\d+)/.exec(parms)?.[1] ?? 1);
  const colors = Number(/\/Colors\s+(\d+)/.exec(parms)?.[1] ?? 0);
  const bits = Number(/\/BitsPerComponent\s+(\d+)/.exec(parms)?.[1] ?? 8);
  const columns = Number(/\/Columns\s+(\d+)/.exec(parms)?.[1] ?? 0);

  let data = inflateSync(stream);
  if (predictor >= 10) {
    const expected = colors || (/\/DeviceGray/.test(dict) ? 1 : 3);
    data = unfilter(data, expected, columns, bits);
  }

  objects.set(Number(number), { dict, data });
}

const dimension = (dict, key) => Number(new RegExp(`/${key}\\s+(\\d+)`).exec(dict)[1]);
const channels = (dict) => (/\/DeviceGray/.test(dict) ? 1 : /\/DeviceRGB/.test(dict) ? 3 : 0);

mkdirSync(outDir, { recursive: true });
const stem = basename(pdfPath, extname(pdfPath));

let written = 0;
for (const [number, image] of objects) {
  const widthPx = dimension(image.dict, 'Width');
  const heightPx = dimension(image.dict, 'Height');
  const components = channels(image.dict);
  if (components === 0) {
    console.log(`⏭  object ${number}: unsupported colour space (${widthPx}x${heightPx})`);
    continue;
  }
  if (image.data.length < widthPx * heightPx * components) {
    console.log(`⏭  object ${number}: short stream (${image.data.length} bytes)`);
    continue;
  }

  const maskRef = /\/SMask\s+(\d+)\s+0\s+R/.exec(image.dict);
  const mask = maskRef ? objects.get(Number(maskRef[1]))?.data : null;
  const alpha = mask && mask.length >= widthPx * heightPx ? mask : null;

  const pixels = Buffer.alloc(widthPx * heightPx * (alpha ? 4 : 3));
  for (let i = 0; i < widthPx * heightPx; i += 1) {
    const red = image.data[i * components];
    const green = components === 3 ? image.data[i * components + 1] : red;
    const blue = components === 3 ? image.data[i * components + 2] : red;
    if (alpha) {
      pixels[i * 4] = red;
      pixels[i * 4 + 1] = green;
      pixels[i * 4 + 2] = blue;
      pixels[i * 4 + 3] = alpha[i];
    } else {
      pixels[i * 3] = red;
      pixels[i * 3 + 1] = green;
      pixels[i * 3 + 2] = blue;
    }
  }

  const file = join(outDir, `${stem}-obj${number}-${widthPx}x${heightPx}${alpha ? '-rgba' : ''}.png`);
  writeFileSync(file, toPng(widthPx, heightPx, pixels, Boolean(alpha)));
  console.log(`✅ ${file}`);
  written += 1;
}

console.log(`\n${written} image(s) extracted from ${basename(pdfPath)}.`);

