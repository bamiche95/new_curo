'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Eye, Trash2 } from 'lucide-react';

import { EmptyRow, SectionCard } from '@/components/customer-detail/section';
import { DocumentExpiryPill } from '@/components/document/document-expiry-pill';
import { DocumentPreviewDialog } from '@/components/document/document-preview-dialog';
import { DocumentUploadDialog } from '@/components/document/document-upload-dialog';
import { requestDocumentDeletionAction } from '@/lib/document-actions';
import { formatBytes, formatDateTime } from '@/lib/format';
import { withFrom } from '@/lib/return-to';
import type { DocumentRow } from '@/lib/data/types';

type Selection = Record<string, boolean>;

/** Stable empty value, so "nothing is selected" never creates a new object. */
const NO_SELECTION: Selection = {};

/**
 * The customer's documents: the files themselves, soonest expiry first.
 *
 * A row is the whole document at a glance — title, the name it was uploaded as, its size
 * and type, who filed it and when it lapses — and clicking the title opens the file in a
 * dialog, which is what people actually want from a documents tab. The "Open" link goes
 * to the document's own record page, where it can be edited.
 *
 * Rows carry a checkbox so a selection can be marked for deletion, which hides them from
 * this tab, the tab count and the dashboard until an administrator approves or refuses
 * the request on `/documents/to-be-deleted`.
 *
 * There is no delete *from here*, not even for an administrator: a document and its file
 * are only ever destroyed on that review screen, so nothing can disappear without a
 * request behind it. (The quotes tab is the exception — see README, "Deleting a
 * document".)
 */
export function DocumentsTab({
  customerId,
  documents,
  from,
}: {
  customerId: string;
  documents: DocumentRow[];
  /** The list the customer was opened from, so every way out keeps the way back. */
  from: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  /** The document shown in the preview dialog, by id. */
  const [previewId, setPreviewId] = useState<string | null>(null);

  /**
   * Selection belongs to one list: the ids are stored with a signature of the rows they
   * were chosen from, so the re-render after a deletion can never leave anything
   * selected — or select a row that is no longer there.
   */
  const signature = documents.map((document) => document.id).join(',');
  const [selection, setSelection] = useState<{ signature: string; ids: Selection }>({
    signature: '',
    ids: NO_SELECTION,
  });
  const selected = selection.signature === signature ? selection.ids : NO_SELECTION;
  const selectedIds = documents.filter((document) => selected[document.id]).map((document) => document.id);
  const allSelected = documents.length > 0 && selectedIds.length === documents.length;

  const previewed = previewId ? documents.find((document) => document.id === previewId) ?? null : null;

  const toggle = (id: string, next: boolean) =>
    setSelection((current) => ({
      signature,
      ids: { ...(current.signature === signature ? current.ids : NO_SELECTION), [id]: next },
    }));

  const toggleAll = (next: boolean) =>
    setSelection({
      signature,
      ids: next ? Object.fromEntries(documents.map((document) => [document.id, true])) : NO_SELECTION,
    });

  /**
   * Marks the selection for deletion. This is the only write the tab offers: the row and
   * its file are destroyed on `/documents/to-be-deleted`, by an administrator, and
   * nowhere else — so the confirmation promises a request, not a deletion.
   */
  const run = () => {
    if (selectedIds.length === 0) return;

    const count = selectedIds.length;
    const noun = `document${count === 1 ? '' : 's'}`;
    const confirmed = window.confirm(
      `Mark ${count} ${noun} for deletion?\n\n` +
        'They leave this tab, the tab count and the dashboard until an administrator ' +
        'approves or refuses the request. Nothing is deleted yet.'
    );
    if (!confirmed) return;

    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await requestDocumentDeletionAction({ ids: selectedIds });
      if (result.ok) setNotice(result.message);
      else setError(result.error);
    });
  };
  return (
    <SectionCard title="Documents" count={documents.length}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4">
        <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
          {documents.length > 0 ? (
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
          <span>Marking hides a document until an administrator approves the deletion.</span>
          {notice ? (
            <span role="status" className="text-green-700 dark:text-green-400">
              {notice}
            </span>
          ) : null}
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
              {pending ? 'Marking…' : 'Mark for delete'}
            </button>
          ) : null}
          <DocumentUploadDialog customerId={customerId} />
        </div>
      </div>

      {documents.length === 0 ? (
        <EmptyRow>
          No documents yet. Use <span className="font-medium">Add document</span> to upload the first one.
        </EmptyRow>
      ) : (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {documents.map((document) => (
            <li
              key={document.id}
              className={`flex flex-wrap items-center justify-between gap-2 px-5 py-4 text-sm ${
                selected[document.id] ? 'bg-zinc-50 dark:bg-zinc-900/60' : ''
              }`}
            >
              <div className="flex min-w-0 items-start gap-3">
                <input
                  type="checkbox"
                  aria-label={`Select ${document.title ?? document.original_name ?? 'document'}`}
                  checked={Boolean(selected[document.id])}
                  disabled={pending}
                  onChange={(event) => toggle(document.id, event.target.checked)}
                  className="mt-1 h-4 w-4 cursor-pointer"
                />
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => setPreviewId(document.id)}
                    className="inline-flex items-center gap-1.5 text-left font-medium text-zinc-900 hover:underline dark:text-zinc-100"
                  >
                    <Eye aria-hidden="true" size={14} className="text-zinc-400 dark:text-zinc-500" />
                    {document.title ?? document.original_name ?? 'Untitled document'}
                  </button>
                  <Link
                    href={withFrom(`/documents/${document.id}`, from)}
                    className="ml-2 text-xs text-zinc-500 underline-offset-2 hover:underline dark:text-zinc-400"
                  >
                    Open
                  </Link>
                  <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {document.original_name ?? 'Stored file'}
                    {` · ${document.document_type ?? 'File'} · ${formatBytes(document.file_size)}`}
                    {` · added ${formatDateTime(document.created_at)}`}
                    {document.created_by_name ? ` by ${document.created_by_name}` : ''}
                  </p>
                  {document.description ? (
                    <p className="mt-1 line-clamp-2 text-xs text-zinc-600 dark:text-zinc-400">
                      {document.description}
                    </p>
                  ) : null}
                </div>
              </div>
              <DocumentExpiryPill date={document.document_expiry_date} />
            </li>
          ))}
        </ul>
      )}

      {previewed ? (
        <DocumentPreviewDialog document={previewed} from={from} onClose={() => setPreviewId(null)} />
      ) : null}
    </SectionCard>
  );
}
