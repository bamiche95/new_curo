/**
 * Who a message belongs to — before it is sent, and after a customer changes their address.
 *
 * Two callers, one rule:
 *
 * - **The send path** (`lib/mail-send`) knows nothing but the recipients, and asks
 *   `ownerForAddresses` the same question the sync's batch linker asks in SQL.
 * - **An address edit** (`updateCustomer` / `updateContact`) closes the old address on
 *   `customer_email_addresses` and opens the new one, inside the transaction that made the edit —
 *   which is what keeps mail from the address a customer *used* to have, the reason the table
 *   exists, still reaching their Emails tab.
 *
 * The precedence here is the precedence in `lib/exchange/mail-mirror-sql`, and it has to be: a
 * message linked at send time and the same message linked by the next sync must land on the same
 * tab. Live contact address first, then the account's own address, then history. Today's owner
 * always wins over a superseded one.
 *
 * And it is the same *code*, not a second copy of it: the three queries below carry
 * `notOurAddress('email')` from `lib/exchange/mail-mirror-sql`, the very condition the batch
 * statement appends to its joins. Our own addresses are therefore never an owner on either path —
 * see that function for why a mailbox's address must not be able to name a customer.
 */
import 'server-only';

import type { PoolConnection } from 'mysql2/promise';

import { linkMailMessage } from '@/lib/data/mail-mirror';
import { queryOne, runOn } from '@/lib/db';
import { notOurAddress } from '@/lib/exchange/mail-mirror-sql';
import { bareAddress } from '@/lib/mail-compose';

/** The customer, and the contact when the address belongs to one of theirs. */
export type AddressOwner = { customerId: string; contactId: string | null };

/**
 * The bare addresses in a list of recipient entries, lower-cased and de-duplicated.
 *
 * `bareAddress` is the same test the send itself applies, so an entry a compose window refuses is
 * an entry this resolver does not try to match either — a name on its own matches nobody.
 */
function addressesOf(entries: string[]): string[] {
  const seen = new Set<string>();

  for (const entry of entries) {
    const address = bareAddress(entry)?.toLowerCase() ?? '';
    if (address) seen.add(address);
  }

  return [...seen];
}

/**
 * The owner of the first of these addresses the CRM knows, or null when it knows none of them.
 *
 * One recipient is the normal case and the only one that matters for a linked message: a send to
 * five addresses is filed against whoever is recognised first, and a customer's tab is a record of
 * what happened between them and us, not an exhaustive recipient list (`mail_messages.to_emails`
 * keeps that).
 */
export async function ownerForAddresses(entries: string[]): Promise<AddressOwner | null> {
  const addresses = addressesOf(entries);
  if (addresses.length === 0) return null;

  const marks = addresses.map(() => '?').join(', ');

  // 1. A live contact's address. This is the step that names a contact, which is what puts the
  //    message on that person's card as well as the account's tab.
  const contact = await queryOne<{ id: string; customer_id: string }>(
    `SELECT id, customer_id
       FROM contacts
      WHERE customer_id IS NOT NULL
        AND (${notOurAddress('email')})
        AND LOWER(TRIM(email)) IN (${marks})
      ORDER BY id
      LIMIT 1`,
    addresses
  );
  if (contact) return { customerId: contact.customer_id, contactId: contact.id };

  // 2. The account's own address — the customer that has no contact added for them yet.
  const customer = await queryOne<{ id: string }>(
    `SELECT id
       FROM customers
      WHERE (${notOurAddress('email')})
        AND LOWER(TRIM(email)) IN (${marks})
      ORDER BY id
      LIMIT 1`,
    addresses
  );
  if (customer) return { customerId: customer.id, contactId: null };

  // 3. An address the account or one of its contacts used to have. A live row wins over a closed
  //    one, because it is still the best answer for that address even though steps 1 and 2
  //    missed it — history is seeded, so it can hold a row the record no longer shows.
  const past = await queryOne<{ customer_id: string; contact_id: string | null }>(
    `SELECT customer_id, contact_id
       FROM customer_email_addresses
      WHERE (${notOurAddress('email')})
        AND LOWER(TRIM(email)) IN (${marks})
      ORDER BY valid_to IS NULL DESC, valid_from DESC, id
      LIMIT 1`,
    addresses
  );
  if (past) return { customerId: past.customer_id, contactId: past.contact_id };

  return null;
}

/**
 * Which of a known customer's contacts this message is about.
 *
 * Used when the window named the customer but not the contact — a new message typed on a
 * customer's page. The first recipient that is one of their contacts wins, which is the same
 * answer the sync would have reached on its own.
 */
export async function contactForCustomer(
  customerId: string,
  entries: string[]
): Promise<string | null> {
  const addresses = addressesOf(entries);
  if (addresses.length === 0) return null;

  const contact = await queryOne<{ id: string }>(
    `SELECT id
       FROM contacts
      WHERE customer_id = ?
        AND LOWER(TRIM(email)) IN (${addresses.map(() => '?').join(', ')})
      ORDER BY id
      LIMIT 1`,
    [customerId, ...addresses]
  );

  return contact?.id ?? null;
}

