/**
 * The report's SQL, built from a report's state and the field registry.
 *
 * Nothing here reads the database and nothing here reads the request: `buildReport`
 * is a pure function from a state to a statement. That is what keeps the report
 * screens consistent — the page, the CSV download and the printable page all render
 * the same rows because they all run the same two queries — and it is what lets the
 * SQL be exercised without a server.
 *
 * Three shapes come out of it:
 *
 * - a **plain** report: one line per row, `ORDER BY` the chosen column;
 * - a **banded** report: the very same rows, ordered by the group keys first so that a
 *   group's rows sit together and the group's value can be printed once above them
 *   (nothing is aggregated — a band is an arrangement, not a summary);
 * - a **summarised** report: one line per distinct group, with its measures aggregated —
 *   so the statement is always legal under `ONLY_FULL_GROUP_BY` (MySQL 8's default on
 *   this server), because every non-aggregated select expression is in the `GROUP BY`
 *   list and every `ORDER BY` names a select alias.
 *
 * The `FROM` is the report's own module plus the ones joined to it (`reportJoins`), and
 * the `WHERE` is the exclusions those modules name plus the reader's own filters — so a
 * report's rows and its columns always come from the same set of tables, and a column of
 * a table that is not joined cannot be reached at all.
 *
 * Values are always bound (`?`); expressions never come from the caller — they are
 * looked up in the registry by key, and a key that does not resolve to a field is
 * dropped rather than interpolated.
 */

import {
  REPORT_MODULES,
  ROW_COUNT_KEY,
  ROW_COUNT_LABEL,
  fieldInReport,
  reportJoins,
  reportLink,
  type AggregateFn,
  type ReportExtraFields,
  type ReportField,
  type ReportFieldSet,
  type ReportFieldType,
  type ReportJoin,
  type ReportSourceKey,
} from '@/lib/report-fields';
import {
  isGrouped,
  isSummarised,
  measureKey,
  measureLabel,
  restrictReportState,
  type ReportQueryState,
} from '@/lib/report-query';

/** Values a report ever binds: ids, text, numbers and ISO dates. */
export type ReportSqlParam = string | number | null;

/**
 * A customer-visibility predicate the report must honour, as SQL and its bound values.
 * It mirrors `CustomerScope` in `lib/customer-scope.ts`; it is declared here so this
 * module keeps its promise of importing nothing that reads the request.
 */
export type ReportCustomerScope = { sql: string; params: string[] };

/** One column of the result — what a header, a cell and a CSV field all read. */
export type ReportColumn = {
  /** A field key, a measure key (`field:fn`), or `rows`. */
  key: string;
  label: string;
  type: ReportFieldType;
  /** Set when the column is an aggregate over a group. */
  aggregate?: AggregateFn;
  align: 'left' | 'right';
};

export type BuiltReport = {
  columns: ReportColumn[];
  /**
   * The keys of a banded report's group columns, in order — what a table prints once
   * above each band (empty for a plain or summarised report).
   */
  bands: string[];
  /** `SELECT …`: one alias (`c0`, `c1`, …) per column, in order. */
  select: string;
  from: string;
  where: string;
  /** Empty for anything but a summary: a banded report is not collapsed. */
  groupBy: string;
  orderBy: string;
  /** Bound by position, for the row query. */
  params: ReportSqlParam[];
  /** `SELECT COUNT(*)`, counting rows or groups. */
  totalSql: string;
  /** The row query: everything but `LIMIT`. */
  rowsSql: string;
};

/** MySQL's own wildcards are escaped, so searching for `50%` finds `50%`. */
function likeTerm(term: string, position: 'contains' | 'starts' | 'ends'): string {
  const escaped = term.replace(/[\\%_]/g, (match) => `\\${match}`);
  if (position === 'starts') return `${escaped}%`;
  if (position === 'ends') return `%${escaped}`;
  return `%${escaped}%`;
}

/** The expression a filter compares — the stored id for a lookup, which shows a name. */
function filterExpressionOf(field: ReportField): string {
  return field.filterExpression ?? field.expression;
}

function isNumeric(type: ReportFieldType): boolean {
  return type === 'number' || type === 'money';
}

/**
 * One filter as SQL.
 *
 * `is empty` has to mean the same thing on a text column as it does on a number: for
 * text an empty string counts too, because that is what the reader sees.
 */
