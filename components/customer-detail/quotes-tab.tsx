'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Trash2 } from 'lucide-react';

import { Pill } from '@/components/badges';
import { EmptyRow, QUOTE_TONES, SectionCard } from '@/components/customer-detail/section';
import { deleteQuotesAction, requestQuoteDeletionAction } from '@/lib/quote-actions';
import { formatDate, formatMoney } from '@/lib/format';
import type { QuoteRow } from '@/lib/data/types';

type Selection = Record<string, boolean>;

/** Stable empty value, so "nothing is selected" never creates a new object. */
const NO_SELECTION: Selection = {};

/**
 * The customer's quotes, newest first as the data layer returns them, each linking
 * through to its record — where it can be read, edited and printed — with a Print link
 * beside it straight to the document. The button raises a new quote with this account
 * already selected (`/quotes/new?customer=<id>`).
 *
 * Rows carry a checkbox so a selection can be removed: an administrator deletes
 * outright, everyone else marks the quotes for an administrator to review on
 * `/quotes/to-be-deleted`, which hides them but destroys nothing.
 */
export function QuotesTab({
  customerId,
  quotes,
  isAdmin,
}: {
  customerId: string;
  quotes: QuoteRow[];
  isAdmin: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  /**
   * Selection belongs to one list: the ids are stored together with a signature of the
   * rows they were chosen from, so the re-render after a deletion can never leave
   * anything selected.
   */
  const signature = quotes.map((quote) => quote.id).join(',');
  const [selection, setSelection] = useState<{ signature: string; ids: Selection }>({
    signature: '',
    ids: NO_SELECTION,
  });
  const selected = selection.signature === signature ? selection.ids : NO_SELECTION;
  const selectedIds = quotes.filter((quote) => selected[quote.id]).map((quote) => quote.id);
  const allSelected = quotes.length > 0 && selectedIds.length === quotes.length;

  const toggle = (id: string, next: boolean) =>
    setSelection((current) => ({
      signature,
      ids: { ...(current.signature === signature ? current.ids : NO_SELECTION), [id]: next },
    }));

  const toggleAll = (next: boolean) =>
    setSelection({
      signature,
      ids: next ? Object.fromEntries(quotes.map((quote) => [quote.id, true])) : NO_SELECTION,
    });

  const run = () => {
    if (selectedIds.length === 0) return;

    const count = selectedIds.length;
    const noun = `quote${count === 1 ? '' : 's'}`;
    const confirmed = isAdmin
      ? window.confirm(
          `Permanently delete ${count} ${noun}?\n\n` +
            "This removes the quote and its line items for good, and records it on this customer's " +
            'activity trail. It cannot be undone.'
        )
      : window.confirm(
          `Mark ${count} ${noun} for deletion?\n\n` +
            'They leave this list, the dashboard and their own documents until an administrator ' +
            'approves or refuses the request. Nothing is deleted.'
        );
    if (!confirmed) return;

    setError(null);
    startTransition(async () => {
      const result = isAdmin
        ? await deleteQuotesAction({ ids: selectedIds })
        : await requestQuoteDeletionAction({ ids: selectedIds });
      if (!result.ok) setError(result.error);
    });
  };

  return (
    <SectionCard title="Quotes" count={quotes.length}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4">
        <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
          {quotes.length > 0 ? (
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
          ) : null}
          {selectedIds.length > 0 ? <span>{selectedIds.length} selected</span> : null}
          <span>
            {isAdmin
              ? 'Deleting removes the quote and its lines for good.'
              : 'Marking hides a quote until an administrator approves the deletion.'}
          </span>
          {error ? (
            <span role="alert" className="text-red-600 dark:text-red-400">
              {error}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedIds.length > 0 ? (
            <button
              type="button"
              onClick={run}
              disabled={pending}
              className="crm-danger-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 aria-hidden="true" size={13} />
              {pending ? (isAdmin ? 'Deleting…' : 'Marking…') : isAdmin ? 'Delete' : 'Mark for delete'}
            </button>
          ) : null}
          <Link
            href={`/quotes/new?customer=${customerId}`}
            className="crm-primary-button rounded-lg px-3 py-1.5 text-xs font-semibold transition"
          >
            New quote
          </Link>
        </div>
      </div>

      {quotes.length === 0 ? (
        <EmptyRow>No quotes yet.</EmptyRow>
      ) : (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {quotes.map((quote) => (
            <li
              key={quote.id}
              className={`flex flex-wrap items-center justify-between gap-2 px-5 py-4 text-sm ${
                selected[quote.id] ? 'bg-zinc-50 dark:bg-zinc-900/60' : ''
              }`}
            >
              <div className="flex min-w-0 items-start gap-3">
                <input
                  type="checkbox"
                  aria-label={`Select ${quote.quote_name}`}
                  checked={Boolean(selected[quote.id])}
                  disabled={pending}
                  onChange={(event) => toggle(quote.id, event.target.checked)}
                  className="mt-1 h-4 w-4 cursor-pointer"
                />
                <div>
                  <Link
                    href={`/quotes/${quote.id}`}
                    className="font-medium text-zinc-900 hover:underline dark:text-zinc-100"
                  >
                    {quote.quote_name}
                  </Link>
                  <Link
                    href={`/quotes/${quote.id}/print`}
                    className="ml-2 text-xs text-zinc-500 underline-offset-2 hover:underline dark:text-zinc-400"
                  >
                    Print
                  </Link>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {quote.quote_no ?? 'No number'} · {formatDate(quote.quote_date)}
                    {quote.valid_until ? ` · valid until ${formatDate(quote.valid_until)}` : ''}
                    {quote.quote_type_name ? ` · ${quote.quote_type_name}` : ''}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-zinc-700 dark:text-zinc-300">{formatMoney(quote.amount, quote.currency)}</span>
                <Pill tone={QUOTE_TONES[quote.status] ?? 'neutral'}>{quote.status}</Pill>
              </div>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
