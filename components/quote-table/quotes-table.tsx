'use client';

import Form from 'next/form';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, useTransition } from 'react';
import { useTable, type RowSelectionState } from '@tanstack/react-table';
import { Trash2 } from 'lucide-react';

import { createQuoteColumns } from '@/components/quote-table/columns';
import { ColumnFilterField, ColumnPicker } from '@/components/table/filters';
import { listTableFeatures } from '@/components/table/table-config';
import { deleteQuotesAction, requestQuoteDeletionAction } from '@/lib/quote-actions';
import type { CustomFieldColumn, CustomFieldColumnOption } from '@/lib/custom-fields';
import type { QuoteFilterOption, QuoteTableRow } from '@/lib/data/types';
import { formatNumber } from '@/lib/format';
import type { BaseColumnDef } from '@/lib/table-query';
import {
  DEFAULT_COLUMNS,
  PAGE_SIZES,
  QUOTE_COLUMNS,
  activeFilterCount,
  columnDef,
  listReturnHref,
  queryHref,
  type QuoteColumnKey,
  type QuoteQueryState,
} from '@/lib/quote-query';

const buttonClasses =
  'crm-secondary-button inline-flex items-center justify-center rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40';
const controlClasses =
  'crm-input-control rounded-lg border px-2 py-1.5 text-sm outline-none transition';

/** Stable empty value, so "nothing is selected" never creates a new object. */
const NO_SELECTION: RowSelectionState = {};

type Props = {
  rows: QuoteTableRow[];
  total: number;
  page: number;
  pageCount: number;
  state: QuoteQueryState;
  /** The choices behind the Quote type filter. */
  types: QuoteFilterOption[];
  /** The choices behind the Status filter. */
  statuses: QuoteFilterOption[];
  /** Administrators delete outright; everyone else marks a quote for review. */
  isAdmin: boolean;
  /** How many quotes are waiting for an administrator's decision. */
  awaiting: number;
  /** The administrator-defined columns this table offers, in configured order. */
  customColumns?: CustomFieldColumn[];
  /**
   * Shown under the empty state when the reader's customer scope is narrowed: quotes
   * follow their customer, so an access cut looks exactly like having no quotes.
   */
  emptyStateHint?: string;
};

/** One column's header/filter metadata, built-in or administrator-defined. */
type ColumnLike = BaseColumnDef<string> & { options?: CustomFieldColumnOption[] };

/**
 * The quotes table — the contacts table's read-only sibling, with one write.
 *
 * TanStack Table v9 owns the column model (visible columns, ordering, row selection);
 * the data, filtering, sorting and paging all happen server-side in MySQL and are
 * driven entirely by the URL, so every view is shareable and survives a refresh. The
 * only write here is deletion: an administrator's button deletes the selected quotes
 * for good, everyone else's marks them for an administrator to review on
 * `/quotes/to-be-deleted`.
 */
