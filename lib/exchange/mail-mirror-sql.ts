/**
 * Every statement the mirror writes, and the values it binds.
 *
 * The sync itself (`mail-sync.ts`) knows nothing about SQL, and the thing that owns a
 * connection knows nothing about IMAP. This is the seam between them, and it exists as a file
 * of its own for one reason: the same INSERTs have to run from two places — `scripts/mail-sync.mjs`
 * in a plain Node process, and the application's data layer once a "Sync now" button exists —
 * and two copies of an upsert is how a column ends up written in one path and forgotten in the
 * other.
 *
 * Nothing here imports a value: `node:crypto` for ids, and two `import type`s the compiler (and
 * Node's type stripping) erase. That keeps it loadable from a `.mjs` script.
 *
 * The `ON DUPLICATE KEY UPDATE` lists are deliberate. A message that is already mirrored gets
 * its envelope refreshed (flags change on the server without the message changing at all) but
 * never its `id` — an attachment row points at it — and never its bodies, its `customer_id` or
 * its `linked_by`, which belong to the CRM and not to the server.
 */
import { randomUUID } from 'node:crypto';

import type { MailFolder } from './imap-client';
import type { MirroredAttachment, MirroredMessage } from './mail-sync';

/** The value types these statements bind. A superset of what `lib/db.ts` accepts. */
export type SqlValue = string | number | boolean | Date | null;

/** `error` columns hold 500 characters; a MySQL exception message does not. */
export function shortError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= 500 ? clean : clean.slice(0, 497) + '...';
}

function placeholders(count: number): string {
  return new Array(count).fill('?').join(', ');
}

/* ------------------------------------------------------------------------------------------
 * Folders
 * ------------------------------------------------------------------------------------------ */

/**
 * Creates the folder row, or refreshes what the server reports about it.
 *
 * Written before the folder is read, so that a folder which cannot be opened still has a row
 * to carry the error — the alternative is a settings screen that shows nothing at all about the
 * one folder that is broken. `last_synced_at` is deliberately *not* set here: this is metadata,
 * not a successful sync.
 *
 * `sync_enabled` is written by the sync itself, because the answer belongs to the sync: every
 * folder holding mail is copied, and the trash folder is listed without being copied. The flag
 * also stays the administrator's off switch — a folder with `sync_enabled = 0` is never read,
 * and the sync skips it before it ever reaches this statement.
 */
export const FOLDER_UPSERT = `INSERT INTO mail_folders
    (id, mailbox_id, path, name, delimiter, special_use, uid_validity, uid_next,
     message_count, sync_enabled, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON DUPLICATE KEY UPDATE
    name = VALUES(name),
    delimiter = VALUES(delimiter),
    special_use = VALUES(special_use),
    uid_validity = VALUES(uid_validity),
    uid_next = VALUES(uid_next),
    message_count = VALUES(message_count),
    sync_enabled = VALUES(sync_enabled),
    updated_at = VALUES(updated_at)`;

export function folderUpsertParams(input: {
  id: string;
  mailboxId: string;
  folder: MailFolder;
  now: Date;
  /** False for a folder that is listed in the rail but whose messages are not copied. */
  syncEnabled?: boolean;
}): SqlValue[] {
  const { folder } = input;
  return [
    input.id,
    input.mailboxId,
    folder.path,
    folder.name,
    folder.delimiter,
    folder.specialUse,
    // A numeric string binds as a string and MySQL casts it to BIGINT UNSIGNED. `null` stays
    // null, which is how a server that reports no UIDVALIDITY is remembered.
    folder.uidValidity ?? null,
    folder.uidNext ?? null,
    folder.messageCount ?? null,
    input.syncEnabled ?? true,
    input.now,
    input.now,
  ];
}

/** The messages the mirror holds for one folder: what reconcile compares against the server. */
export const FOLDER_MESSAGE_UIDS =
  'SELECT id, uid FROM mail_messages WHERE folder_id = ?';

/** The row id of one folder, whatever the upsert decided to keep. */
export const FOLDER_ID = 'SELECT id FROM mail_folders WHERE mailbox_id = ? AND path = ?';

