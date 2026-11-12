'use client';

import Form from 'next/form';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, useTransition } from 'react';
import { useTable, type RowSelectionState } from '@tanstack/react-table';
import { Archive, ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Plus, Search, SlidersHorizontal, Users, X } from 'lucide-react';

import { createCustomerColumns } from '@/components/customer-table/columns';
import { ColumnFilterField, ColumnPicker } from '@/components/table/filters';
import { listTableFeatures } from '@/components/table/table-config';
import { archiveCustomersAction } from '@/lib/customer-actions';
import {
  CUSTOMER_COLUMNS,
  DEFAULT_COLUMNS,
  PAGE_SIZES,
  activeFilterCount,
  columnDef,
  listReturnHref,
  queryHref,
  type CustomerColumnKey,
  type CustomerQueryState,
} from '@/lib/customer-query';
import type { CustomFieldColumn, CustomFieldColumnOption } from '@/lib/custom-fields';
import type { CustomerTableRow, LookupOption } from '@/lib/data/types';
import { formatNumber } from '@/lib/format';
import type { BaseColumnDef } from '@/lib/table-query';

const buttonClasses =
  'crm-secondary-button inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium shadow-sm transition disabled:cursor-not-allowed disabled:opacity-40';
const controlClasses =
  'crm-input-control rounded-lg border px-2.5 py-1.5 text-sm shadow-sm outline-none transition';

/** Shared look for every header cell. `h-10` matters: the filter row sticks at `top-10`. */
const headCell =
  'sticky z-20 h-10 whitespace-nowrap border-b border-zinc-200 bg-zinc-50 px-4 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400';
const filterCell =
  'sticky top-10 z-10 border-b border-zinc-200 bg-zinc-50 px-4 py-2.5 align-top font-normal normal-case tracking-normal dark:border-zinc-800 dark:bg-zinc-900';

/** Stable empty value, so "nothing is selected" never creates a new object. */
const NO_SELECTION: RowSelectionState = {};

/** What the table needs to know about one column, built-in or administrator-defined. */
type ColumnLike = BaseColumnDef<string> & { options?: CustomFieldColumnOption[] };

type Props = {
  rows: CustomerTableRow[];
  total: number;
  page: number;
  pageCount: number;
  state: CustomerQueryState;
  statuses: LookupOption[];
  industries: LookupOption[];
  owners: LookupOption[];
  /** The administrator-defined columns this table offers, in configured order. */
  customColumns?: CustomFieldColumn[];
  /**
   * A sentence shown under the empty state when the reader's customer scope is narrowed:
   * an empty table can mean "outside your scope" as easily as "no match", and the two
   * must not look the same.
   */
  emptyStateHint?: string;
};

/**
 * The flexible customer table.
 *
 * TanStack Table v9 owns the column model (visible columns, ordering); the data,
 * filtering, sorting and paging all happen server-side in MySQL and are driven
 * entirely by the URL, so every view is shareable and survives a refresh.
 * Saved views live in the sibling `ViewsSidebar`.
 */
