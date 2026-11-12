'use client';

import Form from 'next/form';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, useTransition } from 'react';
import { useTable, type RowSelectionState } from '@tanstack/react-table';
import { Plus, Trash2 } from 'lucide-react';

import { createContactColumns } from '@/components/contact-table/columns';
import { ColumnFilterField, ColumnPicker } from '@/components/table/filters';
import { listTableFeatures } from '@/components/table/table-config';
import {
  CONTACT_COLUMNS,
  DEFAULT_COLUMNS,
  PAGE_SIZES,
  activeFilterCount,
  columnDef,
  listReturnHref,
  queryHref,
  type ContactColumnKey,
  type ContactQueryState,
} from '@/lib/contact-query';
import { deleteContactsAction } from '@/lib/contact-actions';
import type { CustomFieldColumn, CustomFieldColumnOption } from '@/lib/custom-fields';
import type { ContactTableRow } from '@/lib/data/types';
import { formatNumber } from '@/lib/format';
import { contactName } from '@/lib/mentions';
import type { BaseColumnDef } from '@/lib/table-query';

const buttonClasses =
  'crm-secondary-button inline-flex items-center justify-center rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-40';
const dangerButtonClasses =
  'crm-danger-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40';
const controlClasses =
  'crm-input-control rounded-lg border px-2 py-1.5 text-sm outline-none transition';

/** Stable empty value, so "nothing is selected" never creates a new object. */
const NO_SELECTION: RowSelectionState = {};

type Props = {
  rows: ContactTableRow[];
  total: number;
  page: number;
  pageCount: number;
  state: ContactQueryState;
  /** The administrator-defined columns this table offers, in configured order. */
  customColumns?: CustomFieldColumn[];
  /**
   * Shown under the empty state when the reader's customer scope is narrowed, because a
   * contact list cut short by access looks exactly like a contact list with no matches.
   */
  emptyStateHint?: string;
};

/** One column's header/filter metadata, built-in or administrator-defined. */
type ColumnLike = BaseColumnDef<string> & { options?: CustomFieldColumnOption[] };

/**
 * The flexible contacts table — the customers table's twin.
 *
 * TanStack Table v9 owns the column model (visible columns, ordering); the data,
 * filtering, sorting and paging all happen server-side in MySQL and are driven
 * entirely by the URL, so every view is shareable and survives a refresh.
 */
export function ContactsTable({
  rows,
  total,
  page,
  pageCount,
  state,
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
   * the rows they were chosen from, so a new page, search or sort — or the re-render
   * after a delete — can never leave anything selected: TanStack keeps selected ids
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
        ...CONTACT_COLUMNS.map((column) => [column.key, state.cols.includes(column.key)]),
        ...customColumns.map((column) => [column.key, (state.customCols ?? []).includes(column.key)]),
      ]) as Record<string, boolean>,
    [state.cols, state.customCols, customColumns]
  );

  const pickerColumns = useMemo<BaseColumnDef<string>[]>(
    () => [
      ...CONTACT_COLUMNS.map((column) => ({ ...column })),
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
    return columnDef(key as ContactColumnKey);
  };

  const visibleCount = state.cols.length + visibleCustom.length;
  const columnCount = CONTACT_COLUMNS.length + customColumns.length;

  /**
   * Every row hands this table's own URL to the record it opens as `from=`, so that
   * record's back link can restore the search, view, sort and page the row was read
   * in (see `lib/return-to.ts`). TanStack Table v9 expects a stable `columns`
   * reference, and a string is a stable memo dependency.
   */
  const listHref = listReturnHref(state);
  const columns = useMemo(
    () => createContactColumns(listHref, customColumns),
    [listHref, customColumns]
  );

  /** Every change re-runs the server query; the URL remains the source of truth. */
  const apply = (patch: Partial<ContactQueryState>) => {
    const next: ContactQueryState = { ...state, ...patch, page: patch.page ?? 1 };
    startTransition(() => router.push(queryHref(next), { scroll: false }));
  };

  const table = useTable({
    features: listTableFeatures,
    columns,
    data: rows,
    // Row ids are the contacts' UUIDs, so a row can never be mistaken for another.
    getRowId: (row) => row.id,
    enableRowSelection: true,
    state: { columnVisibility: visibility, rowSelection },
    onColumnVisibilityChange: (updater) => {
      const next = typeof updater === 'function' ? updater(visibility) : updater;
      const cols = CONTACT_COLUMNS.filter((column) => next[column.key]).map((column) => column.key);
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
   * Deleting contacts is irreversible, so it is confirmed with the count — the same
   * `window.confirm` the customers table uses for its own destructive bulk action.
   * The data layer re-checks every id, so a stale selection cannot remove the wrong row.
   */
  const deleteSelected = () => {
    if (selectedIds.length === 0) return;

    const count = selectedIds.length;
    const confirmed = window.confirm(
      `Delete ${count} contact${count === 1 ? '' : 's'}?\n\n` +
        'This cannot be undone. The contacts are removed from their customers, and any comment that ' +
        'tagged them loses that tag. The customers themselves are not affected.'
    );
    if (!confirmed) return;

    setDeleteError(null);
    startDelete(async () => {
      const result = await deleteContactsAction({ ids: selectedIds });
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
                      ? [...state.cols, key as ContactColumnKey]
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
          <Link
            href="/contacts/new"
            className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition"
          >
            <Plus aria-hidden="true" size={15} strokeWidth={2.2} />
            New contact
          </Link>

          {selectedIds.length > 0 ? (
            <span className="text-xs text-zinc-500 dark:text-zinc-400">{selectedIds.length} selected</span>
          ) : null}

          <button
            type="button"
            onClick={deleteSelected}
            disabled={selectedIds.length === 0 || isDeleting}
            title={
              selectedIds.length === 0
                ? 'Select contacts to delete'
                : `Delete ${selectedIds.length} contact${selectedIds.length === 1 ? '' : 's'}`
            }
            className={dangerButtonClasses}
          >
            <Trash2 aria-hidden="true" size={14} />
            {isDeleting ? 'Deleting…' : 'Delete'}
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
          isPending ? 'opacity-60' : ''
        }`}
      >
        <div className="min-h-0 flex-1 overflow-auto">
          <Form action="/contacts" scroll={false}>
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
                        aria-label="Select all contacts on this page"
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
                                    : { sort: key as ContactColumnKey, customSort: null }),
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
                    <th className="sticky top-0 z-20 h-10 border-b border-zinc-200 bg-zinc-50 px-4 dark:border-zinc-800 dark:bg-zinc-900" />
                  </tr>
                ))}

                <tr>
                  {/* Keeps the second header row aligned with the checkbox column. */}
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
                          options={definition.options ?? []}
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
                      colSpan={visibleCount + 1}
                      className="px-4 py-12 text-center text-zinc-500 dark:text-zinc-400"
                    >
                      No contacts match these filters.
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
                          aria-label={`Select ${contactName(row.original)}`}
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
          {formatNumber(total)} contact{total === 1 ? '' : 's'} · page {page} of {pageCount}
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

