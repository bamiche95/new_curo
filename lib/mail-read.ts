/**
 * The read flag: the one thing *opening* a message changes on the mailbox.
 *
 * Every other part of the mail screen is a read. `lib/exchange/mail-body` downloads the body with
 * `BODY.PEEK[]`, which by design sets nothing — a peek is what lets one message be fetched without
 * every other client on the mailbox seeing a change. So the flag is its own command: one IMAP
 * `STORE` of `\Seen` when a message is opened, and one `STORE` that removes it when somebody asks
 * for the message to be unread again.
 *
 * WHY THE SERVER FIRST, ALWAYS
 *
 * The mirror's `is_seen` is not an independent fact: the sync re-upserts it from the server's own
 * flags on every run (`is_seen = VALUES(is_seen)` in `messageUpsertSql`). A mirror-only write is
 * therefore a write that the next sync silently reverts — the dot would come back, or disappear,
 * on a schedule nobody asked for. So the order is fixed, exactly as it is for Delete and Restore:
 * the flag is changed on the server, and only then is the row written.
 *
 * What that buys is self-healing in both directions. A successful `STORE` and a failed row write
 * is repaired by the next sync, which reads `\Seen` off the message and stores it here. A failed
 * `STORE` changes nothing anywhere, which is why it comes back as an error rather than a shrug.
 *
 * Nothing here decides whether a message *should* be marked read — that is the page's rule (an
 * open of an unread message, not a compose window, not the render that answers a Mark-as-unread
 * press). This module only knows how to set the flag and how to tell whether it went through.
 */
import 'server-only';

import { mailboxCredentials } from '@/lib/data/exchange-mailboxes';
import {
  markMailMessageSeen,
  markMailMessageUnseen,
  type MirrorMessage,
} from '@/lib/data/mail-mirror';
import { describeImapFailure, withImapClient } from '@/lib/exchange/imap-client';

/**
 * What became of one request to change the flag.
 *
 * `changed` is what the caller re-reads the screen for: false means the mailbox already held the
 * state that was asked for and no server was contacted, which is the normal answer for a message
 * opened a second time. `error` is the server's own refusal, worded by `describeImapFailure`, and
 * is only ever shown beside the message it concerns.
 */
export type ReadFlagResult =
  | { ok: true; changed: boolean }
  | { ok: false; changed: false; error: string };

/** Marks one message read on the server, then records it. */
export function markMessageRead(message: MirrorMessage): Promise<ReadFlagResult> {
  return setSeenFlag(message, true);
}

/** Marks one message unread on the server, then records it. */
export function markMessageUnread(message: MirrorMessage): Promise<ReadFlagResult> {
  return setSeenFlag(message, false);
}

async function setSeenFlag(message: MirrorMessage, seen: boolean): Promise<ReadFlagResult> {
  // Already there: the mailbox is left alone and the caller is told nothing changed, so it does
  // not re-read a list for a difference that is not in it. This is also what makes the action and
  // the page safe to run twice — a refresh, a second tab, a double submit.
  if (message.isSeen === seen) return { ok: true, changed: false };

  const credentials = await mailboxCredentials(message.mailboxId);
  if (!credentials.ok) return { ok: false, changed: false, error: credentials.error };
  if (credentials.protocol !== 'imap') {
    return {
      ok: false,
      changed: false,
      error:
        'This mailbox is still set up over EWS, which this screen cannot change. Switch it to IMAP.',
    };
  }

  try {
    const stored = await withImapClient(credentials.settings, async (client) => {
      const lock = await client.getMailboxLock(message.folderPath);
      try {
        // `uid: true` on both ends: the mirror stores UIDs, and the flag has to land on the same
        // message the body was fetched from. `false` is a server that did not run the command.
        return seen
          ? await client.messageFlagsAdd(String(message.uid), ['\\Seen'], { uid: true })
          : await client.messageFlagsRemove(String(message.uid), ['\\Seen'], { uid: true });
      } finally {
        lock.release();
      }
    });

    if (!stored) {
      return {
        ok: false,
        changed: false,
        error: `The server did not ${seen ? 'set' : 'clear'} the read flag on that message in ${message.folderPath}.`,
      };
    }
  } catch (error) {
    return {
      ok: false,
      changed: false,
      error: describeImapFailure(error, {
        host: credentials.settings.host,
        port: credentials.settings.port,
        secure: credentials.settings.secure,
      }).error,
    };
  }

  // The server answered, so the mirror may now follow it. Not the other way round: see the header.
  if (seen) await markMailMessageSeen({ id: message.id, folderId: message.folderId });
  else await markMailMessageUnseen({ id: message.id, folderId: message.folderId });

  return { ok: true, changed: true };
}
