/**
 * The report's state and its URL mapping.
 *
 * A report is described entirely by its query string, which is what makes it
 * shareable, bookmarkable, savable and printable: `/reports?base=quotes&…` renders
 * the same report everywhere. This module is the only place that knows how that
 * string is written and read — the builder, the page, the CSV route and the print
 * route all go through it, so the four can never disagree.
 *
 * Two shapes of value travel in the URL:
 *
 * - a **field** — `customer.status` — a key into the registry (never SQL);
 * - a **measure** — `quote.amount:sum` — a field key with the aggregate applied to
 *   it, used by a grouped report.
 *
 * Filters travel as repeated `f` parameters of the form
 * `f=<field>:<operator>:<value>` (a two-value operator separates them with `|`, so a
 * datetime may keep its colon). Everything a filter, column, sort or measure names is
 * validated against the registry here and silently dropped when it does not fit —
 * which is why the SQL builder can treat its input as trusted.
 *
 * Deliberately free of `server-only` and database imports: the builder is a Client
 * Component and must read the same registry the server writes SQL from.
 */

import { PAGE_SIZES, type RawParams } from '@/lib/table-query';
import {
  AGGREGATE_FUNCTIONS,
  DEFAULT_REPORT_SOURCE,
  REPORT_MODULES,
  ROW_COUNT_KEY,
  ROW_COUNT_LABEL,
  REPORT_OPERATORS,
  aggregateFunctionsForType,
  defaultReportColumns,
  defaultReportSort,
  defaultReportSources,
  fieldInReport,
  fieldsInReport,
  isFieldInReport,
  isReportSourceAllowed,
  operatorsForType,
  reportField,
  reportLink,
  type AggregateFn,
  type ReportFieldSet,
  type ReportFieldType,
  type ReportJoinMode,
  type ReportLookupKey,
  type ReportOperator,
  type ReportExtraFields,
  type ReportSource,
  type ReportSourceKey,
} from '@/lib/report-fields';

export const DEFAULT_REPORT_SIZE = 25;

/** The most rows one CSV/print export will render (a report is not a database dump). */
export const MAX_EXPORT_ROWS = 50_000;

/** Guards against a URL that tries to build an unusable query. */
export const MAX_REPORT_FILTERS = 20;
export const MAX_GROUP_FIELDS = 4;
export const MAX_MEASURES = 8;
/** A report is at most four modules: the rows themselves and three joined to them. */
export const MAX_REPORT_SOURCES = 3;

export type ReportFilter = {
  /** A field key from the registry. */
  key: string;
  op: ReportOperator;
  /** One value, two for `between`, or the picked ids for `any_of`/`none_of`. */
  values: string[];
};

/** One aggregate over one field, as a grouped report shows it. */
export type ReportMeasure = { key: string; fn: AggregateFn };

export type ReportQueryState = {
  /** The module whose rows the report is: `ReportFieldSet`'s `base`. */
  base: ReportSourceKey;
  /** The modules joined to those rows — at most `MAX_REPORT_SOURCES`, all linked. */
  sources: ReportSource[];
  filters: ReportFilter[];
  /**
   * How the filters combine: `all` for AND (the default), `any` for OR. Grouping the
   * filters into nested all/any blocks is a later step; this is the flat version.
   */
  logic: ReportLogic;
  /** The report's columns, in the order it shows them; kept while grouping. */
  cols: string[];
  /**
   * The fields the report bands its rows by (empty ⇒ no grouping at all). The rows of one
   * group stay together and a group is always one of the report's own columns. With a
   * measure the group keys are instead what those measures are taken over — one row per
   * group — so the same keys mean "bands" or "summary" depending on `measures`.
   */
  group: string[];
  /** The totals of a report: any measure turns each band into one summary row. */
  measures: ReportMeasure[];
  /** A field key, or a measure key of the form `field:fn`. */
  sort: string;
  dir: 'asc' | 'desc';
  size: number;
  page: number;
  /** The saved report this URL was opened from, when one was. */
  reportId: string | null;
  /** Show archived customers too (off: exactly what the tables show). */
  includeArchived: boolean;
  /**
   * The administrator-defined fields this request may report on, keyed by the module
   * that owns them.
   *
   * Request-scoped and never part of a URL or a saved report: it is filled in when the
   * state is read from the database and carried through the spreads, so the SQL builder
   * and the client builder resolve exactly the same field list without either of them
   * reaching for a process-wide registry.
   */
  extras?: ReportExtraFields;
  /** Show quotes marked for deletion too. */
  includeMarked: boolean;
};

