/**
 * The report builder's field registry, and the modules a report can be built from.
 *
 * A report is "some rows, some of their fields, some of their neighbours'" — so every
 * column a report can show, filter, group or sort by is described once, here, as a named
 * SQL expression, and every kind of row it can be built from is described once as a
 * **module** (`customers`, `contacts`, `quotes`, `documents`, `users`). The SQL builder
 * (`lib/report-sql.ts`) never invents a column name: it only ever emits expressions it
 * finds in this registry, which is what keeps the builder free of injection (a field key
 * from the URL is a key into a map, never a fragment of SQL).
 *
 * A report is one primary module plus up to three extras joined to it (`ReportSource`),
 * so a customer report can show, filter by and group by its contacts' and quotes'
 * columns too. Field keys are namespaced by what the column *belongs to* rather than by
 * the primary module (`customer.name` on a contacts or quotes report), so one descriptor
 * serves every report that can reach it. That only works while the aliases agree: every
 * module joins the tables it might need under the same names (`cu`, `ct`, `q`, `qt`,
 * `creator`, `modifier`, `cs`, `i`, `assignee`, `ag`, `u`).
 *
 * Deliberately free of `server-only` and database imports: the client-side builder
 * and the server-side SQL generator must read the same registry.
 */

import { QUOTE_STATUSES } from '@/lib/quote-query';

export type ReportSourceKey = 'customers' | 'contacts' | 'quotes' | 'documents' | 'users';

/** The older name for a source key: `/reports?entity=…` links still say `entity`. */
export type ReportEntity = ReportSourceKey;

/** How a value is filtered, compared and formatted. */
export type ReportFieldType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'lookup' | 'bool';

export type AggregateFn = 'count' | 'sum' | 'avg' | 'min' | 'max';

export type ReportLookupKey =
  | 'customerStatuses'
  | 'industries'
  | 'owners'
  | 'quoteTypes'
  | 'quoteStatuses';

export type ReportOperator =
  // text
  | 'contains'
  | 'not_contains'
  | 'equals'
  | 'not_equals'
  | 'starts_with'
  | 'ends_with'
  // number / money / date
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  // date only
  | 'on'
  | 'before'
  | 'after'
  | 'today'
  | 'yesterday'
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'this_year'
  | 'last_days'
  /**
   * The forward-looking twin of `last_days`: a document expiring on Friday is the question a
   * report about documents is usually asked, and nothing before this could ask it.
   */
  | 'next_days'
  // lookup
  | 'any_of'
  | 'none_of'
  // every type
  | 'is_empty'
  | 'is_not_empty'
  // bool
  | 'is_true'
  | 'is_false';

/** One column a report can show. */
export type ReportField = {
  /** Namespaced, stable key — what a saved report stores and a URL carries. */
  key: string;
  label: string;
  type: ReportFieldType;
  /** What the cell shows (a lookup shows the joined name, not the stored id). */
  expression: string;
  /** What a filter compares. Defaults to `expression`; lookup fields filter on the id. */
  filterExpression?: string;
  /** Where a lookup filter's options come from. */
  lookup?: ReportLookupKey;
  /** Label of the "no value" choice; an empty filter is only offered when set. */
  emptyLabel?: string;
  /** Shown on the report before anything is chosen. */
  defaultVisible?: boolean;
};

/**
 * What each operator is called in the builder and how many values it takes.
 *
 * `values` is the number of inputs the filter row shows — `'days'` is the one
 * operator whose single value is a number of days rather than a date. `list` marks
 * the operators whose values are picked from the field's lookup options.
 */
export const REPORT_OPERATORS: Record<
  ReportOperator,
  { label: string; values: 0 | 1 | 2 | 'days'; list?: boolean }
> = {
  contains: { label: 'contains', values: 1 },
  not_contains: { label: 'does not contain', values: 1 },
  equals: { label: 'is', values: 1 },
  not_equals: { label: 'is not', values: 1 },
  starts_with: { label: 'starts with', values: 1 },
  ends_with: { label: 'ends with', values: 1 },
  gt: { label: 'greater than', values: 1 },
  gte: { label: 'greater than or equal to', values: 1 },
  lt: { label: 'less than', values: 1 },
  lte: { label: 'less than or equal to', values: 1 },
  between: { label: 'between', values: 2 },
  on: { label: 'on', values: 1 },
  before: { label: 'before', values: 1 },
  after: { label: 'after', values: 1 },
  today: { label: 'today', values: 0 },
  yesterday: { label: 'yesterday', values: 0 },
  this_week: { label: 'this week', values: 0 },
  last_week: { label: 'last week', values: 0 },
  this_month: { label: 'this month', values: 0 },
  last_month: { label: 'last month', values: 0 },
  this_year: { label: 'this year', values: 0 },
  last_days: { label: 'in the last', values: 'days' },
  next_days: { label: 'in the next', values: 'days' },
  any_of: { label: 'is any of', values: 0, list: true },
  none_of: { label: 'is none of', values: 0, list: true },
  is_empty: { label: 'is empty', values: 0 },
  is_not_empty: { label: 'is not empty', values: 0 },
  is_true: { label: 'is yes', values: 0 },
  is_false: { label: 'is no', values: 0 },
};

