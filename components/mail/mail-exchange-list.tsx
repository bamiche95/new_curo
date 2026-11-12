import { Paperclip } from 'lucide-react';
import Link from 'next/link';

import { Pill } from '@/components/badges';
import type { MailExchangeRow } from '@/lib/data/mail-links';
import { formatDateTime } from '@/lib/format';
import { mailHref } from '@/lib/mail-links';

/**
 * One customer's mail, as a record page lists it.
 *
 * A plain component rather than a tab, because the same rows appear in two places with different
 * amounts of room — the customer's Emails tab (paged) and a contact's card (the last few) — and a
 * second copy of this markup is how the two views would drift into saying different things about
 * the same message.
 *
 * Every row links into /mail with the mailbox, folder and message in the query string
 * (`mailHref`), so opening a message is the screen it belongs to rather than a second reading
 * pane built for this page. The list itself reads the mirror only: nothing here touches a server.
 */
export function MailExchangeList({ rows }: { rows: MailExchangeRow[] }) {
  return (
    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
      {rows.map((row) => (
        <li key={row.id} className="px-5 py-3 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                {row.isSeen ? null : (
                  <span
                    aria-label="Unread"
                    title="Unread"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
                  />
                )}
                <Link
                  href={mailHref({
                    mailboxId: row.mailboxId,
                    folderPath: row.folderPath,
                    messageId: row.id,
                  })}
                  className="truncate font-medium text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-50"
                >
                  {row.subject?.trim() || '(no subject)'}
                </Link>
                {row.hasAttachments ? (
                  <Paperclip
                    aria-label="Has attachments"
                    className="h-3.5 w-3.5 shrink-0 text-zinc-400 dark:text-zinc-500"
                  />
                ) : null}
              </div>

              <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                {row.outgoing ? (
                  <>To {row.toEmails?.trim() || '—'}</>
                ) : (
                  <>{row.fromName?.trim() || row.fromEmail?.trim() || 'Unknown sender'}</>
                )}
                {' · '}
                {row.mailboxName}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2 text-xs">
              <Pill tone={row.outgoing ? 'neutral' : 'positive'}>
                {row.outgoing ? 'Sent' : 'Received'}
              </Pill>
              <span className="whitespace-nowrap text-zinc-500 dark:text-zinc-400">
                {formatDateTime(row.internalAt)}
              </span>
            </div>
          </div>

          {row.snippet?.trim() ? (
            <p className="mt-1 line-clamp-2 text-xs text-zinc-600 dark:text-zinc-400">
              {row.snippet.trim()}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
