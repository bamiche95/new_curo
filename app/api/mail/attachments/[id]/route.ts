import type { NextRequest } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { listMirrorMailboxes, mailAttachmentTarget } from '@/lib/data/mail-mirror';
import { downloadAttachmentPart } from '@/lib/mail-attachment';
import { inlineTokenIsValid } from '@/lib/mail-inline';

/**
 * One attachment's bytes, fetched from the server that holds them.
 *
 * The mirror stores a part's *name* and *path*, never its content: a mailbox of two thousand
 * messages would otherwise be a gigabyte of files nobody opened. So this route is the read that
 * the mirror cannot answer, and it answers it the same way `lib/exchange/mail-body` answers for a
 * body — one IMAP `download` of one part, with the mailbox, folder and UID taken from the
 * database rather than from the URL.
 *
 * TWO WAYS IN, ONE RULE
 *
 * A person clicking a file link arrives with the session cookie, so `getCurrentUser()` plus the
 * mailbox check is the whole authorisation. An `<img src>` inside a message body cannot do that:
 * the frame is `sandbox=""`, its origin is opaque, and a `SameSite=Lax` cookie is not sent with a
 * cross-site request. Those links therefore carry a signed, expiring token (`lib/mail-inline`),
 * minted while rendering a message the same person was already allowed to open.
 *
 * `?inline=1` asks for the `inline` disposition, which is what lets the frame draw the picture in
 * place; without it the file downloads under its own name.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const wantsInline = request.nextUrl.searchParams.get('inline') === '1';

  const target = await mailAttachmentTarget(id);
  if (!target) return new Response('That attachment is no longer in the mirror.', { status: 404 });

  const signed = inlineTokenIsValid({
    attachmentId: target.id,
    expires: request.nextUrl.searchParams.get('expires'),
    token: request.nextUrl.searchParams.get('token'),
  });

  if (!signed) {
    const user = await getCurrentUser();
    if (!user) return new Response('Sign in to open an attachment.', { status: 401 });

    const mailboxes = await listMirrorMailboxes(user);
    if (!mailboxes.some((row) => row.id === target.mailboxId)) {
      return new Response('That attachment is in a mailbox you cannot open.', { status: 403 });
    }
  }

  const part = await downloadAttachmentPart({
    mailboxId: target.mailboxId,
    folderPath: target.folderPath,
    uid: target.uid,
    partId: target.partId,
  });
  if (!part.ok) return new Response(part.error, { status: 502 });

  const bytes = part.bytes;

  const name = target.filename?.trim() || `part-${target.partId}`;
  // Only a picture may be drawn in place. `?inline=1` on anything else — an HTML part, a PDF
  // renamed to .html — stays an attachment, so the frame can never be pointed at a document.
  const inline = wantsInline && (target.contentType ?? '').toLowerCase().startsWith('image/');

  // A copy, because `Response` wants a view over a plain ArrayBuffer and a Buffer's backing store
  // is typed more loosely. Capped by MAX_PART_BYTES.
  const body = new Uint8Array(bytes.byteLength);
  body.set(bytes);

  return new Response(body, {
    headers: {
      'Content-Type': target.contentType ?? 'application/octet-stream',
      'Content-Length': String(bytes.byteLength),
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; ${fileNameParameters(name)}`,
      // Read as it is at the moment of asking, by one reader: a later sync can drop the message.
      'Cache-Control': 'private, max-age=600',
      'X-Content-Type-Options': 'nosniff',
      // A picture is a picture: nothing it contains may load a subresource or run.
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

/**
 * `Content-Disposition`'s file name, in both spellings RFC 6266 asks for: a plain ASCII fallback
 * for old clients, and the UTF-8 form so "Kékgála.pdf" survives.
 */
function fileNameParameters(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_').trim() || 'attachment';
  return `filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