const TEXT_OPERATORS: ReportOperator[] = [
  'contains',
  'not_contains',
  'equals',
  'not_equals',
  'starts_with',
  'ends_with',
  'is_empty',
  'is_not_empty',
];

const LOOKUP_OPERATORS: ReportOperator[] = ['any_of', 'none_of', 'is_empty', 'is_not_empty'];

const NUMBER_OPERATORS: ReportOperator[] = [
  'equals',
  'not_equals',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'is_empty',
  'is_not_empty',
];

const DATE_OPERATORS: ReportOperator[] = [
  'on',
  'before',
  'after',
  'between',
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'this_year',
  'last_days',
  'next_days',
  'is_empty',
  'is_not_empty',
];

const BOOL_OPERATORS: ReportOperator[] = ['is_true', 'is_false'];

/** The operators a field of this type may use — the builder's only source for them. */
export function operatorsForType(type: ReportFieldType): ReportOperator[] {
  switch (type) {
    case 'text':
      return TEXT_OPERATORS;
    case 'number':
    case 'money':
      return NUMBER_OPERATORS;
    case 'date':
    case 'datetime':
      return DATE_OPERATORS;
    case 'lookup':
      return LOOKUP_OPERATORS;
    case 'bool':
      return BOOL_OPERATORS;
  }
}

/** `true` when the builder should offer this field a picklist of lookup options. */
export function isLookupOperator(op: ReportOperator): boolean {
  return REPORT_OPERATORS[op].list === true;
}

/* ------------------------------------------------------------------ aggregates */

export const AGGREGATE_FUNCTIONS: Record<AggregateFn, string> = {
  count: 'count',
  sum: 'sum',
  avg: 'average',
  min: 'minimum',
  max: 'maximum',
};

/**
 * Which functions make sense for a field. Money and numbers aggregate freely; a date
 * only has an earliest and a latest; free text is only countable.
 */
export function aggregateFunctionsForType(type: ReportFieldType): AggregateFn[] {
  switch (type) {
    case 'number':
    case 'money':
      return ['sum', 'avg', 'min', 'max', 'count'];
    case 'date':
    case 'datetime':
      return ['min', 'max', 'count'];
    case 'text':
    case 'lookup':
    case 'bool':
      return ['count'];
  }
}

/** The synthetic measure every grouped report can add: how many rows are in the group. */
export const ROW_COUNT_KEY = 'rows';
export const ROW_COUNT_LABEL = 'Rows';

/* ---------------------------------------------------------------------- lookups */

/** One choice behind a lookup filter: an id carried in the URL and a name shown. */
export type ReportOption = {
  id: string;
  name: string;
  colour?: string | null;
  /** A customer's owner — and a quote's creator — is a person or a group. */
  kind?: 'user' | 'group';
};

/**
 * The lookups that live in code rather than in a table. The quote statuses are the
 * app's own list (`QUOTE_STATUSES`), so a report, the quote table and the quote form
 * can never disagree about the choices.
 */
export function staticLookupOptions(key: ReportLookupKey): ReportOption[] | null {
  if (key !== 'quoteStatuses') return null;
  return QUOTE_STATUSES.map((status) => ({ id: status.key, name: status.label }));
}

/* ----------------------------------------------------------------------- fields */

/**
 * Every expression a report may use.
 *
 * `expression` must be valid against every entity that lists the key — which is why
 * the customer columns walk to a customer's address with a correlated sub-select
 * (never a join, which would fan a customer out into one row per address) and why
 * the count columns are sub-selects rather than joins.
 *
 * Child-table sub-selects alias their own table `x`, so they can never collide with
 * the aliases an entity's `from` clause introduces.
 */