function filterClause(
  field: ReportField,
  op: ReportQueryState['filters'][number]['op'],
  values: string[]
): { sql: string; params: ReportSqlParam[] } {
  const expr = filterExpressionOf(field);
  const numeric = isNumeric(field.type);
  const textLike = field.type === 'text' || field.type === 'lookup';
  const value = values[0] ?? '';
  const bound = numeric ? Number(value) : value;

  const emptySql = textLike ? `(${expr} IS NULL OR ${expr} = '')` : `${expr} IS NULL`;
  const notEmptySql = textLike ? `(${expr} IS NOT NULL AND ${expr} <> '')` : `${expr} IS NOT NULL`;

  switch (op) {
    case 'contains':
      return { sql: `${expr} LIKE ?`, params: [likeTerm(value, 'contains')] };
    case 'not_contains':
      return { sql: `(${expr} IS NULL OR ${expr} NOT LIKE ?)`, params: [likeTerm(value, 'contains')] };
    case 'starts_with':
      return { sql: `${expr} LIKE ?`, params: [likeTerm(value, 'starts')] };
    case 'ends_with':
      return { sql: `${expr} LIKE ?`, params: [likeTerm(value, 'ends')] };
    case 'equals':
      return { sql: `${expr} = ?`, params: [bound] };
    case 'not_equals':
      return { sql: `(${expr} IS NULL OR ${expr} <> ?)`, params: [bound] };
    case 'gt':
      return { sql: `${expr} > ?`, params: [bound] };
    case 'gte':
      return { sql: `${expr} >= ?`, params: [bound] };
    case 'lt':
      return { sql: `${expr} < ?`, params: [bound] };
    case 'lte':
      return { sql: `${expr} <= ?`, params: [bound] };
    case 'between': {
      const [from, to] = values;
      return {
        // A DATE column is compared by day; a DATETIME keeps its time.
        sql: field.type === 'date' ? `DATE(${expr}) BETWEEN ? AND ?` : `${expr} BETWEEN ? AND ?`,
        params: [numeric ? Number(from) : from, numeric ? Number(to) : to],
      };
    }
    case 'on':
      return { sql: `DATE(${expr}) = DATE(?)`, params: [value] };
    case 'before':
      return { sql: `${expr} < ?`, params: [value] };
    case 'after':
      return { sql: `${expr} > ?`, params: [value] };
    case 'today':
      return { sql: `DATE(${expr}) = CURDATE()`, params: [] };
    case 'yesterday':
      return { sql: `DATE(${expr}) = CURDATE() - INTERVAL 1 DAY`, params: [] };
    // `YEARWEEK(…, 3)` starts the week on Monday and numbers it the ISO way.
    case 'this_week':
      return { sql: `YEARWEEK(${expr}, 3) = YEARWEEK(CURDATE(), 3)`, params: [] };
    case 'last_week':
      return { sql: `YEARWEEK(${expr}, 3) = YEARWEEK(CURDATE(), 3) - 1`, params: [] };
    case 'this_month':
      return { sql: `DATE_FORMAT(${expr}, '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')`, params: [] };
    case 'last_month':
      return {
        sql: `DATE_FORMAT(${expr}, '%Y-%m') = DATE_FORMAT(CURDATE() - INTERVAL 1 MONTH, '%Y-%m')`,
        params: [],
      };
    case 'this_year':
      return { sql: `YEAR(${expr}) = YEAR(CURDATE())`, params: [] };
    case 'last_days':
      return { sql: `DATE(${expr}) >= CURDATE() - INTERVAL ? DAY`, params: [Number(value)] };
    // The other direction: today is the first day of the window, so a value due this afternoon is
    // in it and one that ran out yesterday is not. `last_days` plus this is the whole window the
    // expiry reminder watches.
    case 'next_days':
      return {
        sql: `DATE(${expr}) BETWEEN CURDATE() AND CURDATE() + INTERVAL ? DAY`,
        params: [Number(value)],
      };
    case 'any_of':
      return values.length > 0
        ? { sql: `${expr} IN (${values.map(() => '?').join(', ')})`, params: values }
        : { sql: '1 = 1', params: [] };
    case 'none_of':
      return values.length > 0
        ? { sql: `${expr} NOT IN (${values.map(() => '?').join(', ')})`, params: values }
        : { sql: '1 = 1', params: [] };
    case 'is_empty':
      return { sql: emptySql, params: [] };
    case 'is_not_empty':
      return { sql: notEmptySql, params: [] };
    case 'is_true':
      // A boolean field's expression is already a predicate, e.g.
      // `(q.contact_id IS NOT NULL)`, so it wraps rather than compares.
      return { sql: `(${expr})`, params: [] };
    case 'is_false':
      return { sql: `NOT (${expr})`, params: [] };
  }
}