/** Whether a report's filters are all required (AND) or any of them is enough (OR). */
export type ReportLogic = 'all' | 'any';

/** Whether a report groups at all: its rows are banded, or summarised when it has a total. */
export function isGrouped(state: ReportQueryState): boolean {
  return state.group.length > 0;
}

/**
 * Whether a report is a **summary** rather than a list.
 *
 * The group keys mean the same thing either way — a group is a run of rows that share a
 * value. A measure is what turns "every row, arranged in bands" into "one row per group,
 * with its totals": it is also what makes the statement collapse (`GROUP BY`) rather than
 * merely order the rows.
 */
export function isSummarised(state: ReportQueryState): boolean {
  return state.group.length > 0 && state.measures.length > 0;
}

/** The sort/filter key of one measure — what a measure looks like in a URL. */
export function measureKey(measure: ReportMeasure): string {
  return `${measure.key}:${measure.fn}`;
}

/** `'quote.amount:sum'` → `{ key: 'quote.amount', fn: 'sum' }`, or `null`. */
export function parseMeasureKey(value: string): ReportMeasure | null {
  const at = value.lastIndexOf(':');
  if (at <= 0) return null;
  const key = value.slice(0, at);
  const fn = value.slice(at + 1) as AggregateFn;
  if (!(fn in AGGREGATE_FUNCTIONS)) return null;
  return { key, fn };
}

/**
 * What a measure is called in a header: `Amount (sum)`, or `Rows` for the count of
 * rows in a group, which has no field behind it.
 */
export function measureLabel(measure: ReportMeasure): string {
  if (measure.key === ROW_COUNT_KEY) return ROW_COUNT_LABEL;
  const field = reportField(measure.key);
  if (!field) return measure.key;
  return `${field.label} (${AGGREGATE_FUNCTIONS[measure.fn]})`;
}

/* ------------------------------------------------------------- state building */