const REPORT_FIELD_LIST: ReportField[] = [
  /* -------------------------------------------------------------- customers */
  { key: 'customer.account_no', label: 'Account no.', type: 'text', expression: 'cu.account_no' },
  { key: 'customer.name', label: 'Account', type: 'text', expression: 'cu.name', defaultVisible: true },
  {
    key: 'customer.status',
    label: 'Customer status',
    type: 'lookup',
    expression: 'cs.name',
    filterExpression: 'cu.customer_id_status_id',
    lookup: 'customerStatuses',
    emptyLabel: 'No status',
    defaultVisible: true,
  },
  {
    key: 'customer.industry',
    label: 'Industry',
    type: 'lookup',
    expression: 'i.name',
    filterExpression: 'cu.industry_id',
    lookup: 'industries',
    emptyLabel: 'No industry',
    defaultVisible: true,
  },
  {
    key: 'customer.owner',
    label: 'Assigned to',
    type: 'lookup',
    expression: '(COALESCE(assignee.name, ag.name))',
    filterExpression: '(COALESCE(cu.assigned_to, cu.assigned_group_id))',
    lookup: 'owners',
    emptyLabel: 'Unassigned',
    defaultVisible: true,
  },
  { key: 'customer.email', label: 'Email', type: 'text', expression: 'cu.email', defaultVisible: true },
  { key: 'customer.phone', label: 'Phone', type: 'text', expression: 'cu.phone', defaultVisible: true },
  {
    key: 'customer.town',
    label: 'Town',
    type: 'text',
    expression:
      '(SELECT a.town FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1)',
    defaultVisible: true,
  },
  {
    key: 'customer.postcode',
    label: 'Postcode',
    type: 'text',
    expression:
      '(SELECT a.postcode FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1)',
  },
  {
    key: 'customer.county',
    label: 'County',
    type: 'text',
    expression:
      '(SELECT a.county FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1)',
  },
  {
    key: 'customer.country',
    label: 'Country',
    type: 'text',
    expression:
      '(SELECT a.country FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1)',
  },
  {
    key: 'customer.address',
    label: 'Address',
    type: 'text',
    expression:
      '(SELECT a.address FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1)',
  },
  {
    key: 'customer.vtiger_account_id',
    label: 'Vtiger #',
    type: 'number',
    expression: 'cu.vtiger_account_id',
  },
  {
    key: 'customer.contact_count',
    label: 'Contacts',
    type: 'number',
    expression: '(SELECT COUNT(*) FROM contacts x WHERE x.customer_id = cu.id)',
  },
  {
    key: 'customer.quote_count',
    label: 'Quotes',
    type: 'number',
    expression:
      '(SELECT COUNT(*) FROM quotes x WHERE x.customer_id = cu.id AND x.delete_requested_at IS NULL)',
  },
  {
    key: 'customer.quoted_total',
    label: 'Quoted total',
    type: 'money',
    expression:
      '(SELECT COALESCE(SUM(x.amount), 0) FROM quotes x WHERE x.customer_id = cu.id AND x.delete_requested_at IS NULL)',
  },
  {
    key: 'customer.last_quote_date',
    label: 'Last quote',
    type: 'date',
    expression:
      '(SELECT MAX(x.quote_date) FROM quotes x WHERE x.customer_id = cu.id AND x.delete_requested_at IS NULL)',
  },
  {
    key: 'customer.communication_count',
    label: 'Comments',
    type: 'number',
    expression: '(SELECT COUNT(*) FROM communications x WHERE x.customer_id = cu.id)',
  },
  {
    key: 'customer.last_communication_at',
    label: 'Last comment',
    type: 'datetime',
    expression: '(SELECT MAX(x.created_at) FROM communications x WHERE x.customer_id = cu.id)',
  },
  {
    key: 'customer.document_count',
    label: 'Documents',
    type: 'number',
    expression: '(SELECT COUNT(*) FROM documents x WHERE x.customer_id = cu.id)',
  },
  {
    key: 'customer.address_count',
    label: 'Addresses',
    type: 'number',
    expression: '(SELECT COUNT(*) FROM customer_addresses x WHERE x.customer_id = cu.id)',
  },
  {
    key: 'customer.is_assigned',
    label: 'Has an owner',
    type: 'bool',
    expression: '(COALESCE(cu.assigned_to, cu.assigned_group_id) IS NOT NULL)',
  },
  {
    key: 'customer.is_archived',
    label: 'Archived',
    type: 'bool',
    expression: '(cu.deleted_at IS NOT NULL)',
  },
  {
    key: 'customer.deleted_at',
    label: 'Archived at',
    type: 'datetime',
    expression: 'cu.deleted_at',
  },

  /* ---------------------------------------------------------------- contacts */
  { key: 'contact.first_name', label: 'First name', type: 'text', expression: 'ct.first_name' },
  { key: 'contact.last_name', label: 'Last name', type: 'text', expression: 'ct.last_name' },
  {
    key: 'contact.name',
    label: 'Contact',
    type: 'text',
    expression: "CONCAT_WS(' ', ct.first_name, ct.last_name)",
    defaultVisible: true,
  },
  {
    key: 'contact.email',
    label: 'Contact email',
    type: 'text',
    expression: 'ct.email',
    defaultVisible: true,
  },
  {
    key: 'contact.phone',
    label: 'Contact phone',
    type: 'text',
    expression: 'ct.phone',
    defaultVisible: true,
  },
  {
    key: 'contact.vtiger_contact_id',
    label: 'Vtiger #',
    type: 'number',
    expression: 'ct.vtiger_contact_id',
  },
  {
    key: 'contact.quote_count',
    label: 'Quotes',
    type: 'number',
    expression:
      '(SELECT COUNT(*) FROM quotes x WHERE x.contact_id = ct.id AND x.delete_requested_at IS NULL)',
  },
  {
    key: 'contact.quoted_total',
    label: 'Quoted total',
    type: 'money',
    expression:
      '(SELECT COALESCE(SUM(x.amount), 0) FROM quotes x WHERE x.contact_id = ct.id AND x.delete_requested_at IS NULL)',
  },
  {
    key: 'contact.last_quote_date',
    label: 'Last quote',
    type: 'date',
    expression:
      '(SELECT MAX(x.quote_date) FROM quotes x WHERE x.contact_id = ct.id AND x.delete_requested_at IS NULL)',
  },

  /* ------------------------------------------------------------------ quotes */
  {
    key: 'quote.quote_no',
    label: 'Quote no.',
    type: 'text',
    expression: 'q.quote_no',
    defaultVisible: true,
  },
  {
    key: 'quote.quote_name',
    label: 'Quote name',
    type: 'text',
    expression: 'q.quote_name',
    defaultVisible: true,
  },
  {
    key: 'quote.status',
    label: 'Quote status',
    type: 'lookup',
    expression: 'q.status',
    lookup: 'quoteStatuses',
    defaultVisible: true,
  },
  {
    key: 'quote.type',
    label: 'Quote type',
    type: 'lookup',
    expression: 'qt.name',
    filterExpression: 'q.quote_type_id',
    lookup: 'quoteTypes',
    emptyLabel: 'No type',
    defaultVisible: true,
  },
  {
    key: 'quote.amount',
    label: 'Amount',
    type: 'money',
    expression: 'q.amount',
    defaultVisible: true,
  },
  {
    key: 'quote.quote_date',
    label: 'Quote date',
    type: 'date',
    expression: 'q.quote_date',
    defaultVisible: true,
  },
  {
    key: 'quote.valid_until',
    label: 'Valid until',
    type: 'date',
    expression: 'q.valid_until',
    defaultVisible: true,
  },
  { key: 'quote.currency', label: 'Currency', type: 'text', expression: 'q.currency' },
  { key: 'quote.tax', label: 'Tax', type: 'number', expression: 'q.tax' },
  { key: 'quote.source', label: 'Source', type: 'text', expression: 'q.source' },
  { key: 'quote.waste_type', label: 'Waste type', type: 'text', expression: 'q.waste_type' },
  { key: 'quote.created_at', label: 'Created', type: 'datetime', expression: 'q.created_at' },
  { key: 'quote.modified_at', label: 'Modified', type: 'datetime', expression: 'q.modified_at' },
  {
    key: 'quote.created_by',
    label: 'Created by',
    type: 'lookup',
    expression: 'creator.name',
    filterExpression: 'q.created_by',
    lookup: 'owners',
    emptyLabel: 'Unknown',
  },
  {
    key: 'quote.modified_by',
    label: 'Modified by',
    type: 'lookup',
    expression: 'modifier.name',
    filterExpression: 'q.modified_by',
    lookup: 'owners',
    emptyLabel: 'Unknown',
  },
  {
    key: 'quote.item_count',
    label: 'Quote lines',
    type: 'number',
    expression: '(SELECT COUNT(*) FROM quote_items x WHERE x.quote_id = q.id)',
  },
  {
    key: 'quote.item_total',
    label: 'Lines total',
    type: 'money',
    expression: '(SELECT COALESCE(SUM(x.line_total), 0) FROM quote_items x WHERE x.quote_id = q.id)',
  },
  {
    key: 'quote.is_marked_for_deletion',
    label: 'Marked for deletion',
    type: 'bool',
    expression: '(q.delete_requested_at IS NOT NULL)',
  },
  {
    key: 'quote.delete_requested_at',
    label: 'Deletion requested',
    type: 'datetime',
    expression: 'q.delete_requested_at',
  },
  {
    key: 'quote.has_contact',
    label: 'Has a contact',
    type: 'bool',
    expression: '(q.contact_id IS NOT NULL)',
  },

  /* --------------------------------------------------------------- documents */
  /*
   * A document belongs to a customer and to whoever uploaded it, and nothing else: there is no
   * contact, no line items and no status — the expiry is the field that matters, because it is
   * what the reminder and the dashboard count.
   *
   * The uploader is joined as `doc_creator`, not `creator`: `QUOTE_SUPPORT` already owns
   * `creator` for a quote's author, and a customers report can carry quotes *and* documents at
   * once, so two `LEFT JOIN users creator` lines would collide.
   */
  {
    key: 'document.title',
    label: 'Title',
    // The reader's own words, or the file's name when nobody gave it a title — which is exactly
    // what the documents table and the expiry dialog show.
    type: 'text',
    expression: "COALESCE(NULLIF(TRIM(d.title), ''), d.original_name)",
    defaultVisible: true,
  },
  {
    key: 'document.original_name',
    label: 'File name',
    type: 'text',
    expression: 'd.original_name',
  },
  { key: 'document.type', label: 'Type', type: 'text', expression: 'd.document_type', defaultVisible: true },
  { key: 'document.description', label: 'Description', type: 'text', expression: 'd.description' },
  {
    key: 'document.size',
    label: 'Size',
    type: 'number',
    expression: 'd.file_size',
    emptyLabel: 'An external link',
  },
  {
    key: 'document.expiry',
    label: 'Expiry',
    type: 'datetime',
    expression: 'd.document_expiry_date',
    emptyLabel: 'Does not expire',
    defaultVisible: true,
  },
  {
    key: 'document.expired',
    label: 'Expired',
    type: 'bool',
    expression: '(d.document_expiry_date IS NOT NULL AND d.document_expiry_date < NOW())',
  },
  { key: 'document.uploaded_by', label: 'Uploaded by', type: 'text', expression: 'doc_creator.name' },
  {
    key: 'document.uploaded_at',
    label: 'Uploaded',
    type: 'datetime',
    expression: 'd.created_at',
    defaultVisible: true,
  },

  /* ------------------------------------------------------------------- users */
  { key: 'user.name', label: 'Name', type: 'text', expression: 'u.name', defaultVisible: true },
  { key: 'user.email', label: 'Email', type: 'text', expression: 'u.email', defaultVisible: true },
  {
    key: 'user.is_admin',
    label: 'Administrator',
    type: 'bool',
    expression: '(u.is_admin = 1)',
    defaultVisible: true,
  },
  {
    key: 'user.groups',
    label: 'Groups',
    type: 'text',
    expression:
      "(SELECT GROUP_CONCAT(g.name ORDER BY g.name SEPARATOR ', ') FROM assignment_group_members m JOIN assignment_groups g ON g.id = m.group_id WHERE m.user_id = u.id)",
    defaultVisible: true,
  },
  {
    key: 'user.last_login_at',
    label: 'Last sign-in',
    type: 'datetime',
    expression: 'u.last_login_at',
    defaultVisible: true,
  },
  {
    key: 'user.must_change_password',
    label: 'Must change password',
    type: 'bool',
    expression: '(u.must_change_password = 1)',
  },
  {
    key: 'user.password_changed_at',
    label: 'Password changed',
    type: 'datetime',
    expression: 'u.password_changed_at',
  },
  { key: 'user.locked_until', label: 'Locked until', type: 'datetime', expression: 'u.locked_until' },
  {
    key: 'user.is_locked',
    label: 'Locked out',
    type: 'bool',
    expression: '(u.locked_until IS NOT NULL AND u.locked_until > NOW())',
  },
  /*
   * Deliberately absent: `password_hash`, `token_version` and `failed_attempts`. A
   * report is read by more than the person it describes, and an account's lockout
   * counter is security state — `is_locked` above answers the only question a report
   * needs to ask about it.
   */
  { key: 'user.vtiger_user_id', label: 'Vtiger #', type: 'number', expression: 'u.vtiger_user_id' },
  {
    key: 'user.customer_count',
    label: 'Owned customers',
    type: 'number',
    expression: '(SELECT COUNT(*) FROM customers x WHERE x.assigned_to = u.id AND x.deleted_at IS NULL)',
  },
  {
    key: 'user.quote_count',
    label: 'Quotes created',
    type: 'number',
    expression:
      '(SELECT COUNT(*) FROM quotes x WHERE x.created_by = u.id AND x.delete_requested_at IS NULL)',
  },
  {
    key: 'user.quoted_total',
    label: 'Quoted total',
    type: 'money',
    expression:
      '(SELECT COALESCE(SUM(x.amount), 0) FROM quotes x WHERE x.created_by = u.id AND x.delete_requested_at IS NULL)',
  },
];

