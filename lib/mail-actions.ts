'use server';

/**
 * Delete, Restore and Mark as unread — the three things this application asks a mail server to
 * *change* about one message.
 *
 * Two of them are the same operation in opposite directions: an IMAP `MOVE` of one message between
 * two folders, followed by the database write that records where it went. Nothing is ever expunged.
 * That is the whole design, and it is why Delete is safe to put on a hover: the worst outcome is
 * a message in Deleted Items, which is where a mail client would have put it anyway.
 *
 * The third changes no folder at all and only a flag: `markUnreadMailAction` clears `\Seen` on the
 * server and recounts the folder, so a message that was read by mistake goes back to being one to
 * come back to. Its mirror image — setting `\Seen` when a message is opened — has no action,
 * because it is not something anybody asks for: it happens on the page render itself, in
 * `lib/mail-read`, and this module owns the other direction of the same command.
 *
 * Sending is the fourth thing, and it is the one that leaves the building: `sendMailAction` hands
 * a composed message to `lib/mail-send`, which delivers it over SMTP and files the copy in Sent
 * Items. See that module for why the two halves are separate protocols.
 *
 * WHY MOVE AND NOT COPY-AND-STORE
 *
 * `MOVE` is one command, and with UIDPLUS — which this server advertises — it answers with the
 * UID the message was given in its new folder. That answer is the difference between a mirror
 * that stays in step and one that has to guess: the row is rewritten with the new folder and UID
 * and the message is immediately addressable where it now lives.
 *
 * WHY THE SERVER GOES FIRST
 *
 * A row that says "in Deleted Items" when the server never moved anything is a lie that outlives
 * the request. The reverse — a successful `MOVE` and a failed write — is self-healing, because
 * the next sync reads the message from its new folder and inserts it there. So the order below
 * is fixed: move, then record. Flags follow the same rule and for a sharper reason: the sync
 * re-upserts `is_seen` from the server's own flags, so a row written before the `STORE` would be
 * reverted by the next run. Store the flag, then record it.
 *
 * Everything that can go wrong ends in a redirect with a short code (`?notice=`) that the page
 * turns into a sentence in `role="alert"`. The code is never free text, so a URL cannot put
 * words on the screen; and the redirect target is rebuilt from the form's own hidden fields, so
 * there is no open redirect either.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { verifySession } from '@/lib/auth/dal';
import { mailboxCredentials } from '@/lib/data/exchange-mailboxes';
import {
  findMailFolder,
  forgetMailMessage,
  getMailMessage,
  holdMailMessage,
  listMailAttachments,
  listMirrorMailboxes,
  mailAttachmentTarget,
  mailboxSignature,
  restoreMailMessage,
  type AttachmentTarget,
  type MirrorMessage,
} from '@/lib/data/mail-mirror';
import { describeImapFailure, withImapClient } from '@/lib/exchange/imap-client';
import {
  bareAddress,
  composeSourceOf,
  entriesOf,
  isSignatureOnly,
  textAlternative,
  threadingFor,
} from '@/lib/mail-compose';
import { downloadAttachmentParts } from '@/lib/mail-attachment';
import {
  ATTACHMENT_ONE_MAX,
  ATTACHMENT_TOTAL_MAX,
  ATTACHMENTS_MAX,
  checkAttachmentBatch,
  safeFilename,
} from '@/lib/mail-attachment-rules';
import { cidResolver } from '@/lib/mail-cid';
import { inlineAttachmentIdOf } from '@/lib/mail-inline';
import { extractInlineImages } from '@/lib/mail-inline-images';
import { mailHref } from '@/lib/mail-links';
import { markMessageUnread } from '@/lib/mail-read';
import { sendMail, type OutgoingAttachment } from '@/lib/mail-send';
import { syncMailboxById } from '@/lib/mail-sync';
import { isHoldExpired } from '@/lib/mail-retention';

/**
 * What the form posted: the state of the screen the button was pressed on.
 *
 * Rebuilt from hidden inputs rather than from a `Referer` header, because the header is
 * attacker-controlled and this value is used to build a redirect.
 */