function toArray(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** `?c=a&c=b` and `?c=a,b` are both accepted; blanks are dropped. */
function fieldParams(params: RawParams, name: string): string[] {
  return toArray(params[name])
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
}

function firstParam(params: RawParams, name: string): string | undefined {
  const value = params[name];
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first === '' ? undefined : first;
}

/** The columns a fresh report on this module starts with, in registry order. */
export function defaultReportState(base: ReportSourceKey = DEFAULT_REPORT_SOURCE): ReportQueryState {
  const sources = defaultReportSources(base);
  return {
    base,
    sources,
    filters: [],
    logic: 'all',
    cols: defaultReportColumns({ base, sources }),
    group: [],
    measures: [],
    sort: defaultReportSort(base),
    dir: 'asc',
    size: DEFAULT_REPORT_SIZE,
    page: 1,
    reportId: null,
    includeArchived: false,
    includeMarked: false,
  };
}

const DATE_VALUE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/;

/**
 * Filter values travel joined with `|`, so the separator itself has to be escapable —
 * a search for `a | b` must not silently become two values. `%` is escaped first (as
 * `%25`) so the encoding stays reversible: `%7C` always means a literal `|`.
 */
function escapeFilterValue(value: string): string {
  return value.replace(/%/g, '%25').replace(/\|/g, '%7C');
}

function unescapeFilterValue(value: string): string {
  return value.replace(/%7C/g, '|').replace(/%25/g, '%');
}

/**
 * Whether a typed value can be handed to MySQL for this field.
 *
 * Dates are shape-checked because a hand-written URL could otherwise carry anything
 * at all into a comparison. Text is taken as written: it is always bound, never
 * interpolated.
 */
function valueFitsType(type: ReportFieldType, value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return false;
  if (type === 'number' || type === 'money') return Number.isFinite(Number(trimmed));
  if (type === 'date' || type === 'datetime') return DATE_VALUE.test(trimmed);
  return true;
}

function dedupe(values: string[]): string[] {
  return Array.from(new Set(values));
}

/**
 * One `f` parameter back into a filter, or `null` when it cannot be used.
 *
 * The field has to be one the report can reach — its own module's, or an extra's — the
 * operator has to exist for the field's type
 * and carry exactly the values it asks for — a half-filled `between` is dropped
 * rather than guessed at.
 */
export function parseReportFilter(
  raw: string,
  set: ReportFieldSet,
  extras?: ReportExtraFields
): ReportFilter | null {
  const firstColon = raw.indexOf(':');
  if (firstColon <= 0) return null;
  const secondColon = raw.indexOf(':', firstColon + 1);
  const key = raw.slice(0, firstColon);
  const op = (secondColon === -1
    ? raw.slice(firstColon + 1)
    : raw.slice(firstColon + 1, secondColon)) as ReportOperator;
  // Everything after the operator is the value part; joining it back means a datetime
  // value keeps the colon in its time.
  const valuePart = secondColon === -1 ? '' : raw.slice(secondColon + 1);

  const field = fieldInReport(set, key, extras);
  if (!field) return null;
  if (!(op in REPORT_OPERATORS)) return null;
  if (!operatorsForType(field.type).includes(op)) return null;

  const spec = REPORT_OPERATORS[op];
  const values =
    valuePart === ''
      ? []
      : valuePart.split('|').map((value) => unescapeFilterValue(value.trim()));

  // A picklist operator needs at least one id; the rest need exactly what they ask
  // for, and a value that suits the field's type.
  if (spec.list) {
    const ids = values.filter(Boolean);
    return ids.length > 0 ? { key, op, values: ids } : null;
  }

  if (spec.values === 0) return { key, op, values: [] };

  if (spec.values === 'days') {
    const days = Number(values[0]);
    if (!Number.isFinite(days) || days <= 0) return null;
    return { key, op, values: [String(Math.min(Math.round(days), 3650))] };
  }

  if (spec.values === 1) {
    const value = values[0] ?? '';
    return valueFitsType(field.type, value) ? { key, op, values: [value.trim()] } : null;
  }

  const [from, to] = values;
  if (!from || !to) return null;
  if (!valueFitsType(field.type, from) || !valueFitsType(field.type, to)) return null;
  return { key, op, values: [from.trim(), to.trim()] };
}

/** One `agg` parameter (`quote.amount:sum`) back into a measure, or `null`. */
export function parseReportMeasure(
  raw: string,
  set: ReportFieldSet,
  extras?: ReportExtraFields
): ReportMeasure | null {
  const measure = parseMeasureKey(raw);
  if (!measure) return null;
  if (measure.key === ROW_COUNT_KEY) {
    return measure.fn === 'count' ? { key: ROW_COUNT_KEY, fn: 'count' } : null;
  }
  const field = fieldInReport(set, measure.key, extras);
  if (!field) return null;
  if (!aggregateFunctionsForType(field.type).includes(measure.fn)) return null;
  return measure;
}

/**
 * The extras a state may keep.
 *
 * An extra has to be a module this session may report on, reachable from the primary by
 * one link, not the primary itself and not a repeat — and there is a cap, because every
 * extra is another table on the join and another way for a report to multiply its own
 * rows. The mode is clamped to the two that exist: anything else reads as `first`.
 */
function restrictSources(base: ReportSourceKey, sources: unknown, isAdmin: boolean): ReportSource[] {
  const kept: ReportSource[] = [];

  for (const entry of Array.isArray(sources) ? sources : []) {
    if (kept.length >= MAX_REPORT_SOURCES) break;
    const source = entry as Partial<ReportSource> | null;
    if (!source || typeof source.key !== 'string') continue;
    const key = source.key as ReportSourceKey;
    if (key === base) continue;
    if (kept.some((existing) => existing.key === key)) continue;
    if (!isReportSourceAllowed(key, isAdmin)) continue;
    if (!reportLink(base, key)) continue;
    kept.push({ key, mode: source.mode === 'rows' ? 'rows' : 'first' });
  }

  return kept;
}

/**
 * Every part of a state checked against the registry, with anything unusable
 * dropped.
 *
 * This is the one place a report's shape is trusted. The page, the Server Actions,
 * the CSV route and the SQL builder all run their state through it — and the data
 * layer runs it again, because a caller could otherwise hand it a state built by
 * hand.
 */
export function restrictReportState(
  state: ReportQueryState,
  isAdmin: boolean,
  extras?: ReportExtraFields
): ReportQueryState {
  const base = isReportSourceAllowed(state.base, isAdmin) ? state.base : DEFAULT_REPORT_SOURCE;
  const sources = restrictSources(base, state.sources, isAdmin);

  // What this report can reach, which is the question every other part of the state is
  // answered against: a column of a module that is not in the report is not a column.
  const set: ReportFieldSet = { base, sources };

  const filters = (Array.isArray(state.filters) ? state.filters : [])
    .slice(0, MAX_REPORT_FILTERS)
    .map((filter) =>
      parseReportFilter(
        `${filter.key}:${filter.op}:${filter.values.map(escapeFilterValue).join('|')}`,
        set,
        extras
      )
    )
    .filter((filter): filter is ReportFilter => filter !== null);

  const cols = dedupe(
    (Array.isArray(state.cols) ? state.cols : []).filter((key) => isFieldInReport(set, key, extras))
  );
  const fallbackCols = defaultReportColumns(set, extras);
  const chosenCols = cols.length > 0 ? cols : fallbackCols;

  const requestedGroup = dedupe(
    (Array.isArray(state.group) ? state.group : []).filter((key) => isFieldInReport(set, key, extras))
  ).slice(0, MAX_GROUP_FIELDS);

  // A group is always one of the report's own columns: its value is drawn from a column,
  // and the report shows nothing but its columns. So a link — or a saved report written
  // when grouping replaced the column list — that groups by a column it does not list has
  // that column added rather than dropped, and gets exactly the groups it asked for. The
  // added columns go last in registry order, which leaves a report that already lists them
  // (and every plain report) byte for byte as it was.
  const registryOrder = fieldsInReport(set, extras).map((field) => field.key);
  const addedGroups = requestedGroup
    .filter((key) => !chosenCols.includes(key))
    .sort((a, b) => registryOrder.indexOf(a) - registryOrder.indexOf(b));
  const resolvedCols = addedGroups.length > 0 ? [...chosenCols, ...addedGroups] : chosenCols;
  const group = requestedGroup.filter((key) => resolvedCols.includes(key));

  const measures = dedupe(
    (Array.isArray(state.measures) ? state.measures : [])
      .map((measure) => parseReportMeasure(`${measure.key}:${measure.fn}`, set, extras))
      .filter((measure): measure is ReportMeasure => measure !== null)
      .map(measureKey)
  )
    .slice(0, MAX_MEASURES)
    .map((key) => parseMeasureKey(key))
    .filter((measure): measure is ReportMeasure => measure !== null);

  const summarised = group.length > 0 && measures.length > 0;
  // A report can only sort by something it shows: a summary by one of its group columns
  // or measures — anything else would be a sort the reader cannot see and, while
  // summarising, invalid under ONLY_FULL_GROUP_BY — and a list, plain or banded, by one of
  // its columns.
  const sortOptions = summarised ? [...group, ...measures.map(measureKey)] : resolvedCols;
  const requestedSort = state.sort && sortOptions.includes(state.sort) ? state.sort : null;
  const fallbackSort = defaultReportSort(base);
  const sort =
    requestedSort ??
    (sortOptions.includes(fallbackSort) ? fallbackSort : (sortOptions[0] ?? fallbackSort));

  return {
    base,
    sources,
    filters,
    logic: state.logic === 'any' ? 'any' : 'all',
    cols: resolvedCols,
    group,
    measures,
    sort,
    dir: state.dir === 'desc' ? 'desc' : 'asc',
    size: (PAGE_SIZES as readonly number[]).includes(state.size) ? state.size : DEFAULT_REPORT_SIZE,
    page: Number.isFinite(state.page) && state.page > 0 ? Math.floor(state.page) : 1,
    reportId: state.reportId ?? null,
    includeArchived: Boolean(state.includeArchived),
    includeMarked: Boolean(state.includeMarked),
    extras: extras ?? state.extras,
  };
}

/* --------------------------------------------------------------- URL ⇄ state */

function isReportSource(value: string): value is ReportSourceKey {
  return value in REPORT_MODULES;
}

/**
 * The extras a URL names, in the order it names them.
 *
 * `join=contacts:rows` is one extra; `join=none` is the one way to say "no extras at
 * all", which matters because a quote report joins its customer and its contact by
 * default and a link that removed them has to be able to say so.
 */
export function sourcesFromParams(params: RawParams): { key: string; mode: ReportJoinMode }[] {
  return toArray(params.join)
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      const [key, mode] = value.split(':');
      return { key, mode: (mode === 'rows' ? 'rows' : 'first') as ReportJoinMode };
    });
}