/**
 * What the mirror already holds for every folder of one mailbox, in one query.
 *
 * `highest_uid` is the watermark the sync resumes from, and it comes from the folder's own
 * `synced_uid` — the highest UID below which the folder is known to be complete. `MAX(m.uid)` is
 * only the fallback for folders written before that column existed: it is right as long as rows
 * only ever arrive in UID order, and a restored message arrives at the top of its folder, which
 * is why the stored value had to be introduced at all.
 */
export const FOLDER_STATES = `SELECT f.id, f.path, f.uid_validity, f.sync_enabled, f.synced_uid,
         COALESCE(MAX(m.uid), 0) AS highest_uid
  FROM mail_folders f
  LEFT JOIN mail_messages m ON m.folder_id = f.id
  WHERE f.mailbox_id = ?
  GROUP BY f.id, f.path, f.uid_validity, f.sync_enabled, f.synced_uid`;

/** The folder was read: watermark, counts and freshness move together. */
export const FOLDER_SYNCED = `UPDATE mail_folders
  SET uid_validity = ?, uid_next = ?, synced_uid = ?, message_count = ?,
      last_synced_at = ?, last_sync_error = NULL, updated_at = ?
  WHERE id = ?`;

/**
 * Unread count, counted from the mirror itself.
 *
 * The server's own `UNSEEN` count is one IMAP round trip per folder and describes a mailbox the
 * mirror may not have finished copying; this describes exactly what the sidebar will badge, and
 * the profile is already indexed on `(mailbox_id, is_seen, internal_at)`.
 */
export const FOLDER_UNREAD = `UPDATE mail_folders
  SET unread_count = (
    SELECT COUNT(*) FROM mail_messages m WHERE m.folder_id = mail_folders.id AND m.is_seen = 0
  )
  WHERE id = ?`;

/** A folder that could not be read: the message goes on the row, the watermark stays put. */
export const FOLDER_SYNC_ERROR = 'UPDATE mail_folders SET last_sync_error = ?, updated_at = ? WHERE id = ?';

/* ------------------------------------------------------------------------------------------
 * Messages
 * ------------------------------------------------------------------------------------------ */

/**
 * The UIDVALIDITY changed, so the folder was renumbered and every stored UID is now a lie.
 *
 * Attachments go first because there are no foreign keys in this schema (see 014_mail_sync.sql):
 * deleting the messages would leave attachment rows pointing at ids that no longer exist.
 */
export const ATTACHMENTS_IN_FOLDER_DELETE = `DELETE a FROM mail_attachments a
  JOIN mail_messages m ON m.id = a.mail_message_id
  WHERE m.folder_id = ?`;

export const MESSAGES_IN_FOLDER_DELETE = 'DELETE FROM mail_messages WHERE folder_id = ?';

/**
 * The same two deletes for a known list of rows, which is what reconciliation needs.
 *
 * A folder's worth of rows is only ever forgotten all at once (the UIDVALIDITY case above);
 * everything else forgets specific messages — one that the server no longer has, or one whose
 * deletion pointer has expired. Attachments still go first, and for the same reason: there are
 * no foreign keys, so nothing else would clean them up.
 */
export function attachmentsForMessagesDeleteSql(idCount: number): string {
  return `DELETE FROM mail_attachments WHERE mail_message_id IN (${placeholders(idCount)})`;
}

export function messagesDeleteSql(idCount: number): string {
  return `DELETE FROM mail_messages WHERE id IN (${placeholders(idCount)})`;
}

/** One message as it will be inserted: an id of its own, and the row it maps to. */
export type MessageInsertRow = {
  id: string;
  mailboxId: string;
  folderId: string;
  message: MirroredMessage;
  /** The shared `created_at` / `updated_at` of the batch. */
  now: Date;
};

const MESSAGE_UPSERT_HEAD = `INSERT INTO mail_messages
    (id, mailbox_id, folder_id, uid, message_id, thread_key, in_reply_to, from_name,
     from_email, to_emails, cc_emails, subject, snippet, sent_at, internal_at, size_bytes,
     is_seen, is_flagged, is_draft, has_attachments, created_at, updated_at)`;