/** Field key → descriptor: the whitelist the SQL builder validates against. */
export const REPORT_FIELDS: Record<string, ReportField> = Object.fromEntries(
  REPORT_FIELD_LIST.map((field) => [field.key, field])
);

export function reportField(key: string): ReportField | undefined {
  return REPORT_FIELDS[key];
}

/* --------------------------------------------------------------------- entities */

/**
 * A row a report refuses to show unless asked.
 *
 * Each rule names the toggle that lifts it, and the clause is only emitted while
 * that toggle is off — so a fresh report shows exactly the rows its screen shows,
 * and the toggle is the one thing that widens it.
 */
export type ReportHiddenRule = {
  sql: string;
  flag: 'includeArchived' | 'includeMarked';
  /** Read after the toggle's label, e.g. `Include archived customers`. */
  label: string;
};

/**
 * How an extra module's rows reach the report.
 *
 * - `first` — the one row at the far end, so the report keeps exactly one row per row
 *   of its own (a customer report stays one line per customer when it shows a contact);
 * - `rows` — every row at the far end, so the report gains a line per related row (a
 *   customer with three contacts becomes three lines) and its measures count them.
 *
 * The choice only means something where the far end can have more than one row; a quote
 * has one customer, so that link is always `first`.
 */
export type ReportJoinMode = 'first' | 'rows';

