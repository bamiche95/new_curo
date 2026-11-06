/**
 * The pictures a composed message carries inside its body.
 *
 * A pasted screenshot arrives in the editor as a `data:` URL, which is the only way a browser can
 * show it before anything is sent. Those bytes cannot travel like that: Outlook and Gmail strip
 * large `data:` sources, some refuse them outright, and a 5 MB screenshot becomes 6.7 MB of HTML
 * that every reply then quotes again. So at send time each one is lifted out of the markup and
 * sent as a real MIME part with a `Content-ID`, and the `<img>` is pointed at `cid:` instead —
 * which is what a mail client has done since Outlook 97, and what the reading pane already knows
 * how to resolve.
 *
 * No imports on purpose: this is string surgery over untrusted markup, and being loadable by a
 * plain-Node test is the whole reason it is its own module.
 */

/** One picture, ready to become an inline MIME part. */
export type InlineImage = {
  /** The `Content-ID`, without angle brackets: `<img src="cid:this">` and the header agree. */
  cid: string;
  filename: string;
  contentType: string;
  /** The bytes, still base64: they are decoded once, by whoever builds the message. */
  base64: string;
};

/** A pasted picture larger than this is refused rather than quietly sent. */
export const INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** More pictures than this in one message means somebody is pasting a photo album. */
export const INLINE_IMAGES_MAX = 20;

/** An `<img>` tag, attributes and all. */
const IMG_TAG = /<img\b[^>]*>/gi;

/** The `src` of an `<img>`, when it is a base64 image and nothing else. */
const DATA_SOURCE = /\bsrc\s*=\s*(["'])(data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+))\1/i;

/** Roughly what base64 adds, used to measure before decoding anything. */
const BASE64_RATIO = 4 / 3;

/** `/9j/4AAQ...` becomes `image/jpeg`. */
const EXTENSION_FOR_TYPE: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/tiff': 'tiff',
};

/** What a pasted picture is called once it is a part: `pasted-1.png`, `pasted-2.png`. */
function filenameFor(contentType: string, index: number): string {
  const extension = EXTENSION_FOR_TYPE[contentType.toLowerCase()] ?? 'png';
  return `pasted-${index + 1}.${extension}`;
}

export type InlineExtraction = {
  /** The body with every lifted picture pointed at its `cid:`. */
  html: string;
  images: InlineImage[];
  /** How many pictures were left in place because they were too large or past the limit. */
  skipped: number;
  /** True when a picture was dropped, so the caller can say so instead of guessing. */
  oversized: boolean;
};

/**
 * Lifts every base64 picture out of a body.
 *
 * Sequential and order-preserving, so `cid` values are stable for a given body: `pasted-1.png`
 * is the first picture in the message, top to bottom. A picture that is too large, or past
 * `INLINE_IMAGES_MAX`, is left exactly as it was — the message still sends, and the caller is
 * told what it could not do rather than the send failing on somebody's screenshot.
 */
export function extractInlineImages(html: string, options: { limitBytes?: number; limit?: number } = {}): InlineExtraction {
  const limitBytes = options.limitBytes ?? INLINE_IMAGE_MAX_BYTES;
  const limit = options.limit ?? INLINE_IMAGES_MAX;

  const images: InlineImage[] = [];
  let skipped = 0;
  let oversized = false;

  const rewritten = html.replace(IMG_TAG, (tag) => {
    const match = DATA_SOURCE.exec(tag);
    if (!match) return tag;

    const [attribute, quote, , contentType, base64] = match;
    const compact = base64.replace(/\s+/g, '');

    if (images.length >= limit) {
      skipped += 1;
      return tag;
    }

    if (compact.length / BASE64_RATIO > limitBytes) {
      skipped += 1;
      oversized = true;
      return tag;
    }

    const index = images.length;
    // Bare, without angle brackets: nodemailer wraps a `cid` when it writes the header, and the
    // `cid:` in the HTML has to carry the same text the header ends up with.
    const cid = `pasted-${index + 1}@crm.local`;

    images.push({
      cid,
      filename: filenameFor(contentType, index),
      contentType,
      base64: compact,
    });

    return tag.replace(attribute, `src=${quote}cid:${cid}${quote}`);
  });

  return { html: rewritten, images, skipped, oversized };
}
