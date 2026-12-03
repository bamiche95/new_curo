'use client';

import Form from 'next/form';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useMemo, useState, useTransition } from 'react';
import { useTable } from '@tanstack/react-table';
import { Trash2 } from 'lucide-react';

import { createDocumentColumns } from '@/components/document/columns';
import { DocumentPreviewDialog } from '@/components/document/document-preview-dialog';
import { ColumnFilterField, ColumnPicker } from '@/components/table/filters';
import { listTableFeatures } from '@/components/table/table-config';
import type { DocumentFilterOption, DocumentListRow } from '@/lib/data/types';
import {
  DEFAULT_COLUMNS,
  DOCUMENT_COLUMNS,
  PAGE_SIZES,
  activeFilterCount,
  columnDef,
  listReturnHref,
  queryHref,
  type DocumentColumnKey,
  type DocumentQueryState,
} from '@/lib/document-query';
import { formatNumber } from '@/lib/format';
import type { BaseColumnDef } from '@/lib/table-query';

const buttonClasses =
  'crm-secondary-button inline-flex items-center justify-center rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40';
const controlClasses =
  'crm-input-control rounded-lg border px-2 py-1.5 text-sm outline-none transition';

type Props = {
  rows: DocumentListRow[];
  total: number;
  page: number;
  pageCount: number;
  state: DocumentQueryState;
  /** The choices behind the Type filter — the types actually stored. */
  types: DocumentFilterOption[];
  /** Only an administrator can review what is waiting for a decision. */
  isAdmin: boolean;
  /** How many documents are waiting for an administrator's decision. */
  awaiting: number;
  /** Shown under the empty state when the reader's customer scope is narrowed. */
  emptyStateHint?: string;
};

/**
 * The documents table — the quotes table's read-only sibling.
 *
 * TanStack Table v9 owns the column model (visible columns and their order); the data,
 * filtering, sorting and paging all happen server-side in MySQL and are driven entirely
 * by the URL, so every view is shareable and survives a refresh.
 *
 * There is no write here, unlike the quotes table: a document and its file are only ever
 * destroyed by an administrator on `/documents/to-be-deleted`, after somebody has marked
 * them. What a row does instead is show the file: a click anywhere on it opens the
 * preview dialog, and the "Record" link under the title goes to the document's own page.
 */
