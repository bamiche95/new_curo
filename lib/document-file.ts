/**
 * What a customer document may be, as plain data.
 *
 * Deliberately free of imports — and of `node:fs` — so the upload form's `accept`
 * hint, the server-side check in `lib/document-storage.ts` and the file route's
 * inline/attachment decision all read the same table. A file that the form offers is
 * therefore a file the server accepts, and one the route is happy to render.
 *
 * The extension decides the MIME type, not the browser's `file.type`: a browser sends
 * what the operating system guesses, and on Windows that is frequently an empty string
 * or something like `application/octet-stream`. Storing a type we chose ourselves is
 * what makes `Content-Type` on the download trustworthy.
 */

/** The largest upload we accept, in bytes (25 MB). */
export const DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;

/** The same limit as the form's hint spells it. */
export const DOCUMENT_MAX_LABEL = '25 MB';

/**
 * Extension → the MIME type we store and serve. Everything not in here is refused.
 *
 * Office formats are listed because they are what a customer's own paperwork arrives
 * as; the images and the PDF are the ones that can be previewed in the browser, and
 * `plain text` is the only text format served inline (see `canRenderInline`).
 */
const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  rtf: 'application/rtf',
  csv: 'text/csv',
  txt: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * Types the browser may render inside the app, in an iframe or an `<img>`.
 *
 * Everything else is served as `attachment` with a locked-down CSP, so an uploaded
 * `.html` or `.svg` can never run script on this origin. (Both are refused outright
 * above; the list is short so the rule can be read at a glance.)
 */
const INLINE_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
]);

/** The `accept` attribute of the upload input, e.g. `.pdf,.doc,.png`. */
export const DOCUMENT_ACCEPT = Object.keys(MIME_BY_EXTENSION)
  .map((extension) => `.${extension}`)
  .join(',');

/** The extensions the form's hint spells out. */
export const DOCUMENT_EXTENSION_LIST = Object.keys(MIME_BY_EXTENSION).join(', ');

/** Lower-case extension of an uploaded file name, or `''` when it has none. */
export function extensionOf(name: string): string {
  const match = /\.([A-Za-z0-9]+)$/.exec(name.trim());
  return match ? match[1].toLowerCase() : '';
}

/**
 * The title a document starts with when it was dropped rather than named: the file's
 * own name without its extension, with `_` and `-` read as spaces.
 *
 * It is only a starting point — the form shows it in a field the reader can change —
 * but it is better than making someone retype `public-liability-certificate.pdf` as
 * "Public liability certificate". Capped at the data layer's own 120 characters, so a
 * long name cannot be rejected for being what it was called.
 */
export function documentTitleFromFile(name: string): string {
  const base = name.trim().replace(/\.[A-Za-z0-9]+$/, '');
  return base
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** The MIME type we store for this extension, or `null` when we do not accept it. */
export function mimeTypeForExtension(extension: string): string | null {
  return MIME_BY_EXTENSION[extension.toLowerCase()] ?? null;
}

/** The extension we store a file under, given its MIME type (`image/jpeg` → `jpg`). */
export function extensionForMimeType(mimeType: string | null): string {
  if (!mimeType) return '';
  const entry = Object.entries(MIME_BY_EXTENSION).find(([, type]) => type === mimeType);
  return entry ? entry[0] : '';
}

/** True when the browser may render this type in place rather than download it. */
export function canRenderInline(mimeType: string | null | undefined): boolean {
  return mimeType ? INLINE_TYPES.has(mimeType) : false;
}