type Screen = {
  mailboxId: string;
  folderPath: string;
  page: number;
  search: string;
  /**
   * The message the button belonged to, so an action that leaves the message where it is can put
   * it back in the reading pane. Only `markUnreadMailAction` asks for that; a `MOVE` invalidates
   * the id it was given.
   */
  messageId: string;
};

function screenOf(formData: FormData): Screen {
  const page = Number.parseInt(String(formData.get('page') ?? ''), 10);
  return {
    mailboxId: String(formData.get('mailbox') ?? '').trim(),
    folderPath: String(formData.get('folder') ?? '').trim(),
    page: Number.isFinite(page) && page > 0 ? page : 1,
    // Long enough for any real search, short enough that a hand-written URL cannot make an
    // enormous redirect.
    search: String(formData.get('q') ?? '').slice(0, 120),
    messageId: String(formData.get('messageId') ?? '').trim().slice(0, 64),
  };
}

/**
 * Back to the mail screen with a notice.
 *
 * Closes the open message by default: after a delete its id is not where the reader left it, and
 * after a restore it belongs to another folder. `keep: 'open'` is for an action that changed
 * nothing about where the message is — clearing a read flag — and it reopens the same message, so
 * the pane somebody pressed the button in stays where it was.
 */
function backTo(
  screen: Screen,
  notice: string,
  detail?: string,
  keep: 'open' | 'closed' = 'closed'
): never {
  revalidatePath('/mail');

  const href = mailHref({
    mailboxId: screen.mailboxId,
    folderPath: screen.folderPath,
    search: screen.search,
    page: screen.page,
    messageId: keep === 'open' ? screen.messageId || undefined : undefined,
    notice,
  });

  // Only the server's own refusal is ever passed through, and only for `failed`: without it the
  // person who pressed Delete gets "nothing happened" and no way to find out why. It is rendered
  // as text, so it cannot bring markup with it.
  redirect(
    detail
      ? `${href}${href.includes('?') ? '&' : '?'}why=${encodeURIComponent(detail.slice(0, 200))}`
      : href
  );
}

/** One message the signed-in person may act on, with who they are, or why there is none. */
type LoadResult =
  | { ok: true; message: MirrorMessage; userId: string }
  | { ok: false; notice: string };

async function messageFor(formData: FormData): Promise<LoadResult> {
  const user = await verifySession();
  const id = String(formData.get('messageId') ?? '').trim();
  if (!id) return { ok: false, notice: 'gone' };

  const message = await getMailMessage(id);
  if (!message) return { ok: false, notice: 'gone' };

  // The same rule the page applies before it shows a mailbox: the id is in the form, and a form
  // is something a person can build.
  const mailboxes = await listMirrorMailboxes(user);
  if (!mailboxes.some((row) => row.id === message.mailboxId)) {
    return { ok: false, notice: 'forbidden' };
  }

  return { ok: true, message, userId: user.id };
}

/** An open connection, as `withImapClient` hands it to the work callback. */
type ImapSession = Parameters<Parameters<typeof withImapClient>[1]>[0];

/**
 * The UID a moved message has in its new folder, or `null` when the server would not say.
 *
 * Only reached on a server without UIDPLUS. `HEADER Message-ID` is the one identifier a message
 * carries with it, so it is what the destination is asked about; the highest match wins, since a
 * copy that appears twice is the newer one.
 */
async function uidByMessageId(
  client: ImapSession,
  path: string,
  messageId: string | null
): Promise<number | null> {
  if (!messageId) return null;

  const lock = await client.getMailboxLock(path);
  try {
    const found = await client.search({ header: { 'message-id': messageId } }, { uid: true });
    if (!Array.isArray(found) || found.length === 0) return null;
    return Math.max(...found);
  } catch {
    return null;
  } finally {
    lock.release();
  }
}