/** One module in a report, with the mode its rows join in. */
export type ReportSource = { key: ReportSourceKey; mode: ReportJoinMode };

/**
 * Everything a report is validated against: the module its rows are, and the extras
 * joined to them. A `ReportQueryState` is one of these, so state can be passed straight
 * to `fieldsInReport` and friends.
 */
export type ReportFieldSet = { base: ReportSourceKey; sources: ReportSource[] };

/** One module: a table, the fields it owns, and the joins those fields need. */
export type ReportModuleDef = {
  key: ReportSourceKey;
  label: string;
  /** One line under the source picker: what a row of this module is. */
  description: string;
  /** What one row is, singular — used in the empty state and the CSV name. */
  rowLabel: string;
  /** The module's alias, and the tiebreaker an ungrouped report falls back on. */
  alias: string;
  /** The table the module's rows live in — `FROM <table> <alias>`. */
  table: string;
  /**
   * `LEFT JOIN …` lines this module's own fields need, always emitted with it. All of
   * them are `LEFT`: a customer with no industry must still appear.
   */
  support: string[];
  /**
   * Rows this module refuses to show unless asked, emitted while the module is part of
   * the report (the flag's toggle is not a module's own business: one `Include archived
   * customers` lifts it everywhere the customer is in the report).
   */
  hidden: ReportHiddenRule[];
  /** Every field key the module owns. */
  fields: string[];
  /** Only an administrator may report on these rows. */
  adminOnly?: boolean;
  /** The column a fresh report on this module sorts by. */
  defaultSort: string;
  /** The extras a fresh report on this module joins, in this order. */
  defaultSources: ReportSource[];
};