const MESSAGE_UPSERT_TAIL = `ON DUPLICATE KEY UPDATE
    message_id = VALUES(message_id),
    thread_key = VALUES(thread_key),
    in_reply_to = VALUES(in_reply_to),
    from_name = VALUES(from_name),
    from_email = VALUES(from_email),
    to_emails = VALUES(to_emails),
    cc_emails = VALUES(cc_emails),
    subject = VALUES(subject),
    snippet = VALUES(snippet),
    sent_at = VALUES(sent_at),
    internal_at = VALUES(internal_at),
    size_bytes = VALUES(size_bytes),
    is_seen = VALUES(is_seen),
    is_flagged = VALUES(is_flagged),
    is_draft = VALUES(is_draft),
    has_attachments = VALUES(has_attachments),
    updated_at = VALUES(updated_at)`;

/** 22 columns per message row. */
const MESSAGE_COLUMN_COUNT = 22;

/**
 * The multi-row upsert for `rowCount` messages.
 *
 * One statement instead of `rowCount` statements: 200 rows in one round trip is what makes a
 * first sync of a full Inbox finish in minutes rather than in an afternoon.
 */
export function messageUpsertSql(rowCount: number): string {
  const row = `(${placeholders(MESSAGE_COLUMN_COUNT)})`;
  return `${MESSAGE_UPSERT_HEAD}\n  VALUES ${new Array(rowCount).fill(row).join(',\n    ')}\n  ${MESSAGE_UPSERT_TAIL}`;
}

export function messageUpsertParams(rows: MessageInsertRow[]): SqlValue[] {
  const params: SqlValue[] = [];

  for (const row of rows) {
    const { message } = row;
    params.push(
      row.id,
      row.mailboxId,
      row.folderId,
      message.uid,
      message.messageId,
      message.threadKey,
      message.inReplyTo,
      message.fromName,
      message.fromEmail,
      message.toEmails,
      message.ccEmails,
      message.subject,
      message.snippet,
      message.sentAt,
      message.internalAt,
      message.sizeBytes,
      message.isSeen,
      message.isFlagged,
      message.isDraft,
      message.hasAttachments,
      row.now,
      row.now
    );
  }

  return params;
}

/** Turns a batch into insertable rows, giving each message the id its attachments will use. */
export function messageInsertRows(input: {
  mailboxId: string;
  folderId: string;
  messages: MirroredMessage[];
  now: Date;
}): MessageInsertRow[] {
  return input.messages.map((message) => ({
    id: randomUUID(),
    mailboxId: input.mailboxId,
    folderId: input.folderId,
    message,
    now: input.now,
  }));
}

/**
 * The ids of the messages that were *already* mirrored in this batch.
 *
 * The upsert keeps an existing `id` (nothing can point at a replaced one), so the caller cannot
 * know the id of a message it did not insert — and attachment rows need it. Asking for the ids
 * after the upsert covers both cases in one round trip.
 */
export function messageIdsByUidSql(uidCount: number): string {
  return `SELECT uid, id FROM mail_messages WHERE folder_id = ? AND uid IN (${placeholders(uidCount)})`;
}

/* ------------------------------------------------------------------------------------------
 * Attachments
 * ------------------------------------------------------------------------------------------ */

/** One attachment as it will be inserted. */
export type AttachmentInsertRow = {
  id: string;
  messageId: string;
  attachment: MirroredAttachment;
  now: Date;
};

const ATTACHMENT_UPSERT_HEAD = `INSERT INTO mail_attachments
    (id, mail_message_id, part_id, filename, content_type, size_bytes, is_inline, content_id, created_at)`;

const ATTACHMENT_UPSERT_TAIL = `ON DUPLICATE KEY UPDATE
    filename = VALUES(filename),
    content_type = VALUES(content_type),
    size_bytes = VALUES(size_bytes),
    is_inline = VALUES(is_inline),
    content_id = VALUES(content_id)`;