/** One extra as it travels in a URL: `contacts:rows`. */
export function joinParam(source: ReportSource): string {
  return `${source.key}:${source.mode}`;
}

/** Every filter a URL carries, in the order it carries them. */
export function filtersFromParams(
  params: RawParams,
  set: ReportFieldSet,
  extras?: ReportExtraFields
): ReportFilter[] {
  return toArray(params.f)
    .map((raw) => parseReportFilter(raw, set, extras))
    .filter((filter): filter is ReportFilter => filter !== null);
}

export function measuresFromParams(
  params: RawParams,
  set: ReportFieldSet,
  extras?: ReportExtraFields
): ReportMeasure[] {
  return toArray(params.agg)
    .map((raw) => parseReportMeasure(raw, set, extras))
    .filter((measure): measure is ReportMeasure => measure !== null);
}

/**
 * Reads a report out of a page's search params (or a form's fields).
 *
 * `base` is the new name for the module the report is on; `entity` is the name every
 * link written before it used, and is still read. A URL that names no extras gets the
 * module's own defaults (a quote report still shows its customer and its contact);
 * `join=none` is how a link says it wants none.
 */
export function parseReportQuery(
  params: RawParams,
  options: { isAdmin: boolean; extras?: ReportExtraFields }
): ReportQueryState {
  const requested = firstParam(params, 'base') ?? firstParam(params, 'entity');
  const base: ReportSourceKey =
    requested && isReportSource(requested) && isReportSourceAllowed(requested, options.isAdmin)
      ? requested
      : DEFAULT_REPORT_SOURCE;

  const named = sourcesFromParams(params);
  const sources = restrictSources(
    base,
    params.join === undefined ? defaultReportSources(base) : named.filter((entry) => entry.key !== 'none'),
    options.isAdmin
  );

  const set: ReportFieldSet = { base, sources };

  const raw: ReportQueryState = {
    base,
    sources,
    filters: filtersFromParams(params, set, options.extras),
    logic: firstParam(params, 'logic') === 'any' ? 'any' : 'all',
    cols: fieldParams(params, 'c'),
    group: fieldParams(params, 'group'),
    measures: measuresFromParams(params, set, options.extras),
    sort: firstParam(params, 'sort') ?? '',
    dir: firstParam(params, 'dir') === 'desc' ? 'desc' : 'asc',
    size: Number(firstParam(params, 'size') ?? DEFAULT_REPORT_SIZE),
    page: Number(firstParam(params, 'page') ?? '1'),
    reportId: firstParam(params, 'report') ?? null,
    includeArchived: firstParam(params, 'archived') === '1',
    includeMarked: firstParam(params, 'marked') === '1',
  };

  return restrictReportState(raw, options.isAdmin, options.extras);
}