/** How the far end of a link hangs off the near end. */
export type ReportLinkDef = {
  /** The `ON` clause, with the far module's alias on the left. */
  on: string;
  /** True when the far end can have more than one row per near row. */
  repeats: boolean;
};

/** A module as it appears in one report: the report's own module has no link. */
export type ReportJoin = {
  def: ReportModuleDef;
  /** The join that brings this module in, or `null` for the report's own rows. */
  link: ReportLinkDef | null;
  /** The mode the user chose; `null` on the report's own rows. */
  mode: ReportJoinMode | null;
};

/**
 * The joins every module's fields might need, under one fixed alias per table.
 *
 * The aliases are shared (`cu` is "the customer" whether the report is on contacts or on
 * quotes), which is what lets one field descriptor serve every module that can reach it
 * — so `customer.name` needs no per-module variant, and the registry has no per-module
 * subsets to drift apart.
 */
const CUSTOMER_SUPPORT = [
  'LEFT JOIN customer_id_statuses cs ON cs.id = cu.customer_id_status_id',
  'LEFT JOIN industries i ON i.id = cu.industry_id',
  'LEFT JOIN users assignee ON assignee.id = cu.assigned_to',
  'LEFT JOIN assignment_groups ag ON ag.id = cu.assigned_group_id',
];

const QUOTE_SUPPORT = [
  'LEFT JOIN quote_types qt ON qt.id = q.quote_type_id',
  'LEFT JOIN users creator ON creator.id = q.created_by',
  'LEFT JOIN users modifier ON modifier.id = q.modified_by',
];

/**
 * A document's uploader, under an alias of its own.
 *
 * `creator` belongs to a quote's author, and a customers report can carry quotes and documents
 * together — two `LEFT JOIN users creator` lines would be the same alias twice.
 */
const DOCUMENT_SUPPORT = ['LEFT JOIN users doc_creator ON doc_creator.id = d.created_by'];

/**
 * Which modules can meet, and how.
 *
 * A link is stored once, in the direction it is written (a contact's customer, a
 * customer's quotes), because the `ON` clause reads one way round. Only direct links
 * exist: nothing joins a customer to a quote's child rows, so a report never has to
 * explain a path — every extra is one hop from the report's own rows.
 *
 * A user is not joinable: no foreign key points at a user, and the alias would clash
 * with the owner/creator aliases the customer and quote fields already use. What a user
 * report wants of a customer or a quote (their customers, their quotes) is a count on
 * the user module, and what the other reports want of a user is `customer.owner`,
 * `quote.created_by` and `quote.modified_by`.
 */
const REPORT_LINKS: Record<ReportSourceKey, Partial<Record<ReportSourceKey, ReportLinkDef>>> = {
  customers: {
    contacts: { on: 'ct.customer_id = cu.id', repeats: true },
    quotes: { on: 'q.customer_id = cu.id', repeats: true },
    documents: { on: 'd.customer_id = cu.id', repeats: true },
  },
  contacts: {
    customers: { on: 'cu.id = ct.customer_id', repeats: false },
    quotes: { on: 'q.contact_id = ct.id', repeats: true },
  },
  quotes: {
    customers: { on: 'cu.id = q.customer_id', repeats: false },
    contacts: { on: 'ct.id = q.contact_id', repeats: false },
  },
  documents: {
    customers: { on: 'cu.id = d.customer_id', repeats: false },
  },
  users: {},
};




const CUSTOMER_FIELD_KEYS = keysWithPrefix('customer.');
const CONTACT_FIELD_KEYS = keysWithPrefix('contact.');
const QUOTE_FIELD_KEYS = keysWithPrefix('quote.');
const DOCUMENT_FIELD_KEYS = keysWithPrefix('document.');
const USER_FIELD_KEYS = keysWithPrefix('user.');