/* ---------------------------------------------------------------- the modules */

/**
 * The one extra module's join, in the form its mode needs.
 *
 * Three shapes come out of here, and each one answers a different question:
 *
 * ```sql
 * LEFT JOIN customers cu ON cu.id = ct.customer_id          -- the one row at the far end
 * JOIN      contacts  ct ON ct.customer_id = cu.id          -- every row at the far end
 * LEFT JOIN contacts  ct ON ct.id = (SELECT x.id FROM contacts x
 *                                     WHERE x.customer_id = cu.id
 *                                     ORDER BY x.id ASC LIMIT 1)   -- the first of many
 * ```
 *
 * The correlated form is what keeps a customer report one line per customer while
 * showing a contact: the sub-select picks the far table's own id, and `x.id` makes the
 * choice stable between the count and the rows. It is the only shape that is *not* a
 * plain join, and the only one whose module's exclusions travel inside it — a quote
 * marked for deletion must not be chosen as "the first quote".
 */
function joinLine(join: ReportJoin, state: ReportQueryState): string {
  const { def, link, mode } = join;
  if (!link) return '';

  if (link.repeats && mode === 'first') {
    // `ct.customer_id = cu.id` becomes `x.customer_id = cu.id`: the far table's own
    // column, read from the one row being picked.
    const condition = link.on.split(`${def.alias}.`).join('x.');
    const guards = def.hidden
      .filter((rule) => !state[rule.flag])
      .map((rule) => ` AND ${rule.sql.split(`${def.alias}.`).join('x.')}`)
      .join('');
    const sub = `SELECT x.id FROM ${def.table} x WHERE ${condition}${guards} ORDER BY x.id ASC LIMIT 1`;
    return `LEFT JOIN ${def.table} ${def.alias} ON ${def.alias}.id = (${sub})`;
  }

  if (mode === 'rows') return `JOIN ${def.table} ${def.alias} ON ${link.on}`;
  return `LEFT JOIN ${def.table} ${def.alias} ON ${link.on}`;
}

/**
 * A module's exclusions, unless they live inside its own `first` sub-select.
 *
 * The primary module's rules always land here, and so do an INNER-joined extra's —
 * `where` would exclude the report's own row otherwise. A `first`-joined extra's rules
 * are emitted inside its sub-select instead, which is the same thing said the only way
 * that keeps one row per own row.
 */
function outerHidden(join: ReportJoin, state: ReportQueryState): string[] {
  if (join.link && join.link.repeats && join.mode === 'first') return [];
  return join.def.hidden.filter((rule) => !state[rule.flag]).map((rule) => rule.sql);
}

/** `FROM …` and every join the report's modules need, one per line. */
function fromClause(joins: ReportJoin[], state: ReportQueryState): string {
  const [primary, ...extras] = joins;
  const lines = [`FROM ${primary.def.table} ${primary.def.alias}`, ...primary.def.support];

  for (const join of extras) {
    lines.push(joinLine(join, state), ...join.def.support);
  }

  return lines.join('\n    ');
}

/**
 * Guarantees the customer alias a visibility scope is written against is in the report.
 *
 * A narrowed account's report must be filtered by the same customer visibility as the
 * tables, and that predicate names `cu`. A contacts or quotes report can be built without
 * its customer module, so one is added here — `first`, because a contact has exactly one
 * customer and so does a quote — carrying no exclusions or support joins of its own: the
 * scope is the only thing this join is for. The report's columns are unchanged, because
 * the synthetic join is not one of the report's sources, so no customer field becomes
 * selectable through it.
 */
function withCustomerJoin(
  joins: [ReportJoin, ...ReportJoin[]],
  base: ReportSourceKey
): { joins: [ReportJoin, ...ReportJoin[]]; scoped: boolean } {
  if (joins.some((join) => join.def.alias === REPORT_MODULES.customers.alias)) {
    return { joins, scoped: true };
  }

  const link = reportLink(base, 'customers');
  if (!link) return { joins, scoped: false };

  const customer: ReportJoin = {
    def: { ...REPORT_MODULES.customers, support: [], hidden: [] },
    link,
    mode: 'first',
  };

  return { joins: [joins[0], customer, ...joins.slice(1)], scoped: true };
}

