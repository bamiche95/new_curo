import type { Metadata } from 'next';
import Link from 'next/link';
import { SquarePen } from 'lucide-react';

import { MailFolderDrawer } from '@/components/mail/mail-folder-drawer';
import { MailFolderRail } from '@/components/mail/mail-folder-rail';
import { MailComposer } from '@/components/mail/mail-composer';
import { MailMessageList } from '@/components/mail/mail-message-list';
import { MailReader } from '@/components/mail/mail-reader';
import { verifySession } from '@/lib/auth/dal';
import {
  getMailMessage,
  listMailAttachments,
  listMailFolders,
  listMailMessages,
  listMirrorMailboxes,
} from '@/lib/data/mail-mirror';
import { ensureMessageBody } from '@/lib/exchange/mail-body';
import { formatDateTime, formatNumber } from '@/lib/format';
import { folderNeedsSync, syncFolderForView, syncMailboxById } from '@/lib/mail-sync';
import { isComposeMode } from '@/lib/mail-compose';
import { mailHref } from '@/lib/mail-links';
import { markMessageRead } from '@/lib/mail-read';
import { HOLD_SENTENCE, TRASH_HOLD_DAYS } from '@/lib/mail-retention';

export const metadata: Metadata = {
  title: 'Mail',
};

type RawParams = Record<string, string | string[] | undefined>;

function single(params: RawParams, key: string): string {
  const value = params[key];
  return typeof value === 'string' ? value : '';
}

/** A record id, as the ids in this application are written — anything else is not one. */
const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `?customer=`/`?contact=`, when they name a row.
 *
 * They decide nothing on this page except which hidden inputs the compose window carries, so a
 * value that is not an id is simply dropped: the window still opens, and the send path falls back
 * to working the customer out from the recipients.
 */
function recordId(params: RawParams, key: string): string | null {
  const id = single(params, key).trim();
  return RECORD_ID.test(id) ? id : null;
}

/**
 * The sentences the two actions redirect back with.
 *
 * A code in the URL and the words here, rather than text in the URL: the page owns what is said,
 * so a crafted link cannot put a sentence of its own on the screen — and every state the actions
 * can reach has wording written for it.
 */
const NOTICES: Record<string, { tone: 'done' | 'trouble'; text: string }> = {
  deleted: { tone: 'done', text: `Moved to Deleted Items. ${HOLD_SENTENCE}` },
  restored: { tone: 'done', text: 'Restored to the folder it was deleted from.' },
  unread: {
    tone: 'done',
    text: 'Marked unread. It shows with a dot in the list, and counts on its folder again, until it is next opened.',
  },
  gone: { tone: 'trouble', text: 'That message is no longer in the mirror, so there is nothing to act on. The next sync will re-read the folder.' },
  expired: {
    tone: 'trouble',
    text: `That message was deleted more than ${TRASH_HOLD_DAYS} days ago, so this screen no longer offers it back. It is still in Deleted Items in Outlook until that folder is emptied.`,
  },
  'no-trash': {
    tone: 'trouble',
    text: 'This mailbox reports no Deleted Items folder, so there is nowhere to move a deleted message. Add the folder in Outlook and sync again.',
  },
  'no-source': {
    tone: 'trouble',
    text: 'The folder that message was deleted from no longer exists, so there is nowhere to put it back. Restore it in Outlook instead.',
  },
  'deleted-unrecorded': {
    tone: 'trouble',
    text: 'The message was moved to Deleted Items, but the CRM could not record where it went. The next sync will pick it up from there.',
  },
  'restored-unrecorded': {
    tone: 'trouble',
    text: 'The message was moved back, but the CRM could not record where to. The next sync will pick it up from its folder.',
  },
  failed: { tone: 'trouble', text: 'The mail server did not move the message, so nothing was changed.' },
  'flag-failed': {
    tone: 'trouble',
    text: 'The mail server did not change the read flag, so the message is exactly as it was and nothing here was changed.',
  },
  forbidden: { tone: 'trouble', text: 'That message is in a mailbox you cannot open.' },
  sent: { tone: 'done', text: 'Message sent. The copy in Sent Items is the one the server filed.' },
  'sent-unfiled': {
    tone: 'trouble',
    text: 'The message was sent, but the copy in Sent Items is not where this screen can show it. What happened is below; the message itself reached its recipients.',
  },
  synced: {
    tone: 'done',
    text: 'Synced. Everything the server had for this folder, plus Inbox, Sent Items and Drafts, is in the CRM now.',
  },
  'sync-failed': {
    tone: 'trouble',
    text: 'The mailbox could not be read, so nothing was synced. The reason is below.',
  },
};

