import type { Metadata } from 'next';
import Link from 'next/link';

import { AccessTable } from '@/components/access-table';
import { verifyAdminPage } from '@/lib/auth/dal';
import { getAccessTotals, listAccessChanges, listAccessRows } from '@/lib/data/access';
import { formatDateTime, formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Customer access',
};

/** How the two recorded scopes read on the audit trail. */
const SCOPE_LABELS: Record<string, string> = {
  all: 'All customers',
  restricted: 'Own + groups',
};

/**
 * Who sees which customers — administrators only.
 *
 * The CRM is open by default: every account sees every customer, contact and quote, and
 * this screen is the one place that is narrowed. `verifyAdminPage()` 404s for everyone
 * else, and `setCustomerAccess()` re-checks `isAdmin` because a 404 cannot stop a POST.
 *
 * The page explains the consequences rather than only offering the switch: what "Own +
 * groups" keeps, that unassigned customers stay visible, that an administrator is never
 * narrowed, and that the change applies without a sign-out but blocks writes as well as
 * reads.
 */
export default async function AccessPage() {
  await verifyAdminPage();

  const [{ rows, totalCustomers }, changes, totals] = await Promise.all([
    listAccessRows(),
    listAccessChanges(),
    getAccessTotals(),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/settings" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Settings
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Customer access
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
          Everyone sees every customer by default. Narrowing one account limits it to the customers assigned to
          that person or to their assignment groups — across the customers and contacts tables, quotes, the
          dashboard and every report.
        </p>
      </div>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="crm-panel rounded-xl border p-4">
          <div className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">Accounts</div>
          <div className="mt-1 text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
            {formatNumber(totals.users)}
          </div>
          <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {formatNumber(totals.admins)} administrator{totals.admins === 1 ? '' : 's'} · always unrestricted
          </div>
        </div>
        <div className="crm-panel rounded-xl border p-4">
          <div className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">Narrowed</div>
          <div className="mt-1 text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
            {formatNumber(totals.restricted)}
          </div>
          <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {totals.restricted === 0
              ? 'Nobody is restricted today'
              : `${formatNumber(totals.users - totals.admins - totals.restricted)} standard account${
                  totals.users - totals.admins - totals.restricted === 1 ? '' : 's'
                } still see everything`}
          </div>
        </div>
        <div className="crm-panel rounded-xl border p-4">
          <div className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Active customers
          </div>
          <div className="mt-1 text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
            {formatNumber(totals.customers)}
          </div>
          <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">Archived customers are not counted</div>
        </div>
      </section>

      <section className="crm-panel rounded-xl border border-emerald-200 bg-emerald-50/60 p-5 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100">
        <h2 className="font-semibold">What &ldquo;Own + groups&rdquo; keeps</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Customers assigned to the person, and customers assigned to a group they belong to.</li>
          <li>
            Unassigned customers — nobody else owns those, so they stay in view (and a new customer the person
            creates is assigned to them).
          </li>
          <li>
            The records that hang off those customers: contacts, quotes, comments and reports. A customer outside
            the set 404s from its record, its quote documents and its printable pages.
          </li>
        </ul>
        <p className="mt-3">
          The narrowing blocks writes as well as reads: outside its scope an account cannot edit, comment, archive
          or raise a quote, so a hidden customer is untouchable rather than merely invisible. It takes effect from
          that account&rsquo;s next page load — no sign-out needed.
        </p>
      </section>

      <section className="crm-panel rounded-xl border">
        <div className="crm-section-heading flex items-center justify-between border-b px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            Visibility per account{' '}
            <span className="font-normal text-zinc-500 dark:text-zinc-400">({formatNumber(rows.length)})</span>
          </h2>
        </div>

        <AccessTable rows={rows} totalCustomers={totalCustomers} />
      </section>

      <section className="crm-panel rounded-xl border">
        <div className="crm-section-heading border-b px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Recent changes</h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Every change made from this screen, newest first, and the source of each account&rsquo;s
            &ldquo;Last changed&rdquo; column. A narrowed account with nothing on record here was changed in the
            database instead — switching it on this screen brings it back into the trail.
          </p>
        </div>

        {changes.length === 0 ? (
          <p className="px-5 py-8 text-sm text-zinc-500 dark:text-zinc-400">
            No change has been made yet — every account is still on the open default.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="crm-data-table w-full border-collapse text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                <tr className="border-b border-zinc-200 dark:border-zinc-800">
                  <th scope="col" className="px-4 py-2 font-medium">
                    Account
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Change
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    By
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    When
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {changes.map((change) => (
                  <tr key={change.id}>
                    <td className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-50">{change.user_name}</td>
                    <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                      {SCOPE_LABELS[change.previous_scope] ?? change.previous_scope} →{' '}
                      {SCOPE_LABELS[change.next_scope] ?? change.next_scope}
                    </td>
                    <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                      {change.actor_name ?? 'Removed administrator'}
                    </td>
                    <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                      {formatDateTime(change.changed_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