/** 9 columns per attachment row. */
const ATTACHMENT_COLUMN_COUNT = 9;

export function attachmentUpsertSql(rowCount: number): string {
  const row = `(${placeholders(ATTACHMENT_COLUMN_COUNT)})`;
  return `${ATTACHMENT_UPSERT_HEAD}\n  VALUES ${new Array(rowCount).fill(row).join(',\n    ')}\n  ${ATTACHMENT_UPSERT_TAIL}`;
}

export function attachmentUpsertParams(rows: AttachmentInsertRow[]): SqlValue[] {
  const params: SqlValue[] = [];

  for (const row of rows) {
    const { attachment } = row;
    params.push(
      row.id,
      row.messageId,
      attachment.partId,
      attachment.filename,
      attachment.contentType,
      attachment.sizeBytes,
      attachment.isInline,
      attachment.contentId,
      row.now
    );
  }

  return params;
}

/**
 * The attachment rows for one message, under the id the message ended up with.
 *
 * `part_id` is the primary key's other half, so re-reading a message after `--full` updates the
 * size and the filename in place rather than adding a second copy of the same PDF.
 */
export function attachmentInsertRows(input: {
  messageId: string;
  attachments: MirroredAttachment[];
  now: Date;
}): AttachmentInsertRow[] {
  return input.attachments.map((attachment) => ({
    id: randomUUID(),
    messageId: input.messageId,
    attachment,
    now: input.now,
  }));
}

/* ------------------------------------------------------------------------------------------
 * Which customer an envelope belongs to
 *
 * `mail_messages.customer_id` and `contact_id` are the CRM's own columns: the server knows
 * nothing about them, which is why the upsert above deliberately never touches them. They are
 * what the customer's Emails tab and a contact's history read, and they are written here — from
 * the one thing an envelope and a contact have in common, the address.
 *
 * ANY ADDRESS, AND WHY THAT IS ENOUGH
 *
 * A message is matched on any of its address fields, because a contact appears in To on the mail
 * we send and in From on the mail they send back. `To` and `Cc` are one list — a message copied to
 * somebody is a message to them — and `From` is a single address, so it is compared on its own.
 *
 * THREE STEPS, ONE STATEMENT EACH
 *
 * The address a record shows today is not the only address it has had: a contact's address is
 * edited, an account's is replaced, and mail that arrived last year still carries the old one. So
 * `customer_email_addresses` remembers every address an owner has used, and the rule reads all
 * three sources in order — the live contact, then the account, then its history. Each step is its
 * own `UPDATE`, each one skips rows an earlier step has already linked, and that is how the order
 * becomes the precedence: a live address always beats one that has been superseded.
 *
 * The same rule runs in two places and they must agree: the sync, over the batch it has just
 * written (`lib/exchange/mail-sync-runner`), and `scripts/backfill-mail-links.mjs`, over
 * everything the mirror already holds. They share these builders. The send path's resolver
 * (`ownerForAddresses` in `lib/data/mail-linking`) is the third caller and decides the same ties,
 * so a message sent from a record and the same message seen by the next sync reach the same tab.
 * ------------------------------------------------------------------------------------------ */

/**
 * "The address in `address` is one of the addresses listed in `column`", as an SQL condition.
 *
 * The mirror stores an address list the way a mail client shows it — `a@x.com, b@y.com`, joined
 * with a comma *and a space* (`addressList` in `lib/exchange/mail-sync`) — so `FIND_IN_SET`, which
 * counts the space as part of the second address, would only ever find the first. Both sides are
 * stripped of whitespace and wrapped in commas instead.
 *
 * `LOCATE` rather than `LIKE`, because an underscore is ordinary in an address and `LIKE` would
 * read it as a wildcard: `jo_bloggs@` must not match `joxbloggs@`.
 *
 * Both arguments are SQL expressions, never user input — every caller passes a column name and
 * something built from another column, so nothing here can be injected through.
 */