/**
 * The report as a query string.
 *
 * Anything equal to the module's default is left out, so a fresh report is `/reports`
 * and a shared link only carries what was actually chosen. Columns are written out
 * whenever they differ at all, because "no columns named" has to keep meaning "the
 * default columns"; the extras are the same idea, with `join=none` standing in for the
 * empty list a repeated parameter cannot express.
 */
export function toSearchParams(state: ReportQueryState): URLSearchParams {
  const params = new URLSearchParams();
  const defaults = defaultReportState(state.base);

  // `base` is what this writes; `entity` is what every link written before the report
  // builder could join sources said, and `parseReportQuery` still reads it.
  if (state.base !== DEFAULT_REPORT_SOURCE) params.set('base', state.base);

  const chosen = state.sources.map(joinParam).join(',');
  if (chosen !== defaults.sources.map(joinParam).join(',')) {
    params.set('join', chosen === '' ? 'none' : chosen);
  }

  for (const filter of state.filters) {
    const spec = REPORT_OPERATORS[filter.op];
    const values = filter.values.map(escapeFilterValue).join('|');
    const valuePart = spec.list || spec.values !== 0 ? `:${values}` : '';
    params.append('f', `${filter.key}:${filter.op}${valuePart}`);
  }

  if (state.logic === 'any' && state.filters.length > 1) params.set('logic', 'any');

  if (state.cols.join('|') !== defaults.cols.join('|')) {
    for (const key of state.cols) params.append('c', key);
  }
  for (const key of state.group) params.append('group', key);
  for (const measure of state.measures) params.append('agg', measureKey(measure));

  if (state.sort !== defaults.sort) params.set('sort', state.sort);
  if (state.dir === 'desc') params.set('dir', 'desc');
  if (state.size !== DEFAULT_REPORT_SIZE) params.set('size', String(state.size));
  if (state.page > 1) params.set('page', String(state.page));
  if (state.reportId) params.set('report', state.reportId);
  if (state.includeArchived) params.set('archived', '1');
  if (state.includeMarked) params.set('marked', '1');

  return params;
}

