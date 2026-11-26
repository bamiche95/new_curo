/**
 * Sending mail: one message, composed once, delivered once, filed once.
 *
 * The order of the three steps is the whole design, and each one is a different protocol:
 *
 * 1. **Compose.** The message is built into a single MIME buffer that both halves below use.
 *    Build it twice and the copy in Sent Items ends up with a different `Message-ID` from the
 *    one that was delivered, which quietly splits a thread in two.
 * 2. **Deliver** over SMTP (`lib/exchange/smtp-client`). A success here means the server took
 *    responsibility for the message. Nothing after this point may report a failure to send,
 *    because the message is already gone and a retry would deliver it twice.
 * 3. **File** a copy over IMAP, because Exchange files nothing on its own for a submitted
 *    message. The buffer is APPENDed with `\Seen`, fetched back by UID, and stored through the
 *    same mapper the folder sync uses — so the copy a person opens here is the one Outlook
 *    shows, down to the attachment part numbers. Every failure in this step is a *note*
 *    attached to a successful send, never a failed send.
 *
 * The caller (`lib/mail-actions`) owns the words: recipient validation, quoting, the From
 * address rule. This module owns the machine.
 */
import 'server-only';

import type { ImapFlow } from 'imapflow';

import { mailboxCredentials, mailboxSmtpSettings } from '@/lib/data/exchange-mailboxes';
import { linkSentMessage } from '@/lib/data/mail-linking';
import { saveSentMessage, sentFolderFor } from '@/lib/data/mail-mirror';
import {
  describeImapFailure,
  listFolders,
  pickSentFolder,
  withImapClient,
} from '@/lib/exchange/imap-client';
import { composeMessage, type OutgoingAttachment } from '@/lib/exchange/mail-mime';
import { MIRROR_SOURCE_WINDOW, toMirroredMessage, type MirroredMessage } from '@/lib/exchange/mail-sync';
import { createSmtpTransport, describeSmtpFailure } from '@/lib/exchange/smtp-client';

/**
 * The file type is defined beside the composer that consumes it, and re-exported here so a
 * caller holding `SendMailInput` never needs to know which module builds the bytes.
 */
export type { OutgoingAttachment };

export type SendMailInput = {
  mailboxId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  /** The plain-text half. Always sent, because it is what a phone shows. */
  text: string;
  html: string;
  /** The `Message-ID` being answered, without its angle brackets, as the mirror stores it. */
  inReplyTo?: string | null;
  /** The conversation so far, oldest first, without angle brackets. */
  references?: string[];
  attachments?: OutgoingAttachment[];
  /**
   * The signed-in user, recorded as `linked_by` on the mirrored copy. Absent for a caller that is
   * not somebody pressing Send, in which case nothing is linked here and the sync links the copy
   * on its next run.
   */
  linkedBy?: string | null;
  /** The customer the compose window was opened for (`?customer=`), when it named one. */
  customerId?: string | null;
  /** The contact the compose window was opened for (`?contact=`), when it named one. */
  contactId?: string | null;
};

export type SendMailResult =
  | {
      ok: true;
      /** The folder the copy was filed in, or null when nothing was filed. */
      sentFolder: string | null;
      /** The mirror row for the copy, when it could be stored. */
      messageId: string | null;
      /**
       * What did not work *after* the message was accepted, phrased as a sentence to show
       * beside the confirmation. Null means everything worked.
       */
      note: string | null;
    }
  | {
      ok: false;
      /**
       * How far it got. `settings` and `build` mean nothing left the server; `send` means the
       * SMTP server refused it, so the message may be resent.
       */
      stage: 'settings' | 'build' | 'send';
      error: string;
    };


/**
 * Sends one message and files the copy.
 *
 * Only the first two failures in this function are failures. Once the transport has accepted
 * the message it is out of this application's hands, so everything after that — a refused
 * `APPEND`, a dead IMAP socket, a failed insert — comes back as a note beside a success.
 * Reporting "could not send" at that point would be a lie that leads straight to a duplicate
 * message when somebody tries again.
 */
