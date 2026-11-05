/**
 * The quotes data table: the column registry plus its URL ⇄ state mapping.
 *
 * Same registry-driven table as the customers and contacts screens
 * (`lib/customer-query.ts`, `lib/contact-query.ts`), bound to the `quotes` table.
 * Quotes are raised elsewhere and read here — nothing on this table is editable —
 * so no column carries an `edit` block.
 *
 * The status list lives here because three places have to agree on it: the
 * status filter, the status pill's colour (see `components/customer-detail/section.tsx`)
 * and the data layer's lookup options.
 */

import type { BaseColumnDef, BaseQueryState } from '@/lib/table-query';
import { createTableQuery } from '@/lib/table-query';

export type { RawParams } from '@/lib/table-query';

export const QUOTE_ENTITY = 'quotes';

export type QuoteColumnKey =
  | 'quote_no'
  | 'quote_name'
  | 'contact'
  | 'customer'
  | 'quote_type'
  | 'status'
  | 'amount'
  | 'created_by'
  | 'created_by_email'
  | 'created_at'
  | 'quote_date'
  | 'valid_until'
  | 'vtiger';

export type QuoteColumnDef = BaseColumnDef<QuoteColumnKey>;

/** The colours a `Pill` accepts — see `components/badges.tsx`. */
export type QuoteTone = 'neutral' | 'positive' | 'warning' | 'danger';

/**
 * Every status a quote can hold.
 *
 * The first six are the app's own flow (`quotes.status` defaults to `DRAFT`). The
 * last three are the stages the legacy CRM used — `Created`, `Reviewed` and
 * `Delivered` — kept because a quote imported from Vtiger is stored with them.
 * Anything else found in the table is appended to the filter by the data layer,
 * so an unexpected value is still filterable.
 */
export const QUOTE_STATUSES: { key: string; label: string; tone: QuoteTone }[] = [
  { key: 'DRAFT', label: 'Draft', tone: 'neutral' },
  { key: 'SENT', label: 'Sent', tone: 'warning' },
  { key: 'PENDING', label: 'Pending', tone: 'warning' },
  { key: 'ACCEPTED', label: 'Accepted', tone: 'positive' },
  { key: 'REJECTED', label: 'Rejected', tone: 'danger' },
  { key: 'EXPIRED', label: 'Expired', tone: 'danger' },
  { key: 'CREATED', label: 'Created', tone: 'neutral' },
  { key: 'REVIEWED', label: 'Reviewed', tone: 'warning' },
  { key: 'DELIVERED', label: 'Delivered', tone: 'positive' },
];

/** Status → pill colour, the single source of truth for the whole app. */
export const QUOTE_TONES: Record<string, QuoteTone> = Object.fromEntries(
  QUOTE_STATUSES.map((status) => [status.key, status.tone])
);

/**
 * Add or remove entries here and the whole table (columns, header filters, column
 * picker) follows. The SQL side lives in `lib/data/quotes.ts` (`SORT_SQL`,
 * `TEXT_FILTER_SQL`, `LOOKUP_FILTER_SQL`, `NUMERIC_FILTER_SQL`).
 *
 * `contact` is the person the quote was raised for and `customer` the account it
 * belongs to — both link through, and both the header filters match by name.
 */
export const QUOTE_COLUMNS: QuoteColumnDef[] = [
  // The quote's own number: RM#### from RM3000 (see `number_sequences`).
  { key: 'quote_no', label: 'Quote No', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'quote_name', label: 'Quote name', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'contact', label: 'Contact', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'customer', label: 'Customer', filter: 'text', defaultVisible: true, sortable: true },
  {
    key: 'quote_type',
    label: 'Quote type',
    filter: 'select',
    defaultVisible: true,
    sortable: true,
    emptyLabel: 'No type',
  },
  { key: 'status', label: 'Status', filter: 'select', defaultVisible: true, sortable: true },
  { key: 'amount', label: 'Amount', filter: 'number', defaultVisible: true, sortable: true, align: 'right' },
  { key: 'created_by', label: 'Created by', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'created_by_email', label: 'Created by (email)', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'created_at', label: 'Created at', filter: 'text', defaultVisible: true, sortable: true },
  { key: 'quote_date', label: 'Quote date', filter: 'text', defaultVisible: false, sortable: true },
  { key: 'valid_until', label: 'Valid until', filter: 'text', defaultVisible: false, sortable: true },
  // Vtiger # is the legacy CRM's quote id — read-only, and NULL until an import.
  { key: 'vtiger', label: 'Vtiger #', filter: 'number', defaultVisible: false, sortable: true, align: 'right' },
];

/**
 * Quote numbers are a sequence, so they sort by the digits inside them: RM2 comes
 * before RM3000, and a legacy `QUO1` lands at 1. The table opens on the newest
 * number the app has handed out.
 */
export const DEFAULT_SORT: QuoteColumnKey = 'quote_no';

/** The table state, its URL mapping and its column whitelist, bound to this registry. */
const query = createTableQuery<QuoteColumnKey>({
  columns: QUOTE_COLUMNS,
  defaultSort: DEFAULT_SORT,
  basePath: '/quotes',
});

export const DEFAULT_COLUMNS = query.defaultColumns;

export type QuoteQueryState = BaseQueryState<QuoteColumnKey>;

export const isColumnKey = query.isColumnKey;
export const columnDef = query.columnDef;
export const parseQuoteQuery = query.parse;
export const toSearchParams = query.toSearchParams;
export const queryHref = query.queryHref;
export const listReturnHref = query.listReturnHref;
export const activeFilterCount = query.activeFilterCount;

export { DEFAULT_PAGE_SIZE, PAGE_SIZES } from '@/lib/table-query';