export function addressListMatch(column: string, address: string): string {
  return `LOCATE(CONCAT(',', ${address}, ','),
                CONCAT(',', REPLACE(REPLACE(LOWER(${column}), ' ', ''), CHAR(9), ''), ',')) > 0`;
}

/**
 * "…and this address is not one of ours", as an SQL condition.
 *
 * WHY A MAILBOX'S OWN ADDRESS MUST NEVER OWN A MESSAGE
 *
 * The mailbox's address is the one address every message in it is guaranteed to carry — `from_email`
 * on the way out, in `to_emails` on the way in — so the moment one of them is also a contact's or an
 * account's address, step 1 matches it before the recipient is ever read, and that mailbox becomes a
 * customer that swallows its own mail. That is not hypothetical: `peter.iteka@recman.com` was typed
 * in as a contact of a test customer, which took 1 907 messages — both directions, every customer —
 * while the customers they were really about held only what had been composed in the CRM, because
 * the send path files by the record the window was opened for and never runs this rule at all.
 *
 * TWO LISTS, AND WHY THEY ARE NOT THE SAME TABLE
 *
 * The *addresses* to exclude are every mailbox's and every user's, because a colleague Cc'd on a
 * customer thread must not pull that thread onto whichever record happens to list them.
 *
 * The *domains* are read from `exchange_mailboxes` alone. That is the table of mailboxes the company
 * actually mirrors, so its domains are the company's; `users` is not, and it shows why — it holds
 * `marta@scrap-metal.co.uk`, a staff member with an outside address, and typo'd rows such as
 * `angela@recmann.com`. Taking domains from there would silently stop filing mail for a real
 * customer at `scrap-metal.co.uk`, which is the opposite of the point. An exact address from `users`
 * is still excluded; only its domain is not generalised.
 *
 * The domains are what catch an alias of ours nobody registered — `info@recman.com` was on
 * `recycling management ltd` as its *account* address and had put 903 messages there through step 2.
 *
 * A genuine customer who mails from a domain we mirror is a staff member using company mail, and
 * that is exactly the case that should not be filed automatically: a person can still link it by
 * hand, or send from the record, which writes the link without this rule.
 *
 * `NOT IN` over a `UNION` rather than two `NOT EXISTS`: neither subquery depends on the row, so
 * MySQL materialises each once per statement — one mailbox and 19 users — instead of probing per
 * candidate. Every column in them is NULL- and `@`-filtered, because a single NULL would make
 * `NOT IN` true for nothing at all and silently link no mail whatsoever.
 *
 * `column` is always a column name, never user input, so the interpolation cannot be injected
 * through — same contract as `addressListMatch` above.
 */
export function notOurAddress(column: string): string {
  const address = `LOWER(TRIM(${column}))`;
  const domain = `SUBSTRING_INDEX(LOWER(TRIM(${column})), '@', -1)`;

  // Every address of ours: the mailboxes the CRM mirrors, and everyone who can sign in.
  const ourAddresses = `SELECT LOWER(TRIM(mb.email)) FROM exchange_mailboxes mb
                         WHERE mb.email IS NOT NULL AND LOCATE('@', mb.email) > 0
                        UNION
                        SELECT LOWER(TRIM(u.email)) FROM users u
                         WHERE u.email IS NOT NULL AND LOCATE('@', u.email) > 0`;

  // …and the domains of the mirrored mailboxes, which is what catches an alias nobody registered.
  const ourDomains = `SELECT SUBSTRING_INDEX(LOWER(TRIM(mb.email)), '@', -1) FROM exchange_mailboxes mb
                       WHERE mb.email IS NOT NULL AND LOCATE('@', mb.email) > 0`;

  return `${address} NOT IN (${ourAddresses})
              AND ${domain} NOT IN (${ourDomains})`;
}

/**
 * An address list column as one lower-cased string with no spaces, so that `parts` below can be
 * cut at commas: `a@x.com, b@y.com` becomes `a@x.com,b@y.com`.
 */
function normalisedList(column: string): string {
  return `REPLACE(REPLACE(LOWER(${column}), ' ', ''), CHAR(9), '')`;
}

