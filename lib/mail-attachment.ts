/**
 * Reading one attachment's bytes off the mail server.
 *
 * The mirror keeps a part's name, type and IMAP path, never its content — twenty-three thousand
 * messages would otherwise be a gigabyte of files nobody opened. So a part is downloaded when
 * somebody asks for it: the reading pane's Download link, a forward that carries the original
 * files along, or a reply that carries the pictures its quote shows. All three come through the
 * two functions below, so all three get the same mailbox, the same folder and the same limit.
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

/**
 * Several parts from one mailbox, over one connection.
 *
 * A reply that quotes a message with a dozen inline pictures would otherwise open a dozen
 * sessions — and the server counts them. The parts are read in the order they were asked for, and
 * the answer is aligned with the request: entry `n` is the result for `requests[n]`, whatever
 * happened to its neighbours.
 */
export async function downloadAttachmentParts(requests: PartRequest[]): Promise<PartResult[]> {
  if (requests.length === 0) return [];

  const mailboxId = requests[0].mailboxId;
  if (requests.some((request) => request.mailboxId !== mailboxId)) {
    const error = 'Those parts are in different mailboxes, and one connection reads only one.';
    return requests.map(() => ({ ok: false, error }));
  }

  const credentials = await mailboxCredentials(mailboxId);
  if (!credentials.ok) return requests.map(() => ({ ok: false, error: credentials.error }));
  if (credentials.protocol !== 'imap') {
    const error = 'This mailbox is still set up over EWS, which cannot be read here.';
    return requests.map(() => ({ ok: false, error }));
  }

  const failure = (error: string): PartResult[] => requests.map(() => ({ ok: false, error }));
  const describe = (error: unknown) =>
    describeImapFailure(error, {
      host: credentials.settings.host,
      port: credentials.settings.port,
      secure: credentials.settings.secure,
    }).error;

  try {
    return await withImapClient(credentials.settings, async (client) => {
      const results: PartResult[] = [];

      for (const request of requests) {
        // One failed part must not cost the others: the loop reports what it can and goes on.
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

          const bytes = Buffer.concat(chunks);
          results.push(
            bytes.byteLength === 0
              ? { ok: false, error: 'The server sent no bytes for that part.' }
              : { ok: true, bytes }
          );
        } catch (error) {
          results.push({ ok: false, error: describe(error) });
        } finally {
          lock.release();
        }
      }

      return results;
    });
  } catch (error) {
    return failure(describe(error));
  }
}

/** One part: what the reading pane's Download link and the attachment route ask for. */
export async function downloadAttachmentPart(request: PartRequest): Promise<PartResult> {
  const [result] = await downloadAttachmentParts([request]);
  return result ?? { ok: false, error: 'The server sent no bytes for that part.' };
}

