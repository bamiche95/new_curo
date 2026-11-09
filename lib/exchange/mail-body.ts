/**
 * The one read the mirror cannot answer: the body of a message.
 *
 * Envelopes, snippets and attachment names are mirrored, so the list is a database read. The
 * words of a message are not: they are 20 kB to 2 MB each, and a mailbox of two thousand
 * messages would be a hundred megabytes of storage for mail nobody opened. So the body is
 * downloaded the first time somebody opens the message — with `BODY.PEEK[]`, which fetches the
 * whole message without touching a flag of its own — and stored, so the second open costs a query
 * instead of a round trip.
 *
 * The `\Seen` flag is therefore *not* this module's business, in either direction: a peek is what
 * lets one message be read without every other client on the mailbox seeing a change, and the flag
 * is set separately by `lib/mail-read` when the open that asked for this body is a real one.
 *
 * `body_fetched_at` is the marker: set once the fetch has run, whatever it returned. A message
 * that carries only an attachment genuinely has no body, and fetching it again on every open
 * would be a slow way of proving that.
 */
import 'server-only';

import { mailboxCredentials } from '@/lib/data/exchange-mailboxes';
import { saveMailBody } from '@/lib/data/mail-mirror';
import { queryOne } from '@/lib/db';
import { describeImapFailure, withImapClient } from '@/lib/exchange/imap-client';
import { bodyFromSource } from '@/lib/exchange/mail-sync';

/** A message's readable halves, as the reading pane shows them. */
export type MessageBody = { text: string | null; html: string | null };

export type MessageBodyResult =
  | { ok: true; body: MessageBody; /** False when the download just happened. */ cached: boolean }
  | { ok: false; error: string };

/**
 * Kept well under `mediumtext` (16 MB). A newsletter with a base64 image inlined into its HTML
 * runs to megabytes, and the reading pane cannot show more than this on one screen anyway.
 */
const TEXT_MAX = 200_000;
const HTML_MAX = 1_000_000;

/** How much of the message may sit in memory while it is parsed. */
const SOURCE_MAX = 12 * 1024 * 1024;

type BodyRow = {
  id: string;
  mailbox_id: string;
  uid: number;
  body_text: string | null;
  body_html: string | null;
  body_fetched_at: Date | null;
  folder_path: string;
};

/**
 * The body of one message, downloaded and stored if this is the first time it is opened.
 *
 * The mailbox is read from the message row rather than passed in: the folder and the UID are
 * only meaningful together with the account they belong to, and a caller that could name a
 * different account would be able to ask one server for another server's UID.
 */
export async function ensureMessageBody(messageId: string): Promise<MessageBodyResult> {
  const row = await queryOne<BodyRow>(
    `SELECT m.id, m.mailbox_id, m.uid, m.body_text, m.body_html, m.body_fetched_at,
            f.path AS folder_path
       FROM mail_messages m
       JOIN mail_folders f ON f.id = m.folder_id
      WHERE m.id = ?
      LIMIT 1`,
    [messageId]
  );

  if (!row) return { ok: false, error: 'That message is no longer in the mirror.' };

  if (row.body_fetched_at) {
    return { ok: true, body: { text: row.body_text, html: row.body_html }, cached: true };
  }

  const credentials = await mailboxCredentials(row.mailbox_id);
  if (!credentials.ok) return credentials;
  if (credentials.protocol !== 'imap') {
    return {
      ok: false,
      error: 'This mailbox is still set up over EWS, which cannot be read here. Switch it to IMAP.',
    };
  }

  let source: Buffer | null = null;
  try {
    source = await withImapClient(credentials.settings, async (client) => {
      const lock = await client.getMailboxLock(row.folder_path);
      try {
        const message = await client.fetchOne(
          String(row.uid),
          { uid: true, source: true },
          { uid: true }
        );
        return message !== false && message.source ? Buffer.from(message.source) : null;
      } finally {
        lock.release();
      }
    });
  } catch (error) {
    return {
      ok: false,
      ...describeImapFailure(error, {
        host: credentials.settings.host,
        port: credentials.settings.port,
        secure: credentials.settings.secure,
      }),
    };
  }

  if (!source) {
    return {
      ok: false,
      error: 'The server no longer holds that message, so its body cannot be read. The mirror still has its envelope.',
    };
  }

  const parsed = bodyFromSource(source.subarray(0, SOURCE_MAX));
  const body: MessageBody = {
    text: parsed.text ? parsed.text.slice(0, TEXT_MAX) : null,
    html: parsed.html ? parsed.html.slice(0, HTML_MAX) : null,
  };

  await saveMailBody(row.id, body);

  return { ok: true, body, cached: false };
}
