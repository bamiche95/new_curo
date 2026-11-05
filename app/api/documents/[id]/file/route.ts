import type { NextRequest } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { getDocument } from '@/lib/data/documents';
import { canRenderInline } from '@/lib/document-file';
import { readDocumentFile } from '@/lib/document-storage';

/**
 * A stored document as a response.
 *
 * This route is the only way to a file, and that is the whole point: the bytes live in
 * `private/customer-documents/`, which Next never serves, so every read passes through
 * the same session and customer-scope checks as the page that links here. A Route Handler
 * is not covered by the dashboard layout, hence `getCurrentUser()` first.
 *
 * Two headers keep an upload from becoming a way in:
 *
 *   * `Content-Disposition` is `inline` only for the handful of types in
 *     `lib/document-file.ts` (PDF, images, plain text) and `attachment` for everything
 *     else, so Word and Excel files download instead of being handed to the browser.
 *   * The CSP `default-src 'none'; sandbox` means even a PDF or an image cannot load a
 *     subresource or run script. Combined with `nosniff`, a file whose bytes disagree
 *     with its extension is still served as the type we chose and refused as anything
 *     else.
 *
 * `?download=1` forces the attachment disposition, which is what the Download buttons
 * use; `?preview=1` shows an administrator a document that is marked for deletion — the
 * data layer decides whether that is allowed, not this route.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) {
    return new Response('Sign in to open a document.', { status: 401 });
  }

  const { id } = await context.params;
  const document = await getDocument(id, {
    allowHidden: request.nextUrl.searchParams.get('preview') === '1',
  });
  if (!document) {
    return new Response('That document is not available.', { status: 404 });
  }

  const bytes = await readDocumentFile(document.document_path);
  if (!bytes) {
    return new Response('The stored file is missing from the server.', { status: 404 });
  }

  const wantsDownload = request.nextUrl.searchParams.get('download') === '1';
  const inline = !wantsDownload && canRenderInline(document.mime_type);
  const name = document.original_name ?? document.title ?? 'document';

  // A copy, because `Response` wants a view over a plain ArrayBuffer and a Buffer's
  // backing store is typed more loosely. Twenty-five megabytes at most.
  const body = new Uint8Array(bytes.byteLength);
  body.set(bytes);

  return new Response(body, {
    headers: {
      'Content-Type': document.mime_type ?? 'application/octet-stream',
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; ${fileNameParameters(name)}`,
      // A document is read as it is at the moment of asking, by one signed-in reader.
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

/**
 * `Content-Disposition`'s file name, in both spellings RFC 6266 asks for: a plain ASCII
 * fallback for old clients, and the UTF-8 form so "Kékgála.pdf" survives.
 */
function fileNameParameters(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_').trim() || 'document';
  return `filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
