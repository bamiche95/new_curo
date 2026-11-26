/**
 * What the mail screen reads: the folders the mirror holds, the envelopes in them, and the one
 * message a person opened.
 *
 * Nothing here talks to a mail server. `scripts/mail-sync.mjs` fills these tables and this
 * module only reads them, which is why the inbox opens instantly and keeps working when the
 * IMAP server does not: the folder rail, the list and the snippet are all database reads.
 * The one exception is the body of a message, which is not mirrored — `lib/exchange/mail-body`
 * downloads it the first time somebody opens the message and stores it afterwards.
 *
 * Never `SELECT *` from `mail_messages`: `body_text` and `body_html` are `mediumtext`, and a
 * list that read them would pull megabytes per page for text it never shows.
 */
import 'server-only';

import type { AuthUser } from '@/lib/auth/dal';
import { queryOne, queryRows, run } from '@/lib/db';
import { folderDepth, isMailFolder, parentPath } from '@/lib/exchange/folder-kind';
import {
  attachmentInsertRows,
  attachmentUpsertParams,
  attachmentUpsertSql,
  FOLDER_UNREAD,
  messageIdsByUidSql,
  messageInsertRows,
  messageUpsertParams,
  messageUpsertSql,
} from '@/lib/exchange/mail-mirror-sql';
import type { MirroredMessage } from '@/lib/exchange/mail-sync';
import { renderSignature } from '@/lib/mail-signature';


/** Envelopes a page of the list holds. Small enough to read, large enough to skim. */
export const MAIL_PAGE_SIZE = 40;

/** One mailbox the signed-in person may open. */
export type MirrorMailbox = {
  id: string;
  name: string;
  email: string;
  /** When the mirror last finished a run against this mailbox. */
  lastSyncAt: Date | null;
  lastSyncStatus: string | null;
  lastSyncError: string | null;
};

/** One folder, with both the server's count and the number of rows actually mirrored. */
export type MirrorFolder = {
  id: string;
  /** The IMAP path ('INBOX', 'INBOX/Jake', 'Sent Items'): unique inside the mailbox. */
  path: string;
  name: string;
  /** `inbox`, `sent`, `drafts`, `archive`, `junk`, `trash`, `flagged`, `all`, or null. */
  specialUse: string | null;
  /** Messages the server reports in the folder. Null until the folder was synced once. */
  messageCount: number | null;
  /** Unread as of the last sync, counted over the mirrored rows. */
  unreadCount: number | null;
  lastSyncedAt: Date | null;
  lastSyncError: string | null;
  /** Messages the mirror holds here — what the list will actually show. */
  mirroredCount: number;
  /** How many parent folders the path has, so the rail can indent `INBOX/Jake` under `INBOX`. */
  depth: number;
  /** False for a folder that holds a calendar or a task list rather than mail. */
  isMail: boolean;
  /**
   * True for a folder the mirror knows by name only: its messages are not copied, because they
   * belong to Outlook. Deleted Items is the one folder in this state, and the messages the CRM
   * itself deleted are shown there from rows it moved rather than rows it read.
   */
  listedOnly: boolean;
};

/** One row of the message list: everything a list shows, and no body. */
export type MirrorMessageSummary = {
  id: string;
  uid: number;
  messageId: string | null;
  fromName: string | null;
  fromEmail: string | null;
  toEmails: string | null;
  subject: string | null;
  snippet: string | null;
  sentAt: Date | null;
  internalAt: Date | null;
  sizeBytes: number | null;
  isSeen: boolean;
  isFlagged: boolean;
  isDraft: boolean;
  hasAttachments: boolean;
  /** Null until somebody opened the message and its body was stored. */
  bodyFetchedAt: Date | null;
  /**
   * When this CRM moved the message to Deleted Items, and therefore when the 14-day hold
   * began. Null for every message that is where it belongs.
   */
  deletedAt: Date | null;
};

/** One message, with the folder it lives in — what the body fetch needs to ask the server. */
export type MirrorMessage = MirrorMessageSummary & {
  mailboxId: string;
  folderId: string;
  folderPath: string;
  /** The Message-ID this one answers, lower-cased and without brackets, as the sync stores it. */
  inReplyTo: string | null;
  /** The first Message-ID of the conversation: what makes a reply part of its thread. */
  threadKey: string | null;
  ccEmails: string | null;
  /** Only present when the body was already downloaded. */
  bodyText: string | null;
  bodyHtml: string | null;
  /** The folder this message was deleted from, while it is held in Deleted Items. */
  deletedFromFolderId: string | null;
};

