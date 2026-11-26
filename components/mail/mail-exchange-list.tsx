import { Paperclip } from 'lucide-react';
import Link from 'next/link';

import { Pill } from '@/components/badges';
import type { MailExchangeRow } from '@/lib/data/mail-links';
import { formatDateTime } from '@/lib/format';
import { mailHref } from '@/lib/mail-links';
import { buildMailPreview } from '@/lib/mail-preview';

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
 *
 * The snippet arrives as one flattened string, so `buildMailPreview` is what separates the body
 * from the signature and the quoted reply: three blocks, each with its own weight, instead of the
 * run-on sentence the mirror stored.
 */
export function MailExchangeList({ rows }: { rows: MailExchangeRow[] }) {
  return (
    <ul className="divide-y divide-[#f2e8db]">
      {rows.map((row) => {
        const preview = buildMailPreview({
          snippet: row.snippet,
          fromName: row.fromName,
          fromEmail: row.fromEmail,
          outgoing: row.outgoing,
        });

        return (
          <li key={row.id} className="crm-record-row px-5 py-3 text-sm">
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
                    className="truncate font-medium text-[#2f2822] underline-offset-2 hover:text-[#5b4023] hover:underline"
                  >
                    {row.subject?.trim() || '(no subject)'}
                  </Link>
                  {row.hasAttachments ? (
                    <Paperclip
                      aria-label="Has attachments"
                      className="h-3.5 w-3.5 shrink-0 text-[#9a8974]"
                    />
                  ) : null}
                </div>

                <p className="mt-0.5 truncate text-xs text-[#7d6c58]">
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
                <span className="whitespace-nowrap text-[#7d6c58]">
                  {formatDateTime(row.internalAt)}
                </span>
              </div>
            </div>

            {preview ? (
              <div className="mt-1 space-y-1">
                {preview.body ? (
                  <>
                  <p className="line-clamp-3 whitespace-pre-line text-xs leading-relaxed text-[#6b5f54]">
                    {preview.body}
                  </p>
               
                  </>
                ) : null}

                {preview.signature ? (
                  <p
                    title={preview.signature}
                    className="line-clamp-1 border-l-2 border-[#e8ddcf] pl-2 text-[11px] text-[#9a8974]"
                  >
                    <span className="mr-1 font-semibold uppercase tracking-wide">Signature</span>
                    {preview.signature}
                  </p>
                ) : null}

                {preview.hasQuoted ? (
                  <p className="text-[11px] italic text-[#9a8974]">Earlier message quoted</p>
                ) : null}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