/**
 * One step of the address rule, as an UPDATE.
 *
 * THE RULE IS APPLIED IN THREE STEPS, IN THIS ORDER
 *
 * 1. A live contact's address (`contacts.email`), which also names the contact.
 * 2. The account's own address (`customers.email`), for a customer nobody has added a contact for.
 * 3. An address from `customer_email_addresses`, which is where a *replaced* address is kept.
 *
 * Each step is a separate statement and each one skips rows that already have a customer, so the
 * order is the precedence: a live address always wins over one that has been superseded, and a
 * message linked by an earlier step is never touched by a later one.
 *
 * WHY THE ADDRESSES ARE PULLED OUT OF THE LIST FIRST
 *
 * The obvious statement joins `mail_messages` to the owner table on
 * `LOCATE(CONCAT(',', src.email, ','), ...to_emails...) > 0`, and it works — it is what this
 * module did first. But `LOCATE` on a column is a per-row scan of a per-row string, so the cost is
 * messages × owners × list length, and on the backfill's set it is the slowest thing the run does.
 * Reading the same question as set membership makes it a hash join instead: the message's
 * addresses are split into rows once (`ms` → `parts`), `adr` adds the sender's own address, and
 * every owner is looked up by an equality on an address.
 *
 * `parts` does the splitting recursively because MySQL has no function that turns one string into
 * rows, and the alternative — a numbers table joined wide enough for the longest list — is a table
 * this schema does not have and a join paying for every address position of every message. Each
 * step here cuts the first address off the remaining string, and the recursion ends when a comma
 * is no longer found. `To` and `Cc` are concatenated into that string — neither is more important,
 * and a message copied to a customer is a message to them. The `SET_VAR` hint raises the recursion
 * limit for the statement only: the default of 1 000 steps is far above any real address list, but
 * a corrupted row must not take a whole sync batch down with it.
 *
 * WHICH MATCH WINS
 *
 * Two contacts of the same customer can both appear in one message, and the answer that matters —
 * the customer — is the same either way. But a customer's Emails tab and a contact's card read
 * the stored `contact_id`, so one of the matching rows has to be chosen, and `ROW_NUMBER() ... = 1`
 * is what chooses it: `MIN(...)` told MySQL the same thing, but it forced a `GROUP BY` over the
 * whole hit list, and the window function lets MySQL keep the shape of the join while it sorts.
 * `ownerOrder` is the caller's answer to "which one", and it is the *same* answer the send path
 * gives (`ownerForAddresses` in `lib/data/mail-linking`): lowest id for a live contact or an
 * account, and for the history table the open row first, then the newest — a message from an
 * address that is still on the record must not be filed under the contact who used to own it.
 * Nothing here is left to whatever order the join happens to produce, so a second run over the
 * same data picks the same row and a message can never drift from one contact's card to another's.
 *
 * `guard` says which rows of the owner table may own an address at all, and every step gets
 * `notOurAddress` appended to it inside `linkByAddressSql` — an owner whose address is one of ours
 * never wins, no matter what `guard` allows. `messages` says which
 * messages this run considers, written against `m2` — an id list for the sync's batch, or the
 * unlinked rows for the backfill. The `?`s inside that clause are bound first (the batch's ids, or
 * the backfilled mailbox's), then the timestamp twice. The clause appears once, inside `ms`, which
 * is why the caller binds each id once even though two of the three address columns are read.
 */