/* ------------------------------------------------------------------- columns */

/** The registry field behind a key, or `undefined` when the report cannot reach it. */
function fieldOf(state: ReportFieldSet, key: string): ReportField | undefined {
  // The state carries this request's administrator-defined fields (see `ReportQueryState`);
  // a bare `ReportFieldSet` has none, which is exactly what the tables' own uses want.
  return fieldInReport(state, key, (state as { extras?: ReportExtraFields }).extras);
}

/**
 * The columns of a report, in the order it shows them, and how its group is drawn.
 *
 * A **summary** shows its group columns first and its measures after them, so
 * `groupCount` is how many leading columns those are. A **banded** report shows exactly
 * its own columns — its group keys are already among them — so `bands` names the keys
 * whose value the table prints once above each band.
 */
function columnsAndGroups(state: ReportQueryState): {
  columns: ReportColumn[];
  groupCount: number;
  bands: string[];
} {
  if (!isSummarised(state)) {
    const columns = plainColumns(state);
    const shown = new Set(columns.map((column) => column.key));
    return {
      columns,
      groupCount: 0,
      // A band key the report cannot reach is not a column, so it cannot be banded by.
      bands: isGrouped(state) ? state.group.filter((key) => shown.has(key)) : [],
    };
  }

  const groups = state.group
    .map((key) => fieldOf(state, key))
    .filter((field): field is ReportField => Boolean(field))
    .map<ReportColumn>((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      align: isNumeric(field.type) ? 'right' : 'left',
    }));

  const measures = state.measures.map<ReportColumn>((measure) => {
    if (measure.key === ROW_COUNT_KEY) {
      return {
        key: measureKey(measure),
        label: ROW_COUNT_LABEL,
        type: 'number' as ReportFieldType,
        aggregate: measure.fn,
        align: 'right' as const,
      };
    }
    const field = fieldOf(state, measure.key);
    return {
      key: measureKey(measure),
      label: measureLabel(measure),
      type: field?.type ?? 'number',
      aggregate: measure.fn,
      align: 'right' as const,
    };
  });

  return { columns: [...groups, ...measures], groupCount: groups.length, bands: [] };
}

/** The columns of a plain, row-by-row report. */
function plainColumns(state: ReportQueryState): ReportColumn[] {
  return state.cols
    .map((key) => fieldOf(state, key))
    .filter((field): field is ReportField => Boolean(field))
    .map<ReportColumn>((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      align: isNumeric(field.type) ? 'right' : 'left',
    }));
}

/* ------------------------------------------------------------------ the query */

/** The SELECT expression of one column, with its aggregate applied when it has one. */
function selectExpression(state: ReportQueryState, column: ReportColumn): string {
  if (column.aggregate) {
    if (column.key === `${ROW_COUNT_KEY}:count`) return 'COUNT(*)';
    const field = fieldOf(state, column.key.slice(0, column.key.lastIndexOf(':')));
    return field ? `${column.aggregate.toUpperCase()}(${field.expression})` : 'NULL';
  }
  const field = fieldOf(state, column.key);
  return field ? field.expression : 'NULL';
}

/**
 * The whole report: its columns, its two statements and the values to bind.
 *
 * `params` belong to `rowsSql`; the count binds the same values (it is the same
 * `FROM`/`WHERE`/`GROUP BY`), so a caller runs it with the same array.
 *
 * A **banded** report is the plain statement with a different `ORDER BY`: the group
 * columns first, so a group's rows sit together and the report can print one band header
 * above them. The rows themselves are untouched — nothing is aggregated, so a banded
 * report has exactly the rows, and exactly the count, the same report without a group has.
 *
 * A **summarised** report — a group *and* a measure — is built in two levels:
 *
 * ```sql
 * SELECT c0, COUNT(*) AS c1, SUM(c2) AS c2
 *   FROM (SELECT q.status AS c0, q.amount AS c2 FROM quotes q WHERE …) AS report_rows
 *  GROUP BY c0
 * ```
 *
 * The inner level picks the per-row values — including the correlated sub-selects a
 * count column is made of — and the outer one aggregates them. That is not a
 * stylistic choice: MySQL refuses to aggregate a scalar subquery that references the
 * row being grouped (`ONLY_FULL_GROUP_BY`), so measuring a customer's contact count by
 * town can only work this way.
 */
