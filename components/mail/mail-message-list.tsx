import Link from 'next/link';
import { FilePenLine, Paperclip, SquarePen, Star } from 'lucide-react';

import { MailActionButton } from '@/components/mail/pending-button';
import type { MailPage, MirrorFolder, MirrorMessageSummary } from '@/lib/data/mail-mirror';
import { formatNumber } from '@/lib/format';
import { deleteMailAction, restoreMailAction } from '@/lib/mail-actions';
import { mailHref } from '@/lib/mail-links';
import { TRASH_HOLD_DAYS } from '@/lib/mail-retention';

const timeFormat = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dayFormat = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' });
const oldFormat = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

/** A mail client's date column: the hour for today, the day this year, the year after that. */
function shortDate(value: Date | null): string {
  if (!value) return '';
  const now = new Date();
  const sameDay =
    value.getFullYear() === now.getFullYear() &&
    value.getMonth() === now.getMonth() &&
    value.getDate() === now.getDate();

  if (sameDay) return timeFormat.format(value);
  if (value.getFullYear() === now.getFullYear()) return dayFormat.format(value);
  return oldFormat.format(value);
}

function senderOf(row: MirrorMessageSummary): string {
  return row.fromName?.trim() || row.fromEmail?.trim() || 'Unknown sender';
}

/**
 * The message list of one folder.
 *
 * Every row is a link that keeps the folder, the search and the page, so opening a message and
 * going back lands exactly where the reader was. Rows carry the snippet the sync stored — never
 * a body — which is what makes a page of forty messages one query.
 */