/** Every field key one module owns — derived from the key's own namespace. */
function keysWithPrefix(prefix: string): string[] {
  return REPORT_FIELD_LIST.filter((field) => field.key.startsWith(prefix)).map(
    (field) => field.key
  );
}

/**
 * The modules a report can be built from, in the order a picker shows them.
 *
 * `defaultSources` is what a fresh report starts with, and it is exactly what the older
 * single-module reports did implicitly: a contact report has always shown its customer,
 * a quote report has always shown its customer and its contact. So the default report on
 * any module is the report that module has always produced.
 */
export const REPORT_MODULES: Record<ReportSourceKey, ReportModuleDef> = {
  customers: {
    key: 'customers',
    label: 'Customers',
    description: 'One row per customer, with its contacts, comments and quotes counted.',
    rowLabel: 'customer',
    alias: 'cu',
    table: 'customers',
    support: CUSTOMER_SUPPORT,
    hidden: [{ sql: 'cu.deleted_at IS NULL', flag: 'includeArchived', label: 'archived customers' }],
    fields: CUSTOMER_FIELD_KEYS,
    defaultSort: 'customer.name',
    defaultSources: [],
  },
  contacts: {
    key: 'contacts',
    label: 'Contacts',
    description: 'One row per contact, with the customer it belongs to.',
    rowLabel: 'contact',
    alias: 'ct',
    table: 'contacts',
    support: [],
    // A contact of an archived customer is excluded by the customer module's own rule
    // whenever the customer is part of the report — which it is by default.
    hidden: [],
    fields: CONTACT_FIELD_KEYS,
    defaultSort: 'contact.name',
    defaultSources: [{ key: 'customers', mode: 'first' }],
  },
  quotes: {
    key: 'quotes',
    label: 'Quotes',
    description: 'One row per quote, with its customer, contact, type and lines.',
    rowLabel: 'quote',
    alias: 'q',
    table: 'quotes',
    support: QUOTE_SUPPORT,
    hidden: [
      {
        sql: 'q.delete_requested_at IS NULL',
        flag: 'includeMarked',
        label: 'quotes marked for deletion',
      },
    ],
    fields: QUOTE_FIELD_KEYS,
    defaultSort: 'quote.quote_date',
    defaultSources: [
      { key: 'customers', mode: 'first' },
      { key: 'contacts', mode: 'first' },
    ],
  },
  documents: {
    key: 'documents',
    label: 'Documents',
    description: 'One row per document, with the customer it is filed under.',
    rowLabel: 'document',
    alias: 'd',
    table: 'documents',
    support: DOCUMENT_SUPPORT,
    hidden: [
      {
        sql: 'd.delete_requested_at IS NULL',
        flag: 'includeMarked',
        label: 'documents marked for deletion',
      },
    ],
    fields: DOCUMENT_FIELD_KEYS,
    // Soonest expiry first, because a report on documents is nearly always asked about one that
    // is about to run out. A document that never expires sorts first on `document.expiry` (a NULL
    // is the smallest value MySQL has) — which is why the preset that matters filters those rows
    // out rather than relying on the order to hide them.
    defaultSort: 'document.expiry',
    defaultSources: [{ key: 'customers', mode: 'first' }],
  },
  users: {
    key: 'users',
    label: 'Users',
    description: 'One row per user: who they are and what they have done.',
    rowLabel: 'user',
    alias: 'u',
    table: 'users',
    support: [],
    hidden: [],
    fields: USER_FIELD_KEYS,
    adminOnly: true,
    defaultSort: 'user.name',
    defaultSources: [],
  },
};

/** The modules in the order the picker shows them. */
export const REPORT_MODULE_LIST: ReportModuleDef[] = [
  REPORT_MODULES.customers,
  REPORT_MODULES.contacts,
  REPORT_MODULES.quotes,
  REPORT_MODULES.documents,
  REPORT_MODULES.users,
];

export const DEFAULT_REPORT_SOURCE: ReportSourceKey = 'customers';

/** A report on users is administrator-only, exactly like /settings/users. */
export function isReportSourceAllowed(key: ReportSourceKey, isAdmin: boolean): boolean {
  const def = REPORT_MODULES[key];
  if (!def) return false;
  return !(def.adminOnly && !isAdmin);
}

/** The modules this session may report on at all — as a primary or as an extra. */
export function reportModuleDefs(isAdmin: boolean): ReportModuleDef[] {
  return REPORT_MODULE_LIST.filter((def) => isReportSourceAllowed(def.key, isAdmin));
}

/** How `to`'s rows hang off `from`'s, or `undefined` when the two cannot meet. */
export function reportLink(from: ReportSourceKey, to: ReportSourceKey): ReportLinkDef | undefined {
  if (from === to) return undefined;
  return REPORT_LINKS[from]?.[to];
}

/** The extras a fresh report on this module joins. */
export function defaultReportSources(base: ReportSourceKey): ReportSource[] {
  return (REPORT_MODULES[base]?.defaultSources ?? []).map((source) => ({ ...source }));
}

