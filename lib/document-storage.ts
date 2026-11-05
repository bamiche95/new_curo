/**
 * Where a customer's files actually live on disk.
 *
 * The root is the app's own working directory — `private/customer-documents/` beside
 * `app/` and `node_modules/` — because this app is deployed as a folder on the office
 * server (`npm run build` then `npm start` from the same directory). Next never serves
 * anything outside `public/`, and `/private/` is git-ignored, so a stored document is
 * reachable only through `app/api/documents/[id]/file/route.ts`, which checks the
 * session and the customer's scope first.
 *
 * `DOCUMENT_STORAGE_ROOT` exists for the one deployment that starts the app from a
 * different directory (or wants the files on another volume). It is not needed to run
 * this app normally.
 *
 * Layout: `<root>/<customer_id>/<uuid>.<ext>`.
 *
 *   * One folder per customer, because that is the unit that gets archived and purged:
 *     `purgeCustomers()` empties the folder with one `rm -r` after the rows are gone.
 *   * The file name on disk is a uuid, so an upload can never overwrite another (two
 *     "invoice.pdf"s), and the name the reader typed stays in `documents.original_name`.
 *   * The extension is kept — and rewritten from the MIME type we decided on — so the
 *     file still opens in the right application when someone looks at the folder.
 *
 * Every write here is preceded by a shape check, and every path is checked to sit
 * inside the root before it is read or unlinked: the key comes from the database, but
 * a database row is not a security boundary.
 */
import 'server-only';

import { mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { v4 as uuidv4 } from 'uuid';

import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_MAX_LABEL,
  extensionOf,
  mimeTypeForExtension,
} from '@/lib/document-file';

/** The folder uploads live in, unless `DOCUMENT_STORAGE_ROOT` says otherwise. */
export function documentRoot(): string {
  const configured = process.env.DOCUMENT_STORAGE_ROOT?.trim();
  return configured ? path.resolve(configured) : path.join(process.cwd(), 'private', 'customer-documents');
}

/** A storage key as the database stores it: `<customer_id>/<uuid>.<ext>`. */
export type StoredFile = { key: string; size: number; mimeType: string; originalName: string };

/**
 * The keepable shape of one segment of a storage key.
 *
 * A customer id is a uuid and a file name is `<uuid>.<ext>`, so letters, digits, `-` and
 * `.` cover both. The dot is allowed — a stored key always ends in one — but a `..` is
 * not, and neither is a segment ending in a dot (Windows silently drops those, so the
 * path would resolve somewhere other than where it was checked).
 */
function isSafeSegment(segment: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(segment)) return false;
  if (segment.includes('..')) return false;
  return !segment.endsWith('.');
}

/**
 * The absolute path behind a storage key, or `null` when the key cannot be one of ours.
 *
 * Anything containing a separator other than the single one between the two segments,
 * a `..`, a drive letter or a backslash is refused, and the resolved path must still be
 * inside the root. This is the one place a key becomes a path.
 */
export function documentPathOf(key: string): string | null {
  const trimmed = key.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) return null;

  const segments = trimmed.split('/');
  if (segments.length !== 2) return null;
  if (!segments.every(isSafeSegment)) return null;

  const root = documentRoot();
  const resolved = path.resolve(root, ...segments);
  return resolved.startsWith(root + path.sep) ? resolved : null;
}

/**
 * Writes one uploaded file into its customer's folder and reports the key to store.
 *
 * The refusals are the ones the form cannot be trusted to have made: an empty file, an
 * oversized one, a type we do not serve. The extension (from the original name) decides
 * the MIME type, so `Content-Type` on the download is ours rather than the browser's
 * guess.
 */
export async function saveDocumentFile(input: {
  customerId: string;
  file: File;
}): Promise<{ ok: true; stored: StoredFile } | { ok: false; error: string }> {
  const customerId = input.customerId.trim();
  if (!isSafeSegment(customerId)) {
    return { ok: false, error: 'That customer is not available.' };
  }

  const file = input.file;
  const originalName = path.basename(file.name || '').trim();
  const mimeType = mimeTypeForExtension(extensionOf(originalName));

  if (!mimeType) {
    return {
      ok: false,
      error: 'That file type cannot be stored. Use a PDF, an Office document, a text file or an image.',
    };
  }

  if (file.size <= 0) return { ok: false, error: 'That file is empty.' };
  if (file.size > DOCUMENT_MAX_BYTES) {
    return { ok: false, error: `That file is larger than ${DOCUMENT_MAX_LABEL}.` };
  }

  const key = `${customerId}/${uuidv4()}.${extensionOf(originalName)}`;
  const target = documentPathOf(key);
  if (!target) return { ok: false, error: 'That file name cannot be stored.' };

  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    // Trust the byte count we just read, not the one the browser claimed.
    if (bytes.byteLength === 0) return { ok: false, error: 'That file is empty.' };
    if (bytes.byteLength > DOCUMENT_MAX_BYTES) {
      return { ok: false, error: `That file is larger than ${DOCUMENT_MAX_LABEL}.` };
    }

    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
    return { ok: true, stored: { key, size: bytes.byteLength, mimeType, originalName } };
  } catch (error) {
    console.error('[document-storage] write failed', error);
    return { ok: false, error: 'That file could not be saved. Please try again.' };
  }
}

/** The bytes of one stored file, or `null` when it is not there (any more). */
export async function readDocumentFile(key: string): Promise<Buffer | null> {
  const target = documentPathOf(key);
  if (!target) return null;

  try {
    const details = await stat(target);
    if (!details.isFile()) return null;
    return await readFile(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('[document-storage] read failed', error);
    }
    return null;
  }
}

/**
 * Removes one stored file, best effort.
 *
 * Used when a row is deleted for good and when a half-finished upload leaves a file
 * behind. A missing file is not an error: the row is what the reader sees, and a
 * second attempt at the same cleanup should not fail.
 */
export async function removeDocumentFile(key: string): Promise<void> {
  const target = documentPathOf(key);
  if (!target) return;

  try {
    await unlink(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('[document-storage] delete failed', error);
    }
  }
}

/**
 * Empties one customer's document folder after the customer has been purged.
 *
 * Called with the transaction already committed: a rolled-back purge must not take the
 * files with it, because the rows it rolled back still point at them. `force` makes a
 * missing folder a non-event (a customer may never have had a document), and a failure
 * here is logged rather than thrown — the rows are already gone, and refusing the purge
 * would leave the database and the disk disagreeing in the other direction.
 */
export async function removeCustomerDocumentFolder(customerIds: string[]): Promise<void> {
  const root = documentRoot();

  for (const customerId of new Set(customerIds)) {
    if (!isSafeSegment(customerId)) continue;

    try {
      await rm(path.join(root, customerId), { recursive: true, force: true });
    } catch (error) {
      console.error(`[document-storage] could not remove the folder of customer ${customerId}`, error);
    }
  }
}
