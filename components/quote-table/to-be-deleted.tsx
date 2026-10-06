'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';

import { Pill } from '@/components/badges';
import { QUOTE_TONES } from '@/components/customer-detail/section';
import { cancelQuoteDeletionAction, deleteQuotesAction } from '@/lib/quote-actions';
import type { QuoteDeletionRow } from '@/lib/data/types';
import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { QUOTE_STATUSES } from '@/lib/quote-query';

/** The stored status code as the status list spells it (`DELIVERED` → `Delivered`). */
const STATUS_LABELS = new Map(QUOTE_STATUSES.map((status) => [status.key, status.label]));

const buttonClasses =
  'crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const dangerClasses =
  'crm-danger-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const cellClasses = 'px-4 py-3 text-zinc-600 dark:text-zinc-400';
const headClasses = 'px-4 py-2 font-medium';
const headRightClasses = 'px-4 py-2 text-right font-medium';

type Selection = Record<string, boolean>;

/** Stable empty value, so "nothing is selected" never creates a new object. */
const NO_SELECTION: Selection = {};
/**
 * The administrator's review screen for quotes marked for deletion.
 *
 * Deleting permanently is the irreversible step: it removes the quote and its line
 * items and writes a `QUOTE_DELETED` row on the customer's activity trail. Refusing a
 * request is the reversible one — the quote reappears everywhere, untouched. Both are
 * re-checked in the data layer, because a 404 does not stop a direct POST.
 */
