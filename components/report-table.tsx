import { Fragment } from 'react';

import { formatDate, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import type { ReportColumn } from '@/lib/report-sql';

/** The muted dash every table in this app uses for "no value". */
const EMPTY = <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span>;

/**
 * One cell, formatted by the column's type.
 *
 * The type is what makes a report readable without asking: money is money, a date is
 * a date, and a yes/no column reads Yes or No rather than 1 or 0. `mysql2` hands back
 * DATETIME columns as `Date` objects and DECIMAL columns as strings, which is what
 * `formatMoney`/`formatDate` already expect.
 */
export function ReportValue({ value, type }: { value: unknown; type: ReportColumn['type'] }) {
  if (value === null || value === undefined || value === '') return EMPTY;

  switch (type) {
    case 'bool': {
      const yes = value === 1 || value === true || value === '1';
      return <span>{yes ? 'Yes' : 'No'}</span>;
    }
    case 'money': {
      const amount = Number(value);
      return Number.isFinite(amount) ? <>{formatMoney(value as string | number)}</> : <>{String(value)}</>;
    }
    case 'number': {
      const amount = Number(value);
      return Number.isFinite(amount) ? <>{formatNumber(amount)}</> : <>{String(value)}</>;
    }
    case 'date':
      return <>{formatDate(value as Date | string)}</>;
    case 'datetime':
      return <>{formatDateTime(value as Date | string)}</>;
    default:
      return <>{String(value)}</>;
  }
}

/**
 * A report as a table.
 *
 * Nothing interactive lives here: the same component renders the on-screen report and
 * the printed one, so what is printed is exactly what was on the screen. It is
 * deliberately not a Client Component, which is also why the printable page can render
 * it without any JavaScript at all.
 *
 * When `bands` names group columns, the table prints each group's value **once**, in a
 * header above that group's rows, and leaves those columns out of the body — which is the
 * difference between a banded report and the same report with its group column repeated on
 * every line. A group that began on the previous page states its header again at the top
 * of the page, because a page has to be readable on its own.
 */
export function ReportTable({
  columns,
  rows,
  bands = [],
  compact = false,
  emptyLabel = 'Nothing matches these filters yet.',
}: {
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  /** The group columns to print above each band, in order (empty ⇒ no bands). */
  bands?: string[];
  /** Tighter padding, for the printed page. */
  compact?: boolean;
  emptyLabel?: string;
}) {
  const cellPadding = compact ? 'px-2 py-1' : 'px-4 py-3';

  const bandColumns = columns.filter((column) => bands.includes(column.key));
  const bodyColumns =
    bandColumns.length > 0
      ? columns.filter((column) => !bands.includes(column.key))
      : columns;

  /** The values that define a band, as one comparable string: a run of rows shares it. */
  const bandOf = (row: Record<string, unknown>) =>
    bandColumns.map((column) => String(row[column.key] ?? '')).join('\u0000');

  return (
    <div className={compact ? 'overflow-x-auto' : 'crm-panel overflow-x-auto rounded-xl border'}>
      <table className="crm-data-table w-full border-collapse text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          <tr>
            {bodyColumns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={`border-b border-zinc-200 bg-zinc-50 ${cellPadding} font-semibold ${
                  column.align === 'right' ? 'text-right' : 'text-left'
                }`}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>

        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={Math.max(1, bodyColumns.length)}
                className="px-4 py-10 text-center text-zinc-500 dark:text-zinc-400"
              >
                {emptyLabel}
              </td>
            </tr>
          ) : (
            rows.map((row, index) => {
              const startsBand = index === 0 || bandOf(row) !== bandOf(rows[index - 1]);

              return (
                <Fragment key={index}>
                  {startsBand && bandColumns.length > 0 ? (
                    <tr>
                      <th
                        scope="colgroup"
                        colSpan={Math.max(1, bodyColumns.length)}
                        className={`border-y border-zinc-200 bg-zinc-100 ${cellPadding} text-left font-semibold text-zinc-900 dark:border-zinc-800 dark:bg-zinc-800 dark:text-zinc-50`}
                      >
                        {bandColumns.map((column) => (
                          <span key={column.key} className="mr-4 inline-flex items-baseline gap-1">
                            <span className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                              {column.label}
                            </span>
                            <ReportValue value={row[column.key]} type={column.type} />
                          </span>
                        ))}
                      </th>
                    </tr>
                  ) : null}

                  <tr>
                    {bodyColumns.length > 0 ? (
                      bodyColumns.map((column) => (
                        <td
                          key={column.key}
                          className={`${cellPadding} align-top text-zinc-700 dark:text-zinc-200 ${
                            column.align === 'right' ? 'text-right' : ''
                          }`}
                        >
                          <ReportValue value={row[column.key]} type={column.type} />
                        </td>
                      ))
                    ) : (
                      // Every column is banded, so a row has nothing of its own to say —
                      // but it is still a row of the report, and the line says so.
                      <td className={cellPadding} />
                    )}
                  </tr>
                </Fragment>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
