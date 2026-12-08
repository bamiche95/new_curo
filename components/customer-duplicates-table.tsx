'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Trash2 } from 'lucide-react';

import { AssigneeCell } from '@/components/assignee-cell';
import { archiveCustomersAction } from '@/lib/customer-actions';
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
 * The list of suspected duplicate customers, and the one place a copy is deleted from.
 *
 * It is a Client Component because of the selection and the delete, but nothing else has
 * moved: every account is a plain link that opens in a new tab with `from=` set, so the
 * group the reader was comparing is still there on the way back. The Tier, Group and Why
 * cells span a whole group (`rowSpan`), because a group is the unit that matters — three
 * accounts in one group share one reason. Everything else, the owner included, belongs to
 * the account on its own row: a copy can sit with a different person than the survivor.
 *
 * The checkbox is per *account*, not per group: the copy is what gets ticked and the
 * survivor stays behind. Deleting is the same soft delete the customers table offers — the
 * account leaves every list, lookup and picklist, but nothing is destroyed and an
 * administrator can restore it from /customers/archived. A group only exists while two of
 * its accounts do (`groupPossibleDuplicates` drops a single member), so archiving the copy
 * is what makes the row disappear — which is why the confirm says so out loud when the
 * tick covers a whole group.
 */

/** Ticked ids. A record rather than a Set, so it spreads and compares like React state. */
type Selection = Record<string, boolean>;