export async function sendMail(input: SendMailInput): Promise<SendMailResult> {
  const account = await mailboxSmtpSettings(input.mailboxId);
  if (!account.ok) return { ok: false, stage: 'settings', error: account.error };

  const to = addresses(input.to);
  const cc = addresses(input.cc);
  const bcc = addresses(input.bcc);

  if (to.length === 0 && cc.length === 0 && bcc.length === 0) {
    return { ok: false, stage: 'build', error: 'A message needs at least one recipient.' };
  }

  let raw: Buffer;
  try {
    raw = await composeMessage({
      from: account.from,
      to,
      cc,
      subject: input.subject,
      text: input.text,
      html: input.html,
      inReplyTo: input.inReplyTo ?? null,
      references: input.references ?? [],
      attachments: input.attachments ?? [],
    });
  } catch (error) {
    return {
      ok: false,
      stage: 'build',
      error: `The message could not be assembled: ${detailOf(error)}`,
    };
  }

  const transport = createSmtpTransport(account.settings);
  try {
    await transport.sendMail({
      // The envelope is what the server routes on, and the only place a blind copy is named:
      // see `composeMessage`.
      envelope: {
        from: account.from.email,
        to,
        ...(cc.length > 0 ? { cc } : {}),
        ...(bcc.length > 0 ? { bcc } : {}),
      },
      raw,
    });
  } catch (error) {
    return { ok: false, stage: 'send', error: describeSmtpFailure(error, account.settings).error };
  } finally {
    // One message per connection: a transport left open keeps an authenticated session alive
    // on a server that counts them.
    transport.close();
  }

  const result = await fileSentCopy({
    mailboxId: input.mailboxId,
    raw,
    body: { text: input.text || null, html: input.html || null },
    knownFolder: account.sentFolder,
  });

  /**
   * The copy is filed; now say who it was with.
   *
   * This is the only place a sent message is linked before the sync sees it, and it is what puts
   * a message typed on a customer's page on their Emails tab without waiting for the next run.
   * It cannot fail the send: the message has been delivered already, and the sync's own address
   * rule (`lib/exchange/mail-mirror-sql`) links the row on its next pass regardless. So nothing
   * here is reported — a `note` would turn a clean "sent" into a warning about filing
   * (`mail-actions` words it that way), and "the recipient is not in the CRM yet" is not a
   * delivery problem.
   *
   * A blind copy is deliberately not consulted: an IMAP envelope never carries `Bcc`, so the
   * sync could never have linked a message that was only blind-copied either, and the two answers
   * have to agree.
   */
  if (result.ok && result.messageId && input.linkedBy) {
    try {
      await linkSentMessage({
        messageId: result.messageId,
        linkedBy: input.linkedBy,
        customerId: input.customerId ?? null,
        contactId: input.contactId ?? null,
        recipients: [...to, ...cc],
      });
    } catch {
      // Silent by design. See above.
    }
  }

  return result;
}

/** Splits, trims and de-duplicates an address field. `a@x, b@x; c@x` is three recipients. */
function addresses(list: string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const entry of list ?? []) {
    for (const part of entry.split(/[,;]+/)) {
      const address = part.trim();
      if (!address) continue;
      const key = address.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(address);
    }
  }

  return out;
}

/** The reason inside a sentence, without a trailing full stop of its own. */
function detailOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.trim().replace(/[.?!\s]+$/, '') || 'no detail was given';
}



/** Said when the mailbox has no folder that is recognisably the Sent Items one. */
const NOTE_NO_FOLDER =
  'The message was sent, but this mailbox has no Sent Items folder this app recognises, so no ' +
  'copy was filed. Outlook will not show it in your Sent Items.';

/** How far the filing got, as far as this app could follow it. */
type FilingStep =
  | { kind: 'filed'; path: string; message: MirroredMessage | null }
  | { kind: 'no-folder' }
  | { kind: 'failed'; note: string };

/**
 * The third step: an `APPEND` of the bytes that were just delivered, then a fetch of the copy.
 *
 * The copy is read back rather than assumed, because the server assigns the UID and decides how
 * the parts are numbered. Those two facts are what the reader needs: without the UID, opening
 * the message would ask for a different one; without the real part numbers, every attachment
 * download would 404.
 *
 * The `stored` folder is used when the mirror knows it, because the insert afterwards needs its
 * id. When the mirror has never seen a Sent folder the name is looked up live, and the copy is
 * still filed — it simply cannot be pointed at until the next sync creates the row.
 */