export type MirrorAttachment = {
  id: string;
  /** The IMAP body-part path ('2.1') a download asks the server for. */
  partId: string;
  filename: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  isInline: boolean;
  /** The `Content-ID` an inline `<img src="cid:…">` inside the body refers to. */
  contentId: string | null;
};

export type MailPage = {
  rows: MirrorMessageSummary[];
  total: number;
  page: number;
  pageCount: number;
};

type RawMailbox = {
  id: string;
  name: string;
  email: string;
  last_sync_at: Date | null;
  last_sync_status: string | null;
  last_sync_error: string | null;
};

type RawFolder = {
  id: string;
  path: string;
  name: string;
  delimiter: string | null;
  special_use: string | null;
  message_count: number | null;
  unread_count: number | null;
  last_synced_at: Date | null;
  last_sync_error: string | null;
  sync_enabled: number;
  mirrored_count: number;
};

type RawMessage = {
  id: string;
  uid: number;
  message_id: string | null;
  thread_key: string | null;
  in_reply_to: string | null;
  from_name: string | null;
  from_email: string | null;
  to_emails: string | null;
  subject: string | null;
  snippet: string | null;
  sent_at: Date | null;
  internal_at: Date | null;
  size_bytes: number | null;
  is_seen: number;
  is_flagged: number;
  is_draft: number;
  has_attachments: number;
  body_fetched_at: Date | null;
  deleted_at: Date | null;
};

/** The envelope columns, named once so the list and the reader cannot drift apart. */
const MESSAGE_COLUMNS = `m.id, m.uid, m.message_id, m.thread_key, m.in_reply_to, m.from_name,
       m.from_email, m.to_emails, m.subject, m.snippet, m.sent_at, m.internal_at, m.size_bytes,
       m.is_seen, m.is_flagged, m.is_draft, m.has_attachments, m.body_fetched_at, m.deleted_at`;

/**
 * The folder columns, named once for the same reason — and with `mirrored_count` as a
 * correlated subquery rather than a `JOIN … GROUP BY`, because a folder with no messages must
 * still be listed: it is the one that has not been synced yet, and a rail that hid it would
 * look like the folder does not exist.
 */
const FOLDER_COLUMNS = `f.id, f.path, f.name, f.delimiter, f.special_use, f.message_count,
       f.unread_count, f.last_synced_at, f.last_sync_error, f.sync_enabled,
       (SELECT COUNT(*) FROM mail_messages m WHERE m.folder_id = f.id) AS mirrored_count`;

function toSummary(row: RawMessage): MirrorMessageSummary {
  return {
    id: row.id,
    uid: Number(row.uid),
    messageId: row.message_id,
    fromName: row.from_name,
    fromEmail: row.from_email,
    toEmails: row.to_emails,
    subject: row.subject,
    snippet: row.snippet,
    sentAt: row.sent_at,
    internalAt: row.internal_at,
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    isSeen: Boolean(row.is_seen),
    isFlagged: Boolean(row.is_flagged),
    isDraft: Boolean(row.is_draft),
    hasAttachments: Boolean(row.has_attachments),
    bodyFetchedAt: row.body_fetched_at,
    deletedAt: row.deleted_at,
  };
}

function toFolder(row: RawFolder): MirrorFolder {
  return {
    id: row.id,
    path: row.path,
    name: row.name,
    specialUse: row.special_use,
    messageCount: row.message_count === null ? null : Number(row.message_count),
    unreadCount: row.unread_count === null ? null : Number(row.unread_count),
    lastSyncedAt: row.last_synced_at,
    lastSyncError: row.last_sync_error,
    mirroredCount: Number(row.mirrored_count),
    depth: folderDepth(row.path, row.delimiter),
    isMail: isMailFolder(row.path, row.delimiter),
    listedOnly: Number(row.sync_enabled) === 0,
  };
}

/**
 * The mailboxes this person may open.
 *
 * `shared` is readable by everyone, a mailbox with an owner belongs to that owner, and the
 * mailbox whose address is the person's own address is theirs — which is what makes a fresh
 * install work without anybody assigning ownership first. A mailbox with no owner at all is
 * left to administrators: one configured it, and until it is handed to somebody there is
 * nobody else it could belong to.
 */
