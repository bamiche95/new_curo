import type { Metadata } from 'next';
import Link from 'next/link';

import { QuotesAwaitingDeletion } from '@/components/quote-table/to-be-deleted';
import { verifyAdminPage } from '@/lib/auth/dal';
import { listQuotesAwaitingDeletion, listRecentlyDeletedQuotes } from '@/lib/data/quotes';
import { formatDateTime, formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Quotes to be deleted',
};

/**
 * Administrator-only review of the quotes marked for deletion.
 *
 * Marking is available to everyone and reversible: the quote leaves every screen but
 * nothing is destroyed. This is where an administrator decides — delete it for good
 * (which also removes its line items and writes a `QUOTE_DELETED` row on the
 * customer's trail), or refuse the request, which brings the quote back. Both actions
 * live in `components/quote-table/to-be-deleted.tsx`; `verifyAdminPage()` 404s for
 * everyone else, and the data layer re-checks the role besides.
 */
export default async function QuotesToBeDeletedPage() {
  await verifyAdminPage();

  const [awaiting, purged] = await Promise.all([
    listQuotesAwaitingDeletion(),
    listRecentlyDeletedQuotes(10),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/quotes" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Back to quotes
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Quotes to be deleted
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          These quotes have been marked for deletion and are hidden from the quotes table, the customer&apos;s
          Quotes tab, the dashboard and their own documents while they wait. Delete them for good, or refuse
          the request to bring them straight back.
        </p>
      </div>

      <section className="crm-panel rounded-xl border">
        <div className="crm-section-heading flex items-center justify-between border-b px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            Waiting for approval{' '}
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              ({formatNumber(awaiting.length)})
            </span>
          </h2>
        </div>

        <QuotesAwaitingDeletion rows={awaiting} />
      </section>

      <section className="crm-panel rounded-xl border">
        <div className="crm-section-heading border-b px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            Recently deleted for good
          </h2>
        </div>

        {purged.length === 0 ? (
          <p className="px-5 py-6 text-sm text-zinc-500 dark:text-zinc-400">
            Nothing has been deleted permanently yet.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {purged.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm"
              >
                <span className="font-medium text-zinc-900 dark:text-zinc-100">
                  {entry.quote_no ? `${entry.quote_no} · ` : ''}
                  {entry.quote_name ?? 'Untitled quote'}
                </span>
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  {entry.customer_name ?? 'Unknown customer'} · {formatNumber(entry.items)} line(s) removed ·{' '}
                  {formatDateTime(entry.created_at)}
                  {entry.actor_name ? ` · by ${entry.actor_name}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}