export function buildReport(
  state: ReportQueryState,
  options: { isAdmin: boolean; scope?: ReportCustomerScope | null }
): BuiltReport {
  const safe = restrictReportState(state, options.isAdmin);
  const { joins, scoped } = withCustomerJoin(reportJoins(safe), safe.base);
  const { columns, groupCount, bands } = columnsAndGroups(safe);

  const clauses = joins.flatMap((join) => outerHidden(join, safe));
  const params: ReportSqlParam[] = [];

  // The filters the user wrote, each as its own clause. "Match any" makes them one OR
  // group: the exclusions above it stay ANDed, because they are what the report *is*,
  // not something it asks for.
  const filterClauses: string[] = [];
  for (const filter of safe.filters) {
    const field = fieldOf(safe, filter.key);
    if (!field) continue;
    const clause = filterClause(field, filter.op, filter.values);
    filterClauses.push(`(${clause.sql})`);
    params.push(...clause.params);
  }

  if (filterClauses.length === 1 || safe.logic === 'all') {
    clauses.push(...filterClauses);
  } else if (filterClauses.length > 1) {
    clauses.push(`(${filterClauses.join(' OR ')})`);
  }

  // The reader's customer visibility is never part of the OR group: like the exclusions
  // above, it is what the report *is*, not something it asks for, so it is ANDed last.
  const scope = options.scope ?? null;
  if (scope) {
    if (scoped) {
      clauses.push(scope.sql);
      params.push(...scope.params);
    } else {
      // A restriction that cannot be expressed (no customer in reach) hides every row
      // rather than showing it. No module a narrowed account may report on reaches this.
      clauses.push('1 = 0');
    }
  }

  const fromSql = fromClause(joins, safe);
  const where = clauses.length > 0 ? `WHERE ${clauses.join('\n      AND ')}` : '';
  const orderBy = orderClause(safe, joins, columns);

  if (groupCount === 0) {
    const selects = columns.map((column, index) => `${selectExpression(safe, column)} AS c${index}`);
    const select = `SELECT ${selects.length > 0 ? selects.join(',\n       ') : '1'}`;
    const parts = [select, fromSql, where, orderBy].filter(Boolean);

    return {
      columns,
      bands,
      select,
      from: fromSql,
      where,
      groupBy: '',
      orderBy,
      params,
      totalSql: `SELECT COUNT(*) AS total ${fromSql} ${where}`.trimEnd(),
      rowsSql: parts.join('\n    '),
    };
  }

  // The inner level: one row per base row, with the group values and the values each
  // measure is taken over, all under the names the outer level reads.
  const innerSelects: string[] = [];
  columns.forEach((column, index) => {
    if (index < groupCount) {
      const field = fieldOf(safe, column.key);
      if (field) innerSelects.push(`${field.expression} AS c${index}`);
      return;
    }
    // The count of rows in a group has nothing to take from the inner row.
    if (column.key === `${ROW_COUNT_KEY}:count`) return;
    const field = fieldOf(safe, column.key.slice(0, column.key.lastIndexOf(':')));
    if (field) innerSelects.push(`${field.expression} AS c${index}`);
  });

  // The outer level: the group values as they are, each measure aggregated.
  const outerSelects = columns.map((column, index) => {
    if (index < groupCount) return `c${index}`;
    if (column.key === `${ROW_COUNT_KEY}:count`) return `COUNT(*) AS c${index}`;
    return `${column.aggregate?.toUpperCase() ?? 'COUNT'}(c${index}) AS c${index}`;
  });

  const inner = ['SELECT', innerSelects.join(',\n       '), fromSql, where]
    .filter(Boolean)
    .join('\n    ');
  const from = `FROM (\n    ${inner}\n    ) AS report_rows`;
  const groupKeys = columns.slice(0, groupCount).map((_, index) => `c${index}`);
  const groupBy = `GROUP BY ${groupKeys.join(', ')}`;
  const select = `SELECT ${outerSelects.join(',\n       ')}`;
  const rowsSql = [select, from, groupBy, orderBy].join('\n    ');

  // Counting groups: the derived table again, keeping one column per group.
  const totalSql = `SELECT COUNT(*) AS total FROM (SELECT ${groupKeys.join(', ')} ${from} ${groupBy}) AS grouped`;

  return { columns, bands: [], select, from, where: '', groupBy, orderBy, params, totalSql, rowsSql };
}


