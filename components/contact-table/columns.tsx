'use client';

import type { ColumnDef } from '@tanstack/react-table';
import Link from 'next/link';
import type { ReactNode } from 'react';

import type { ListTableFeatureSet } from '@/components/table/table-config';
import { CONTACT_COLUMNS, type ContactColumnKey } from '@/lib/contact-query';
import { describeCustomFieldValue, type CustomFieldColumn } from '@/lib/custom-fields';
import type { ContactTableRow } from '@/lib/data/types';
import { contactName } from '@/lib/mentions';
import { withFrom } from '@/lib/return-to';

/**
 * Cell renderers, one per registry key.
 *
 * The Contact cell carries an `after:absolute after:inset-0` pseudo-element, so the
 * whole row opens the contact while remaining a single real link (keyboard,
 * right-click and open-in-new-tab all still work) — exactly like the customers
 * table. The Account cell is a second real link to the customer the contact is
 * attached to; `relative z-10` keeps it above the row-wide overlay.
 *
 * `listHref` is the contacts table's own URL, handed to both links so the record
 * they open can offer the way back to this exact list (see `lib/return-to.ts`).
 */
const CELLS: Record<
  ContactColumnKey,
  (row: ContactTableRow, listHref: string) => ReactNode
> = {
  name: (row, listHref) => (
    <Link
      href={withFrom(`/contacts/${row.id}`, listHref)}
      aria-label={`Open ${contactName(row)}`}
      className="font-medium text-zinc-900 underline-offset-2 after:absolute after:inset-0 hover:underline dark:text-zinc-100"
    >
      {contactName(row)}
    </Link>
  ),
  account: (row, listHref) => (
    <Link
      href={withFrom(`/customers/${row.customer_id}`, listHref)}
      aria-label={`Open customer ${row.customer_name}`}
      className="relative z-10 text-zinc-700 underline-offset-2 hover:underline dark:text-zinc-200"
    >
      {row.customer_name}
    </Link>
  ),
  email: (row) => row.email ?? '—',
  phone: (row) => row.phone ?? '—',
  first_name: (row) => row.first_name ?? '—',
  last_name: (row) => row.last_name,
  account_no: (row) => row.customer_account_no,
  vtiger: (row) => (row.vtiger === null ? '—' : String(row.vtiger)),
};

/**
 * Where each registry column reads its value from. Only the client column model uses
 * this — the server does the real filtering and sorting — and `name` has no single
 * column (it is first + last), so it borrows the surname.
 */
const ACCESSORS: Record<ContactColumnKey, keyof ContactTableRow> = {
  name: 'last_name',
  account: 'customer_name',
  email: 'email',
  phone: 'phone',
  first_name: 'first_name',
  last_name: 'last_name',
  account_no: 'customer_account_no',
  vtiger: 'vtiger',
};

/**
 * The column definitions. Unlike the customers table this needs no lookups, but it
 * does need the table's URL so its two record links can carry `from=`; the caller
 * memoises on that string, which keeps the reference stable for TanStack Table v9.
 */
export function createContactColumns(
  listHref: string,
  customColumns: CustomFieldColumn[] = []
): ColumnDef<ListTableFeatureSet, ContactTableRow>[] {
  const base: ColumnDef<ListTableFeatureSet, ContactTableRow>[] = CONTACT_COLUMNS.map((column) => ({
    id: column.key,
    accessorFn: (row: ContactTableRow) => row[ACCESSORS[column.key]],
    header: column.label,
    cell: (context) => CELLS[column.key](context.row.original, listHref),
  }));

  // Administrator-defined columns, read-only like the rest of this table.
  const custom: ColumnDef<ListTableFeatureSet, ContactTableRow>[] = customColumns.map((column) => ({
    id: column.key,
    accessorFn: (row: ContactTableRow) =>
      describeCustomFieldValue(column.field, row.custom?.[column.field.key]),
    header: column.label,
    cell: (context) => {
      const text = describeCustomFieldValue(column.field, context.row.original.custom?.[column.field.key]);
      return text === '' ? <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span> : text;
    },
  }));

  return [...base, ...custom];
}
