/**
 * What the bell in the top bar reads: the mail that arrived since the browser last asked, and how
 * much of the inbox is unread.
 *
 * WHY POLLING, AND NOT A STREAM
 *
 * The app keeps nothing open to the server. A message appears because `scripts/mail-listen.mjs`
 * copied it into `mail_messages` — a different process, with no shared memory and no channel to
 * this one — so the freshest a browser can honestly be is "as fresh as the last poll". An
 * `EventSource` would add a socket and an in-memory pub/sub the two processes would still have to
 * agree through, and would deliver no earlier than the poll does. Push while the CRM is closed needs
 * a service worker and a push service; this module is the one that has to be right either way,
 * because it is what decides *whether* there is anything new.
 *
 * WHAT COUNTS AS NEW
 *
 *   * The Inbox only (`special_use = 'inbox'`), because a folder of archived mail is not news. The
 *     count is the inbox's unread count for the same reason: it is the number the rail shows.
 *   * Not a draft, and not a message this CRM moved to Deleted Items.
 *   * Still unread. A message that arrived and was read in Outlook between two polls is not
 *     announced — the person has already seen it, and a toast about it would be a lie about what is
 *     waiting.
 *   * Not a copy of something this person sent themselves: `from_email` is compared with the
 *     mailbox's own address, so a self-addressed copy or a message moved into the inbox from Sent
 *     does not ring the bell at its own author.
 *
 * WHY `since` IS CLAMPED, AND WHY THERE IS AN OVERLAP
 *
 * A cursor is the browser's memory, and a browser can come back after a weekend holding one from
 * Friday. Replaying three days of mail as toasts would be a worse failure than missing it, so a
 * cursor older than `MAIL_ALERT_WINDOW_MINUTES` — or one from the future, which a clock change can
 * produce — is treated as no cursor at all: `baseline`, and no messages. The first poll of a window
 * is therefore always a baseline, which is what stops a fresh page from announcing the whole inbox
 * the moment somebody signs in.
 *
 * The query reaches `MAIL_ALERT_OVERLAP_SECONDS` before the cursor, and the caller drops the ids it
 * has already announced. A sync stamps `internal_at` with when the server received the message, which
 * can be a moment *before* the poll that preceded the copy — so a cursor with no overlap would
 * silently lose a message that arrived just after one answer and was mirrored just after it.
 */
import 'server-only';

import type { AuthUser } from '@/lib/auth/dal';
import { listMirrorMailboxes } from '@/lib/data/mail-mirror';
import { queryOne, queryRows } from '@/lib/db';
import { mailHref } from '@/lib/mail-links';

/** Messages one answer carries. Beyond this the bell says "N more" rather than listing them. */
export const MAIL_ALERT_LIMIT = 20;

/** How far back a cursor may point before it is treated as "no cursor" and re-baselined. */
export const MAIL_ALERT_WINDOW_MINUTES = 24 * 60;

/** How far before the cursor the query reaches, to cover a sync that lands late. */
const MAIL_ALERT_OVERLAP_SECONDS = 120;

const WINDOW_MS = MAIL_ALERT_WINDOW_MINUTES * 60_000;
const OVERLAP_MS = MAIL_ALERT_OVERLAP_SECONDS * 1000;

/** One message the bell can announce. Dates are ISO strings: the other end of this shape is a browser. */
export type MailAlert = {
  id: string;
  /** The mailbox's name, as the rail labels it — a person may hold more than one. */
  mailbox: string;
  /** The IMAP path of the folder it landed in ('INBOX'). */
  folder: string;
  fromName: string | null;
  fromEmail: string | null;
  subject: string | null;
  /** When the server received it. */
  at: string;
  /** Where clicking the alert goes: the message, open, in the folder it lives in. */
  href: string;
};

export type MailAlertFeed = {
  /** The instant to send back as `since` on the next poll. */
  cursor: string;
  /**
   * True when the cursor was missing, unusable or too old. `messages` is empty by design in that
   * case — the answer is the new starting point, not a backlog.
   */
  baseline: boolean;
  /** Unread in the Inbox of every mailbox this person may open. */
  unreadTotal: number;
  messages: MailAlert[];
};

type RawAlertRow = {
  id: string;
  mailbox_id: string;
  mailbox_name: string;
  folder_path: string;
  from_name: string | null;
  from_email: string | null;
  subject: string | null;
  internal_at: Date | null;
};

function toAlert(row: RawAlertRow): MailAlert {
  return {
    id: row.id,
    mailbox: row.mailbox_name,
    folder: row.folder_path,
    fromName: row.from_name,
    fromEmail: row.from_email,
    subject: row.subject,
    at: (row.internal_at ?? new Date()).toISOString(),
    href: mailHref({
      mailboxId: row.mailbox_id,
      folderPath: row.folder_path,
      messageId: row.id,
    }),
  };
}

/**
 * Mail that arrived since `since`, and the inbox's unread total.
 *
 * `since` comes straight from the browser, so it is not trusted: anything that is not a usable
 * instant becomes a baseline. `null` is the honest way to ask "from now on", and answers nothing.
 */
export async function mailAlertFeed(user: AuthUser, since: Date | null): Promise<MailAlertFeed> {
  const mailboxes = await listMirrorMailboxes(user);
  const now = new Date();
  const cursor = now.toISOString();

  // No mailboxes means no mirror to read. Answering an empty feed keeps the bell silent rather than
  // failing: an account with nothing configured yet is a normal state, not an error to retry.
  if (mailboxes.length === 0) {
    return { cursor, baseline: true, unreadTotal: 0, messages: [] };
  }

  const mailboxIds = mailboxes.map((mailbox) => mailbox.id);
  // Written out rather than `IN (?)`: mysql2 expands an array for `query()`, but not for
  // `execute()`, and a statement that works under only one of the two is a trap for whoever moves
  // this next.
  const inboxOnly = `m.mailbox_id IN (${mailboxIds.map(() => '?').join(', ')})
        AND f.special_use = 'inbox'
        AND m.is_draft = 0
        AND m.deleted_at IS NULL
        AND m.is_seen = 0`;
  const source = `FROM mail_messages m
        JOIN mail_folders f ON f.id = m.folder_id
        JOIN exchange_mailboxes mb ON mb.id = m.mailbox_id`;

  // The unread total is the rail's number, so the bell and the folder agree. `mail_messages_unread
  // (mailbox_id, is_seen, internal_at)` is the index this and the query below both walk.
  const counted = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total ${source} WHERE ${inboxOnly}`,
    mailboxIds
  );
  const unreadTotal = Number(counted?.total ?? 0);

  const usable =
    since !== null &&
    !Number.isNaN(since.getTime()) &&
    since.getTime() <= now.getTime() &&
    now.getTime() - since.getTime() <= WINDOW_MS;

  if (!usable) return { cursor, baseline: true, unreadTotal, messages: [] };

  const rows = await queryRows<RawAlertRow>(
    `SELECT m.id, m.mailbox_id, m.from_name, m.from_email, m.subject, m.internal_at,
            f.path AS folder_path, mb.name AS mailbox_name
       ${source}
      WHERE ${inboxOnly}
        AND m.internal_at > ?
        AND (m.from_email IS NULL OR LOWER(m.from_email) <> LOWER(mb.email))
      ORDER BY m.internal_at DESC, m.uid DESC
      LIMIT ?`,
    [...mailboxIds, new Date(since.getTime() - OVERLAP_MS), MAIL_ALERT_LIMIT]
  );

  return { cursor, baseline: false, unreadTotal, messages: rows.map(toAlert) };
}