function linkByAddressSql(input: {
  table: 'contacts' | 'customers' | 'customer_email_addresses';
  guard: string;
  ownerOrder: string;
  customer: string;
  contact: string;
  messages: string;
}): string {
  return `WITH RECURSIVE
  ms AS (
    SELECT m2.id AS message_id,
           LOWER(TRIM(m2.from_email)) AS from_address,
           CONCAT(COALESCE(${normalisedList('m2.to_emails')}, ''), ',',
                  COALESCE(${normalisedList('m2.cc_emails')}, ''), ',') AS rest
      FROM mail_messages m2
     WHERE ${input.messages}
  ),
  parts (message_id, address, rest) AS (
    SELECT /*+ SET_VAR(cte_max_recursion_depth = 100000) */
           message_id,
           SUBSTRING(rest, 1, LOCATE(',', rest) - 1),
           SUBSTRING(rest, LOCATE(',', rest) + 1)
      FROM ms
     WHERE LOCATE(',', rest) > 0
    UNION ALL
    SELECT message_id,
           SUBSTRING(rest, 1, LOCATE(',', rest) - 1),
           SUBSTRING(rest, LOCATE(',', rest) + 1)
      FROM parts
     WHERE LOCATE(',', rest) > 0
  ),
  adr AS (
    SELECT message_id, from_address AS address
      FROM ms
     WHERE from_address IS NOT NULL AND from_address <> ''
    UNION
    SELECT message_id, address
      FROM parts
     WHERE address <> ''
  ),
  hit AS (
    SELECT adr.message_id,
           src.id AS owner_id,
           ROW_NUMBER() OVER (PARTITION BY adr.message_id ORDER BY ${input.ownerOrder}) AS pick
      FROM adr
      JOIN ${input.table} src
        ON ${input.guard}
       AND LOWER(TRIM(src.email)) = adr.address
       AND ${notOurAddress('src.email')}
  )
UPDATE mail_messages m
  JOIN hit ON hit.message_id = m.id AND hit.pick = 1
  JOIN ${input.table} own ON own.id = hit.owner_id
   SET m.customer_id = ${input.customer},
       m.contact_id  = ${input.contact},
       m.linked_at   = COALESCE(m.linked_at, ?),
       m.updated_at  = ?
 WHERE m.customer_id IS NULL`;
}

/**
 * Links a batch of just-mirrored envelopes to the contact whose address they carry.
 *
 * Only rows with no customer yet are touched, so running it again costs nothing and never
 * overwrites a link somebody made by hand — an email sent from a quote records the quote's own
 * contact (`linkMailMessage` in `lib/data/mail-mirror`), and that answer is better than one
 * guessed from an address. `linked_at` is kept if it is already set, for the same reason.
 *
 * Binds: one id per message, then the timestamp twice.
 */
export function linkMessagesSql(messageCount: number): string {
  return linkByAddressSql({
    table: 'contacts',
    guard: "src.customer_id IS NOT NULL AND src.email IS NOT NULL AND src.email <> ''",
    ownerOrder: 'src.id',
    customer: 'own.customer_id',
    contact: 'own.id',
    messages: `m2.customer_id IS NULL AND m2.id IN (${placeholders(messageCount)})`,
  });
}

/**
 * Step 2 for the same batch: the account's own address, which is all a customer has until somebody
 * adds a contact to it.
 *
 * The link names the customer but no contact, and that is the honest answer: the message came from
 * the account, not from a person the CRM knows.
 *
 * Binds: one id per message, then the timestamp twice.
 */
export function linkAccountMessagesSql(messageCount: number): string {
  return linkByAddressSql({
    table: 'customers',
    guard: "src.email IS NOT NULL AND TRIM(src.email) <> ''",
    ownerOrder: 'src.id',
    customer: 'own.id',
    contact: 'NULL',
    messages: `m2.customer_id IS NULL AND m2.id IN (${placeholders(messageCount)})`,
  });
}

/**
 * Step 3 for the same batch: an address that has been replaced, from `customer_email_addresses`.
 *
 * A message from an address the record no longer shows still belongs to whoever used to have it —
 * that is what the table is for. When the address is shared between two customers, the open row
 * wins, then the newest, which is the same choice `ownerForAddresses` makes on the send path.
 *
 * Binds: one id per message, then the timestamp twice.
 */
export function linkHistoryMessagesSql(messageCount: number): string {
  return linkByAddressSql({
    table: 'customer_email_addresses',
    guard: "src.email IS NOT NULL AND TRIM(src.email) <> ''",
    ownerOrder: 'src.valid_to IS NULL DESC, src.valid_from DESC, src.id',
    customer: 'own.customer_id',
    contact: 'own.contact_id',
    messages: `m2.customer_id IS NULL AND m2.id IN (${placeholders(messageCount)})`,
  });
}