/** The same state as a link, e.g. for pagination or the CSV button. */
export function queryHref(state: ReportQueryState, basePath = '/reports'): string {
  const query = toSearchParams(state).toString();
  return query ? `${basePath}?${query}` : basePath;
}

/** How many things narrow the report — shown beside the Filters heading. */
export function activeReportFilterCount(state: ReportQueryState): number {
  return (
    state.filters.length + (state.includeArchived ? 1 : 0) + (state.includeMarked ? 1 : 0)
  );
}




/* --------------------------------------------------------------- saved reports */

/**
 * What a saved report stores: the report itself, without the things that describe
 * *this* visit — the page number and the id it was opened from.
 *
 * Version 1 is what every report saved before extra sources existed stored: one module,
 * no extras, no `logic`. It is still read (see `savedReportToState`), so a saved report
 * from before this step keeps working exactly as it did.
 */
export type SavedReportConfig = {
  version: 1 | 2;
  filters: ReportFilter[];
  cols: string[];
  group: string[];
  measures: ReportMeasure[];
  sort: string;
  dir: 'asc' | 'desc';
  size: number;
  includeArchived: boolean;
  includeMarked: boolean;
  /** Version 2 only: the modules joined to the saved report's own rows. */
  sources?: ReportSource[];
  /** Version 2 only: whether its filters are all required or any is enough. */
  logic?: ReportLogic;
};

export function stateToSavedReportConfig(state: ReportQueryState): SavedReportConfig {
  return {
    version: 2,
    filters: state.filters,
    cols: state.cols,
    group: state.group,
    measures: state.measures,
    sort: state.sort,
    dir: state.dir,
    size: state.size,
    includeArchived: state.includeArchived,
    includeMarked: state.includeMarked,
    sources: state.sources,
    logic: state.logic,
  };
}

function configOf(value: unknown): Partial<SavedReportConfig> {
  if (!value || typeof value !== 'object') return {};
  return value as Partial<SavedReportConfig>;
}

/**
 * A saved report applied to a URL, where the URL always wins.
 *
 * Exactly the rule the table views use: whatever the URL actually carries (filters,
 * columns, grouping, measures, sort, page size) is kept, and the saved report only
 * fills in what it leaves out. Without it, following a link from a saved report would
 * drag the saved columns back over the ones the link chose.
 */
