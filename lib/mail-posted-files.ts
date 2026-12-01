/**
 * The files that came with a posted form, turned into what `sendMail` wants.
 *
 * The main compose window has read its own files since it was written, in `lib/mail-actions.ts`,
 * because it also carries pictures lifted out of the body and forwards parts off another message —
 * three lists that have to be weighed together. A window that has no such baggage (the record's
 * "Email" dialog) needs exactly the plain case, so it lives here instead of being copied: one
 * reader, and the ceilings and their sentences stay in `lib/mail-attachment-rules`.
 *
 * Nothing here trusts the form. A file input with nothing chosen still submits an empty `File`, a
 * name can contain a path, and the type is whatever the browser felt like saying, so all three are
 * dealt with before the bytes are read.
 */

import 'server-only';

import { checkAttachmentBatch, safeFilename } from '@/lib/mail-attachment-rules';
import type { OutgoingAttachment } from '@/lib/mail-send';

export type PostedAttachments =
  | { ok: true; files: OutgoingAttachment[] }
  | { ok: false; error: string };

/**
 * Reads every file posted under `field`, or refuses the lot.
 *
 * All or nothing on purpose: half a set of attachments is worse than none, because the sender has
 * no way to tell which half went.
 */
export async function readPostedAttachments(
  formData: FormData,
  field = 'attachments'
): Promise<PostedAttachments> {
  const posted = formData
    .getAll(field)
    .filter((entry): entry is File => entry instanceof File && entry.size > 0);

  if (posted.length === 0) return { ok: true, files: [] };

  // Weighed before a byte is read: a set that is going to be refused must not first be buffered.
  const verdict = checkAttachmentBatch(posted);
  if (!verdict.ok) return verdict;

  const files: OutgoingAttachment[] = [];
  for (const file of posted) {
    files.push({
      filename: safeFilename(file.name),
      contentType: file.type || 'application/octet-stream',
      content: Buffer.from(await file.arrayBuffer()),
    });
  }

  return { ok: true, files };
}
