/**
 * A customer's mail, and a contact's — the reading side of the link the sync makes.
 *
 * `mail_messages.customer_id` and `contact_id` are written by two things and read here:
 * `lib/exchange/mail-mirror-sql` links every envelope it mirrors to the contact whose address it
 * carries, and a message sent from a quote is linked by the quote it belongs to
 * (`linkMailMessage`). Both put the answer in the same two columns, so one query serves the
 * customer's Emails tab and another serves a contact's card.
 *
 * NOTHING HERE TOUCHES A MAIL SERVER
 *
 * That is the point of the mirror: a customer record opens with two indexed reads, not with an
 * IMAP connection. Opening the message itself is the one exception, and it happens on /mail,
 * where the message is a link away.
 */
import 'server-only';

import { verifySession } from '@/lib/auth/dal';
import { queryOne, queryRows } from '@/lib/db';
import { addressListMatch } from '@/lib/exchange/mail-mirror-sql';

/** Exchanges a page of a customer's Emails tab holds. */
export const MAIL_EXCHANGE_PAGE_SIZE = 20;

/** One message as a record page shows it: enough to recognise it, and a way in. */
export type MailExchangeRow = {
  id: string;
  subject: string | null;
  snippet: string | null;
  fromName: string | null;
  fromEmail: string | null;
  toEmails: string | null;
  internalAt: Date | null;
  hasAttachments: boolean;
  isSeen: boolean;
  /** True when this installation sent it: the message came out of one of our own mailboxes. */
  outgoing: boolean;
  /** Where the reading pane will find it, and what to call it. */
  mailboxId: string;
  mailboxName: string;
  folderPath: string;
};

export type MailExchangePage = {
  rows: MailExchangeRow[];
  total: number;
  page: number;
  pageCount: number;
};

type RawExchangeRow = {
  id: string;
  subject: string | null;
  snippet: string | null;
  from_name: string | null;
  from_email: string | null;
  to_emails: string | null;
  internal_at: Date | null;
  has_attachments: number;
  is_seen: number;
  outgoing: number;
  mailbox_id: string;
  mailbox_name: string;
  folder_path: string;
};

/**
 * The columns every exchange row needs, named once so the two queries cannot drift apart.
 *
 * `outgoing` is decided by comparing the sender with the mailbox's own address rather than by
 * the folder: a message filed by hand into Sent Items is still an arrival, and one of ours that
 * a colleague moved into INBOX is still ours. The folder is only used to build the link.
 */
const EXCHANGE_COLUMNS = `m.id, m.subject, m.snippet, m.from_name, m.from_email, m.to_emails,
       m.internal_at, m.has_attachments, m.is_seen,
       LOWER(m.from_email) = LOWER(mb.email) AS outgoing,
       mb.id AS mailbox_id, mb.name AS mailbox_name, f.path AS folder_path`;

/** What every exchange query joins, so a row always knows where the message lives. */
const EXCHANGE_JOINS = `JOIN exchange_mailboxes mb ON mb.id = m.mailbox_id
       JOIN mail_folders f ON f.id = m.folder_id`;

function toExchangeRow(row: RawExchangeRow): MailExchangeRow {
  return {
    id: row.id,
    subject: row.subject,
    snippet: row.snippet,
    fromName: row.from_name,
    fromEmail: row.from_email,
    toEmails: row.to_emails,
    internalAt: row.internal_at,
    hasAttachments: Boolean(row.has_attachments),
    isSeen: Boolean(row.is_seen),
    outgoing: Boolean(row.outgoing),
    mailboxId: row.mailbox_id,
    mailboxName: row.mailbox_name,
    folderPath: row.folder_path,
  };
}

/**
 * The mail exchanged with one customer, newest first.
 *
 * `deleted_at IS NULL` is the same rule the mail screen applies: a message in the CRM's Deleted
 * Items, waiting out its hold, is gone from every list that is not that folder — including this
 * one, because a customer's history should not show a message somebody deleted.
 */
export async function getCustomerEmails(
  customerId: string,
  options: { page?: number; pageSize?: number } = {}
): Promise<MailExchangePage> {
  await verifySession();

  const pageSize = options.pageSize ?? MAIL_EXCHANGE_PAGE_SIZE;
  const totalRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM mail_messages WHERE customer_id = ? AND deleted_at IS NULL`,
    [customerId]
  );
  const total = Number(totalRow?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, options.page ?? 1), pageCount);

  const rows = await queryRows<RawExchangeRow>(
    `SELECT ${EXCHANGE_COLUMNS}
       FROM mail_messages m
       ${EXCHANGE_JOINS}
      WHERE m.customer_id = ? AND m.deleted_at IS NULL
      ORDER BY m.internal_at DESC, m.id DESC
      LIMIT ? OFFSET ?`,
    [customerId, pageSize, (page - 1) * pageSize]
  );

  return { rows: rows.map(toExchangeRow), total, page, pageCount };
}

/** The number the customer's Emails tab shows, without reading a page of rows for it. */
export async function countCustomerEmails(customerId: string): Promise<number> {
  await verifySession();

  const row = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM mail_messages WHERE customer_id = ? AND deleted_at IS NULL`,
    [customerId]
  );
  return Number(row?.total ?? 0);
}

/**
 * The mail exchanged with one contact, newest first, for the card on their record.
 *
 * Two rules, and the second one is the reason this is not a `contact_id` lookup like the customer
 * tab: a message is linked to *one* contact, so a quote addressed to a colleague would otherwise
 * be missing from the person it was actually written to. Everything whose address this contact
 * used, on either side, belongs on their card — and the address half is also what covers mail
 * that arrived since the last sync, before anything has linked it.
 *
 * The unindexed half is deliberate and bounded: one contact, a `LIMIT`, newest first. The
 * alternative — a `contact_id`-only list that is sometimes incomplete — is a worse answer to the
 * question "what have we said to this person".
 */
export async function getContactEmails(contactId: string, limit = 8): Promise<MailExchangeRow[]> {
  await verifySession();

  const rows = await queryRows<RawExchangeRow>(
    `SELECT ${EXCHANGE_COLUMNS}
       FROM mail_messages m
       JOIN contacts c ON c.id = ?
       ${EXCHANGE_JOINS}
      WHERE m.deleted_at IS NULL
        AND (
          m.contact_id = c.id
          OR (
            c.email IS NOT NULL
            AND c.email <> ''
            AND (
              LOWER(c.email) = LOWER(m.from_email)
              OR ${addressListMatch('m.to_emails', 'LOWER(c.email)')}
              OR ${addressListMatch('m.cc_emails', 'LOWER(c.email)')}
            )
          )
        )
      ORDER BY m.internal_at DESC, m.id DESC
      LIMIT ?`,
    [contactId, limit]
  );

  return rows.map(toExchangeRow);
}