/**
 * The `ORDER BY`, which always names a select alias.
 *
 * That keeps a summary legal under `ONLY_FULL_GROUP_BY` — a sort over the raw expression
 * is not — and it also means the reader is always sorting by a column that is actually on
 * the page.
 *
 * The three shapes sort differently, and deliberately so:
 *
 * - a **banded** report leads with its group columns (so its bands are contiguous) and
 *   then applies the reader's own sort *inside* each band;
 * - a **summary** is one row per group, so its group value is the natural tiebreaker;
 * - a **plain** report sorts by the base row's id, which is what stops paging from
 *   repeating or skipping a row whose sort value is shared (hundreds of customers share a
 *   town).
 */
function orderClause(state: ReportQueryState, joins: ReportJoin[], columns: ReportColumn[]): string {
  const found = columns.findIndex((column) => column.key === state.sort);
  const index = found >= 0 ? found : 0;
  const primary = `c${index} ${state.dir === 'desc' ? 'DESC' : 'ASC'}`;

  if (isSummarised(state)) {
    // Every summarised row has its first group value in `c0`, so re-sorting by it after
    // the chosen column is a stable, legal tiebreaker.
    return index === 0 ? `ORDER BY ${primary}` : `ORDER BY ${primary}, c0 ASC`;
  }

  if (!isGrouped(state)) return `ORDER BY ${primary}, ${joins[0].def.alias}.id ASC`;

  // A banded report: the group columns in the order the builder lists them, then the
  // reader's sort, then the identity of the row itself. Without that last part the order
  // *within* a band would be whatever MySQL happened to return, which is exactly the
  // report — every row of it — where a repeated row or a skipped one would be noticed.
  const bands = state.group
    .map((key) => columns.findIndex((column) => column.key === key))
    .filter((at) => at >= 0)
    .map((at) => `c${at} ASC`);

  return `ORDER BY ${[...bands, primary, rowIdentity(joins)].join(', ')}`;
}

/**
 * The id columns that make one row of a joined report unique: the base row's, plus every
 * joined row's own — a `first`-joined source contributes one row, so its id adds nothing.
 */
function rowIdentity(joins: ReportJoin[]): string {
  return joins
    .filter((join, at) => at === 0 || join.mode === 'rows')
    .map((join) => `${join.def.alias}.id ASC`)
    .join(', ');
}

/** The report's own name: `Customers report`, `Quotes by Amount`, `Customers with Contacts report`. */
export function describeReport(state: ReportQueryState): string {
  const joins = reportJoins(state);
  const primary = joins[0].def;
  // The extras are named, because "Customers report" and "Customers with Contacts
  // report" answer different questions and a printed report says which it is.
  const extras = joins.slice(1).map((join) => join.def.label);
  const subject =
    extras.length > 0 ? `${primary.label} with ${extras.join(' and ')}` : primary.label;

  if (!isGrouped(state)) return `${subject} report`;

  const grouped = state.group
    .map((key) => fieldOf(state, key)?.label ?? key)
    .join(', ');
  return `${subject} by ${grouped}`;
}

/* --------------------------------------------------------------- recipients */

/**
 * How many addresses one campaign may hold.
 *
 * A campaign is a mailing, not a database dump: past this point the send is refused
 * with a readable message rather than handed to the provider, because a mistake in a
 * report's filters would otherwise mail an entire address book in one click.
 */
export const MAX_CAMPAIGN_RECIPIENTS = 5_000;

/** One address a campaign would go to, with the identity it was reached through. */
export type ReportRecipientRow = {
  email: string;
  /** The person or account name, for the provider's FIRSTNAME/COMPANY attributes. */
  name: string | null;
  customer_id: string | null;
  contact_id: string | null;
  /** `subscribed` / `unsubscribed` / `bounced` when this address is on the consent list. */
  subscription_status: string | null;
};

export type BuiltRecipients =
  | {
      ok: true;
      /** Selects the rows below; already carries `LIMIT` (one more than asked for). */
      sql: string;
      params: ReportSqlParam[];
      /** Which table the address came from — decides how the name is attributed. */
      source: 'contact' | 'customer';
    }
  | { ok: false; reason: string };