export async function listMirrorMailboxes(user: AuthUser): Promise<MirrorMailbox[]> {
  const rows = await queryRows<RawMailbox>(
    `SELECT id, name, email, last_sync_at, last_sync_status, last_sync_error
       FROM exchange_mailboxes
      WHERE protocol = 'imap'
        AND (
          visibility = 'shared'
          OR owner_user_id = ?
          OR LOWER(email) = LOWER(?)
          OR (owner_user_id IS NULL AND ? = 1)
        )
      ORDER BY name`,
    [user.id, user.email, user.isAdmin ? 1 : 0]
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    lastSyncAt: row.last_sync_at,
    lastSyncStatus: row.last_sync_status,
    lastSyncError: row.last_sync_error,
  }));
}

/**
 * The signature one mailbox's mail carries, with the sender's own details filled in.
 *
 * The stored block is a template (`lib/mail-signature`): the company logo, address and notice,
 * with `{{name}}`, `{{job_title}}` and `{{email}}` standing where a person's lines go. `sender` is
 * the account writing the message — the signed-in one, as the first name and surname its signature
 * prints and the job title that sits under them — and `{{email}}` resolves to this
 * mailbox's own address, because that is the `From:` the recipient will see and the address the
 * `mailto:` beside it has to reach.
 *
 * Read on its own rather than as a column of `listMirrorMailboxes`, because the two are wanted at
 * different moments: the mailbox list is part of every render of the mail screen, while a
 * signature is only wanted when a compose window opens or when a send is checked. The column is
 * `mediumtext` holding pictures, so carrying it through a list that is fetched twice per page
 * would cost more than the folders do.
 *
 * Both readers must pass the same sender — the compose window and the send guard — and resolve
 * from the same template, or an untouched window would look like a written one to
 * `isSignatureOnly`.
 */
export async function mailboxSignature(
  mailboxId: string,
  sender: { firstName: string; lastName: string | null; jobTitle: string | null }
): Promise<string | null> {
  const row = await queryOne<{ email: string; signature_html: string | null }>(
    'SELECT email, signature_html FROM exchange_mailboxes WHERE id = ? LIMIT 1',
    [mailboxId]
  );

  if (!row?.signature_html?.trim()) return null;

  return renderSignature(row.signature_html, {
    firstName: sender.firstName,
    lastName: sender.lastName,
    jobTitle: sender.jobTitle,
    email: row.email,
  });
}

/**
 * The order a mail client lists folders in: the ones with a job first, then the user's own.
 *
 * `special_use` is the only part of a folder that means the same thing on every server, so the
 * rank comes from it and never from the name — Exchange calls junk "Junk Email", Gmail calls
 * the bin "Bin", and a translated mailbox calls both something else again.
 */
const FOLDER_RANK: Record<string, number> = {
  inbox: 0,
  drafts: 1,
  sent: 2,
  archive: 3,
  junk: 4,
  trash: 5,
  flagged: 6,
  all: 7,
};

/**
 * Every mirrored folder of one mailbox, in the order the rail shows them.
 *
 * The order is a mail client's: the folders with a job first, then the user's own. A nested
 * folder is ranked by the top-level folder it hangs from and then by its path, so `INBOX/Jake`
 * lands under `INBOX` instead of at the bottom of the list — which is where a folder holding
 * six thousand messages would otherwise hide.
 */
export async function listMailFolders(mailboxId: string): Promise<MirrorFolder[]> {
  const rows = await queryRows<RawFolder>(
    `SELECT ${FOLDER_COLUMNS}
       FROM mail_folders f
      WHERE f.mailbox_id = ?`,
    [mailboxId]
  );

  const byPath = new Map(rows.map((row) => [row.path.toLowerCase(), row]));

  /** The rank of the outermost folder a folder sits inside, or its own rank when it is one. */
  const groupRank = (path: string): number => {
    let current: string | null = path;
    let row = byPath.get(path.toLowerCase());

    // Bounded rather than `while`: a path that names itself as its own parent would otherwise
    // spin forever, and a wrong order is a much smaller problem than a hung page.
    for (let guard = 0; guard < 16 && current; guard += 1) {
      const parent = parentPath(current, row?.delimiter ?? null);
      if (!parent) return FOLDER_RANK[row?.special_use ?? ''] ?? 8;
      current = parent;
      row = byPath.get(parent.toLowerCase()) ?? row;
    }

    return FOLDER_RANK[row?.special_use ?? ''] ?? 8;
  };

  return rows
    .map(toFolder)
    .sort((a, b) => {
      const rankA = groupRank(a.path);
      const rankB = groupRank(b.path);
      return rankA === rankB ? a.path.localeCompare(b.path) : rankA - rankB;
    });
}