/** Stable empty value, so "nothing is selected" never creates a new object. */
const NO_SELECTION: Selection = {};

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
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isDeleting, startDelete] = useTransition();

  /** Every account on screen, flattened out of its group: the unit that gets ticked. */
  const members = groups.flatMap((group) => group.members);

  /**
   * Selection belongs to one row set, so the ids are stored beside a signature of the rows
   * they were chosen from: a new tier tab, a new search — or the re-render after a delete —
   * can never leave an id ticked that is no longer on screen.
   */
  const rowSignature = members.map((member) => member.id).join(',');
  const [selection, setSelection] = useState<{ signature: string; ids: Selection }>({
    signature: '',
    ids: NO_SELECTION,
  });
  const selected = selection.signature === rowSignature ? selection.ids : NO_SELECTION;

  /** Only ids that are actually shown are ever sent to the server. */
  const selectedIds = members
    .filter((member) => selected[member.id] === true)
    .map((member) => member.id);
  const allSelected = members.length > 0 && selectedIds.length === members.length;
  const someSelected = selectedIds.length > 0 && !allSelected;

  const selectOne = (id: string, next: boolean): void => {
    setSelection((current) => {
      const base = current.signature === rowSignature ? current.ids : NO_SELECTION;
      return { signature: rowSignature, ids: { ...base, [id]: next } };
    });
  };

  const selectAll = (next: boolean): void => {
    if (!next) {
      setSelection({ signature: rowSignature, ids: NO_SELECTION });
      return;
    }
    const ids: Selection = {};
    for (const member of members) ids[member.id] = true;
    setSelection({ signature: rowSignature, ids });
  };

  /**
   * Delete = soft delete, the same one the customers table offers: the accounts leave every
   * view, but nothing is destroyed and an administrator can restore them. Ticking every
   * account of a group leaves nothing to compare, so the confirm says that out loud.
   */
  const deleteSelected = (): void => {
    if (selectedIds.length === 0) return;

    const count = selectedIds.length;
    const emptied = groups.filter((group) =>
      group.members.every((member) => selected[member.id] === true)
    );
    const confirmed = window.confirm(
      `Delete ${count} customer${count === 1 ? '' : 's'}?\n\n` +
        'They disappear from every list, lookup and picklist, but nothing is destroyed: ' +
        'an administrator can restore them from the Archived customers page.' +
        (emptied.length === 0
          ? ''
          : `\n\nThis ticks every account in group ${emptied
              .map((group) => group.id)
              .join(', ')}, so nothing will be left to compare.`)
    );
    if (!confirmed) return;

    setError(null);
    setNotice(null);
    startDelete(async () => {
      const result = await archiveCustomersAction({ ids: selectedIds });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setNotice(
        `${formatNumber(result.archived)} customer${result.archived === 1 ? '' : 's'} archived — an administrator can restore them from Archived customers.`
      );
    });
  };

  if (groups.length === 0) {
    return (
      <section className="crm-panel rounded-xl border px-5 py-8">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          {emptyHint ?? 'No suspected duplicates for this filter.'}
        </p>
        {notice ? (
          <p role="status" className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">
            {notice}
          </p>
        ) : null}
      </section>
    );
  }

  return (
    <section className="crm-panel overflow-hidden rounded-xl border">
      {/* The selection bar sits above the table, so it stays visible while the rows scroll
          sideways on a laptop. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <span className="text-xs text-zinc-500 dark:text-zinc-400">
          {selectedIds.length === 0
            ? 'Tick the copies to delete — the survivor stays behind.'
            : `${formatNumber(selectedIds.length)} of ${formatNumber(members.length)} selected`}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {error ? (
            <span
              role="alert"
              className="rounded-full bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 dark:bg-red-950/60 dark:text-red-300"
            >
              {error}
            </span>
          ) : null}
          {notice ? (
            <span
              role="status"
              className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
            >
              {notice}
            </span>
          ) : null}
          <button
            type="button"
            onClick={deleteSelected}
            disabled={selectedIds.length === 0 || isDeleting}
            title={
              selectedIds.length === 0
                ? 'Tick the customers to delete'
                : `Delete ${selectedIds.length} customer${selectedIds.length === 1 ? '' : 's'}`
            }
            className="crm-danger-button inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium shadow-sm transition disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 aria-hidden="true" size={14} />
            {isDeleting ? 'Deleting…' : 'Delete selected'}
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[1120px] border-collapse text-sm">
          <thead className="crm-section-heading border-b border-zinc-200 dark:border-zinc-800">
            <tr>
              {/* Hand-rendered rather than a data column, exactly like the customers table:
                  it selects rows, not a field. */}
              <th scope="col" className={`${headerClasses} w-10`}>
                <input
                  type="checkbox"
                  aria-label="Select all customers shown"
                  title="Select all shown"
                  checked={allSelected}
                  ref={(node) => {
                    // Set through the ref, not an effect: the box is only indeterminate while
                    // some, but not all, rows are ticked.
                    if (node) node.indeterminate = someSelected;
                  }}
                  onChange={(event) => selectAll(event.target.checked)}
                  disabled={isDeleting}
                  className="h-4 w-4 cursor-pointer rounded accent-zinc-900 dark:accent-zinc-100"
                />
              </th>
              <th className={headerClasses}>Tier</th>
              <th className={headerClasses}>Group</th>
              <th className={headerClasses}>Why</th>
              <th className={headerClasses}>Account #</th>
              <th className={headerClasses}>Account</th>
              <th className={headerClasses}>Assigned to</th>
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
                <tr
                  key={member.id}
                  className={`align-top hover:bg-zinc-50 dark:hover:bg-zinc-900/60 ${
                    selected[member.id] === true ? 'bg-zinc-100/70 dark:bg-zinc-900/80' : ''
                  }`}
                >
                  <td className="w-10 px-3 py-2 align-top">
                    {/* `h-5` matches the text cells' line box, so the box sits on the first
                        line of a multi-row group rather than between the rows. */}
                    <span className="flex h-5 items-center">
                      <input
                        type="checkbox"
                        aria-label={`Select ${member.name} (${member.account_no})`}
                        checked={selected[member.id] === true}
                        onChange={(event) => selectOne(member.id, event.target.checked)}
                        disabled={isDeleting}
                        className="h-4 w-4 cursor-pointer rounded accent-zinc-900 dark:accent-zinc-100"
                      />
                    </span>
                  </td>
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
                  <td className="px-3 py-2">
                    <AssigneeCell
                      assignedToName={member.assigned_to_name}
                      assignedGroupName={member.assigned_group_name}
                    />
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