/**
 * The three steps again, for everything the mirror already holds, which is what
 * `scripts/backfill-mail-links.mjs` runs: mail that arrived before this rule existed has no
 * customer, and re-reading it from the server to find out would be absurd — the addresses are
 * already in the table.
 *
 * `step` is 1, 2 or 3 in the order the doc above describes; each of the three exported wrappers
 * below passes its own, so the caller names the step it is running instead of counting them.
 *
 * Binds: the mailbox id when one was named, then the timestamp twice.
 */
function pendingLinkSql(scopedToMailbox: boolean, step: 1 | 2 | 3): string {
  const messages = `m2.customer_id IS NULL${scopedToMailbox ? '\n           AND m2.mailbox_id = ?' : ''}`;

  if (step === 1) {
    return linkByAddressSql({
      table: 'contacts',
      guard: "src.customer_id IS NOT NULL AND src.email IS NOT NULL AND src.email <> ''",
      ownerOrder: 'src.id',
      customer: 'own.customer_id',
      contact: 'own.id',
      messages,
    });
  }

  if (step === 2) {
    return linkByAddressSql({
      table: 'customers',
      guard: "src.email IS NOT NULL AND TRIM(src.email) <> ''",
      ownerOrder: 'src.id',
      customer: 'own.id',
      contact: 'NULL',
      messages,
    });
  }

  return linkByAddressSql({
    table: 'customer_email_addresses',
    guard: "src.email IS NOT NULL AND TRIM(src.email) <> ''",
    ownerOrder: 'src.valid_to IS NULL DESC, src.valid_from DESC, src.id',
    customer: 'own.customer_id',
    contact: 'own.contact_id',
    messages,
  });
}

/**
 * Step 1 over everything unlinked: a live contact's address.
 *
 * Binds: the mailbox id when one was named, then the timestamp twice.
 */
export function linkPendingSql(scopedToMailbox: boolean): string {
  return pendingLinkSql(scopedToMailbox, 1);
}

/**
 * Step 2 over everything unlinked: the account's own address.
 *
 * Binds: the mailbox id when one was named, then the timestamp twice.
 */
export function linkPendingAccountSql(scopedToMailbox: boolean): string {
  return pendingLinkSql(scopedToMailbox, 2);
}

/**
 * Step 3 over everything unlinked: an address that has been replaced.
 *
 * Binds: the mailbox id when one was named, then the timestamp twice.
 */
export function linkPendingHistorySql(scopedToMailbox: boolean): string {
  return pendingLinkSql(scopedToMailbox, 3);
}

/* ------------------------------------------------------------------------------------------
 * The mailbox row's sync health
 * ------------------------------------------------------------------------------------------ */

/**
 * `last_sync_*` on `exchange_mailboxes`, beside the EWS `last_check_*` columns rather than
 * replacing them: the two protocols fail differently and the settings screen reads both.
 *
 * `status` is what the UI colours: 'ok' for a complete run, 'partial' when some folders were
 * read and others were not, 'error' when nothing was.
 */
export const MAILBOX_SYNCED = `UPDATE exchange_mailboxes
  SET last_sync_at = ?, last_sync_status = ?, last_sync_error = ?, updated_at = ?
  WHERE id = ?`;

/* ------------------------------------------------------------------------------------------
 * The trash hold
 * ------------------------------------------------------------------------------------------ */

/**
 * The messages the CRM has moved into a mailbox's trash folder, and nothing else.
 *
 * A trash folder holds thousands of messages the CRM never saw — this account's "Deleted
 * Items" has 5 796 of them — so the sweep in `scripts/mail-sync.mjs` reads only rows carrying
 * a `deleted_at`, which is exactly the set this feature put there. Everything else in that
 * folder belongs to Outlook and is left alone.
 */
export const HELD_MESSAGES = `SELECT m.id, m.uid, m.deleted_at, m.deleted_from_folder_id
  FROM mail_messages m
  WHERE m.folder_id = ? AND m.deleted_at IS NOT NULL`;



