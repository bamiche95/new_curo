import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { CustomerScopeNotice } from '@/components/customer-scope-notice';
import { CustomerTable } from '@/components/customer-table/customer-table';
import { ViewsSidebar } from '@/components/customer-table/views-sidebar';
import {
  parseCustomerQuery,
  isPristineQuery,
  queryHref,
  viewToState,
  type RawParams,
} from '@/lib/customer-query';
import { getLookupOptions, listCustomers } from '@/lib/data/customers';
import { getActiveCustomFields } from '@/lib/data/custom-fields';
import { customFieldColumns } from '@/lib/custom-fields';
import { getDefaultView, listSavedViews } from '@/lib/data/saved-views';
import { getCustomerScopeSummary, scopeEmptyStateHint } from '@/lib/data/scope-summary';

export const metadata: Metadata = {
  title: 'Customers',
};

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = (await searchParams) as RawParams;

  // The custom columns this table offers; their keys are what `parse` accepts besides
  // the registry's own, so a `cf:` filter or sort cannot arrive unvalidated.
  const customColumns = customFieldColumns(await getActiveCustomFields('customer'));
  let state = parseCustomerQuery(
    params,
    customColumns.map((column) => column.key)
  );

  const views = await listSavedViews();

  // An explicitly selected view is expanded into concrete state; when the user
  // lands on /customers with no state of their own, their default view applies.
  const selected = state.viewId ? (views.find((view) => view.id === state.viewId) ?? null) : null;
  // A `view` id that is no longer in the list — deleted in another tab, or an old
  // bookmark — is not a request for the plain table the way `?view=` is: it falls
  // back to the default view, and to the built-in table when there is no default.
  const missing = Boolean(state.viewId) && !selected;
  const applied = selected ?? (isPristineQuery(params) || missing ? await getDefaultView() : null);

  if (applied) {
    state = viewToState(applied, state, params);
  }

  // A dead id with no default view to fall back to: rewrite the URL to the plain
  // table (keeping the rest of the state) so it stops naming a view that is gone
  // and the pinned "All customers" row is the row that reads as current.
  if (missing && !applied) {
    redirect(queryHref({ ...state, viewId: '' }));
  }

  // The view the URL ended up with, once any fallback above has been applied.
  const activeView = state.viewId ? (views.find((view) => view.id === state.viewId) ?? null) : null;

  const [result, lookups, scopeSummary] = await Promise.all([
    listCustomers(state),
    getLookupOptions(),
    getCustomerScopeSummary(),
  ]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Customers</h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Filter on any column, choose the columns you want, and save the result as your own view.
          </p>
        </div>
        <Link
          href="/customers/duplicates"
          className=" rounded-lg px-3 py-2 text-sm font-medium text-white bg-red-500 hover:bg-red-600 dark:bg-red-700 dark:text-zinc-300 dark:hover:bg-red-800"
        >
          Find duplicates
        </Link>
      </div>

      <CustomerScopeNotice summary={scopeSummary} />

      <div className="flex min-h-0 flex-1 gap-4">
        {/* Remount when the open view changes, and when it is saved in place
            (`updated_at` moves), so the inline editor resets and closes. */}
        <ViewsSidebar
          key={`views-${activeView ? `${activeView.id}-${activeView.updated_at.getTime()}` : 'all'}`}
          views={views}
          state={state}
        />

        <div className="flex min-h-0 flex-1 flex-col">
          <CustomerTable
            rows={result.rows}
            total={result.total}
            page={result.page}
            pageCount={result.pageCount}
            state={state}
            statuses={lookups.statuses}
            industries={lookups.industries}
            owners={lookups.owners}
            customColumns={customColumns}
            emptyStateHint={scopeEmptyStateHint(scopeSummary)}
          />
        </div>
      </div>
    </div>
  );
}