export function QuotesAwaitingDeletion({ rows }: { rows: QuoteDeletionRow[] }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  /**
   * The selection is stored with a signature of the list it was made on, so after an
   * action (the list re-renders) nothing stays selected but ids that are still listed.
   */
  const signature = rows.map((row) => row.id).join(',');
  const [selection, setSelection] = useState<{ signature: string; ids: Selection }>({
    signature: '',
    ids: NO_SELECTION,
  });
  const selected = selection.signature === signature ? selection.ids : NO_SELECTION;
  const selectedIds = rows.filter((row) => selected[row.id]).map((row) => row.id);
  const allSelected = rows.length > 0 && selectedIds.length === rows.length;

  const toggle = (id: string, next: boolean) =>
    setSelection((current) => ({
      signature,
      ids: { ...(current.signature === signature ? current.ids : NO_SELECTION), [id]: next },
    }));

  const toggleAll = (next: boolean) =>
    setSelection({
      signature,
      ids: next ? Object.fromEntries(rows.map((row) => [row.id, true])) : NO_SELECTION,
    });

  const run = (ids: string[], action: 'delete' | 'refuse') => {
    if (ids.length === 0) return;

    const count = ids.length;
    const noun = `quote${count === 1 ? '' : 's'}`;
    const confirmed =
      action === 'delete'
        ? window.confirm(
            `Permanently delete ${count} ${noun}?\n\n` +
              "This removes the quote and its line items for good, and records it on the customer's " +
              'activity trail. It cannot be undone.'
          )
        : window.confirm(
            `Refuse the deletion request for ${count} ${noun}?\n\n` +
              "The quotes reappear on the quotes table and on their customer's Quotes tab, untouched."
          );
    if (!confirmed) return;

    setError(null);
    startTransition(async () => {
      const result =
        action === 'delete'
          ? await deleteQuotesAction({ ids })
          : await cancelQuoteDeletionAction({ ids });
      if (!result.ok) setError(result.error);
    });
  };

  const row = (entry: QuoteDeletionRow) => (
    <tr key={entry.id} className="align-middle">
      <td className={cellClasses}>
        <input
          type="checkbox"
          aria-label={`Select ${entry.quote_name}`}
          checked={Boolean(selected[entry.id])}
          disabled={pending}
          onChange={(event) => toggle(entry.id, event.target.checked)}
          className="h-4 w-4 cursor-pointer"
        />
      </td>
      <td className={cellClasses}>
        <Link
          href={`/quotes/${entry.id}?preview=1`}
          aria-label={`Open ${entry.quote_name}`}
          className="font-medium text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-100"
        >
          {entry.quote_name}
        </Link>
        <Link
          href={`/quotes/${entry.id}/print?preview=1`}
          aria-label={`Preview the document for ${entry.quote_name}`}
          className="ml-2 text-xs text-zinc-500 underline-offset-2 hover:underline dark:text-zinc-400"
        >
          Document
        </Link>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {entry.quote_no ?? 'No number'} · {formatDate(entry.quote_date)}
        </p>
      </td>
      <td className={cellClasses}>
        <Link
          href={`/customers/${entry.customer_id}`}
          aria-label={`Open customer ${entry.customer_name}`}
          className="underline-offset-2 hover:underline"
        >
          {entry.customer_name}
        </Link>
      </td>
      <td className={cellClasses}>{entry.contact_name ?? '—'}</td>
      <td className={cellClasses}>
        <Pill tone={QUOTE_TONES[entry.status] ?? 'neutral'}>
          {STATUS_LABELS.get(entry.status) ?? entry.status}
        </Pill>
      </td>
      <td className={`${cellClasses} text-right`}>{formatMoney(entry.amount, entry.currency)}</td>
      <td className={cellClasses}>
        {entry.delete_requested_by_name ?? 'Unknown'}
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {formatDateTime(entry.delete_requested_at)}
        </p>
      </td>
      <td className={cellClasses}>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={dangerClasses}
            disabled={pending}
            onClick={() => run([entry.id], 'delete')}
          >
            <Trash2 aria-hidden="true" size={13} />
            Delete permanently
          </button>
          <button
            type="button"
            className={buttonClasses}
            disabled={pending}
            onClick={() => run([entry.id], 'refuse')}
          >
            <RotateCcw aria-hidden="true" size={13} />
            Refuse
          </button>
        </div>
      </td>
    </tr>
  );

  if (rows.length === 0) {
    return (
      <p className="px-4 py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
        Nothing is waiting for approval. Quotes marked for deletion on the{' '}
        <Link href="/quotes" className="underline">
          quotes table
        </Link>{' '}
        or a customer&apos;s Quotes tab show up here.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={pending}
              onChange={(event) => toggleAll(event.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer"
            />
            Select all
          </label>
          <span>
            {selectedIds.length === 0 ? 'Select quotes to act on' : `${selectedIds.length} selected`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonClasses}
            disabled={selectedIds.length === 0 || pending}
            onClick={() => run(selectedIds, 'refuse')}
          >
            <RotateCcw aria-hidden="true" size={14} />
            Refuse
          </button>
          <button
            type="button"
            className={dangerClasses}
            disabled={selectedIds.length === 0 || pending}
            onClick={() => run(selectedIds, 'delete')}
          >
            <Trash2 aria-hidden="true" size={14} />
            {pending ? 'Working…' : 'Delete permanently'}
          </button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="px-4 text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="crm-data-table w-full border-collapse text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            <tr className="border-b border-zinc-200 dark:border-zinc-800">
              <th scope="col" className="w-10 px-4 py-2" />
              <th scope="col" className={headClasses}>Quote</th>
              <th scope="col" className={headClasses}>Customer</th>
              <th scope="col" className={headClasses}>Contact</th>
              <th scope="col" className={headClasses}>Status</th>
              <th scope="col" className={headRightClasses}>Amount</th>
              <th scope="col" className={headClasses}>Requested</th>
              <th scope="col" className={headClasses}>Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">{rows.map(row)}</tbody>
        </table>
      </div>

      <p className="px-4 text-xs text-zinc-500 dark:text-zinc-400">
        {formatNumber(rows.length)} quote{rows.length === 1 ? '' : 's'} waiting for a decision.
      </p>
    </div>
  );
}
