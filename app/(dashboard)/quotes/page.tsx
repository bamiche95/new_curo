import type { Metadata } from 'next';
import Link from 'next/link';

import { CustomerScopeNotice } from '@/components/customer-scope-notice';
import { QuotesTable } from '@/components/quote-table/quotes-table';
import { verifySession } from '@/lib/auth/dal';
import { customFieldColumns } from '@/lib/custom-fields';
import { getActiveCustomFields } from '@/lib/data/custom-fields';
import {
  countQuotesAwaitingDeletion,
  getQuoteLookupOptions,
  listQuotes,
  nextQuoteNo,
} from '@/lib/data/quotes';
import { getCustomerScopeSummary, scopeEmptyStateHint } from '@/lib/data/scope-summary';
import { parseQuoteQuery, type RawParams } from '@/lib/quote-query';

export const metadata: Metadata = {
  title: 'Quotes',
};

/**
 * The quotes index.
 *
 * Every quote with the customer it belongs to, the contact it was raised for and
 * who created it. The table drives its filtering, sorting, paging and column
 * selection from the URL, exactly like `/customers` and `/contacts`.
 *
 * Quotes are raised against a customer rather than from this screen, so the table
 * itself writes nothing — but it is where a selection is deleted: an administrator
 * deletes outright, everyone else marks a quote for an administrator to review on
 * `/quotes/to-be-deleted`. A marked quote is hidden from this table, so the count of
 * waiting ones is passed to the toolbar.
 *
 * It opens empty on a fresh install, because the legacy quotes were not imported
 * (see `scripts/backfill-catalogue-from-vtiger.mjs`).
 */
export default async function QuotesPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = (await searchParams) as RawParams;
  const customColumns = customFieldColumns(await getActiveCustomFields('quote'));
  const state = parseQuoteQuery(
    params,
    customColumns.map((column) => column.key)
  );
  const user = await verifySession();
  const [result, options, nextNo, awaiting, scopeSummary] = await Promise.all([
    listQuotes(state),
    getQuoteLookupOptions(),
    nextQuoteNo(),
    user.isAdmin ? countQuotesAwaitingDeletion() : Promise.resolve(0),
    getCustomerScopeSummary(),
  ]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Quotes</h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Every quote, with the customer it belongs to and the contact it was raised for. Filter on any
              column, sort a header, and choose the columns you want.
            </p>
          </div>
          <Link
            href="/quotes/new"
            className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition"
          >
            New quote
          </Link>
        </div>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Quotes are numbered RM#### from RM3000{nextNo ? ` (next: ${nextNo})` : ''}. A quote is raised on
          its own screen and opens as a printable document; the 2,168 quotes in the legacy CRM stay
          unimported because their prices were never filled in.
        </p>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          {user.isAdmin
            ? 'Select rows to delete quotes for good — the delete takes their line items with it and cannot be undone.'
            : 'Select rows to mark quotes for deletion. An administrator reviews the request before anything is removed.'}
        </p>
      </div>

      <CustomerScopeNotice summary={scopeSummary} />

      <QuotesTable
        rows={result.rows}
        total={result.total}
        page={result.page}
        pageCount={result.pageCount}
        state={state}
        types={options.types}
        statuses={options.statuses}
        isAdmin={user.isAdmin}
        awaiting={awaiting}
        customColumns={customColumns}
        emptyStateHint={scopeEmptyStateHint(scopeSummary)}
      />
    </div>
  );
}