/**
 * The audience of a campaign: the report's own rows, reduced to one line per address.
 *
 * This is deliberately the *same* SQL machinery as the report the editor is looking
 * at — `restrictReportState`, the module joins, the exclusions, the reader's filters
 * and the reader's customer visibility — so the campaign can never mail somebody the
 * report would not have shown. What changes is only the projection:
 *
 * - the address is the one the report itself shows (`ct.email` when a contact is in
 *   the report, otherwise `cu.email`), lower-cased and trimmed, which is also how the
 *   consent list and the provider key an address;
 * - `GROUP BY` that address, so one mailbox receives one message even when it appears
 *   on several contacts (`info@…` shared by three people is one delivery, not three);
 * - `MIN`/`MAX` over the remaining columns picks the identity deterministically, so
 *   the preview and the send agree about which customer a shared address belongs to;
 * - the consent list is joined, so the caller can skip an address without a second
 *   query per recipient.
 *
 * Addresses that cannot be mailed at all — an empty or malformed address — are
 * filtered out here rather than stored as recipients: they are not people the report
 * reached, and a campaign's recipient count should mean what it says. Addresses that
 * are *deliberately* not mailed (unsubscribed) are kept, because "we did not mail you"
 * is a fact worth recording against the campaign.
 */
export function buildReportRecipients(
  state: ReportQueryState,
  options: {
    isAdmin: boolean;
    scope?: ReportCustomerScope | null;
    /** The cap to enforce; one extra row is fetched so truncation is detectable. */
    limit?: number;
  }
): BuiltRecipients {
  const safe = restrictReportState(state, options.isAdmin);
  const { joins, scoped } = withCustomerJoin(reportJoins(safe), safe.base);

  const aliases = new Set(joins.map((join) => join.def.alias));
  const hasContacts = aliases.has('ct');
  const hasCustomers = aliases.has('cu');

  if (!hasContacts && !hasCustomers) {
    return {
      ok: false,
      reason:
        'A campaign needs addresses, so its report has to include customers or contacts. This one includes neither.',
    };
  }

  const source: 'contact' | 'customer' = hasContacts ? 'contact' : 'customer';
  const address = source === 'contact' ? 'ct.email' : 'cu.email';
  const normalised = `LOWER(TRIM(${address}))`;

  const contactName = "NULLIF(CONCAT_WS(' ', ct.first_name, ct.last_name), '')";
  const name = hasContacts
    ? `COALESCE(MIN(${contactName}), ${hasCustomers ? 'MAX(cu.name)' : 'NULL'})`
    : 'MIN(cu.name)';

  const limit = Math.max(1, options.limit ?? MAX_CAMPAIGN_RECIPIENTS);

  const clauses = joins.flatMap((join) => outerHidden(join, safe));
  const params: ReportSqlParam[] = [];

  const filterClauses: string[] = [];
  for (const filter of safe.filters) {
    const field = fieldOf(safe, filter.key);
    if (!field) continue;
    const clause = filterClause(field, filter.op, filter.values);
    filterClauses.push(`(${clause.sql})`);
    params.push(...clause.params);
  }

  if (filterClauses.length === 1 || safe.logic === 'all') {
    clauses.push(...filterClauses);
  } else if (filterClauses.length > 1) {
    clauses.push(`(${filterClauses.join(' OR ')})`);
  }

  const scope = options.scope ?? null;
  if (scope) {
    if (scoped) {
      clauses.push(scope.sql);
      params.push(...scope.params);
    } else {
      clauses.push('1 = 0');
    }
  }

  // A malformed address is not a recipient. `LIKE '%_@_%.__%'` is the coarse shape
  // check every mail system agrees on; the provider validates the rest.
  clauses.push(`${address} IS NOT NULL`);
  clauses.push(`TRIM(${address}) <> ''`);
  clauses.push(`LOWER(TRIM(${address})) LIKE '%_@_%.__%'`);

  const fromSql = fromClause(joins, safe);
  const sql = [
    'SELECT',
    `  ${normalised} AS email,`,
    `  ${name} AS name,`,
    `  ${hasCustomers ? 'MAX(cu.id)' : 'NULL'} AS customer_id,`,
    `  ${hasContacts ? 'MAX(ct.id)' : 'NULL'} AS contact_id,`,
    '  MAX(s.status) AS subscription_status',
    fromSql,
    'LEFT JOIN email_marketing_subscriptions s ON s.email = ' + normalised,
    `WHERE ${clauses.join('\n      AND ')}`,
    `GROUP BY ${normalised}`,
    'ORDER BY email ASC',
    'LIMIT ?',
  ].join('\n    ');

  return { ok: true, sql, params: [...params, limit + 1], source };
}


