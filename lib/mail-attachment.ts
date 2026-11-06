/**
 * Reading one attachment's bytes off the mail server.
 *
 * The mirror keeps a part's name, type and IMAP path, never its content — twenty-three thousand
 * messages would otherwise be a gigabyte of files nobody opened. So a part is downloaded when
 * somebody asks for it: the reading pane's Download link, or a forward that carries the original
 * files along. Both go through this one function, so both get the same mailbox, the same folder
 * and the same limit.
 *
 * Nothing here decides who may ask. The route checks the session (or a signed URL) and the
 * action checks the mailbox; this module only turns a part id into bytes.
 */
import 'server-only';

import { mailboxCredentials } from '@/lib/data/exchange-mailboxes';
import { describeImapFailure, withImapClient } from '@/lib/exchange/imap-client';

/**
 * Well beyond any attachment a mail client sends, and far below what would exhaust memory. A part
 * the mirror recorded as 4 kB is not going to arrive as 40 MB; this is the guard against a server
 * that answers with the wrong one.
 */
export const MAX_PART_BYTES = 40 * 1024 * 1024;

export type PartRequest = {
  mailboxId: string;
  /** The folder the message lives in: a body-part path means nothing without it. */
  folderPath: string;
  uid: number;
  /** The IMAP body-part path, '2.1' and the like. */
  partId: string;
};

export type PartResult = { ok: true; bytes: Buffer } | { ok: false; error: string };

export async function downloadAttachmentPart(request: PartRequest): Promise<PartResult> {
  const credentials = await mailboxCredentials(request.mailboxId);
  if (!credentials.ok) return { ok: false, error: credentials.error };
  if (credentials.protocol !== 'imap') {
    return {
      ok: false,
      error: 'This mailbox is still set up over EWS, which cannot be read here.',
    };
  }

  try {
    const bytes = await withImapClient(credentials.settings, async (client) => {
      const lock = await client.getMailboxLock(request.folderPath);
      try {
        const part = await client.download(String(request.uid), request.partId, {
          uid: true,
          maxBytes: MAX_PART_BYTES,
        });

        const chunks: Buffer[] = [];
        if (part.content) {
          for await (const chunk of part.content) chunks.push(Buffer.from(chunk as Uint8Array));
        }
        return Buffer.concat(chunks);
      } finally {
        lock.release();
      }
    });

    if (bytes.byteLength === 0) {
      return { ok: false, error: 'The server sent no bytes for that part.' };
    }

    return { ok: true, bytes };
  } catch (error) {
    return {
      ok: false,
      error: describeImapFailure(error, {
        host: credentials.settings.host,
        port: credentials.settings.port,
        secure: credentials.settings.secure,
      }).error,
    };
  }
}