async function appendAndReadBack(
  client: ImapFlow,
  input: {
    raw: Buffer;
    stored: { id: string; path: string } | null;
    knownFolder: string | null;
    explain: (error: unknown) => string;
  }
): Promise<FilingStep> {
  let path: string | null;
  try {
    path = input.stored?.path ?? input.knownFolder ?? pickSentFolder(await listFolders(client));
  } catch (error) {
    return {
      kind: 'failed',
      note:
        'The message was sent, but the folders could not be listed, so no copy was filed in ' +
        `Sent Items: ${input.explain(error)}`,
    };
  }

  if (!path) return { kind: 'no-folder' };

  let uid: number | null = null;
  try {
    // `\Seen` because a copy of something you wrote is not unread mail, which is also how
    // Outlook files it: an unseen Sent Items folder would show a permanent unread count.
    const appended = await client.append(path, input.raw, ['\\Seen'], new Date());
    uid = appended && typeof appended.uid === 'number' ? appended.uid : null;
  } catch (error) {
    return {
      kind: 'failed',
      note:
        `The message was sent, but filing the copy in ${path} failed: ${input.explain(error)} ` +
        "It will not appear in Outlook's Sent Items.",
    };
  }

  // Servers without UIDPLUS report no UID. The copy is there; it just cannot be named yet.
  if (uid === null) return { kind: 'filed', path, message: null };

  try {
    const lock = await client.getMailboxLock(path);
    try {
      const fetched = await client.fetchOne(
        String(uid),
        {
          uid: true,
          envelope: true,
          flags: true,
          internalDate: true,
          size: true,
          bodyStructure: true,
          source: { start: 0, maxLength: MIRROR_SOURCE_WINDOW },
        },
        { uid: true }
      );

      return {
        kind: 'filed',
        path,
        message: fetched === false ? null : toMirroredMessage(fetched, true),
      };
    } finally {
      lock.release();
    }
  } catch {
    // The copy is filed; only reading it back failed. The next sync finds it on its own.
    return { kind: 'filed', path, message: null };
  }
}

/**
 * The third step, in the order the answers arrive: credentials, folder, `APPEND`, read-back,
 * insert.
 *
 * Each failure is worded where it happens, because they differ in what they mean. A copy that
 * could not be filed at all ("Outlook will not show it") is a different problem from a copy
 * that is filed but unreadable ("it will appear after the next sync"), and only the first is
 * worth anybody acting on today.
 */
async function fileSentCopy(input: {
  mailboxId: string;
  raw: Buffer;
  body: { text: string | null; html: string | null };
  /** The folder the last check learned, used before a live folder list is asked for. */
  knownFolder: string | null;
}): Promise<SendMailResult> {
  const credentials = await mailboxCredentials(input.mailboxId);
  if (!credentials.ok) {
    return {
      ok: true,
      sentFolder: null,
      messageId: null,
      note: `The message was sent, but no copy could be filed in Sent Items: ${credentials.error}`,
    };
  }

  if (credentials.protocol !== 'imap') {
    return {
      ok: true,
      sentFolder: null,
      messageId: null,
      note:
        'The message was sent, but this mailbox is still set up over EWS, so no copy could be ' +
        'filed in Sent Items.',
    };
  }

  const settings = credentials.settings;
  const explain = (error: unknown) =>
    describeImapFailure(error, {
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
    }).error;

  const stored = await sentFolderFor(input.mailboxId);

  let step: FilingStep;
  try {
    step = await withImapClient(settings, (client) =>
      appendAndReadBack(client, {
        raw: input.raw,
        stored,
        knownFolder: input.knownFolder,
        explain,
      })
    );
  } catch (error) {
    // The connection never came up, so nothing was appended.
    return {
      ok: true,
      sentFolder: null,
      messageId: null,
      note: `The message was sent, but no copy could be filed in Sent Items: ${explain(error)}`,
    };
  }

  if (step.kind === 'failed') {
    return { ok: true, sentFolder: null, messageId: null, note: step.note };
  }

  if (step.kind === 'no-folder') {
    return { ok: true, sentFolder: null, messageId: null, note: NOTE_NO_FOLDER };
  }

  if (!step.message || !stored) {
    return {
      ok: true,
      sentFolder: step.path,
      messageId: null,
      note:
        `The message was sent and a copy is in ${step.path}, but this app could not identify ` +
        'it there, so it will appear in this list after the next sync.',
    };
  }

  try {
    const messageId = await saveSentMessage({
      mailboxId: input.mailboxId,
      folderId: stored.id,
      message: step.message,
      body: input.body,
    });

    return {
      ok: true,
      sentFolder: step.path,
      messageId,
      note: messageId
        ? null
        : `The message was sent and a copy is in ${step.path}, but this app could not store ` +
          'it, so it will appear in this list after the next sync.',
    };
  } catch (error) {
    return {
      ok: true,
      sentFolder: step.path,
      messageId: null,
      note:
        `The message was sent and a copy is in ${step.path}, but this app could not store it: ` +
        `${detailOf(error)}. It will appear in this list after the next sync.`,
    };
  }
}