/** Moves one message between two folders and reports the UID it now has. */
async function moveMessage(input: {
  mailboxId: string;
  fromPath: string;
  toPath: string;
  uid: number;
  messageId: string | null;
}): Promise<{ ok: true; uid: number } | { ok: false; error: string }> {
  const credentials = await mailboxCredentials(input.mailboxId);
  if (!credentials.ok) return { ok: false, error: credentials.error };
  if (credentials.protocol !== 'imap') {
    return {
      ok: false,
      error:
        'This mailbox is still set up over EWS, which cannot be changed from here. Switch it to IMAP.',
    };
  }

  try {
    return await withImapClient(credentials.settings, async (client) => {
      const lock = await client.getMailboxLock(input.fromPath);
      let movedUid: number | undefined;

      try {
        // `uid: true` makes both ends of the command UIDs, which is what the mirror stores.
        const moved = await client.messageMove(String(input.uid), input.toPath, { uid: true });
        if (moved === false) {
          return {
            ok: false as const,
            error: `The server refused to move the message to ${input.toPath}.`,
          };
        }
        movedUid = moved.uidMap?.get(input.uid);
      } finally {
        lock.release();
      }

      if (movedUid !== undefined) return { ok: true as const, uid: movedUid };

      // No UIDPLUS, or a server that moved the message without answering where to. Ask the
      // destination rather than leaving a row pointing at a UID that no longer exists there.
      const found = await uidByMessageId(client, input.toPath, input.messageId);
      if (found !== null) return { ok: true as const, uid: found };

      return {
        ok: false as const,
        error: `The message was moved to ${input.toPath}, but the server did not say which message it is now.`,
      };
    });
  } catch (error) {
    return {
      ok: false,
      error: describeImapFailure(error, {
        host: credentials.settings.host,
        port: credentials.settings.port,
        secure: credentials.settings.secure,
      }).error,
    };
  }
}

/**
 * Delete: `MOVE` the message to Deleted Items and keep a pointer to it.
 *
 * The pointer is the row itself, rewritten to the trash folder's id and the UID the message was
 * given there, with `deleted_at` starting the 14-day hold. Nothing is copied and nothing is
 * destroyed — opening Deleted Items in Outlook shows the message exactly where this put it.
 */
export async function deleteMailAction(formData: FormData): Promise<void> {
  const screen = screenOf(formData);
  const loaded = await messageFor(formData);
  if (!loaded.ok) backTo(screen, loaded.notice);

  const { message, userId } = loaded;

  // Already deleted: pressing the button twice, or in two tabs, is not an error.
  if (message.deletedAt) backTo(screen, 'deleted');

  const trash = await findMailFolder(message.mailboxId, { specialUse: 'trash' });
  if (!trash) backTo(screen, 'no-trash');
  if (trash.id === message.folderId) backTo(screen, 'deleted');

  const moved = await moveMessage({
    mailboxId: message.mailboxId,
    fromPath: message.folderPath,
    toPath: trash.path,
    uid: message.uid,
    messageId: message.messageId,
  });

  if (!moved.ok) backTo(screen, 'failed', moved.error);

  try {
    await holdMailMessage({
      id: message.id,
      trashFolderId: trash.id,
      trashUid: moved.uid,
      fromFolderId: message.folderId,
      deletedBy: userId,
    });
  } catch {
    // The message is in Deleted Items and the row still says it is not. Dropping the row is the
    // honest repair: the next sync reads it from the trash folder and inserts it there, and the
    // pointer is a convenience, not the message.
    await forgetMailMessage(message.id).catch(() => undefined);
    backTo(screen, 'deleted-unrecorded');
  }

  backTo(screen, 'deleted');
}

/**
 * Restore: the same `MOVE`, back where it came from.
 *
 * `deleted_from_folder_id` is the whole reason this can be one command: the message returns to
 * the folder it was taken from, not to INBOX, and its position in that folder is whatever the
 * server gives it — which is what Outlook does for a message restored from its own bin.
 */
export async function restoreMailAction(formData: FormData): Promise<void> {
  const screen = screenOf(formData);
  const loaded = await messageFor(formData);
  if (!loaded.ok) backTo(screen, loaded.notice);

  const { message } = loaded;

  // Nothing to restore: it was never deleted here, or the row has already been tidied up.
  if (!message.deletedAt || !message.deletedFromFolderId) backTo(screen, 'gone');
  // The hold is a promise with an end date. Past it the pointer may be swept at any moment, so
  // the offer is withdrawn rather than raced.
  if (isHoldExpired(message.deletedAt)) backTo(screen, 'expired');

  const source = await findMailFolder(message.mailboxId, { id: message.deletedFromFolderId });
  if (!source) backTo(screen, 'no-source');

  const moved = await moveMessage({
    mailboxId: message.mailboxId,
    fromPath: message.folderPath,
    toPath: source.path,
    uid: message.uid,
    messageId: message.messageId,
  });

  if (!moved.ok) backTo(screen, 'failed', moved.error);

  try {
    await restoreMailMessage({ id: message.id, folderId: source.id, uid: moved.uid });
  } catch {
    await forgetMailMessage(message.id).catch(() => undefined);
    backTo(screen, 'restored-unrecorded');
  }

  backTo(screen, 'restored');
}