/**
 * One folder of a mailbox, by its role or by its row id.
 *
 * The delete and restore actions need both halves of a `MOVE`: the trash folder to move into
 * (`specialUse: 'trash'`) and the folder a message came from (`id`). The mailbox is always part
 * of the lookup, so a folder id from a URL cannot be used to move mail in somebody else's
 * mailbox.
 */
export async function findMailFolder(
  mailboxId: string,
  match: { id: string } | { specialUse: string }
): Promise<MirrorFolder | undefined> {
  const where = 'id' in match ? 'f.id = ?' : 'f.special_use = ?';
  const value = 'id' in match ? match.id : match.specialUse;

  const row = await queryOne<RawFolder>(
    `SELECT ${FOLDER_COLUMNS}
       FROM mail_folders f
      WHERE f.mailbox_id = ? AND ${where}
      LIMIT 1`,
    [mailboxId, value]
  );

  return row ? toFolder(row) : undefined;
}

/**
 * `%`, `_` and `\` are patterns to MySQL, not letters: a search for "50%" must not match
 * everything that starts with "50".
 */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/**
 * One page of a folder, newest first.
 *
 * `internal_at` is when the server received the message — the order a mail client sorts by —
 * and `uid` breaks the tie so two rows cannot swap places between requests. A page past the
 * end is clamped to the last page rather than shown empty, which is what makes a stale link
 * after a resync still land on something.
 *
 * The sort key is `COALESCE(m.deleted_at, m.internal_at)` for one reason: in Deleted Items the
 * useful order is "most recently deleted first", while in every other folder `deleted_at` is
 * null and the expression is just the received time it always was.
 */