export function CustomerTable({
  rows,
  total,
  page,
  pageCount,
  state,
  statuses,
  industries,
  owners,
  customColumns = [],
  emptyStateHint,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [openColumns, setOpenColumns] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [isArchiving, startArchive] = useTransition();

  /**
   * Selection belongs to one row set. The ids are stored together with a signature of
   * the rows they were chosen from, so a new page, search, view — or the re-render
   * after an archive — can never leave anything selected: TanStack keeps selected ids
   * even after the rows behind them are gone.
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
        ...CUSTOMER_COLUMNS.map((column) => [column.key, state.cols.includes(column.key)]),
        ...customColumns.map((column) => [column.key, (state.customCols ?? []).includes(column.key)]),
      ]) as Record<string, boolean>,
    [state.cols, state.customCols, customColumns]
  );

  /** The picker's list: the registry columns plus the administrator-defined ones. */
  const pickerColumns = useMemo<BaseColumnDef<string>[]>(
    () => [
      ...CUSTOMER_COLUMNS.map((column) => ({ ...column })),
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

  /** One lookup for every header and filter cell, built-in or custom. */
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
    return columnDef(key as CustomerColumnKey);
  };

  const visibleCount = state.cols.length + visibleCustom.length;
  const columnCount = CUSTOMER_COLUMNS.length + customColumns.length;

  /**
   * The picklist editors need the lookup lists, so the column definitions are built
   * here and memoised — TanStack Table v9 expects a stable `columns` reference.
   *
   * `listHref` is this table's own URL: every row hands it to the record it opens as
   * `from=`, so that record's back link can restore the search, view, sort and page
   * the row was read in (see `lib/return-to.ts`). It is a string, so the memo stays
   * stable across renders.
   */
  const listHref = listReturnHref(state);
  const columns = useMemo(
    () =>
      createCustomerColumns({
        statuses,
        industries,
        owners,
        customColumns,
        listHref,
      }),
    [statuses, industries, owners, customColumns, listHref]
  );

  /** Every change re-runs the server query; the URL remains the source of truth. */
  const apply = (patch: Partial<CustomerQueryState>) => {
    const next: CustomerQueryState = { ...state, ...patch, page: patch.page ?? 1 };
    startTransition(() => router.push(queryHref(next), { scroll: false }));
  };

  const table = useTable({
    features: listTableFeatures,
    columns,
    data: rows,
    // Row ids are the customers' UUIDs, so a selection can never land on the wrong row.
    getRowId: (row) => row.id,
    enableRowSelection: true,
    state: { columnVisibility: visibility, rowSelection },
    onColumnVisibilityChange: (updater) => {
      const next = typeof updater === 'function' ? updater(visibility) : updater;
      const cols = CUSTOMER_COLUMNS.filter((column) => next[column.key]).map((column) => column.key);
      const custom = customColumns
        .filter((column) => next[column.key])
        .map((column) => column.key);
      apply({
        cols: cols.length + custom.length > 0 ? cols : [...DEFAULT_COLUMNS],
        customCols: custom,
      });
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
   * Archive = soft delete: the rows leave every view, but nothing is destroyed and
   * an administrator can restore or permanently delete them from /customers/archived.
   */
  const archiveSelected = () => {
    if (selectedIds.length === 0) return;

    const count = selectedIds.length;
    const confirmed = window.confirm(
      `Archive ${count} customer${count === 1 ? '' : 's'}?\n\n` +
        'They disappear from the table, the dashboard and the picklists. Nothing is deleted: ' +
        'an administrator can restore them, or delete them permanently, from the Archived customers page.'
    );
    if (!confirmed) return;

    setArchiveError(null);
    startArchive(async () => {
      const result = await archiveCustomersAction({ ids: selectedIds });
      if (!result.ok) setArchiveError(result.error);
    });
  };

  const filterCount = activeFilterCount(state);
  /**
   * Clear drops filters *and* the selected view (so a view's own filters don't
   * come straight back), while keeping your sort, columns and page size. The
   * empty `view=` marker keeps the result on the unsaved table even when the
   * cleared URL would otherwise be pristine and re-apply the default view.
   */
  const clearHref = queryHref({ ...state, filters: {}, ranges: {}, page: 1, viewId: '' });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${
              filterCount === 0
                ? 'border-zinc-200 bg-white text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400'
                : 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
            }`}
          >
            {filterCount === 0 ? 'No filters' : `${filterCount} filtered column${filterCount === 1 ? '' : 's'}`}
          </span>

          <div className="relative">
            <button
              type="button"
              className={buttonClasses}
              aria-expanded={openColumns}
              onClick={() => setOpenColumns((open) => !open)}
            >
              <SlidersHorizontal aria-hidden="true" size={14} />
              Columns ({visibleCount}/{columnCount})
            </button>
            {openColumns ? (
              <div className="absolute left-0 z-40 mt-2 w-60 rounded-xl border border-zinc-200 bg-white p-3 shadow-xl ring-1 ring-black/5 dark:border-zinc-700 dark:bg-zinc-900 dark:ring-white/5">
                <ColumnPicker
                  columns={pickerColumns}
                  visible={visibility}
                  onToggle={(key, next) => {
                    // A `cf:` key lives in `customCols`; a registry key in `cols`.
                    if (customByKey.has(key)) {
                      const custom = next
                        ? [...visibleCustom, key]
                        : visibleCustom.filter((item) => item !== key);
                      if (state.cols.length + custom.length === 0) return;
                      apply({ customCols: custom });
                      return;
                    }

                    const cols = next
                      ? [...state.cols, key as CustomerColumnKey]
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

        <div className="flex flex-wrap items-center gap-2.5">
          {/* The filter row's own Search button is the last cell of a table that scrolls
              horizontally, so on a laptop it starts off-screen. These two are always
              visible; the `form` attribute reaches the form by id. */}
          <Link href={clearHref} className={buttonClasses}>
            <X aria-hidden="true" size={14} />
            Clear
          </Link>
          <button
            type="submit"
            form="customer-filters"
            className="crm-primary-button inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold shadow-sm transition disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Search aria-hidden="true" size={14} />
            Search
          </button>

          {archiveError ? (
            <span
              role="alert"
              className="rounded-full bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 dark:bg-red-950/60 dark:text-red-300"
            >
              {archiveError}
            </span>
          ) : null}

          {selectedIds.length > 0 ? (
            <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium tabular-nums text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
              {selectedIds.length} selected
            </span>
          ) : null}

          <button
            type="button"
            onClick={archiveSelected}
            disabled={selectedIds.length === 0 || isArchiving}
            title={
              selectedIds.length === 0
                ? 'Select customers to archive'
                : `Archive ${selectedIds.length} customer${selectedIds.length === 1 ? '' : 's'}`
            }
            className="crm-danger-button inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium shadow-sm transition disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Archive aria-hidden="true" size={14} />
            {isArchiving ? 'Archiving…' : 'Archive'}
          </button>

          <Link
            href="/customers/new"
            className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold shadow-sm transition"
          >
            <Plus aria-hidden="true" size={15} strokeWidth={2.2} />
            New customer
          </Link>
        </div>
      </div>

      {/* Table panel */}
      <div
        className={`crm-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-zinc-200/80 shadow-sm transition dark:border-zinc-800 ${
          isPending ? 'opacity-60' : ''
        }`}
      >
        <div className="min-h-0 flex-1 overflow-auto">
          <Form id="customer-filters" action="/customers" scroll={false}>
            {/* Sort, columns, page size and the active view survive a search. */}
            <input type="hidden" name="sort" value={state.customSort ?? state.sort} />
            <input type="hidden" name="dir" value={state.dir} />
            <input type="hidden" name="cols" value={[...state.cols, ...visibleCustom].join(',')} />
            <input type="hidden" name="size" value={state.size} />
            {/* `view=` (empty) is the explicit unsaved marker, so it has to survive
                a search/sort/paginate post too: without it the resulting URL
                looks pristine and the default view comes straight back. */}
            {state.viewId !== null ? <input type="hidden" name="view" value={state.viewId} /> : null}

            <table className="crm-data-table w-full border-collapse text-left text-sm">
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {/* Leading selection column: hand-rendered, because it is a control
                        rather than a data column (so the picker, saved views and the
                        filter row are untouched). */}
                    <th scope="col" className={`${headCell} top-0 w-10 px-3`}>
                      <input
                        type="checkbox"
                        aria-label="Select all customers on this page"
                        title="Select all on this page"
                        checked={table.getIsAllPageRowsSelected()}
                        onChange={table.getToggleAllPageRowsSelectedHandler()}
                        disabled={isArchiving}
                        className="h-4 w-4 cursor-pointer rounded accent-zinc-900 dark:accent-zinc-100"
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
                          className={`${headCell} top-0 ${definition.align === 'right' ? 'text-right' : ''}`}
                        >
                          <div
                            className={`flex items-center gap-1.5 ${
                              definition.align === 'right' ? 'justify-end' : ''
                            }`}
                          >
                            <button
                              type="button"
                              title={`Sort by ${definition.label}`}
                              className={`inline-flex items-center gap-1 uppercase tracking-wider transition hover:text-zinc-900 dark:hover:text-zinc-50 ${
                                sorted ? 'text-zinc-900 dark:text-zinc-50' : ''
                              }`}
                              onClick={() =>
                                apply({
                                  ...(custom
                                    ? { customSort: key }
                                    : { sort: key as CustomerColumnKey, customSort: null }),
                                  dir: sorted && state.dir === 'asc' ? 'desc' : 'asc',
                                })
                              }
                            >
                              {definition.label}
                              {sorted ? (
                                state.dir === 'asc' ? (
                                  <ArrowUp aria-hidden="true" size={12} strokeWidth={2.5} />
                                ) : (
                                  <ArrowDown aria-hidden="true" size={12} strokeWidth={2.5} />
                                )
                              ) : null}
                            </button>
                          </div>
                        </th>
                      );
                    })}
                    <th className={`${headCell} top-0`} />
                  </tr>
                ))}

                <tr>
                  <th className={`${filterCell} px-3`} />
                  {table.getVisibleLeafColumns().map((column) => {
                    const key = column.id;
                    const definition = definitionFor(key);

                    return (
                      <th key={column.id} className={filterCell}>
                        <ColumnFilterField
                          column={definition}
                          values={state.filters[key] ?? []}
                          range={state.ranges[key] ?? {}}
                          options={
                            definition.options ??
                            (key === 'status'
                              ? statuses
                              : key === 'industry'
                                ? industries
                                : key === 'assigned_to'
                                  ? owners
                                  : [])
                          }
                        />
                      </th>
                    );
                  })}
                  <th className={filterCell}>
                    <div className="flex items-center gap-2">
                      <Link
                        href={clearHref}
                        className="crm-secondary-button inline-flex items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium shadow-sm transition"
                      >
                        <X aria-hidden="true" size={13} />
                        Clear
                      </Link>
                      <button
                        type="submit"
                        className="crm-primary-button inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium shadow-sm transition disabled:opacity-50"
                      >
                        <Search aria-hidden="true" size={13} />
                        Search
                      </button>
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {table.getRowModel().rows.length === 0 ? (
                  <tr>
                    <td colSpan={visibleCount + 1} className="px-4 py-16 text-center">
                      <div className="mx-auto flex max-w-xs flex-col items-center gap-2">
                        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-100 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500">
                          <Users aria-hidden="true" size={18} />
                        </span>
                        <p className="text-sm font-medium text-zinc-700 dark:text-zinc-200">
                          No customers match these filters.
                        </p>
                        {emptyStateHint ? (
                          <p className="text-xs text-amber-700 dark:text-amber-400">{emptyStateHint}</p>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ) : (
                  table.getRowModel().rows.map((row) => (
                    <tr
                      key={row.id}
                      className={`relative cursor-pointer transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/60 ${
                        row.getIsSelected() ? 'bg-zinc-100/70 dark:bg-zinc-900/80' : ''
                      }`}
                    >
                      {/* `relative z-10` keeps the checkbox above the row-wide link overlay. */}
                      <td className="relative z-10 w-10 px-3 py-3.5 align-middle">
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.original.name}`}
                          checked={row.getIsSelected()}
                          onChange={row.getToggleSelectedHandler()}
                          disabled={isArchiving}
                          className="h-4 w-4 cursor-pointer rounded accent-zinc-900 dark:accent-zinc-100"
                        />
                      </td>
                      {row
                        .getAllCells()
                        .filter((cell) => cell.column.getIsVisible())
                        .map((cell) => (
                          // `group/cell` reveals the hover pencil. The cell is deliberately left
                          // unpositioned: the Account link's overlay is anchored to the row <tr>,
                          // which is what makes the whole row click-through.
                          <td
                            key={cell.id}
                            className={`group/cell px-4 py-3.5 text-zinc-600 dark:text-zinc-300 ${
                              definitionFor(cell.column.id).align === 'right' ? 'text-right tabular-nums' : ''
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

      {/* Pagination */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 text-sm">
        <div className="flex items-center gap-2">
          <span className="text-xs text-zinc-500 dark:text-zinc-400">Rows per page</span>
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

        <span className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
          <span className="font-medium text-zinc-900 dark:text-zinc-100">{formatNumber(total)}</span> customer
          {total === 1 ? '' : 's'} · page {page} of {pageCount}
        </span>

        <div className="flex items-center gap-2">
          <button
            type="button"
            className={buttonClasses}
            disabled={page <= 1}
            onClick={() => apply({ page: page - 1 })}
          >
            <ChevronLeft aria-hidden="true" size={14} />
            Previous
          </button>
          <button
            type="button"
            className={buttonClasses}
            disabled={page >= pageCount}
            onClick={() => apply({ page: page + 1 })}
          >
            Next
            <ChevronRight aria-hidden="true" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}