/**
 * Mark as unread: clear `\Seen` on the server and put the message back in the list's unread set.
 *
 * The order is the same as everywhere else in this file — `markMessageUnread` runs the `STORE`
 * first and only then writes the row and recounts the folder — so by the time this redirect is
 * followed, the dot is back on the row and the badge is back on the folder.
 *
 * The redirect keeps the message open, and says so twice: with `messageId`, and with the notice
 * code `unread`. The page reads that pair as "this open *is* the answer to the press" and does not
 * run its own mark-as-read on the render (`app/(dashboard)/mail/page.tsx`, `keepUnread`). Without
 * that exception the button would do nothing at all: the message would be marked unread here and
 * marked read again one render later, which is why the two directions cannot be built separately.
 */
export async function markUnreadMailAction(formData: FormData): Promise<void> {
  const screen = screenOf(formData);
  const loaded = await messageFor(formData);
  if (!loaded.ok) backTo(screen, loaded.notice);

  const { message } = loaded;

  // Already unread: pressing the button twice, or in two tabs, is not an error.
  if (!message.isSeen) backTo(screen, 'unread', undefined, 'open');

  const result = await markMessageUnread(message);
  // A refusal changed nothing, so the pane stays open to say why rather than closing on the
  // message the person was trying to put back.
  if (!result.ok) backTo(screen, 'flag-failed', result.error, 'open');

  backTo(screen, 'unread', undefined, 'open');
}

/* ------------------------------------------------------------------------------------------
 * Syncing
 * ------------------------------------------------------------------------------------------ */

/**
 * **Sync now**: ask the mailbox for whatever has arrived since the last run.
 *
 * The same `syncMailbox()` the CLI and the schedule use, so this button cannot disagree with
 * either of them. It covers INBOX, Sent and Drafts, plus the folder on screen — pressing it while
 * reading Archive should refresh Archive.
 *
 * A run that fails comes back with the server's own sentence in `why`, because "nothing happened"
 * with no reason is the one answer that leaves somebody unable to act.
 */
export async function syncMailAction(formData: FormData): Promise<void> {
  await verifySession();

  const screen = screenOf(formData);
  if (!screen.mailboxId) backTo(screen, 'sync-failed', 'No mailbox was named.');

  const result = await syncMailboxById(screen.mailboxId, {
    alsoFolder: screen.folderPath || undefined,
  });

  if (!result.ok) {
    backTo(screen, 'sync-failed', result.problems[0] ?? 'The mailbox did not answer.');
  }

  backTo(screen, 'synced');
}

/* ------------------------------------------------------------------------------------------
 * Sending
 * ------------------------------------------------------------------------------------------ */

/** What the compose window gets back: one sentence, or two when the copy was not filed. */
export type ComposeState = { error: string | null; note: string | null };

/** Kept under the `mediumtext` the mirror stores (16 MB) and the reader will render. */
const BODY_MAX = 1_000_000;

/**
 * The files that came with the form, read into memory, plus the pictures lifted from the body.
 *
 * The ceilings and their sentences belong to `lib/mail-attachment-rules`, which the compose window
 * also loads: it refuses an oversized file before the upload starts, and this refuses it again
 * because a form can be posted without the window. Both must say the same thing.
 */