export function DocumentsTable({
  rows,
  total,
  page,
  pageCount,
  state,
  types,
  isAdmin,
  awaiting,
  emptyStateHint,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [openColumns, setOpenColumns] = useState(false);
  /** The document shown in the preview dialog, by id. */
  const [previewId, setPreviewId] = useState<string | null>(null);

  const visibility = useMemo(
    () =>
      Object.fromEntries(
        DOCUMENT_COLUMNS.map((column) => [column.key, state.cols.includes(column.key)])
      ) as Record<string, boolean>,
    [state.cols]
  );

  const pickerColumns = useMemo<BaseColumnDef<string>[]>(
    () => DOCUMENT_COLUMNS.map((column) => ({ ...column })),
    []
  );

  const definitionFor = (key: string) => columnDef(key as DocumentColumnKey);

  const filterCount = activeFilterCount(state);
  const clearHref = queryHref({ ...state, filters: {}, ranges: {}, page: 1 });

  /**
   * Every row hands this table's own URL to the pages it opens as `from=`, so their back
   * link can restore the search, sort and page the row was read in (see
   * `lib/return-to.ts`). TanStack Table v9 expects a stable `columns` reference, so both
   * inputs are memoised.
   */
  const listHref = listReturnHref(state);
  const openPreview = useCallback((document: DocumentListRow) => setPreviewId(document.id), []);
  const columns = useMemo(
    () => createDocumentColumns(listHref, openPreview),
    [listHref, openPreview]
  );

  /** Every change re-runs the server query; the URL remains the source of truth. */
  const apply = (patch: Partial<DocumentQueryState>) => {
    const next: DocumentQueryState = { ...state, ...patch, page: patch.page ?? 1 };
    startTransition(() => router.push(queryHref(next), { scroll: false }));
  };

  const table = useTable({
    features: listTableFeatures,
    columns,
    data: rows,
    // Row ids are the documents' UUIDs, so a preview can never land on the wrong file.
    getRowId: (row) => row.id,
    state: { columnVisibility: visibility },
    onColumnVisibilityChange: (updater) => {
      const next = typeof updater === 'function' ? updater(visibility) : updater;
      const cols = DOCUMENT_COLUMNS.filter((column) => next[column.key]).map((column) => column.key);
      apply({ cols: cols.length > 0 ? cols : [...DEFAULT_COLUMNS] });
    },
  });

  /**
   * The previewed document is looked up in the rows on screen, never remembered as one:
   * a new page or a filter drops the dialog rather than showing a file the list no
   * longer holds.
   */
  const previewed = previewId ? (rows.find((row) => row.id === previewId) ?? null) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            {filterCount === 0 ? 'No filters' : `${filterCount} filtered column${filterCount === 1 ? '' : 's'}`}
          </span>

          <div className="relative">
            <button
              type="button"
              className={buttonClasses}
              aria-expanded={openColumns}
              onClick={() => setOpenColumns((open) => !open)}
            >
              Columns ({state.cols.length}/{DOCUMENT_COLUMNS.length})
            </button>
            {openColumns ? (
              <div className="absolute right-0 z-40 mt-1 w-56 rounded-lg border border-zinc-200 bg-white p-3 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                <ColumnPicker
                  columns={pickerColumns}
                  visible={visibility}
                  onToggle={(key, next) => {
                    const cols = next
                      ? [...state.cols, key as DocumentColumnKey]
                      : state.cols.filter((item) => item !== key);
                    // A table with no columns is not a table; the last one stays.
                    if (cols.length === 0) return;
                    apply({ cols });
                  }}
                  onReset={() => apply({ cols: [...DEFAULT_COLUMNS] })}
                />
              </div>
            ) : null}
          </div>
        </div>

        {isAdmin ? (
          <Link href="/documents/to-be-deleted" className={buttonClasses}>
            <Trash2 aria-hidden="true" size={14} />
            To be deleted{awaiting > 0 ? ` (${formatNumber(awaiting)})` : ''}
          </Link>
        ) : null}
      </div>

      <div
        className={`crm-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border transition ${
          isPending ? 'opacity-60' : ''
        }`}
      >
        <div className="min-h-0 flex-1 overflow-auto">
          <Form action="/documents" scroll={false}>
            {/* Sort, columns and page size survive a search. */}
            <input type="hidden" name="sort" value={state.sort} />
            <input type="hidden" name="dir" value={state.dir} />
            <input type="hidden" name="cols" value={state.cols.join(',')} />
            <input type="hidden" name="size" value={state.size} />

            <table className="crm-data-table w-full border-collapse text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => {
                      const key = header.column.id;
                      const definition = definitionFor(key);
                      const sorted = state.sort === key;

                      return (
                        <th
                          key={header.id}
                          scope="col"
                          className={`sticky top-0 z-20 h-10 whitespace-nowrap border-b border-zinc-200 bg-zinc-50 px-4 font-medium dark:border-zinc-800 dark:bg-zinc-900 ${
                            definition.align === 'right' ? 'text-right' : ''
                          }`}
                        >
                          <div
                            className={`flex items-center gap-1.5 ${
                              definition.align === 'right' ? 'justify-end' : ''
                            }`}
                          >
                            <button
                              type="button"
                              title={`Sort by ${definition.label}`}
                              className="inline-flex items-center gap-1 hover:text-zinc-900 dark:hover:text-zinc-50"
                              onClick={() =>
                                apply({
                                  sort: key as DocumentColumnKey,
                                  dir: sorted && state.dir === 'asc' ? 'desc' : 'asc',
                                })
                              }
                            >
                              {definition.label}
                              {sorted ? <span aria-hidden>{state.dir === 'asc' ? '▲' : '▼'}</span> : null}
                            </button>
                          </div>
                        </th>
                      );
                    })}
                    {/* The Clear/Search column's header (the filters sit in the row below). */}
                    <th className="sticky top-0 z-20 h-10 border-b border-zinc-200 bg-zinc-50 px-4 dark:border-zinc-800 dark:bg-zinc-900" />
                  </tr>
                ))}

                <tr>
                  {table.getVisibleLeafColumns().map((column) => (
                    <th
                      key={column.id}
                      className="sticky top-10 z-10 border-b border-zinc-200 bg-zinc-50 px-4 py-2 align-top font-normal normal-case dark:border-zinc-800 dark:bg-zinc-900"
                    >
                      <ColumnFilterField
                        column={definitionFor(column.id)}
                        values={state.filters[column.id] ?? []}
                        range={state.ranges[column.id] ?? {}}
                        options={column.id === 'document_type' ? types : []}
                      />
                    </th>
                  ))}
                  <th className="sticky top-10 z-10 border-b border-zinc-200 bg-zinc-50 px-4 py-2 align-top font-normal normal-case dark:border-zinc-800 dark:bg-zinc-900">
                    <div className="flex items-center gap-2">
                      <Link href={clearHref} className={buttonClasses}>
                        Clear
                      </Link>
                      <button
                        type="submit"
                        className="crm-primary-button whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                      >
                        Search
                      </button>
                    </div>
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {table.getRowModel().rows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={state.cols.length + 1}
                      className="px-4 py-12 text-center text-zinc-500 dark:text-zinc-400"
                    >
                      {total === 0 ? 'No documents yet.' : 'No documents match these filters.'}
                      {emptyStateHint ? (
                        <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">{emptyStateHint}</div>
                      ) : null}
                    </td>
                  </tr>
                ) : (
                  table.getRowModel().rows.map((row) => (
                    <tr
                      key={row.id}
                      className="relative cursor-pointer transition hover:bg-zinc-50 dark:hover:bg-zinc-900/60"
                    >
                      {row
                        .getAllCells()
                        .filter((cell) => cell.column.getIsVisible())
                        .map((cell) => (
                          <td
                            key={cell.id}
                            className={`px-4 py-3 text-zinc-600 dark:text-zinc-400 ${
                              definitionFor(cell.column.id).align === 'right' ? 'text-right' : ''
                            }`}
                          >
                            <table.FlexRender cell={cell} />
                          </td>
                        ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </Form>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 text-sm">
        <div className="flex items-center gap-2">
          <span className="text-zinc-500 dark:text-zinc-400">Rows per page</span>
          <select
            aria-label="Rows per page"
            className={controlClasses}
            value={state.size}
            onChange={(event) => apply({ size: Number(event.target.value) })}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>

        <span className="text-zinc-600 dark:text-zinc-400">
          {formatNumber(total)} document{total === 1 ? '' : 's'} · page {page} of {pageCount}
        </span>

        <div className="flex items-center gap-2">
          <button
            type="button"
            className={buttonClasses}
            disabled={page <= 1}
            onClick={() => apply({ page: page - 1 })}
          >
            Previous
          </button>
          <button
            type="button"
            className={buttonClasses}
            disabled={page >= pageCount}
            onClick={() => apply({ page: page + 1 })}
          >
            Next
          </button>
        </div>
      </div>

      {previewed ? (
        <DocumentPreviewDialog
          document={previewed}
          from={listHref}
          onClose={() => setPreviewId(null)}
        />
      ) : null}
    </div>
  );
}
