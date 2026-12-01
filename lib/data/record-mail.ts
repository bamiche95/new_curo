/**
 * What the "Email" window on a customer or a contact opens with.
 *
 * The two record pages ask the same question — who can this be sent to, from which mailbox, and
 * what does the draft start with — so they get the same answer from one function rather than two
 * copies of it. Each page decides only who the letter is addressed to: the company on a customer's
 * page, the person on their own (`getCustomerMailContext` / `getContactMailContext`).
 *
 * The callers read the record first (`getCustomer` / `getContact`), which is what makes a record
 * nobody may open impossible to email: the context is only built for something that was found
 * through the same scope every other read uses.
 */
import 'server-only';

import type { AuthUser } from '@/lib/auth/dal';
import { listMirrorMailboxes, mailboxSignature } from '@/lib/data/mail-mirror';
import { queryOne, queryRows } from '@/lib/db';
import { escapeHtml } from '@/lib/email/render';
import type { RecordMailContext, RecordMailRecipient } from '@/lib/data/types';

/** A blank line as the editor writes one, which is the shape the compose window uses too. */
const BLANK_LINE = '<p><br></p>';

/** The account behind an id: its name, so the letter can greet it, and its switchboard address. */
type AccountRow = { name: string; email: string | null };

/**
 * Builds the window's opening state for one record.
 *
 * `contact` is set only on a contact's own page: the person whose page it is comes first in the
 * draft and in the address field, because that is who the record is about even when a colleague
 * takes the letter.
 */
export async function recordMailContext(input: {
  actor: AuthUser;
  customerId: string;
  /** The account the record belongs to — the fallback greeting and the name on the account's own entry. */
  customerName: string;
  /** The record's own name, shown as the window's title. */
  recordName: string;
  /** The contact whose page opened the window, or null for a customer's page. */
  contact: { id: string; name: string } | null;
  /** Who the draft says "Dear …" to. */
  greeting: string;
}): Promise<RecordMailContext> {
  const [contacts, mailboxes, account] = await Promise.all([
    queryRows<{ id: string; first_name: string | null; last_name: string; email: string | null }>(
      `SELECT id, first_name, last_name, email
         FROM contacts
        WHERE customer_id = ? AND email IS NOT NULL AND email <> ''
        ORDER BY last_name ASC, first_name ASC`,
      [input.customerId]
    ),
    listMirrorMailboxes(input.actor),
    queryOne<AccountRow>('SELECT name, email FROM customers WHERE id = ? LIMIT 1', [
      input.customerId,
    ]),
  ]);

  const recipients: RecordMailRecipient[] = contacts.map((contact) => ({
    id: contact.id,
    name:
      [contact.first_name, contact.last_name].filter(Boolean).join(' ').trim() || 'Unnamed contact',
    email: (contact.email ?? '').trim(),
  }));

  // The account's own address is offered too, because a person on their page is often the
  // switchboard rather than the named contact — and on a contact's page it is the fallback when the
  // contact has no address of their own.
  const own = account?.email?.trim();
  if (own && !recipients.some((row) => row.email.toLowerCase() === own.toLowerCase())) {
    recipients.push({ id: null, name: input.customerName, email: own });
  }

  const accountRecipient = recipients.find((row) => row.id === null) ?? null;
  const primary =
    (input.contact ? recipients.find((row) => row.id === input.contact?.id) : null) ??
    accountRecipient ??
    recipients[0] ??
    null;

  // The person's own mailbox before any other they may open, which is what "sent from" should mean.
  const mine = input.actor.email?.toLowerCase();
  const mailbox = mailboxes.find((row) => row.email.toLowerCase() === mine) ?? mailboxes[0] ?? null;

  const signature = mailbox
    ? await mailboxSignature(mailbox.id, {
        firstName: input.actor.firstName,
        lastName: input.actor.lastName,
        jobTitle: input.actor.jobTitle,
      })
    : null;

  const hello = input.greeting.trim() || input.customerName.trim();
  const html = `<p>Dear ${escapeHtml(hello)},</p>${BLANK_LINE}${BLANK_LINE}${signature ?? ''}`;

  return {
    customerId: input.customerId,
    contactId: input.contact?.id ?? null,
    recordName: input.recordName,
    customerName: input.customerName,
    recipients,
    primary,
    mailbox: mailbox ? { id: mailbox.id, name: mailbox.name, email: mailbox.email } : null,
    subject: '',
    html,
  };
}