async function readAttachments(
  formData: FormData,
  pictures: OutgoingAttachment[]
): Promise<{ ok: true; files: OutgoingAttachment[] } | { ok: false; error: string }> {
  // A file input with nothing chosen still submits an empty File, so both halves are checked.
  const posted = formData
    .getAll('attachments')
    .filter((entry): entry is File => entry instanceof File && entry.size > 0);

  /**
   * The pictures count against the same ceiling as the files: the server weighs the finished
   * message, not the two lists. Theirs is checked on its own first, because when they are the
   * reason, "remove one, or send it as a file instead" is the advice that helps — a lifted picture
   * has no row in the attachment field to remove.
   */
  const pictureBytes = pictures.reduce((sum, picture) => sum + picture.content.byteLength, 0);
  if (pictureBytes > ATTACHMENT_TOTAL_MAX) return { ok: false, error: PICTURES_TOO_HEAVY };

  const verdict = checkAttachmentBatch([
    ...pictures.map((picture) => ({ name: picture.filename, size: picture.content.byteLength })),
    ...posted.map((file) => ({ name: file.name, size: file.size })),
  ]);
  if (!verdict.ok) return verdict;

  const files: OutgoingAttachment[] = [...pictures];

  // Everything is weighed above, before a byte is read: a list that is going to be refused must
  // not first be buffered into memory.
  for (const file of posted) {
    files.push({
      filename: safeFilename(file.name),
      contentType: file.type || 'application/octet-stream',
      content: Buffer.from(await file.arrayBuffer()),
    });
  }

  return { ok: true, files };
}

const PICTURES_TOO_HEAVY =
  'The pictures inside the message add up to more than the 25 MB one message may carry. Remove ' +
  'one, or send it as a file instead.';

/**
 * The files a forward was told to carry along.
 *
 * Each id is checked twice before a byte is read: the part must belong to the message being
 * forwarded (so a crafted form cannot pull an attachment out of somebody else's message) and the
 * message must be in the mailbox the new one is being sent from. Only then is the server asked
 * for the bytes, which is the expensive half.
 */
async function readOriginalAttachments(
  formData: FormData,
  source: MirrorMessage | undefined,
  mailboxId: string
): Promise<{ ok: true; files: OutgoingAttachment[] } | { ok: false; error: string }> {
  const ids = formData
    .getAll('originalAttachment')
    .map((entry) => String(entry).trim())
    .filter(Boolean);

  if (ids.length === 0) return { ok: true, files: [] };
  if (!source) {
    return {
      ok: false,
      error: 'The message this forward came from is no longer in the mirror, so its files cannot be carried.',
    };
  }

  const files: OutgoingAttachment[] = [];

  // The ownership check is a database read; the bytes are not. Every id is vetted first so the one
  // connection that follows carries only parts this message may have.
  const accepted: AttachmentTarget[] = [];

  for (const id of ids.slice(0, ATTACHMENTS_MAX)) {
    const target = await mailAttachmentTarget(id);
    if (!target || target.messageId !== source.id || target.mailboxId !== mailboxId) continue;
    accepted.push(target);
  }

  const parts = await downloadAttachmentParts(
    accepted.map((target) => ({
      mailboxId,
      folderPath: target.folderPath,
      uid: target.uid,
      partId: target.partId,
    }))
  );

  for (const [index, target] of accepted.entries()) {
    const part = parts[index];

    if (!part?.ok) {
      return {
        ok: false,
        error: `"${target.filename ?? 'One of the original files'}" could not be read from the server: ${
          part?.error ?? 'the server sent nothing for it'
        }`,
      };
    }

    files.push({
      filename: safeFilename(target.filename ?? `part-${target.partId}`),
      contentType: target.contentType ?? 'application/octet-stream',
      content: part.bytes,
    });
  }

  return { ok: true, files };
}

