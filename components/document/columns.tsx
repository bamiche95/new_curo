'use client';

import type { ColumnDef } from '@tanstack/react-table';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { DocumentExpiryPill } from '@/components/document/document-expiry-pill';
import type { ListTableFeatureSet } from '@/components/table/table-config';
import type { DocumentListRow } from '@/lib/data/types';
import { DOCUMENT_COLUMNS, type DocumentColumnKey } from '@/lib/document-query';
import { formatBytes, formatDateTime } from '@/lib/format';
import { withFrom } from '@/lib/return-to';

const MUTED = <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span>;

/** What opening a row means here: the file, in a dialog, without leaving the list. */
export type DocumentPreviewHandler = (document: DocumentListRow) => void;

/** What a document is called when the reader never gave it a title. */
function documentName(row: DocumentListRow): string {
  return row.title ?? row.original_name ?? 'Untitled document';
}

/**
 * Cell renderers, one per registry key.
 *
 * The Document cell carries an `after:absolute after:inset-0` pseudo-element, so a click
 * anywhere on the row opens the file for a look — which is what a documents list is
 * for — while staying one real button (keyboard and screen readers reach it as itself).
 * Its "Record" link is the way to the document's own page, where it can be edited, and
 * the Customer cell is a second real link; `relative z-10` keeps both above the
 * row-wide overlay.
 *
 * `listHref` is the documents table's own URL, handed to both links so the page they
 * open can offer the way back to this exact list (see `lib/return-to.ts`).
 */
const CELLS: Record<
  DocumentColumnKey,
  (row: DocumentListRow, listHref: string, onPreview: DocumentPreviewHandler) => ReactNode
> = {
  title: (row, listHref, onPreview) => (
    <span className="flex min-w-0 flex-col gap-0.5">
      <button
        type="button"
        onClick={() => onPreview(row)}
        title={`Preview ${documentName(row)}`}
        className="max-w-full truncate text-left font-medium text-zinc-900 underline-offset-2 after:absolute after:inset-0 hover:underline dark:text-zinc-100"
      >
        {documentName(row)}
      </button>
      <span className="flex min-w-0 items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
        <span className="truncate">{row.original_name ?? 'Stored file'}</span>
        <Link
          href={withFrom(`/documents/${row.id}`, listHref)}
          aria-label={`Open the record for ${documentName(row)}`}
          className="relative z-10 shrink-0 underline-offset-2 hover:underline"
        >
          Record
        </Link>
      </span>
    </span>
  ),
  customer: (row, listHref) => (
    <Link
      href={withFrom(`/customers/${row.customer_id}`, listHref)}
      aria-label={`Open customer ${row.customer_name}`}
      className="relative z-10 text-zinc-700 underline-offset-2 hover:underline dark:text-zinc-200"
    >
      {row.customer_name}
    </Link>
  ),
  document_type: (row) => row.document_type ?? MUTED,
  file_size: (row) => formatBytes(row.file_size),
  uploaded_by: (row) => row.created_by_name ?? MUTED,
  uploaded_at: (row) => formatDateTime(row.created_at),
  expiry: (row) => <DocumentExpiryPill date={row.document_expiry_date} />,
};

/**
 * Where each registry column reads its value from. Only the client column model uses
 * this — the server does the real filtering and sorting.
 */
const ACCESSORS: Record<DocumentColumnKey, keyof DocumentListRow> = {
  title: 'title',
  customer: 'customer_name',
  document_type: 'document_type',
  file_size: 'file_size',
  uploaded_by: 'created_by_name',
  uploaded_at: 'created_at',
  expiry: 'document_expiry_date',
};

/**
 * The column definitions. No lookups are needed to build them, but the table's URL is,
 * so its two record links can carry `from=`; the caller memoises on that string and on
 * the preview handler, which keeps the reference stable for TanStack Table v9.
 */
export function createDocumentColumns(
  listHref: string,
  onPreview: DocumentPreviewHandler
): ColumnDef<ListTableFeatureSet, DocumentListRow>[] {
  return DOCUMENT_COLUMNS.map((column) => ({
    id: column.key,
    accessorFn: (row: DocumentListRow) => row[ACCESSORS[column.key]],
    header: column.label,
    cell: (context) => CELLS[column.key](context.row.original, listHref, onPreview),
  }));
}