/** Whether this contact is one of that customer's — the one check a named pair has to pass. */
async function contactBelongs(contactId: string, customerId: string): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM contacts WHERE id = ? AND customer_id = ? LIMIT 1`,
    [contactId, customerId]
  );

  // `queryOne` answers `undefined` for "no row", not null — comparing against null here would
  // have called every named contact one of the customer's.
  return Boolean(row);
}

/**
 * Links a message that was just sent, and says whether it landed anywhere.
 *
 * `onlyIfUnlinked` on the way through (`linkMailMessage`) is what makes this safe against the
 * sync: the copy in Sent Items may already have been mirrored and linked by the time this runs,
 * and the linked answer is the one kept. That is not a loss — the two agree by construction.
 *
 * A send to somebody the CRM has never heard of links nothing and returns false, which is what
 * the send screen says out loud ("sent, but not filed against a customer").
 */
export async function linkSentMessage(input: {
  messageId: string;
  /** The user who pressed Send. */
  linkedBy: string;
  /** The customer the window was opened for, when it was opened from a record. */
  customerId?: string | null;
  /** The contact the window was opened for, when the record page named one. */
  contactId?: string | null;
  /** Every recipient entry the message was addressed to. */
  recipients: string[];
}): Promise<boolean> {
  const customerId = (input.customerId ?? '').trim();

  if (customerId) {
    // A pair that disagrees is worse than no pair at all: the message would sit on one customer's
    // tab while naming a contact of another, and a contact's card reads that column too. The named
    // contact is therefore trusted only when it belongs to the customer that was named — otherwise
    // the recipients decide, which is the same answer the sync would have reached on its own.
    const named = (input.contactId ?? '').trim();
    const contactId =
      named && (await contactBelongs(named, customerId))
        ? named
        : await contactForCustomer(customerId, input.recipients);

    return linkMailMessage({
      id: input.messageId,
      customerId,
      contactId,
      linkedBy: input.linkedBy,
      onlyIfUnlinked: true,
    });
  }

  const owner = await ownerForAddresses(input.recipients);
  if (!owner) return false;

  return linkMailMessage({
    id: input.messageId,
    ...owner,
    linkedBy: input.linkedBy,
    onlyIfUnlinked: true,
  });
}

/**
 * Closes the addresses an owner no longer uses and opens the one they do, inside the caller's
 * transaction.
 *
 * The table is maintained as a state plus its history: every owner has at most one open row
 * (`valid_to IS NULL`), and an edit closes it rather than rewriting it. So the first statement
 * closes whatever is open that is not the address being saved — every open row when the field is
 * being cleared, which is how "this customer has no address any more" stops matching mail. The
 * second opens the new address, unless that address is already open for its owner.
 *
 * The old value is not a parameter because the table itself is the record of what came before: an
 * edit that goes A to B closes A and opens B, an edit that goes A to A changes nothing, and an
 * edit that goes A to B to A closes B and opens a fresh A row — exactly what happened.
 *
 * `source` is CUSTOMER or CONTACT. `now` is the caller's timestamp, so the row's dates line up
 * with the record's `updated_at` rather than with whenever this statement happened to run.
 */
export async function rememberEmailAddressOn(
  connection: PoolConnection,
  input: {
    customerId: string;
    /** Null for the account's own address. */
    contactId: string | null;
    /** The address as it is stored now, or null when the field is empty. */
    email: string | null;
    now: Date;
  }
): Promise<void> {
  const next = input.email?.trim() ?? '';
  const ownerCheck = input.contactId ? 'contact_id = ?' : 'contact_id IS NULL';
  const ownerParams = input.contactId ? [input.contactId] : [];

  await runOn(
    connection,
    `UPDATE customer_email_addresses
        SET valid_to = ?
      WHERE valid_to IS NULL
        AND customer_id = ?
        AND ${ownerCheck}${next ? '\n        AND LOWER(email) <> LOWER(?)' : ''}`,
    [input.now, input.customerId, ...ownerParams, ...(next ? [next] : [])]
  );

  if (!next) return;

  await runOn(
    connection,
    `INSERT INTO customer_email_addresses
       (id, customer_id, contact_id, email, source, valid_from, valid_to, created_at)
     SELECT UUID(), ?, ?, ?, ?, ?, NULL, ?
      WHERE NOT EXISTS (
            SELECT 1
              FROM customer_email_addresses h
             WHERE h.customer_id = ?
               AND ${input.contactId ? 'h.contact_id = ?' : 'h.contact_id IS NULL'}
               AND h.valid_to IS NULL
               AND LOWER(h.email) = LOWER(?))`,
    [
      input.customerId,
      input.contactId,
      next,
      input.contactId ? 'CONTACT' : 'CUSTOMER',
      input.now,
      input.now,
      input.customerId,
      ...ownerParams,
      next,
    ]
  );
}

