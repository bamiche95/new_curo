import Link from 'next/link';

import type { DuplicateListGroup } from '@/lib/data/customer-duplicates';
import { TIER_LABELS, signalSummary, type DuplicateTier } from '@/lib/customer-duplicates';
import { formatNumber } from '@/lib/format';
import { withFrom } from '@/lib/return-to';

/** Tier A is the only one that stops a create, so only it is coloured as a warning. */
const TIER_BADGE_CLASSES: Record<DuplicateTier, string> = {
  A: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
  B: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  C: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  D: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200',
  E: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200',
};

const headerClasses =
  'whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400';

function orDash(value: string | null): string {
  return value && value.trim() !== '' ? value : '—';
}

/**
 * The read-only list of suspected duplicate customers.
 *
 * It is a Server Component: every row is a plain link, the tier tabs are links and the
 * search is a GET form, so the whole screen is shareable, bookmarkable and survives a
 * refresh. Nothing here merges, deletes or selects — the page is for deciding what to do
 * with a pair by hand, and the account links open in a new tab so the group stays put.
 *
 * The Tier, Group and Why cells span a whole group (`rowSpan`), because a group is the
 * unit that matters: three accounts in one group share one reason.
 */
export function CustomerDuplicatesTable({
  groups,
  listHref,
  emptyHint,
}: {
  groups: DuplicateListGroup[];
  /** This page's current URL, carried into each account as `from=`. */
  listHref: string;
  /** Shown under an empty table, e.g. to explain a narrowed access scope. */
  emptyHint?: string;
}) {
  if (groups.length === 0) {
    return (
      <section className="crm-panel rounded-xl border">
        <p className="px-5 py-8 text-sm text-zinc-500 dark:text-zinc-400">
          {emptyHint ?? 'No suspected duplicates for this filter.'}
        </p>
      </section>
    );
  }

  return (
    <section className="crm-panel overflow-hidden rounded-xl border">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[960px] border-collapse text-sm">
          <thead className="crm-section-heading border-b border-zinc-200 dark:border-zinc-800">
            <tr>
              <th className={headerClasses}>Tier</th>
              <th className={headerClasses}>Group</th>
              <th className={headerClasses}>Why</th>
              <th className={headerClasses}>Account #</th>
              <th className={headerClasses}>Account</th>
              <th className={headerClasses}>Email</th>
              <th className={headerClasses}>Phone</th>
              <th className={headerClasses}>Postcode</th>
              <th className={`${headerClasses} text-right`}>Contacts</th>
              <th className={`${headerClasses} text-right`}>Comms</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {groups.map((group) =>
              group.members.map((member, index) => (
                <tr key={member.id} className="align-top hover:bg-zinc-50 dark:hover:bg-zinc-900/60">
                  {index === 0 ? (
                    <>
                      <td rowSpan={group.members.length} className="px-3 py-2">
                        <span
                          title={TIER_LABELS[group.tier]}
                          className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-xs font-semibold ${TIER_BADGE_CLASSES[group.tier]}`}
                        >
                          {group.tier}
                        </span>
                      </td>
                      <td
                        rowSpan={group.members.length}
                        className="whitespace-nowrap px-3 py-2 font-mono text-xs text-zinc-600 dark:text-zinc-300"
                      >
                        {group.id}
                      </td>
                      <td
                        rowSpan={group.members.length}
                        className="px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300"
                      >
                        {signalSummary(group.signals)}
                      </td>
                    </>
                  ) : null}

                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-zinc-600 dark:text-zinc-300">
                    {member.account_no}
                  </td>
                  <td className="px-3 py-2">
                    <Link
                      href={withFrom(`/customers/${member.id}`, listHref)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-zinc-900 underline dark:text-zinc-50"
                    >
                      {member.name}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-zinc-700 dark:text-zinc-300">{orDash(member.email)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-zinc-700 dark:text-zinc-300">
                    {orDash(member.phone)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-zinc-700 dark:text-zinc-300">
                    {orDash(member.postcode)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right text-zinc-700 tabular-nums dark:text-zinc-300">
                    {formatNumber(member.contacts)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right text-zinc-700 tabular-nums dark:text-zinc-300">
                    {formatNumber(member.communications)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