/** One `<img …>` tag, and the `src` inside one, in whichever of the three quoting styles it uses. */
const IMAGE_TAG = /<img\b[^>]*>/gi;
const IMAGE_SRC = /(\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/**
 * The pictures a reply or a forward quotes, carried into the new message.
 *
 * A quote is the original body, so its pictures were written as `<img src="cid:…">` — a reference
 * that means something only inside the message they arrived in. The compose window shows them
 * through the attachment route instead (`lib/mail-compose`), which is why the markup it posts holds
 * `/api/mail/attachments/<id>?inline=1&…`: a URL only this installation can serve. A recipient has
 * neither the cookie nor the token, and a `cid:` they cannot resolve is a broken picture, so each
 * reference this message can carry becomes a real part again, with the Content-ID the original
 * used, and its `src` goes back to `cid:` — the one spelling every mail client draws.
 *
 * The checks are the ones the forward path makes: the part must belong to the message being
 * answered and that message must be in the mailbox this one is sent from, so a URL typed into the
 * body by hand cannot pull bytes out of anybody else's mail. A picture whose bytes cannot be read,
 * or that no longer fits in the message's budget, is taken out of the quote rather than sent as a
 * link nobody can open.
 *
 * `budget` is what is left after the files somebody chose by hand: quoted pictures give way, since
 * a reply that will not send because a signature carries nine images is not a failure the person
 * writing it can do anything about.
 */
async function liftQuotedInlineImages(
  html: string,
  source: MirrorMessage | undefined,
  mailboxId: string,
  budget: { slots: number; bytes: number }
): Promise<{ html: string; files: OutgoingAttachment[] }> {
  if (!source || !/cid:|\/api\/mail\/attachments\//i.test(html)) return { html, files: [] };

  const rows = (await listMailAttachments(source.id)).filter(
    (row) => row.isInline && Boolean(row.contentId?.trim())
  );
  if (rows.length === 0) return { html, files: [] };

  const byId = new Map(rows.map((row) => [row.id, row]));
  /** A raw `cid:` spelling → the attachment id it names, for a body that was never rewritten. */
  const byContentId = cidResolver(
    rows.map((row) => ({ contentId: row.contentId ?? '', value: row.id }))
  );

  /** The part a tag points at, or null when it points at something that is not one of these. */
  const idOf = (tag: string): string | null => {
    const src = IMAGE_SRC.exec(tag);
    const value = (src?.[2] ?? src?.[3] ?? src?.[4] ?? '').trim();
    if (!value) return null;
    return /^cid:/i.test(value) ? byContentId(value.slice(4)) : inlineAttachmentIdOf(value);
  };

  const wanted: string[] = [];
  for (const tag of html.match(IMAGE_TAG) ?? []) {
    const id = idOf(tag);
    if (id && byId.has(id) && !wanted.includes(id)) wanted.push(id);
  }

  if (wanted.length === 0) return { html, files: [] };

  // The row's own size is checked before anything is downloaded: a part the mirror says is 30 MB
  // is not worth a round trip to find out it does not fit.
  const eligible = wanted.slice(0, Math.max(0, budget.slots)).flatMap((id) => {
    const row = byId.get(id);
    if (!row || (row.sizeBytes ?? 0) > ATTACHMENT_ONE_MAX) return [];
    return [row];
  });

  const targets = await Promise.all(eligible.map((row) => mailAttachmentTarget(row.id)));
  const accepted = eligible.flatMap((row, index) => {
    const target = targets[index];
    if (!target || target.messageId !== source.id || target.mailboxId !== mailboxId) return [];
    return [{ row, target }];
  });

  const parts = await downloadAttachmentParts(
    accepted.map(({ target }) => ({
      mailboxId,
      folderPath: target.folderPath,
      uid: target.uid,
      partId: target.partId,
    }))
  );

  const files: OutgoingAttachment[] = [];
  /** Attachment id → the bare Content-ID the new part carries, for the second pass. */
  const carried = new Map<string, string>();
  let remaining = Math.max(0, budget.bytes);

  for (const [index, { row, target }] of accepted.entries()) {
    const part = parts[index];
    if (!part?.ok) continue;
    if (part.bytes.byteLength > ATTACHMENT_ONE_MAX || part.bytes.byteLength > remaining) continue;

    // The same Content-ID the original carried, minus its brackets — that is the spelling a `src`
    // uses, and the one nodemailer writes back inside `Content-ID: <>`.
    const contentId = (row.contentId ?? '').trim().replace(/^</, '').replace(/>$/, '');
    const bare = contentId.replace(/["'<>\s]/g, '');
    if (!bare) continue;

    remaining -= part.bytes.byteLength;
    carried.set(row.id, bare);
    files.push({
      filename: safeFilename(row.filename ?? `part-${target.partId}`),
      contentType: row.contentType ?? 'application/octet-stream',
      content: part.bytes,
      cid: bare,
    });
  }

  const rewritten = html.replace(IMAGE_TAG, (tag) => {
    const id = idOf(tag);
    if (!id) return tag;

    const contentId = carried.get(id);
    if (!contentId) {
      // One of this message's own pictures that could not be carried. A link only this
      // installation can open would reach the recipient as a broken image, so it leaves the quote.
      return byId.has(id) ? '' : tag;
    }

    return tag.replace(IMAGE_SRC, (_attribute, lead: string) => `${lead}"cid:${contentId}"`);
  });

  return { html: rewritten, files };
}


/**
 * Sends the message the compose window holds.
 *
 * A failure returns a sentence instead of redirecting, which is the one place in this file that
 * does. The reason is the draft: a redirect would throw away everything somebody typed, and the
 * most likely failures — a mistyped recipient, a file that is too large, an SMTP refusal — are
 * exactly the ones worth fixing in the window that caused them. React keeps the fields as they
 * were posted, so the message comes back intact with the reason above it.
 *
 * A success redirects to Sent Items with the new copy open. That is the proof the message went:
 * the row was written from the server's own answer after the `APPEND`, so what appears on screen
 * is the copy the server holds, not an assumption that one exists.
 */
export async function sendMailAction(
  _previous: ComposeState,
  formData: FormData
): Promise<ComposeState> {
  const refuse = (error: string): ComposeState => ({ error, note: null });

  const user = await verifySession();
  const screen = screenOf(formData);
  if (!screen.mailboxId) return refuse('No mailbox was named, so there is nothing to send from.');

  const mailboxes = await listMirrorMailboxes(user);
  if (!mailboxes.some((row) => row.id === screen.mailboxId)) {
    return refuse('That mailbox is not one you can send from.');
  }

  const to = entriesOf(String(formData.get('to') ?? ''));
  const cc = entriesOf(String(formData.get('cc') ?? ''));
  const bcc = entriesOf(String(formData.get('bcc') ?? ''));
  const everyone = [...to, ...cc, ...bcc];

  if (everyone.length === 0) return refuse('A message needs at least one recipient.');
  if (everyone.length > 100) return refuse('That is more than 100 recipients, and this screen will not send to that many.');

  const notAddresses = everyone.filter((entry) => bareAddress(entry) === null);
  if (notAddresses.length > 0) {
    return refuse(`This is not an email address: ${notAddresses.slice(0, 3).join(', ')}.`);
  }

  // A newline in a Subject would let a browser split the header, so it is flattened first.
  const subject = String(formData.get('subject') ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 300);

  // Pasted pictures leave the markup here: each becomes a real part with a Content-ID, which is
  // the only form a mail client is guaranteed to draw (`lib/mail-inline-images`).
  const lifted = extractInlineImages(String(formData.get('html') ?? '').slice(0, BODY_MAX));
  const drafted = lifted.html.slice(0, BODY_MAX);

  if (lifted.oversized) {
    return refuse(
      'One of the pictures pasted into the message is larger than 5 MB, which is more than an ' +
        'inline picture may be. Attach it as a file instead.'
    );
  }

  // Which message this answers, and therefore whose pictures the quote may carry. Worked out
  // before the markup is examined, because a quoted picture is a part of that message — and only
  // a message in the mailbox this one is sent from.
  const mode = String(formData.get('mode') ?? 'new');
  const sourceId = String(formData.get('sourceMessageId') ?? '').trim();
  const source = sourceId ? await getMailMessage(sourceId) : undefined;
  const answering = source && source.mailboxId === screen.mailboxId ? source : undefined;

  const attached = await readAttachments(
    formData,
    lifted.images.map((image) => ({
      filename: image.filename,
      contentType: image.contentType,
      content: Buffer.from(image.base64, 'base64'),
      cid: image.cid,
    }))
  );
  if (!attached.ok) return refuse(attached.error);

  // Threading, only for a reply. A forward starts a conversation of its own, and a message whose
  // source belongs to another mailbox gets no headers at all rather than headers about a stranger.
  const threading =
    (mode === 'reply' || mode === 'reply-all') && answering
      ? threadingFor(composeSourceOf(answering))
      : { inReplyTo: null, references: [] };

  const carried = await readOriginalAttachments(formData, source, screen.mailboxId);
  if (!carried.ok) return refuse(carried.error);

  // The pictures the quote shows leave the markup here too, as parts carrying the Content-IDs the
  // original used. They take what is left of the message's part count and size, so a reply that
  // quotes a decorated signature still sends.
  const quoted = await liftQuotedInlineImages(drafted, answering, screen.mailboxId, {
    slots: ATTACHMENTS_MAX - attached.files.length - carried.files.length,
    bytes:
      ATTACHMENT_TOTAL_MAX -
      [...attached.files, ...carried.files].reduce((sum, file) => sum + file.content.byteLength, 0),
  });

  const html = quoted.html.slice(0, BODY_MAX);
  const text = textAlternative(html);

  // A compose window opens with the mailbox's signature already in the body, so the old test —
  // "is there any text?" — would now send a window nobody typed in. The template is read here
  // rather than posted with the form, and resolved for the same sender the compose window resolved
  // it for (`MailComposer`), so what the body is judged against is exactly what the window opened
  // with: an untouched window sends nothing, and a window whose signature a person edited sends.
  const written =
    text.trim() !== '' &&
    !isSignatureOnly(
      text,
      await mailboxSignature(screen.mailboxId, {
        firstName: user.firstName,
        lastName: user.lastName,
        jobTitle: user.jobTitle,
      })
    );

  if (!written && attached.files.length === 0) {
    return refuse('There is nothing to send yet: write a message or attach a file.');
  }

  const files = [...attached.files, ...quoted.files, ...carried.files];
  if (files.length > ATTACHMENTS_MAX) {
    return refuse(`That is ${files.length} parts; one message may carry ${ATTACHMENTS_MAX}.`);
  }

  const carriedBytes = files.reduce((sum, file) => sum + file.content.byteLength, 0);
  if (carriedBytes > ATTACHMENT_TOTAL_MAX) {
    return refuse(
      'The message and the files it carries add up to more than the 25 MB one message may take.'
    );
  }

  // Who the copy is filed under, when the window was opened from a record. Both fields are hidden
  // inputs the composer writes, so they can only steer which tab the copy appears on — they cannot
  // change who it was sent to, and a wrong one costs a misplaced row rather than a lost message.
  const customerId = String(formData.get('customerId') ?? '').trim();
  const contactId = String(formData.get('contactId') ?? '').trim();

  const result = await sendMail({
    mailboxId: screen.mailboxId,
    to,
    cc,
    bcc,
    subject,
    text,
    html,
    inReplyTo: threading.inReplyTo,
    references: threading.references,
    attachments: files,
    linkedBy: user.id,
    customerId: customerId || null,
    contactId: contactId || null,
  });

  if (!result.ok) return refuse(result.error);

  revalidatePath('/mail');

  // Back to the folder the message was written from, and not to the copy in Sent Items. That is
  // what a mail client does, and on a phone it is also the only answer that makes sense: the
  // compose window covered the list, so the list it uncovers has to be the one it was opened from.
  // A window opened without a folder (a bare `/mail`) names none, and the copy in Sent Items —
  // which the send reports — is then the only place the message is known to be; `mailHref` drops
  // the empty string, so an unknown folder is simply left out and the screen falls back to the
  // mailbox's own inbox.
  //
  // `messageId` is deliberately absent: it named the message being answered, which is not where
  // this lands, and the reading pane would otherwise open over a screen that has just been told
  // *Sent* — the notice is the thing to read. Dropping it is what the delete and restore actions
  // do for the same reason.
  const href = mailHref({
    mailboxId: screen.mailboxId,
    folderPath: screen.folderPath || result.sentFolder || undefined,
    page: screen.page,
    search: screen.search,
    notice: result.note ? 'sent-unfiled' : 'sent',
  });

  // The note is the one thing that may have gone wrong after the message was accepted, and it is
  // only ever this module's own sentence — never anything a server said, which is why it travels
  // through the same `why` the delete action uses.
  redirect(
    result.note
      ? `${href}${href.includes('?') ? '&' : '?'}why=${encodeURIComponent(result.note.slice(0, 400))}`
      : href
  );
}

