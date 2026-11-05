import type { Metadata } from 'next';
import Link from 'next/link';

import { DocumentsAwaitingDeletion } from '@/components/document/documents-awaiting-deletion';
import { verifyAdminPage } from '@/lib/auth/dal';
import { listDocumentsAwaitingDeletion, listRecentlyDeletedDocuments } from '@/lib/data/documents';
import { formatDateTime, formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Documents to be deleted',
};

/**
 * Administrator-only review of the documents marked for deletion.
 *
 * Marking is available to everyone and reversible: the document leaves every screen but
 * nothing is destroyed. This is where an administrator decides — delete it for good
 * (which removes the row, the file on disk and writes a `DOCUMENT_DELETED` row on the
 * customer's trail), or refuse the request, which brings the document back. Both actions
 * live in `components/document/documents-awaiting-deletion.tsx`; `verifyAdminPage()`
 * 404s for everyone else, and the data layer re-checks the role besides.
 *
 * The second panel reads `document_deletion_log`, not `documents`: a permanent delete
 * leaves no row behind, so the log's own snapshot is the only record that it existed.
 */
export default async function DocumentsToBeDeletedPage() {
  await verifyAdminPage();

  const [awaiting, purged] = await Promise.all([
    listDocumentsAwaitingDeletion(),
    listRecentlyDeletedDocuments(10),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/customers" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Back to customers
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Documents to be deleted
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          These documents have been marked for deletion and are hidden from their customer&apos;s Documents tab,
          the tab count and the dashboard while they wait. Delete them for good — record and file — or refuse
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

        <DocumentsAwaitingDeletion rows={awaiting} />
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
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                <span className="font-medium text-zinc-900 dark:text-zinc-100">
                  {entry.title ?? entry.original_name ?? 'Untitled document'}
                </span>
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  {entry.customer_name ?? 'Unknown customer'}
                  {entry.original_name ? ` · ${entry.original_name}` : ''} · {formatDateTime(entry.created_at)}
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