export function QuotesTable({
  rows,
  total,
  page,
  pageCount,
  state,
  types,
  statuses,
  isAdmin,
  awaiting,
  customColumns = [],
  emptyStateHint,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [openColumns, setOpenColumns] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, startDelete] = useTransition();

  /**
   * Selection belongs to one row set. The ids are stored together with a signature of
   * the rows they were chosen from, so a new page, search or the re-render after a
   * delete can never leave anything selected: TanStack keeps selected ids even after
   * the rows behind them are gone.
   */
  const rowSignature = rows.map((row) => row.id).join(',');
  const [selection, setSelection] = useState<{ signature: string; ids: RowSelectionState }>({
    signature: '',
    ids: NO_SELECTION,
  });
  const rowSelection = selection.signature === rowSignature ? selection.ids : NO_SELECTION;

  const customByKey = useMemo(
    () => new Map(customColumns.map((column) => [column.key, column])),
    [customColumns]
  );
  const visibleCustom = state.customCols ?? [];

  const visibility = useMemo(
    () =>
      Object.fromEntries([
        ...QUOTE_COLUMNS.map((column) => [column.key, state.cols.includes(column.key)]),
        ...customColumns.map((column) => [column.key, (state.customCols ?? []).includes(column.key)]),
      ]) as Record<string, boolean>,
    [state.cols, state.customCols, customColumns]
  );

  const pickerColumns = useMemo<BaseColumnDef<string>[]>(
    () => [
      ...QUOTE_COLUMNS.map((column) => ({ ...column })),
      ...customColumns.map((column) => ({
        key: column.key,
        label: column.label,
        filter: column.filter,
        defaultVisible: false,
        sortable: true,
        emptyLabel: column.emptyLabel,
      })),
    ],
    [customColumns]
  );

  const definitionFor = (key: string): ColumnLike => {
    const custom = customByKey.get(key);
    if (custom) {
      return {
        key: custom.key,
        label: custom.label,
        filter: custom.filter,
        defaultVisible: false,
        sortable: true,
        emptyLabel: custom.emptyLabel,
        options: custom.options,
      };
    }
    return columnDef(key as QuoteColumnKey);
  };

  const visibleCount = state.cols.length + visibleCustom.length;
  const columnCount = QUOTE_COLUMNS.length + customColumns.length;

  /**
   * Every row hands this table's own URL to the record it opens as `from=`, so that
   * record's back link can restore the search, view, sort and page the row was read
   * in (see `lib/return-to.ts`). TanStack Table v9 expects a stable `columns`
   * reference, and a string is a stable memo dependency.
   */
  const listHref = listReturnHref(state);
  const columns = useMemo(
    () => createQuoteColumns(listHref, customColumns),
    [listHref, customColumns]
  );

  /** Every change re-runs the server query; the URL remains the source of truth. */
  const apply = (patch: Partial<QuoteQueryState>) => {
    const next: QuoteQueryState = { ...state, ...patch, page: patch.page ?? 1 };
    startTransition(() => router.push(queryHref(next), { scroll: false }));
  };

  const table = useTable({
    features: listTableFeatures,
    columns,
    data: rows,
    // Row ids are the quotes' UUIDs, so a selection can never land on the wrong row.
    getRowId: (row) => row.id,
    enableRowSelection: true,
    state: { columnVisibility: visibility, rowSelection },
    onColumnVisibilityChange: (updater) => {
      const next = typeof updater === 'function' ? updater(visibility) : updater;
      const cols = QUOTE_COLUMNS.filter((column) => next[column.key]).map((column) => column.key);
      apply({ cols: cols.length > 0 ? cols : [...DEFAULT_COLUMNS] });
    },
    onRowSelectionChange: (updater) => {
      setSelection((current) => {
        const base = current.signature === rowSignature ? current.ids : NO_SELECTION;
        return { signature: rowSignature, ids: typeof updater === 'function' ? updater(base) : updater };
      });
    },
  });

  /** Only ids that are actually displayed are ever sent to the server. */
  const selectedIds = useMemo(
    () => rows.filter((row) => rowSelection[row.id]).map((row) => row.id),
    [rows, rowSelection]
  );

  /**
   * An administrator deletes the selection for good (the irreversible step, which also
   * takes the line items with it); everyone else marks it for an administrator to
   * review on `/quotes/to-be-deleted`, which hides the quotes but destroys nothing.
   */
  const deleteSelected = () => {
    if (selectedIds.length === 0) return;

    const count = selectedIds.length;
    const noun = `quote${count === 1 ? '' : 's'}`;
    const confirmed = isAdmin
      ? window.confirm(
          `Permanently delete ${count} ${noun}?\n\n` +
            "This removes the quote and its line items for good, and records it on the customer's " +
            'activity trail. It cannot be undone.'
        )
      : window.confirm(
          `Mark ${count} ${noun} for deletion?\n\n` +
            "They disappear from the table, the customer's Quotes tab, the dashboard and their own " +
            'documents until an administrator approves or refuses the request. Nothing is deleted.'
        );
    if (!confirmed) return;

    setDeleteError(null);
    startDelete(async () => {
      const result = isAdmin
        ? await deleteQuotesAction({ ids: selectedIds })
        : await requestQuoteDeletionAction({ ids: selectedIds });
      if (!result.ok) setDeleteError(result.error);
    });
  };

  const filterCount = activeFilterCount(state);
  const clearHref = queryHref({ ...state, filters: {}, ranges: {}, page: 1 });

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
              Columns ({visibleCount}/{columnCount})
            </button>
            {openColumns ? (
              <div className="absolute right-0 z-40 mt-1 w-56 rounded-lg border border-zinc-200 bg-white p-3 shadow-lg dark:border-zinc-700 dark:bg-zinc-900">
                <ColumnPicker
                  columns={pickerColumns}
                  visible={visibility}
                  onToggle={(key, next) => {
                    if (customByKey.has(key)) {
                      const custom = next
                        ? [...visibleCustom, key]
                        : visibleCustom.filter((item) => item !== key);
                      if (state.cols.length + custom.length === 0) return;
                      apply({ customCols: custom });
                      return;
                    }

                    const cols = next
                      ? [...state.cols, key as QuoteColumnKey]
                      : state.cols.filter((item) => item !== key);
                    if (cols.length + visibleCustom.length === 0) return;
                    apply({ cols });
                  }}
                  onReset={() =>
                    apply({
                      cols: [...DEFAULT_COLUMNS],
                      customCols: customColumns.map((column) => column.key),
                    })
                  }
                />
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isAdmin ? (
            <Link href="/quotes/to-be-deleted" className={buttonClasses}>
              <Trash2 aria-hidden="true" size={14} />
              To be deleted{awaiting > 0 ? ` (${formatNumber(awaiting)})` : ''}
            </Link>
          ) : null}

          {selectedIds.length > 0 ? (
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {selectedIds.length} selected
            </span>
          ) : null}

          <button
            type="button"
            onClick={deleteSelected}
            disabled={selectedIds.length === 0 || isDeleting}
            title={
              selectedIds.length === 0
                ? isAdmin
                  ? 'Select quotes to delete'
                  : 'Select quotes to mark for deletion'
                : isAdmin
                  ? `Permanently delete ${selectedIds.length} quote${selectedIds.length === 1 ? '' : 's'}`
                  : `Mark ${selectedIds.length} quote${selectedIds.length === 1 ? '' : 's'} for deletion`
            }
            className="crm-danger-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 aria-hidden="true" size={14} />
            {isDeleting
              ? isAdmin
                ? 'Deleting…'
                : 'Marking…'
              : isAdmin
                ? 'Delete'
                : 'Mark for delete'}
          </button>

          {deleteError ? (
            <span role="alert" className="text-xs text-red-600 dark:text-red-400">
              {deleteError}
            </span>
          ) : null}
        </div>
      </div>

      <div
        className={`crm-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border transition ${
          isPending || isDeleting ? 'opacity-60' : ''
        }`}
      >
        <div className="min-h-0 flex-1 overflow-auto">

          <Form action="/quotes" scroll={false}>
            {/* Sort, columns and page size survive a search. */}
            <input type="hidden" name="sort" value={state.customSort ?? state.sort} />
            <input type="hidden" name="dir" value={state.dir} />
            <input type="hidden" name="cols" value={[...state.cols, ...visibleCustom].join(',')} />
            <input type="hidden" name="size" value={state.size} />

            <table className="crm-data-table w-full border-collapse text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {/* Leading selection column: hand-rendered, because it is a control
                        rather than a data column (so the picker and the filter row are
                        untouched). */}
                    <th
                      scope="col"
                      className="sticky top-0 z-20 h-10 w-10 border-b border-zinc-200 bg-zinc-50 px-3 dark:border-zinc-800 dark:bg-zinc-900"
                    >
                      <input
                        type="checkbox"
                        aria-label="Select all quotes on this page"
                        title="Select all on this page"
                        checked={table.getIsAllPageRowsSelected()}
                        onChange={table.getToggleAllPageRowsSelectedHandler()}
                        disabled={isDeleting}
                        className="h-4 w-4 cursor-pointer"
                      />
                    </th>
                    {headerGroup.headers.map((header) => {
                      const key = header.column.id;
                      const definition = definitionFor(key);
                      const sorted = state.customSort ? state.customSort === key : state.sort === key;
                      const custom = customByKey.has(key);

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
                                  ...(custom
                                    ? { customSort: key }
                                    : { sort: key as QuoteColumnKey, customSort: null }),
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
                    {/* The Clear/Search column's header (the filters themselves sit in the row below). */}
                    <th className="sticky top-0 z-20 h-10 border-b border-zinc-200 bg-zinc-50 px-4 dark:border-zinc-800 dark:bg-zinc-900" />
                  </tr>
                ))}

                <tr>
                  <th className="sticky top-10 z-10 border-b border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900" />
                  {table.getVisibleLeafColumns().map((column) => {
                    const key = column.id;
                    const definition = definitionFor(key);

                    return (
                      <th
                        key={column.id}
                        className="sticky top-10 z-10 border-b border-zinc-200 bg-zinc-50 px-4 py-2 align-top font-normal normal-case dark:border-zinc-800 dark:bg-zinc-900"
                      >
                        <ColumnFilterField
                          column={definition}
                          values={state.filters[key] ?? []}
                          range={state.ranges[key] ?? {}}
                          options={
                            definition.options ??
                            (key === 'quote_type' ? types : key === 'status' ? statuses : [])
                          }
                        />
                      </th>
                    );
                  })}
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
                      colSpan={visibleCount + 2}
                      className="px-4 py-12 text-center text-zinc-500 dark:text-zinc-400"
                    >
                      {total === 0 ? 'No quotes yet.' : 'No quotes match these filters.'}
                      {emptyStateHint ? (
                        <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">{emptyStateHint}</div>
                      ) : null}
                    </td>
                  </tr>
                ) : (
                  table.getRowModel().rows.map((row) => (
                    <tr
                      key={row.id}
                      className={`relative cursor-pointer transition hover:bg-zinc-50 dark:hover:bg-zinc-900/60 ${
                        row.getIsSelected() ? 'bg-zinc-50 dark:bg-zinc-900/60' : ''
                      }`}
                    >
                      {/* `relative z-10` keeps the checkbox above the row-wide link overlay. */}
                      <td className="relative z-10 w-10 px-3 py-3 align-middle">
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.original.quote_name}`}
                          checked={row.getIsSelected()}
                          onChange={row.getToggleSelectedHandler()}
                          disabled={isDeleting}
                          className="h-4 w-4 cursor-pointer"
                        />
                      </td>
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
          {formatNumber(total)} quote{total === 1 ? '' : 's'} · page {page} of {pageCount}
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
    </div>
  );
}