/**
 * The mailbox, as the CRM mirrors it.
 *
 * Three panes: the folders the mirror holds, the messages in the open folder, and the one
 * message somebody opened. Everything is in the URL, so each pane is a link and the browser's
 * back button does what it looks like it does.
 *
 * The mirror is filled by `npm run mail:sync`; if it is stale the folder on screen is read again
 * before the list is queried. Apart from the mirror, the only things this page asks a mail server
 * for are the body of a message nobody has opened before, the `\Seen` flag that opening it sets
 * (`lib/mail-read`), and — through `lib/mail-actions` — the moves and flags behind Delete, Restore
 * and Mark as unread. Nothing is ever destroyed from here: a deleted message is filed into Deleted
 * Items and stays restorable for fourteen days.
 */
export default async function MailPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const user = await verifySession();
  const params = await searchParams;

  const mailboxes = await listMirrorMailboxes(user);
  const requestedMailbox = single(params, 'mailbox');
  const mailbox = mailboxes.find((row) => row.id === requestedMailbox) ?? mailboxes[0] ?? null;

  if (!mailbox) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Mail
        </h1>
        <div className="crm-panel rounded-xl border border-zinc-200 px-5 py-4 text-sm text-zinc-700 dark:border-zinc-800 dark:text-zinc-300">
          <p className="font-medium text-zinc-900 dark:text-zinc-50">
            No mailbox is connected to your account yet.
          </p>
          <p className="mt-2">
            Mail is read over IMAP from the mailboxes stored in the CRM. An administrator adds one
            with its password on{' '}
            <Link href="/settings/mailboxes" className="underline">
              Settings → Mailboxes
            </Link>
            , and the address on that mailbox has to be yours — or the mailbox has to be shared —
            before it appears here.
          </p>
          <p className="mt-2">
            Once it is saved, run <code className="text-xs">npm run mail:sync</code> to mirror the
            folders.
          </p>
        </div>
      </div>
    );
  }

  let folders = await listMailFolders(mailbox.id);
  const requestedFolder = single(params, 'folder');
  let folder = folders.find((row) => row.path === requestedFolder) ?? folders[0] ?? null;

  const search = single(params, 'q').slice(0, 120);
  const pageParam = Number.parseInt(single(params, 'page'), 10);
  const page = Number.isFinite(pageParam) && pageParam > 0 ? pageParam : 1;

  /**
   * Sync on view.
   *
   * The mirror is only as fresh as its last run, and the last run is whatever the schedule or
   * somebody's terminal managed. Reading a folder is therefore what keeps it current: if this
   * folder has not been synced for `MAIL_VIEW_SYNC_SECONDS` it is read here, before the list is
   * queried, so the page shows what the server actually holds rather than what it held a while
   * ago. A mailbox with no folders at all gets a full sync instead — that is the first-run case,
   * and a screen that only says "run the script" is a screen that cannot fix itself.
   *
   * The run is cheap by construction: one folder, no reconciliation, at most `APP_SYNC_LIMIT`
   * messages, and no log output. If it fails, the failure is recorded on the folder and the
   * mailbox and shown; the page still renders everything the mirror already had.
   *
   * A `listedOnly` folder — Deleted Items — is never synced from here. Its five thousand messages
   * were deleted in Outlook and are not this CRM's, and opening the bin to look at the messages
   * this CRM put there must not quietly import the rest.
   */
  const needsSync = folder ? !folder.listedOnly && folderNeedsSync(folder.lastSyncedAt) : true;

  if (needsSync) {
    if (folder) {
      await syncFolderForView({ mailboxId: mailbox.id, folderPath: folder.path });
    } else {
      await syncMailboxById(mailbox.id);
    }

    folders = await listMailFolders(mailbox.id);
    folder = folders.find((row) => row.path === requestedFolder) ?? folders[0] ?? null;
  }

  // This render may be the one that moved the watermark, so the health shown below is read after
  // the run, not before it.
  const health = needsSync
    ? ((await listMirrorMailboxes(user)).find((row) => row.id === mailbox.id) ?? mailbox)
    : mailbox;

  const requestedMessage = single(params, 'message');
  const found = requestedMessage ? await getMailMessage(requestedMessage) : undefined;
  // Another mailbox's message is not this screen's to show: the id is in the URL, and a URL is
  // something a person can type.
  const message = found && found.mailboxId === mailbox.id ? found : null;

  // What the last action did, in the words this page owns. `notice` is a code and `why` is only
  // ever the server's own refusal of a move or a flag, so neither can put arbitrary copy on the
  // screen.
  const noticeCode = single(params, 'notice');
  const notice = NOTICES[noticeCode] ?? null;
  const why = notice?.tone === 'trouble' ? single(params, 'why').slice(0, 400) : '';

  // The compose window, when one is open. `?compose=reply&message=<id>` means "answer that one";
  // a mode with no message (or one that has gone) is a blank window, never an error.
  //
  // `?customer=`/`?contact=` name the record the window was opened from. They are read only for the
  // window: they choose nothing about the page, they are never put on a link the page draws, and
  // the one thing they reach is the pair of hidden inputs the send action files the copy under.
  const requestedCompose = single(params, 'compose');
  const compose = isComposeMode(requestedCompose) ? requestedCompose : null;
  const composeCustomer = compose ? recordId(params, 'customer') : null;
  const composeContact = composeCustomer ? recordId(params, 'contact') : null;

  /**
   * Opening a message marks it read — the one write this page makes on its own.
   *
   * In a real mail client the click *is* the read, and the flag follows it. Here the click is a
   * link to `?message=<id>`, so this render is the click: one `STORE` of `\Seen` on the server,
   * then the row and the folder's unread count, and the list below is read afterwards so the dot
   * and the badge are already right in the same response.
   *
   * Three cases are deliberately not this:
   *
   * - **Composing** (`?compose=reply…`) quotes the message without opening it. Reading it is what
   *   Send is for; marking it read the moment somebody starts an answer would take the flag away
   *   from the one person who has not finished reading it.
   * - **A message that is already read** costs nothing: `markMessageRead` answers without opening
   *   a connection, which is what keeps a refresh or a second tab free.
   * - **The render that answers Mark as unread.** That redirect keeps the message open and says
   *   `notice=unread`, and marking it read again here would undo the press one render later. See
   *   `markUnreadMailAction`.
   */
  const keepUnread = noticeCode === 'unread';
  const read =
    message && !compose && !keepUnread && !message.isSeen ? await markMessageRead(message) : null;

  if (read?.changed) {
    // The dot on the row and the badge on the folder are both counted from the mirror, so both are
    // read after the write rather than before it.
    folders = await listMailFolders(mailbox.id);
    folder = folders.find((row) => row.path === requestedFolder) ?? folders[0] ?? null;
  }

  const messages = folder ? await listMailMessages(folder.id, { page, search }) : null;

  const [body, attachments] = message
    ? await Promise.all([ensureMessageBody(message.id), listMailAttachments(message.id)])
    : [null, []];

  // The row the reader shows is the one that was just marked read, so it is read again rather than
  // described from before the write: `isSeen` is what decides whether the pane offers Mark as
  // unread.
  const open = read?.changed && message ? ((await getMailMessage(message.id)) ?? message) : message;

  return (
    <div className="flex flex-col gap-4 lg:h-full lg:min-h-0">
      <div className="shrink-0">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Mail</h1>
     
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          {health.lastSyncAt
            ? `Last mirrored ${formatDateTime(health.lastSyncAt)}`
            : 'Never mirrored'}
          {' · '}
          {formatNumber(folders.filter((row) => row.isMail).length)} folder
          {folders.filter((row) => row.isMail).length === 1 ? '' : 's'}
          {' · '}
          <Link href="/settings/mailboxes" className="underline">
            Mailbox settings
          </Link>
        </p>

        {health.lastSyncStatus === 'error' && health.lastSyncError ? (
          <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            The last sync failed: {health.lastSyncError}
          </p>
        ) : null}

        {notice ? (
          <p
            role="alert"
            className={`mt-2 rounded-lg border px-3 py-2 text-xs ${
              notice.tone === 'done'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
                : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200'
            }`}
          >
            {notice.text}
            {why ? <span className="mt-1 block text-amber-800 dark:text-amber-300">The server said: {why}</span> : null}
          </p>
        ) : null}

        {mailboxes.length > 1 ? (
          <div className="mt-3 flex flex-wrap gap-1">
            {mailboxes.map((row) => (
              <Link
                key={row.id}
                href={mailHref({ mailboxId: row.id, folderPath: folder?.path, search })}
                aria-current={row.id === mailbox.id ? 'true' : undefined}
                className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                  row.id === mailbox.id
                    ? 'border-emerald-700 bg-emerald-700 text-white dark:border-emerald-800 dark:bg-emerald-800'
                    : 'border-zinc-200 text-zinc-700 hover:bg-emerald-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-emerald-950/50'
                }`}
              >
                {row.email}
              </Link>
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex min-h-0 flex-col gap-4 lg:flex-1 lg:flex-row">
        {/*
          A drawer below `lg`, the card it has always been above it: on a phone the rail would
          otherwise sit above the list as a full-width block that pushes the mail off the screen.
        */}
        <MailFolderDrawer label={folder?.name ?? 'Folders'}>
          <MailFolderRail
            mailboxEmail={mailbox.email}
            mailboxId={mailbox.id}
            folders={folders}
            activePath={folder?.path ?? ''}
            lastSyncAt={health.lastSyncAt}
            lastSyncError={health.lastSyncError}
            search={search}
            page={page}
          />
        </MailFolderDrawer>

        {folder && messages ? (
          <MailMessageList
            mailboxId={mailbox.id}
            folder={folder}
            page={messages}
            search={search}
            activeMessageId={open?.id ?? null}
            // The reading pane is the third column on a desktop and the whole screen on a phone:
            // below `lg` an open message folds the list away, and Back to list in the reader's
            // toolbar brings it back.
            hiddenOnPhone={Boolean(message && body)}
            notMirrored={
              // A listed-only folder is never "not mirrored": its messages are deliberately
              // somebody else's, and the list has its own copy for that case.
              !folder.listedOnly && folder.mirroredCount === 0 && (folder.messageCount ?? 0) > 0
            }
          />
        ) : (
          <section className="crm-panel rounded-xl border border-zinc-200 px-5 py-4 text-sm text-zinc-700 lg:flex-1 dark:border-zinc-800 dark:text-zinc-300">
            <p className="font-medium text-zinc-900 dark:text-zinc-50">
              No folder has been mirrored from this mailbox yet.
            </p>
            <p className="mt-2">
              This page syncs the folder it shows, and the <strong>Sync now</strong> button below
              the folder list syncs the mailbox — so a refresh here usually fills this in. If it
              stays empty, the sync is failing: the reason is above, and it is also on{' '}
              <Link href="/settings/mailboxes" className="underline">
                Mailbox settings
              </Link>
              .
            </p>
            <p className="mt-2">To mirror every folder at once, from a terminal:</p>
            <pre className="mt-2 overflow-x-auto rounded-lg bg-zinc-100 px-3 py-2 text-xs text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
              npm run mail:sync -- --all-folders
            </pre>
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              Add <code className="text-xs">--limit 200</code> to take a first look at a large
              mailbox, or <code className="text-xs">--folder &quot;Drafts&quot;</code> to mirror one
              folder. The folders appear here as soon as the run finishes.
            </p>
          </section>
        )}

        {compose ? (
          <MailComposer
            mode={compose}
            mailbox={{ id: mailbox.id, email: mailbox.email }}
            message={message}
            body={body}
            attachments={attachments}
            folderPath={folder?.path ?? ''}
            page={messages?.page ?? 1}
            search={search}
            customerId={composeCustomer}
            contactId={composeContact}
          />
        ) : message && body ? (
          <MailReader
            message={open ?? message}
            body={body}
            attachments={attachments}
            mailboxId={mailbox.id}
            folderPath={folder?.path ?? message.folderPath}
            page={messages?.page ?? 1}
            search={search}
            read={read}
          />
        ) : (
          <section className="crm-panel hidden flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 px-6 py-10 text-center text-sm text-zinc-500 lg:flex lg:flex-1 dark:border-zinc-700 dark:text-zinc-400">
            <p className="font-medium text-zinc-700 dark:text-zinc-300">No message is open.</p>
            <p className="mt-1 max-w-sm">
              Pick one from the list. Its folder and envelope are already here; the body is
              downloaded the first time it is opened, and kept for every open after that. Opening
              it also marks it read in the mailbox — the dot on the row and the count on the folder
              both follow the server — and the message can be put back to unread from the reading
              pane. The button on a row — a bin, or an arrow for a message already in Deleted Items
              — files the message with one `MOVE`.
            </p>
          </section>
        )}
        {/*
          The one thing a phone's mail screen needs under the thumb. The list header carries the
          same link for a desktop; this is the copy that does not scroll away with the list. Fixed,
          not sticky, because `<main>` is the scroller. It sits below the drawer's backdrop
          (`z-40`), so a tap on it while the folders are open closes the drawer rather than opening
          a window behind the panel — and it is not drawn at all while a window is open.
        */}
        {compose ? null : (
          <Link
            href={mailHref({
              mailboxId: mailbox.id,
              folderPath: folder?.path,
              search,
              compose: 'new',
            })}
            className="fixed bottom-5 right-4 z-30 inline-flex items-center gap-1.5 rounded-full bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-900/25 transition hover:bg-emerald-800 lg:hidden dark:bg-emerald-800 dark:hover:bg-emerald-700"
          >
            <SquarePen aria-hidden="true" size={17} strokeWidth={1.9} />
            Compose
          </Link>
        )}
      </div>
    </div>
  );
}
