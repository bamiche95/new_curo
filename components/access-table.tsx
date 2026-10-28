'use client';

import { useState, useTransition } from 'react';

import { Pill } from '@/components/badges';
import { setCustomerAccessAction } from '@/lib/access-actions';
import type { AccessRow } from '@/lib/data/types';
import { formatDateTime, formatNumber } from '@/lib/format';

const cellClasses = 'px-4 py-3 align-middle text-zinc-600 dark:text-zinc-400';
const headClasses = 'px-4 py-2 font-medium';
const optionBase =
  'inline-flex items-center gap-1.5 border px-2.5 py-1.5 text-xs font-medium transition first:rounded-l-lg last:rounded-r-lg disabled:cursor-not-allowed disabled:opacity-50';
const optionOn =
  'border-emerald-700 bg-emerald-700 text-white dark:border-emerald-500 dark:bg-emerald-600';
const optionOff =
  'border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900';

type Notice = { tone: 'info' | 'error'; text: string };

/** How a recorded scope reads in the Last changed column — same words as the trail. */
const CHANGE_SCOPE_LABELS: Record<string, string> = {
  all: 'to all customers',
  restricted: 'to own + groups',
};

/**
 * The switch per account, with the consequence written next to it.
 *
 * "Sees N of M" is not decoration: `listAccessRows` counts it with the same predicate
 * the tables use, so the number is exactly what that account would find after its next
 * page load. The write is a Server Action that re-checks `isAdmin` and records the
 * change, so this component holds no permission logic of its own.
 *
 * The last column reads that same trail, so a restriction nobody recorded on this screen
 * is marked as exactly that instead of passing for a decision someone here will remember
 * making.
 */
export function AccessTable({
  rows,
  totalCustomers,
}: {
  rows: AccessRow[];
  totalCustomers: number;
}) {
  const [notice, setNotice] = useState<Notice | null>(null);
  /** The row whose change is in flight — one at a time, so the notices stay truthful. */
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  if (rows.length === 0) {
    return <p className="px-4 py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">No accounts to show.</p>;
  }

  const change = (row: AccessRow, canViewAllCustomers: boolean) => {
    setNotice(null);
    setPendingId(row.id);

    startTransition(async () => {
      const result = await setCustomerAccessAction({ userId: row.id, canViewAllCustomers });
      setPendingId(null);

      if (!result.ok) {
        setNotice({ tone: 'error', text: result.error });
        return;
      }

      setNotice({
        tone: 'info',
        text: result.changed
          ? `${result.name} now sees ${
              result.canViewAllCustomers
                ? 'every customer'
                : 'only the customers assigned to them or to their groups'
            }. It applies the next time they load a page — no sign-out needed.`
          : `${result.name} was already set that way.`,
      });
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {notice ? (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={
            notice.tone === 'error'
              ? 'px-4 text-xs text-red-600 dark:text-red-400'
              : 'px-4 text-xs text-green-700 dark:text-green-400'
          }
        >
          {notice.text}
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="crm-data-table w-full border-collapse text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            <tr className="border-b border-zinc-200 dark:border-zinc-800">
              <th scope="col" className={headClasses}>
                User
              </th>
              <th scope="col" className={headClasses}>
                Visibility
              </th>
              <th scope="col" className={headClasses}>
                Customers visible
              </th>
              <th scope="col" className={headClasses}>
                Assigned to them
              </th>
              <th scope="col" className={headClasses}>
                Last changed
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">

            {rows.map((row) => {
              const isAdmin = row.is_admin === 1;
              const seesAll = isAdmin || row.can_view_all_customers === 1;
              const busy = pendingId !== null;
              const groups = row.group_names.length > 0 ? row.group_names.join(', ') : null;

              return (
                <tr key={row.id} className="align-middle">
                  <td className="px-4 py-3">
                    <div className="font-medium text-zinc-900 dark:text-zinc-50">{row.name}</div>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400">{row.email}</div>
                  </td>

                  <td className={cellClasses}>
                    {isAdmin ? (
                      <Pill tone="positive">Administrator · always sees all</Pill>
                    ) : (
                      <div
                        role="group"
                        aria-label={`Customer visibility for ${row.name}`}
                        className="inline-flex"
                      >
                        <button
                          type="button"
                          aria-pressed={row.can_view_all_customers === 1}
                          className={`${optionBase} ${row.can_view_all_customers === 1 ? optionOn : optionOff}`}
                          disabled={busy}
                          onClick={() => change(row, true)}
                        >
                          All customers
                        </button>
                        <button
                          type="button"
                          aria-pressed={row.can_view_all_customers === 0}
                          className={`${optionBase} ${row.can_view_all_customers === 0 ? optionOn : optionOff}`}
                          disabled={busy}
                          onClick={() => change(row, false)}
                        >
                          Own + groups
                        </button>
                      </div>
                    )}
                  </td>

                  <td className={cellClasses}>
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      {formatNumber(row.visible_customers)}
                    </span>{' '}
                    of {formatNumber(totalCustomers)}
                    {!seesAll && row.visible_customers === 0 ? (
                      <div className="text-xs text-amber-700 dark:text-amber-400">
                        Nothing visible — this account starts from an empty CRM.
                      </div>
                    ) : null}
                  </td>

                  <td className={cellClasses}>
                    {seesAll ? (
                      <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span>
                    ) : (
                      <div className="space-y-1 text-xs">
                        <div>
                          {formatNumber(row.own_customers)} personally
                          {row.group_customers > 0
                            ? ` · ${formatNumber(row.group_customers)} via groups`
                            : ''}
                        </div>
                        <div className="text-zinc-500 dark:text-zinc-400">
                          {groups ? `Groups: ${groups}` : 'No assignment groups'}
                        </div>
                      </div>
                    )}
                  </td>

                  <td className={cellClasses}>
                    {isAdmin ? (
                      <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span>
                    ) : row.last_changed_at ? (
                      <div className="space-y-1 text-xs">
                        <div className="text-zinc-700 dark:text-zinc-300">
                          {formatDateTime(row.last_changed_at)}
                        </div>
                        <div className="text-zinc-500 dark:text-zinc-400">
                          {row.last_changed_by ? `by ${row.last_changed_by}` : 'by an unknown account'}
                          {row.last_change_scope
                            ? ` · ${CHANGE_SCOPE_LABELS[row.last_change_scope] ?? row.last_change_scope}`
                            : ''}
                        </div>
                      </div>
                    ) : seesAll ? (
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">Never changed</span>
                    ) : (
                      <div className="space-y-1 text-xs">
                        <div className="font-medium text-amber-700 dark:text-amber-400">
                          Set outside this screen — no audit record.
                        </div>
                        <div className="text-zinc-500 dark:text-zinc-400">Changing it here starts the trail.</div>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
