'use client';

import type { ColumnDef } from '@tanstack/react-table';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Pill, QuoteNoBadge } from '@/components/badges';
import type { ListTableFeatureSet } from '@/components/table/table-config';
import type { QuoteTableRow } from '@/lib/data/types';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { QUOTE_COLUMNS, QUOTE_STATUSES, QUOTE_TONES, type QuoteColumnKey } from '@/lib/quote-query';

/** The stored status code as the status list spells it (`DELIVERED` → `Delivered`). */
const STATUS_LABELS = new Map(QUOTE_STATUSES.map((status) => [status.key, status.label]));

const MUTED = <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span>;

/**
 * Cell renderers, one per registry key.
 *
 * The Quote name cell carries an `after:absolute after:inset-0` pseudo-element, so the
 * whole row opens the quote's record while remaining a single real link (keyboard,
 * right-click and open-in-new-tab all still work) — exactly like the contacts table. The
 * Customer and Contact cells are second real links to records that exist in their own
 * right; `relative z-10` keeps them above the row-wide overlay.
 */
const CELLS: Record<QuoteColumnKey, (row: QuoteTableRow) => ReactNode> = {
  quote_no: (row) => <QuoteNoBadge value={row.quote_no} />,
  quote_name: (row) => (
    <Link
      href={`/quotes/${row.id}`}
      aria-label={`Open quote ${row.quote_name}`}
      className="font-medium text-zinc-900 underline-offset-2 after:absolute after:inset-0 hover:underline dark:text-zinc-100"
    >
      {row.quote_name}
    </Link>
  ),
  contact: (row) =>
    row.contact_id ? (
      <Link
        href={`/contacts/${row.contact_id}`}
        aria-label={`Open contact ${row.contact_name ?? ''}`.trim()}
        className="relative z-10 text-zinc-700 underline-offset-2 hover:underline dark:text-zinc-200"
      >
        {row.contact_name ?? 'Unnamed contact'}
      </Link>
    ) : (
      MUTED
    ),
  customer: (row) => (
    <Link
      href={`/customers/${row.customer_id}`}
      aria-label={`Open customer ${row.customer_name}`}
      className="relative z-10 text-zinc-700 underline-offset-2 hover:underline dark:text-zinc-200"
    >
      {row.customer_name}
    </Link>
  ),
  quote_type: (row) => row.quote_type_name ?? MUTED,
  status: (row) => <Pill tone={QUOTE_TONES[row.status] ?? 'neutral'}>{STATUS_LABELS.get(row.status) ?? row.status}</Pill>,
  amount: (row) => formatMoney(row.amount, row.currency),
  created_by: (row) => row.created_by_name ?? MUTED,
  created_by_email: (row) => row.created_by_email ?? MUTED,
  created_at: (row) => formatDateTime(row.created_at),
  quote_date: (row) => formatDate(row.quote_date),
  valid_until: (row) => formatDate(row.valid_until),
  vtiger: (row) => (row.vtiger === null ? MUTED : String(row.vtiger)),
};

/**
 * Where each registry column reads its value from. Only the client column model uses
 * this — the server does the real filtering and sorting — and `contact` has no single
 * column (it is first + last), so it borrows the surname.
 */
const ACCESSORS: Record<QuoteColumnKey, keyof QuoteTableRow> = {
  quote_no: 'quote_no',
  quote_name: 'quote_name',
  contact: 'contact_name',
  customer: 'customer_name',
  quote_type: 'quote_type_name',
  status: 'status',
  amount: 'amount',
  created_by: 'created_by_name',
  created_by_email: 'created_by_email',
  created_at: 'created_at',
  quote_date: 'quote_date',
  valid_until: 'valid_until',
  vtiger: 'vtiger',
};

/**
 * The column definitions. No lookups are needed to build them, so they are built once
 * at module scope — a stable reference is all TanStack Table v9 asks for.
 */
export const QUOTE_TABLE_COLUMNS: ColumnDef<ListTableFeatureSet, QuoteTableRow>[] = QUOTE_COLUMNS.map(
  (column) => ({
    id: column.key,
    accessorFn: (row: QuoteTableRow) => row[ACCESSORS[column.key]],
    header: column.label,
    cell: (context) => CELLS[column.key](context.row.original),
  })
);