/**
 * The modules of one report, in order, with the join that brings each one in.
 *
 * Anything that cannot be joined is dropped here — an unknown module, the primary
 * itself, a repeat, or a module no link reaches — so the SQL builder can never be handed
 * a join it cannot express, however the state was built. An unknown base reads as the
 * default module, which is why the first entry is always there.
 */
export function reportJoins(set: ReportFieldSet): [ReportJoin, ...ReportJoin[]] {
  const def = REPORT_MODULES[set.base] ?? REPORT_MODULES[DEFAULT_REPORT_SOURCE];

  const joins: [ReportJoin, ...ReportJoin[]] = [{ def, link: null, mode: null }];
  const seen = new Set<ReportSourceKey>([def.key]);

  for (const source of Array.isArray(set.sources) ? set.sources : []) {
    if (!source || seen.has(source.key)) continue;
    const extra = REPORT_MODULES[source.key];
    const link = reportLink(set.base, source.key);
    if (!extra || !link) continue;
    seen.add(source.key);
    // A quote has one customer, so a mode for it would be a choice with one answer.
    joins.push({ def: extra, link, mode: link.repeats ? source.mode : 'first' });
  }

  return joins;
}

/**
 * Administrator-defined report fields, keyed by the module whose records they belong to.
 *
 * They are passed in rather than registered at module load: the definitions live in the
 * database and change at runtime, and a process-wide mutation would leak one request's
 * fields into the next. Every registry lookup therefore takes this map as an optional
 * last argument, so a report with no custom fields reads exactly as it did before.
 */
export type ReportExtraFields = Partial<Record<ReportSourceKey, ReportField[]>>;

/** The custom fields that belong to one module, if any. */
function extraModuleFields(
  extras: ReportExtraFields | undefined,
  module: ReportSourceKey
): ReportField[] {
  return extras?.[module] ?? [];
}

/** The fields of one module, as descriptors, in registry order. */
export function moduleFields(def: ReportModuleDef, extras?: ReportExtraFields): ReportField[] {
  return [
    ...def.fields
      .map((key) => REPORT_FIELDS[key])
      .filter((field): field is ReportField => Boolean(field)),
    ...extraModuleFields(extras, def.key),
  ];
}

/**
 * The fields of one module in a report, as the builder's pickers show them: one list per
 * source, so a column's origin is never in doubt.
 */
export type ReportFieldGroup = { key: ReportSourceKey; label: string; fields: ReportField[] };

/** Every field the report can use: its own module's, then each extra's. */
export function fieldsInReport(set: ReportFieldSet, extras?: ReportExtraFields): ReportField[] {
  return reportJoins(set).flatMap((join) => moduleFields(join.def, extras));
}

/**
 * The same fields, grouped by the module that owns them — what the column picker shows
 * as one list per source, so a column's origin is never in doubt.
 */
export function fieldGroupsInReport(
  set: ReportFieldSet,
  extras?: ReportExtraFields
): ReportFieldGroup[] {
  return reportJoins(set).map((join) => ({
    key: join.def.key,
    label: join.def.label,
    fields: moduleFields(join.def, extras),
  }));
}

/** The descriptor behind `key` — but only while the report actually has that module. */
export function fieldInReport(
  set: ReportFieldSet,
  key: string,
  extras?: ReportExtraFields
): ReportField | undefined {
  const owner = reportJoins(set).find(
    (join) => join.def.fields.includes(key) || extraModuleFields(extras, join.def.key).some((field) => field.key === key)
  );
  if (!owner) return undefined;
  return (
    REPORT_FIELDS[key] ??
    extraModuleFields(extras, owner.def.key).find((field) => field.key === key)
  );
}

/** An unknown key, or a field whose module is not part of the report, is not reportable. */
export function isFieldInReport(
  set: ReportFieldSet,
  key: string,
  extras?: ReportExtraFields
): boolean {
  return fieldInReport(set, key, extras) !== undefined;
}

/**
 * The toggles a report offers: the hidden-row rules of every module in it, one per flag.
 *
 * One checkbox per flag, not per rule: the customer's archive rule and the quote's
 * deletion rule are each lifted by the toggle they name, and two modules sharing a flag
 * would still be one switch.
 */
export function reportHiddenRules(set: ReportFieldSet): ReportHiddenRule[] {
  const rules: ReportHiddenRule[] = [];
  for (const join of reportJoins(set)) {
    for (const rule of join.def.hidden) {
      if (rules.some((entry) => entry.flag === rule.flag)) continue;
      rules.push(rule);
    }
  }
  return rules;
}

/** The columns a fresh report on these modules starts with, in registry order. */
export function defaultReportColumns(set: ReportFieldSet, extras?: ReportExtraFields): string[] {
  const fields = fieldsInReport(set, extras);
  const visible = fields.filter((field) => field.defaultVisible).map((field) => field.key);
  return visible.length > 0 ? visible : fields.slice(0, 3).map((field) => field.key);
}

/** The column a fresh report sorts by. */
export function defaultReportSort(base: ReportSourceKey): string {
  return REPORT_MODULES[base]?.defaultSort ?? 'customer.name';
}

