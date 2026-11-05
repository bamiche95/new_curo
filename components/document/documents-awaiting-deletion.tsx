'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';

import { DocumentExpiryPill } from '@/components/document/document-expiry-pill';
import { cancelDocumentDeletionAction, deleteDocumentsAction } from '@/lib/document-actions';
import { formatBytes, formatDateTime, formatNumber } from '@/lib/format';
import type { DocumentDeletionRow } from '@/lib/data/types';

const buttonClasses =
  'crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const dangerClasses =
  'crm-danger-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const cellClasses = 'px-4 py-3 text-zinc-600 dark:text-zinc-400';
const headClasses = 'px-4 py-2 font-medium';

type Selection = Record<string, boolean>;

/** Stable empty value, so "nothing is selected" never creates a new object. */
const NO_SELECTION: Selection = {};

/**
 * The administrator's review screen for documents marked for deletion.
 *
 * Deleting permanently is the irreversible step: it removes the row, the file on disk
 * and writes a `DOCUMENT_DELETED` row on the customer's activity trail. Refusing a
 * request is the reversible one — the document reappears on the tab, the tab count and
 * the dashboard, untouched. Both are re-checked in the data layer, because a 404 does not
 * stop a direct POST.
 */
export function DocumentsAwaitingDeletion({ rows }: { rows: DocumentDeletionRow[] }) {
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
    const noun = `document${count === 1 ? '' : 's'}`;
    const confirmed =
      action === 'delete'
        ? window.confirm(
            `Permanently delete ${count} ${noun}?\n\n` +
              'This removes the record and the file itself for good, and records it on the ' +
              "customer's activity trail. It cannot be undone."
          )
        : window.confirm(
            `Refuse the deletion request for ${count} ${noun}?\n\n` +
              "The documents reappear on their customer's Documents tab, untouched."
          );
    if (!confirmed) return;

    setError(null);
    startTransition(async () => {
      const result =
        action === 'delete'
          ? await deleteDocumentsAction({ ids })
          : await cancelDocumentDeletionAction({ ids });
      if (!result.ok) setError(result.error);
    });
  };

  const row = (entry: DocumentDeletionRow) => (
    <tr key={entry.id} className="align-middle">
      <td className={cellClasses}>
        <input
          type="checkbox"
          aria-label={`Select ${entry.title ?? entry.original_name ?? 'document'}`}
          checked={Boolean(selected[entry.id])}
          disabled={pending}
          onChange={(event) => toggle(entry.id, event.target.checked)}
          className="h-4 w-4 cursor-pointer"
        />
      </td>
      <td className={cellClasses}>
        <Link
          href={`/documents/${entry.id}?preview=1`}
          aria-label={`Open ${entry.title ?? entry.original_name ?? 'document'}`}
          className="font-medium text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-100"
        >
          {entry.title ?? entry.original_name ?? 'Untitled document'}
        </Link>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {entry.original_name ?? 'Stored file'} · {entry.document_type ?? 'File'} ·{' '}
          {formatBytes(entry.file_size)} · added {formatDateTime(entry.created_at)}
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
      <td className={cellClasses}>
        <DocumentExpiryPill date={entry.document_expiry_date} />
      </td>
      <td className={cellClasses}>
        {entry.delete_requested_by_name ?? 'Unknown'}
        {entry.uploaded_by_name ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">uploaded by {entry.uploaded_by_name}</p>
        ) : null}
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{formatDateTime(entry.delete_requested_at)}</p>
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
        Nothing is waiting for approval. Documents marked for deletion on a customer&apos;s{' '}
        <Link href="/customers" className="underline">
          Documents tab
        </Link>{' '}
        show up here.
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
            {selectedIds.length === 0 ? 'Select documents to act on' : `${selectedIds.length} selected`}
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
              <th scope="col" className={headClasses}>Document</th>
              <th scope="col" className={headClasses}>Customer</th>
              <th scope="col" className={headClasses}>Expires</th>
              <th scope="col" className={headClasses}>Requested</th>
              <th scope="col" className={headClasses}>Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">{rows.map(row)}</tbody>
        </table>
      </div>

      <p className="px-4 text-xs text-zinc-500 dark:text-zinc-400">
        {formatNumber(rows.length)} document{rows.length === 1 ? '' : 's'} waiting for a decision.
      </p>
    </div>
  );
}