export function savedReportToState(
  config: unknown,
  sourceKey: ReportSourceKey,
  url: ReportQueryState,
  params: RawParams,
  isAdmin: boolean,
  extras?: ReportExtraFields
): ReportQueryState {
  const saved = configOf(config);
  const has = (name: string) => params[name] !== undefined;
  const savedFilters = Array.isArray(saved.filters) ? saved.filters : [];
  const savedGroup = Array.isArray(saved.group) ? saved.group : [];
  const savedMeasures = Array.isArray(saved.measures) ? saved.measures : [];
  // A saved report from before extra sources existed names none: the module's own
  // defaults are what it meant, because that is what the app joined for it back then.
  const savedSources = Array.isArray(saved.sources)
    ? saved.sources
    : defaultReportSources(sourceKey);

  const state: ReportQueryState = {
    ...url,
    base: sourceKey,
    sources: has('join') ? url.sources : savedSources,
    filters: has('f') ? url.filters : savedFilters,
    logic: has('logic') ? url.logic : saved.logic === 'any' ? 'any' : url.logic,
    cols: has('c') ? url.cols : Array.isArray(saved.cols) ? saved.cols : url.cols,
    group: has('group') ? url.group : savedGroup,
    measures: has('agg') ? url.measures : savedMeasures,
    sort: has('sort') ? url.sort : typeof saved.sort === 'string' ? saved.sort : url.sort,
    dir: has('dir') ? url.dir : saved.dir === 'desc' ? 'desc' : url.dir,
    size: has('size')
      ? url.size
      : (PAGE_SIZES as readonly number[]).includes(Number(saved.size))
        ? Number(saved.size)
        : url.size,
    // The page is never taken from a saved report: doing so would make Next/Previous
    // look dead on a saved report whose first page was never where you were.
    page: url.page,
    includeArchived: has('archived') ? url.includeArchived : Boolean(saved.includeArchived),
    includeMarked: has('marked') ? url.includeMarked : Boolean(saved.includeMarked),
  };

  return restrictReportState(state, isAdmin, extras);
}

/* ----------------------------------------------------------------- labels */

/** The name of one filter value: a lookup shows its option's name, not its id. */
export type ReportOptionName = (lookup: ReportLookupKey, id: string) => string | undefined;

/**
 * A filter written out the way a person would say it — `Customer status is any of
 * Active, Lead` — used by the chips above the report and by the printed header.
 */
export function describeReportFilter(
  filter: ReportFilter,
  set: ReportFieldSet,
  optionName?: ReportOptionName,
  extras?: ReportExtraFields
): string {
  const field = fieldInReport(set, filter.key, extras);
  const spec = REPORT_OPERATORS[filter.op];
  if (!field || !spec) return filter.key;

  const values = filter.values
    .map((value) => {
      if (!field.lookup || !optionName) return value;
      return optionName(field.lookup, value) ?? value;
    })
    .join(spec.values === 2 ? ' and ' : ', ');

  if (filter.op === 'last_days') {
    return `${field.label} in the last ${filter.values[0]} days`;
  }

  if (filter.op === 'next_days') {
    return `${field.label} in the next ${filter.values[0]} days`;
  }

  return values ? `${field.label} ${spec.label} ${values}` : `${field.label} ${spec.label}`;
}


/**
 * The report a request renders: what the URL says, filled in by a saved report.
 *
 * Both report routes need exactly this — the builder's page and the printable page —
 * and both must resolve a saved report the same way, so the two can never disagree
 * about which report a link opens.
 */
export function resolveReportState(
  url: ReportQueryState,
  saved: { entity: string; config: unknown } | null,
  params: RawParams,
  isAdmin: boolean,
  extras?: ReportExtraFields
): ReportQueryState {
  if (!saved) return url;

  // The URL's own module wins, so following a link into an administrator's users report
  // as a non-administrator simply falls back to the default module. (`entity` is what a
  // saved report stores, and what a link may still say; `base` is the newer spelling.)
  const named = params.base !== undefined || params.entity !== undefined;
  const sourceKey = named
    ? url.base
    : isReportSourceAllowed(saved.entity as ReportSourceKey, isAdmin)
      ? (saved.entity as ReportSourceKey)
      : url.base;

  return savedReportToState(saved.config, sourceKey, url, params, isAdmin, extras);
}