export async function listMailMessages(
  folderId: string,
  options: { page?: number; search?: string } = {}
): Promise<MailPage> {
  const term = options.search?.trim() ?? '';
  const where = term
    ? `m.folder_id = ? AND (m.subject LIKE ? OR m.from_email LIKE ? OR m.from_name LIKE ? OR m.snippet LIKE ?)`
    : 'm.folder_id = ?';
  const params: (string | number)[] = [folderId];

  if (term) {
    const pattern = likePattern(term);
    params.push(pattern, pattern, pattern, pattern);
  }

  const counted = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM mail_messages m WHERE ${where}`,
    params
  );
  const total = Number(counted?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / MAIL_PAGE_SIZE));
  const page = Math.min(Math.max(1, options.page ?? 1), pageCount);

  const rows = await queryRows<RawMessage>(
    `SELECT ${MESSAGE_COLUMNS}
       FROM mail_messages m
      WHERE ${where}
      ORDER BY COALESCE(m.deleted_at, m.internal_at) DESC, m.uid DESC
      LIMIT ? OFFSET ?`,
    [...params, MAIL_PAGE_SIZE, (page - 1) * MAIL_PAGE_SIZE]
  );

  return { rows: rows.map(toSummary), total, page, pageCount };
}

type RawMessageDetail = RawMessage & {
  mailbox_id: string;
  folder_id: string;
  folder_path: string;
  cc_emails: string | null;
  body_text: string | null;
  body_html: string | null;
  deleted_from_folder_id: string | null;
};

/** One message with its folder — what the body fetch needs before it can ask the server. */
export async function getMailMessage(id: string): Promise<MirrorMessage | undefined> {
  const row = await queryOne<RawMessageDetail>(
    `SELECT ${MESSAGE_COLUMNS}, m.mailbox_id, m.folder_id, f.path AS folder_path,
            m.cc_emails, m.body_text, m.body_html, m.deleted_from_folder_id
       FROM mail_messages m
       JOIN mail_folders f ON f.id = m.folder_id
      WHERE m.id = ?
      LIMIT 1`,
    [id]
  );

  if (!row) return undefined;

  return {
    ...toSummary(row),
    mailboxId: row.mailbox_id,
    folderId: row.folder_id,
    folderPath: row.folder_path,
    inReplyTo: row.in_reply_to,
    threadKey: row.thread_key,
    ccEmails: row.cc_emails,
    bodyText: row.body_text,
    bodyHtml: row.body_html,
    deletedFromFolderId: row.deleted_from_folder_id,
  };
}

/** The files a message carries. Inline parts are the pictures inside its own body. */
export async function listMailAttachments(messageId: string): Promise<MirrorAttachment[]> {
  const rows = await queryRows<{
    id: string;
    part_id: string;
    filename: string | null;
    content_type: string | null;
    size_bytes: number | null;
    is_inline: number;
    content_id: string | null;
  }>(
    `SELECT id, part_id, filename, content_type, size_bytes, is_inline, content_id
       FROM mail_attachments
      WHERE mail_message_id = ?
      ORDER BY is_inline, filename`,
    [messageId]
  );

  return rows.map((row) => ({
    id: row.id,
    partId: row.part_id,
    filename: row.filename,
    contentType: row.content_type,
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    isInline: Boolean(row.is_inline),
    contentId: row.content_id,
  }));
}

/**
 * One attachment, with the message and the folder it has to be downloaded from.
 *
 * The part id alone is not enough to fetch anything: a body-part path is only meaningful inside
 * the folder and message it belongs to, so the download asks the database for all three and the
 * server is never told which account to read.
 */
export type AttachmentTarget = {
  id: string;
  /** The message the part belongs to: a forward may only carry its own source's files. */
  messageId: string;
  /** The IMAP body-part path ('2.1'). */
  partId: string;
  filename: string | null;
  contentType: string | null;
  isInline: boolean;
  mailboxId: string;
  uid: number;
  folderPath: string;
};

export async function mailAttachmentTarget(id: string): Promise<AttachmentTarget | undefined> {
  const row = await queryOne<{
    id: string;
    mail_message_id: string;
    part_id: string;
    filename: string | null;
    content_type: string | null;
    is_inline: number;
    mailbox_id: string;
    uid: number;
    folder_path: string;
  }>(
    `SELECT a.id, a.mail_message_id, a.part_id, a.filename, a.content_type, a.is_inline,
            m.mailbox_id, m.uid, f.path AS folder_path
       FROM mail_attachments a
       JOIN mail_messages m ON m.id = a.mail_message_id
       JOIN mail_folders f ON f.id = m.folder_id
      WHERE a.id = ?
      LIMIT 1`,
    [id]
  );

  if (!row) return undefined;

  return {
    id: row.id,
    messageId: row.mail_message_id,
    partId: row.part_id,
    filename: row.filename,
    contentType: row.content_type,
    isInline: Boolean(row.is_inline),
    mailboxId: row.mailbox_id,
    uid: Number(row.uid),
    folderPath: row.folder_path,
  };
}

/**
 * Stores a downloaded body, so the next open is a database read instead of a round trip.
 *
 * `body_fetched_at` is written even when both halves came back empty: a message that is only
 * an attachment has no body, and downloading it again on every open would be a cost with no
 * answer at the end of it.
 */
export async function saveMailBody(
  id: string,
  body: { text: string | null; html: string | null }
): Promise<void> {
  const now = new Date();
  await run(
    `UPDATE mail_messages
        SET body_text = ?, body_html = ?, body_fetched_at = ?, updated_at = ?
      WHERE id = ?`,
    [body.text, body.html, now, now, id]
  );
}

/* ------------------------------------------------------------------------------------------
 * Writing a message this app sent
 * ------------------------------------------------------------------------------------------ */

/**
 * The mirrored Sent folder of one mailbox: where a copy of sent mail belongs.
 *
 * A row is preferred to the mailbox's stored `sent_folder` string because the insert that
 * follows needs the folder's *id* anyway, and because the sync has already resolved the
 * folder properly: `special_use = 'sent'` is what the server itself calls it, while
 * `sent_folder` is a name this app guessed. Null means the folder has never been mirrored,
 * in which case a copy can still be filed over IMAP but no row can point at it.
 */
export async function sentFolderFor(
  mailboxId: string
): Promise<{ id: string; path: string } | null> {
  const row = await queryOne<{ id: string; path: string }>(
    `SELECT id, path FROM mail_folders
      WHERE mailbox_id = ? AND special_use = 'sent'
      LIMIT 1`,
    [mailboxId]
  );

  return row ?? null;
}

/**
 * Stores the copy of a message this app just sent, under the UID the server gave it.
 *
 * The row is written after the `APPEND` and after the message was fetched back, never
 * before: a row that claimed a copy exists when the server never filed one would be a lie the
 * next sync could not correct, whereas a filed copy with no row is picked up by the next sync
 * on its own. That ordering is why this function takes a fully mapped `MirroredMessage`
 * instead of the fields it sent — the envelope and the part list come from the server's own
 * answer, so the copy here and the copy Outlook shows cannot drift apart.
 *
 * The body is stored with `body_fetched_at` set, because there is nothing left to download:
 * these are the words that were just composed. Without it the reader would open the message,
 * find an empty body cache, and ask the server for a body it already has.
 */
export async function saveSentMessage(input: {
  mailboxId: string;
  /** The mirrored Sent folder, from `sentFolderFor`. */
  folderId: string;
  message: MirroredMessage;
  body: { text: string | null; html: string | null };
}): Promise<string | null> {
  const now = new Date();
  const [row] = messageInsertRows({
    mailboxId: input.mailboxId,
    folderId: input.folderId,
    messages: [input.message],
    now,
  });

  await run(messageUpsertSql(1), messageUpsertParams([row]));

  // The upsert keeps the id of a row that was already there, so the id is read back rather
  // than assumed. A row that cannot be found at this point means the insert did not land, and
  // the caller reports the copy as stored-but-unmirrored.
  const found = await queryOne<{ uid: number; id: string }>(
    messageIdsByUidSql(1),
    [input.folderId, input.message.uid]
  );
  if (!found) return null;

  if (input.body.text !== null || input.body.html !== null) {
    await run(
      `UPDATE mail_messages
          SET body_text = ?, body_html = ?, body_fetched_at = ?, updated_at = ?
        WHERE id = ?`,
      [input.body.text, input.body.html, now, now, found.id]
    );
  }

  if (input.message.attachments.length > 0) {
    const attachments = attachmentInsertRows({
      messageId: found.id,
      attachments: input.message.attachments,
      now,
    });
    await run(attachmentUpsertSql(attachments.length), attachmentUpsertParams(attachments));
  }

  return found.id;
}

/* ------------------------------------------------------------------------------------------
 * Which customer a message belongs to
 * ------------------------------------------------------------------------------------------ */

/**
 * Records the customer and contact a message belongs to, when the application knows.
 *
 * The batch linker in `lib/exchange/mail-mirror-sql` guesses from the addresses, which is right
 * almost always and is never wrong in a way anybody notices: a customer's Emails tab lists what
 * appeared between them and us, whoever in the office pressed Send. An email sent *from a quote*
 * knows more than that — the quote names the contact it is addressed to — so the send path records
 * that answer here, and the guesser skips the row afterwards (`customer_id IS NULL`).
 *
 * `linked_by` is the person who pressed Send, not a foreign key the mail server knows anything
 * about: it is what makes a message's presence on a customer's tab explainable six months later.
 *
 * `onlyIfUnlinked` is what makes this safe to call *after* the sync has had the same idea: the
 * statement then refuses a row that already has a customer, so the answer recorded here can never
 * pull a message off the tab it was linked to. An unlinked row is linked either way, which is the
 * case every send is in — the copy was inserted a moment ago by `saveSentMessage`.
 */
export async function linkMailMessage(input: {
  id: string;
  customerId: string;
  /** The quote's contact, when it has one. The customer alone is enough for the tab. */
  contactId: string | null;
  /** The user whose send produced this message. */
  linkedBy: string;
  /** Leave a message that already has a customer exactly as it is. */
  onlyIfUnlinked?: boolean;
}): Promise<boolean> {
  const now = new Date();

  const result = await run(
    `UPDATE mail_messages
        SET customer_id = ?, contact_id = ?, linked_by = ?, linked_at = ?, updated_at = ?
      WHERE id = ?${input.onlyIfUnlinked ? '\n        AND customer_id IS NULL' : ''}`,
    [input.customerId, input.contactId, input.linkedBy, now, now, input.id]
  );

  return result.affectedRows > 0;
}

/* ------------------------------------------------------------------------------------------
 * Deleting, and putting it back
 * ------------------------------------------------------------------------------------------ */

/**
 * The three writes behind Delete and Restore.
 *
 * They are deliberately dumb: each one records an outcome the action has already achieved on
 * the server, and none of them decides anything. The `MOVE` happens first (`lib/mail-actions`),
 * because a row that claims a message is in Deleted Items when the server never moved it would
 * be a lie that outlives the request — whereas a successful `MOVE` followed by a failed write
 * is self-healing: the next sync sees the message in its new folder and inserts it there.
 */

/**
 * Records that a message now sits in the trash folder, under the UID the server gave it.
 *
 * The row keeps its id, so its attachments and any body already downloaded come with it:
 * restoring is a `MOVE` back and nothing else, and the rest of the message never has to be
 * fetched again.
 */
export async function holdMailMessage(input: {
  id: string;
  trashFolderId: string;
  trashUid: number;
  /** The folder the message was moved out of, so restoring knows where "back" is. */
  fromFolderId: string;
  /** The user who deleted it. Kept because a shared mailbox's Deleted Items is anonymous. */
  deletedBy: string;
}): Promise<void> {
  const now = new Date();
  await run(
    `UPDATE mail_messages
        SET folder_id = ?, uid = ?, deleted_at = ?, deleted_from_folder_id = ?,
            deleted_by = ?, updated_at = ?
      WHERE id = ?`,
    [input.trashFolderId, input.trashUid, now, input.fromFolderId, input.deletedBy, now, input.id]
  );
}

/** Puts a held message back: the folder and UID it had, and no trace of the deletion. */
export async function restoreMailMessage(input: {
  id: string;
  folderId: string;
  uid: number;
}): Promise<void> {
  await run(
    `UPDATE mail_messages
        SET folder_id = ?, uid = ?, deleted_at = NULL, deleted_from_folder_id = NULL,
            deleted_by = NULL, updated_at = ?
      WHERE id = ?`,
    [input.folderId, input.uid, new Date(), input.id]
  );
}

/**
 * Drops a row the mirror can no longer place.
 *
 * Used when the server moved a message but would not say where to — an older server without
 * UIDPLUS, or a copy whose Message-ID could not be found in the destination. The message itself
 * is untouched; the next sync re-reads it from its new folder with a fresh UID, so the cost of
 * this path is a re-download of one envelope, not a lost message.
 */
export async function forgetMailMessage(id: string): Promise<void> {
  await run('DELETE FROM mail_attachments WHERE mail_message_id = ?', [id]);
  await run('DELETE FROM mail_messages WHERE id = ?', [id]);
}

/* ------------------------------------------------------------------------------------------
 * The read flag
 * ------------------------------------------------------------------------------------------ */

/**
 * The two writes behind "opening a message marks it read" and "mark it unread again".
 *
 * Dumb in the same way the rest of this module is: the `\Seen` flag is set (or cleared) on the
 * server first, in `lib/mail-read`, and these only record what the server now holds. The folder is
 * recounted here rather than by the caller because the rail's badge is a `COUNT(*)` of
 * `is_seen = 0` over this table — without it the dot would leave the row while the badge kept its
 * old total. `FOLDER_UNREAD` is the same statement the sync runs after a folder, so the two paths
 * cannot disagree about what a count means.
 *
 * `AND is_seen = <the opposite>` is what makes a double submit harmless: the second write changes
 * no row, and the recount runs anyway because running it twice costs one indexed count.
 */
export async function markMailMessageSeen(input: { id: string; folderId: string }): Promise<void> {
  await setMailMessageSeen(input, 1);
}

/** The same write in the other direction: the row is unread again, and its folder knows. */
export async function markMailMessageUnseen(input: { id: string; folderId: string }): Promise<void> {
  await setMailMessageSeen(input, 0);
}

async function setMailMessageSeen(
  input: { id: string; folderId: string },
  seen: 0 | 1
): Promise<void> {
  await run('UPDATE mail_messages SET is_seen = ?, updated_at = ? WHERE id = ? AND is_seen = ?', [
    seen,
    new Date(),
    input.id,
    seen === 1 ? 0 : 1,
  ]);
  await run(FOLDER_UNREAD, [input.folderId]);
}