export function MailMessageList({
  mailboxId,
  folder,
  page,
  search,
  activeMessageId,
  notMirrored,
  hiddenOnPhone = false,
}: {
  mailboxId: string;
  folder: MirrorFolder;
  page: MailPage;
  search: string;
  activeMessageId: string | null;
  /** The server holds messages here and the mirror has none of them yet. */
  notMirrored: boolean;
  /**
   * Fold the list away below `lg`. The list and the reading pane are a row on a desktop and a
   * column on a phone, so an open message would otherwise be pushed below a full page of
   * envelopes; the reader's **Back to list** undoes it. False by default, so a phone's list looks
   * exactly as it always has until a message is opened.
   */
  hiddenOnPhone?: boolean;
}) {
  const keep = { mailboxId, folderPath: folder.path, search };

  /**
   * Two numbers, because a folder can be partly mirrored: the server's count comes from the
   * last sync, the mirror's from the rows. A folder read with `--limit` shows both instead of
   * quietly looking complete.
   *
   * Deleted Items is the exception: it holds five thousand messages the CRM never read, and it
   * only lists the ones deleted from this screen, so the honest label is how many of those there
   * are rather than a comparison with a number that will never match.
   */
  const countLabel = search
    ? `${formatNumber(page.total)} matching of ${formatNumber(folder.mirroredCount)}`
    : folder.listedOnly
      ? `${formatNumber(page.total)} deleted here`
      : folder.messageCount !== null && folder.messageCount > folder.mirroredCount
        ? `${formatNumber(folder.mirroredCount)} of ${formatNumber(folder.messageCount)} mirrored`
        : `${formatNumber(page.total)} message${page.total === 1 ? '' : 's'}`;

  return (
    <section
      className={`crm-panel flex min-h-0 flex-col overflow-hidden rounded-xl border lg:w-[26rem] lg:shrink-0 ${
        hiddenOnPhone ? 'hidden lg:flex' : ''
      }`}
    >
      <div className="shrink-0 space-y-2 border-b border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
        <div className="flex items-center justify-between gap-2">
          <h2
            className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-50"
            title={folder.path}
          >
            {folder.name}
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{countLabel}</p>
            <Link
              href={mailHref({ mailboxId, folderPath: folder.path, search, compose: 'new' })}
              title="New email"
              className="inline-flex items-center justify-center w-20 h-10 gap-1 rounded-lg border border-zinc-200 px-2 py-1 text-xs font-medium text-black bg-emerald-500 hover:bg-emerald-600 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-300"
            >
              <SquarePen aria-hidden="true" size={13} strokeWidth={1.9} />
              New
            </Link>
          </div>
        </div>

        <form action="/mail" method="get" className="flex gap-2">
          <input type="hidden" name="mailbox" value={mailboxId} />
          <input type="hidden" name="folder" value={folder.path} />
          <input
            type="search"
            name="q"
            defaultValue={search}
            placeholder="Search subject, sender, preview"
            aria-label="Search this folder"
            className="crm-input-control min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm outline-none transition"
          />
          <button
            type="submit"
            className="crm-secondary-button shrink-0 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition"
          >
            Search
          </button>
        </form>

        {search ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Matching “{search}”.{' '}
            <Link href={mailHref({ mailboxId, folderPath: folder.path })} className="underline">
              Clear
            </Link>
          </p>
        ) : folder.listedOnly ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Showing the {formatNumber(page.total)} message{page.total === 1 ? '' : 's'} deleted
            here. The rest of Deleted Items stays in Outlook.
          </p>
        ) : null}
      </div>

      {page.rows.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 text-sm text-zinc-600 dark:text-zinc-400">
          {search ? (
            <p>Nothing in this folder matches that search.</p>
          ) : notMirrored ? (
            <>
              <p className="font-medium text-zinc-900 dark:text-zinc-50">
                This folder is not mirrored yet.
              </p>
              <p className="mt-2">
                The server reports {formatNumber(folder.messageCount ?? 0)} messages here, and none
                of them have been copied into the CRM. Run:
              </p>
              <pre className="mt-2 overflow-x-auto rounded-lg bg-zinc-100 px-3 py-2 text-xs text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                npm run mail:sync -- --folder &quot;{folder.path}&quot;
              </pre>
              <p className="mt-2">
                Add <code className="text-xs">--all-folders</code> instead to mirror every folder
                that holds mail.
              </p>
            </>
          ) : folder.listedOnly ? (
            <>
              <p className="font-medium text-zinc-900 dark:text-zinc-50">
                Nothing deleted from the CRM is held here.
              </p>
              <p className="mt-2">
                Outlook holds {formatNumber(folder.messageCount ?? 0)} message
                {folder.messageCount === 1 ? '' : 's'} in Deleted Items, and they stay there: this
                folder is listed so that mail can be filed into it, not so that it can be copied
                out of it. Messages deleted from this screen appear here, and can be put back for{' '}
                {TRASH_HOLD_DAYS} days.
              </p>
            </>
          ) : (
            <p>This folder is empty.</p>
          )}
        </div>
      ) : (
        /*
          The bottom padding is the floating Compose button's room: a phone draws it over the
          list's bottom-right corner, which is where the last row keeps its own button. `lg:pb-0`
          puts the desktop list back — the button does not exist above `lg`.
        */
        <ul className="min-h-0 flex-1 divide-y divide-zinc-200 overflow-y-auto pb-20 lg:pb-0 dark:divide-zinc-800">
          {page.rows.map((row) => {
            const active = row.id === activeMessageId;
            // A row's own state decides the verb, not the folder it is shown in: a message
            // carrying `deletedAt` is held in Deleted Items and can be put back, and everything
            // else can be deleted. One rule, so the two can never disagree.
            const restoring = Boolean(row.deletedAt);

            return (
              <li key={row.id} className="group relative">
                <Link
                  href={mailHref({ ...keep, page: page.page, messageId: row.id })}
                  aria-current={active ? 'true' : undefined}
                  className={`block py-2.5 pl-3 pr-11 transition ${
                    active
                      ? 'bg-emerald-50 dark:bg-emerald-950/40'
                      : 'bg-white hover:bg-zinc-50 dark:bg-zinc-950 dark:hover:bg-zinc-900'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span
                      className={`flex min-w-0 items-center gap-1.5 text-sm ${
                        row.isSeen
                          ? 'text-zinc-700 dark:text-zinc-300'
                          : 'font-semibold text-zinc-900 dark:text-zinc-50'
                      }`}
                    >
                      {row.isSeen ? null : (
                        <span
                          aria-label="Unread"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600 dark:bg-emerald-500"
                        />
                      )}
                      <span className="truncate">{senderOf(row)}</span>
                    </span>
                    <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
                      {shortDate(row.deletedAt ?? row.internalAt ?? row.sentAt)}
                    </span>
                  </div>

                  <div className="mt-0.5 flex items-center gap-1.5">
                    <span
                      className={`truncate text-sm ${
                        row.isSeen
                          ? 'text-zinc-700 dark:text-zinc-300'
                          : 'font-medium text-zinc-900 dark:text-zinc-50'
                      }`}
                    >
                      {row.subject?.trim() || '(no subject)'}
                    </span>
                    {row.hasAttachments ? (
                      <Paperclip
                        aria-label="Has attachments"
                        size={13}
                        className="shrink-0 text-zinc-400"
                      />
                    ) : null}
                    {row.isFlagged ? (
                      <Star
                        aria-label="Flagged"
                        size={13}
                        className="shrink-0 text-amber-500"
                        fill="currentColor"
                      />
                    ) : null}
                    {row.isDraft ? (
                      <FilePenLine
                        aria-label="Draft"
                        size={13}
                        className="shrink-0 text-zinc-400"
                      />
                    ) : null}
                  </div>

                  {row.snippet ? (
                    <p className="mt-0.5 line-clamp-2 text-xs text-zinc-500 dark:text-zinc-400">
                      {row.snippet}
                    </p>
                  ) : null}
                </Link>

                {/*
                  A sibling of the link, never a child: a <form> inside an <a> is invalid HTML and
                  a click on the button would navigate instead of submitting. Absolute placement
                  puts it over the row's right edge, and `pr-11` on the link keeps the sender and
                  the date clear of it.

                  Hidden until the row is hovered, except on a device that cannot hover: a touch
                  screen has no `group-hover`, so the button would be unreachable there.
                */}
                <form
                  action={restoring ? restoreMailAction : deleteMailAction}
                  className="absolute right-1 top-1/2 z-10 -translate-y-1/2 rounded-md bg-white/95 opacity-100 backdrop-blur transition [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100 dark:bg-zinc-950/95"
                >
                  <input type="hidden" name="messageId" value={row.id} />
                  <input type="hidden" name="mailbox" value={mailboxId} />
                  <input type="hidden" name="folder" value={folder.path} />
                  <input type="hidden" name="page" value={page.page} />
                  <input type="hidden" name="q" value={search} />
                  <MailActionButton
                    action={restoring ? 'restore' : 'delete'}
                    subject={row.subject}
                  />
                </form>
              </li>
            );
          })}
        </ul>
      )}

      {page.pageCount > 1 ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800">
          {page.page > 1 ? (
            <Link href={mailHref({ ...keep, page: page.page - 1 })} className="underline">
              ← Newer
            </Link>
          ) : (
            <span className="text-zinc-400 dark:text-zinc-600">← Newer</span>
          )}
          <span className="text-zinc-500 dark:text-zinc-400">
            Page {formatNumber(page.page)} of {formatNumber(page.pageCount)}
          </span>
          {page.page < page.pageCount ? (
            <Link href={mailHref({ ...keep, page: page.page + 1 })} className="underline">
              Older →
            </Link>
          ) : (
            <span className="text-zinc-400 dark:text-zinc-600">Older →</span>
          )}
        </div>
      ) : null}
    </section>
  );
}
