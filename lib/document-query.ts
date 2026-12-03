/**
 * The documents data table: the column registry plus its URL ⇄ state mapping.
 *
 * Same registry-driven table as the customers, contacts and quotes screens
 * (`lib/customer-query.ts`, `lib/contact-query.ts`, `lib/quote-query.ts`), bound to
 * the `documents` table. A document's file is uploaded and replaced nowhere — the
 * record page edits three fields — so no column here is editable.
 *
 * The registry is the only place a column is described: the table's headers, its
 * filter row, the column picker and the SQL guards in `lib/data/documents.ts`
 * (`SORT_SQL`, `TEXT_FILTER_SQL`, `LOOKUP_FILTER_SQL`, `NUMERIC_FILTER_SQL`) all read
 * from it, so adding a column cannot leave one of them behind.
 */

import type { BaseColumnDef, BaseQueryState } from '@/lib/table-query';
import { createTableQuery } from '@/lib/table-query';

export type { RawParams } from '@/lib/table-query';

export const DOCUMENT_ENTITY = 'documents';

export type DocumentColumnKey =
  | 'title'
  | 'customer'
  | 'document_type'
  | 'file_size'
  | 'uploaded_by'
  | 'uploaded_at'
  | 'expiry';

export type DocumentColumnDef = BaseColumnDef<DocumentColumnKey>;

/**
 * `document_type` is the file's own extension, upper-cased by the upload
 * (`lib/data/documents.ts`), not a maintained picklist — so it is a free-text column
 * here and its filter offers the values actually present in the table.
 *
 * `uploaded_at` is `created_at`, and it is what the table opens on: the newest file is
 * the one somebody is usually looking for.
 */
export const DOCUMENT_COLUMNS: DocumentColumnDef[] = [
  { key: 'title', label: 'Document', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'customer', label: 'Customer', filter: 'text', defaultVisible: true, sortable: true },
  {
    key: 'document_type',
    label: 'Type',
    filter: 'select',
    defaultVisible: true,
    sortable: true,
    emptyLabel: 'No type',
  },
  { key: 'file_size', label: 'Size', filter: 'number', defaultVisible: true, sortable: true, align: 'right' },
  { key: 'uploaded_by', label: 'Uploaded by', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'uploaded_at', label: 'Uploaded at', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'expiry', label: 'Expires', filter: 'text', defaultVisible: false, sortable: true },
];

/** The table opens on the most recent upload, oldest last. */
export const DEFAULT_SORT: DocumentColumnKey = 'uploaded_at';

/** The table state, its URL mapping and its column whitelist, bound to this registry. */
const query = createTableQuery<DocumentColumnKey>({
  columns: DOCUMENT_COLUMNS,
  defaultSort: DEFAULT_SORT,
  defaultDir: 'desc',
  basePath: '/documents',
});

export const DEFAULT_COLUMNS = query.defaultColumns;

export type DocumentQueryState = BaseQueryState<DocumentColumnKey>;

export const isColumnKey = query.isColumnKey;
export const columnDef = query.columnDef;
export const parseDocumentQuery = query.parse;
export const toSearchParams = query.toSearchParams;
export const queryHref = query.queryHref;
export const listReturnHref = query.listReturnHref;
export const activeFilterCount = query.activeFilterCount;

export { DEFAULT_PAGE_SIZE, PAGE_SIZES } from '@/lib/table-query';
