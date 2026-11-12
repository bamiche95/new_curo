'use client';

import { useRouter } from 'next/navigation';
import { useOptimistic, useState, useTransition } from 'react';

import { ReportFilterRow } from '@/components/report-filter-row';
import { ReportSavedReports } from '@/components/report-saved-reports';
import type { SavedReportRow } from '@/lib/data/types';
import { formatNumber } from '@/lib/format';
import {
  AGGREGATE_FUNCTIONS,
  REPORT_OPERATORS,
  ROW_COUNT_KEY,
  ROW_COUNT_LABEL,
  aggregateFunctionsForType,
  defaultReportColumns,
  defaultReportSort,
  fieldGroupsInReport,
  fieldsInReport,
  isFieldInReport,
  operatorsForType,
  reportHiddenRules,
  reportJoins,
  reportLink,
  type AggregateFn,
  type ReportField,
  type ReportJoinMode,
  type ReportModuleDef,
  type ReportSourceKey,
  type ReportLookupKey,
  type ReportOption,
} from '@/lib/report-fields';
import {
  MAX_EXPORT_ROWS,
  MAX_GROUP_FIELDS,
  MAX_MEASURES,
  MAX_REPORT_SOURCES,
  activeReportFilterCount,
  defaultReportState,
  describeReportFilter,
  isGrouped,
  isSummarised,
  measureKey,
  measureLabel,
  parseMeasureKey,
  queryHref,
  type ReportFilter,
  type ReportLogic,
  type ReportMeasure,
  type ReportQueryState,
} from '@/lib/report-query';
import { PAGE_SIZES } from '@/lib/table-query';

const controlClasses =
  'crm-input-control rounded-md border px-2 py-1 text-sm outline-none transition';
const smallButtonClasses =
  'crm-secondary-button rounded-md border px-2 py-1 text-xs font-medium transition';
const cardClasses = 'crm-panel space-y-3 rounded-xl border p-3';
const headingClasses =
  'crm-section-heading text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400';
const chipClasses =
  'inline-flex max-w-full items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-900 hover:bg-emerald-200 dark:bg-emerald-950 dark:text-emerald-200 dark:hover:bg-emerald-900';

/**
 * Whether a filter carries everything its operator asks for, i.e. can be applied.
 *
 * A filter also has to be *expressible*: an operator the field's type cannot use would
 * be dropped by `restrictReportState` on the way to the URL, so it is not a filter at
 * all and must never be committed.
 */
function filterIsComplete(filter: ReportFilter, fields: ReportField[]): boolean {
  const field = fields.find((entry) => entry.key === filter.key);
  if (!field || !operatorsForType(field.type).includes(filter.op)) return false;

  const spec = REPORT_OPERATORS[filter.op];
  if (spec.list) return filter.values.length > 0;
  if (spec.values === 0) return true;
  if (spec.values === 'days') return filter.values[0] !== undefined && filter.values[0] !== '';
  if (spec.values === 1) return Boolean(filter.values[0]);
  return Boolean(filter.values[0] && filter.values[1]);
}

/**
 * The same filter, with an operator its field can use.
 *
 * The builder already pairs the two, but state also arrives from a saved report or a
 * hand-written link, so the pair is re-checked before it is applied: the field's first
 * operator takes over when the carried one does not fit, rather than being applied and
 * quietly disappearing.
 */
function fitFilter(filter: ReportFilter, fields: ReportField[]): ReportFilter {
  const field = fields.find((entry) => entry.key === filter.key);
  if (!field) return filter;
  const allowed = operatorsForType(field.type);
  return allowed.includes(filter.op) ? filter : { ...filter, op: allowed[0], values: [] };
}

/**
 * The same report, with everything the remaining modules can no longer reach dropped.
 *
 * Removing a source takes its fields with it, and a column, group, filter, measure or
 * sort that named one of them would be dropped on the way back out of the URL anyway —
 * doing it here means the address the builder writes says what it will render.
 */
function pruneToSources(state: ReportQueryState): ReportQueryState {
  const reachable = (key: string) => isFieldInReport(state, key, state.extras);
  const sortKey = parseMeasureKey(state.sort)?.key ?? state.sort;

  return {
    ...state,
    cols: state.cols.filter(reachable),
    group: state.group.filter(reachable),
    filters: state.filters.filter((filter) => reachable(filter.key)),
    measures: state.measures.filter((measure) => reachable(measure.key)),
    sort: reachable(sortKey) ? state.sort : defaultReportSort(state.base),
  };
}

/**
 * The report builder.
 *
 * Everything it changes it changes through the URL: the panel is a view of the query
 * string, so a report can be shared, bookmarked, saved, printed or downloaded with no
 * hidden state anywhere. Two kinds of change are not written to the URL until they are
 * usable — a filter row that has not been filled in yet (there is nothing to apply) —
 * and those live in local state here and only become part of the report once they say
 * something.
 */
export function ReportBuilder({
  state,
  modules,
  lookups,
  savedReports,
  total,
}: {
  state: ReportQueryState;
  /** The modules this session may report on — users only for an administrator. */
  modules: ReportModuleDef[];
  lookups: Record<string, ReportOption[]>;
  savedReports: SavedReportRow[];
  /** How many rows the report matches, for the line above the table. */
  total: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const baseDef = modules.find((entry) => entry.key === state.base) ?? modules[0];
  const joins = reportJoins(state);
  const fields = fieldsInReport(state, state.extras);
  const fieldGroups = fieldGroupsInReport(state, state.extras);
  const hiddenRules = reportHiddenRules(state);
  const grouped = isGrouped(state);
  /** A group *and* a total is a summary: one row per group instead of a band of rows. */
  const summarised = isSummarised(state);
  const banded = grouped && !summarised;

  /** The modules this report could still join: linked to it, allowed, not already in. */
  const addableModules = modules.filter(
    (def) =>
      def.key !== state.base &&
      !state.sources.some((source) => source.key === def.key) &&
      reportLink(state.base, def.key) !== undefined
  );

  /**
   * A joined source that can repeat multiplies the report's rows, so a measure taken
   * over those rows repeats the report's own value once per related row. When the report
   * does that, the builder says so where the totals are chosen.
   */
  const repeats = state.sources.some((source) => source.mode === 'rows');
  const repeatAwareOnly = state.measures.every(
    (measure) => measure.fn === 'count' || measure.fn === 'min' || measure.fn === 'max'
  );
  /** A report that lists rows — plain or banded — is longer than its own rows. */
  const fanOut = repeats && !summarised;

  /** A half-written filter row: local until it asks a complete question. */
  const [drafts, setDrafts] = useState<ReportFilter[]>([]);
  const [measureDraft, setMeasureDraft] = useState<ReportMeasure>({
    key: ROW_COUNT_KEY,
    fn: 'count',
  });

  /**
   * The columns a click is changing, shown immediately. `useOptimistic` holds the new
   * value while the URL round-trip is in flight and reverts to the server's answer once
   * it lands, so a single click selects or deselects a column without a snap-back.
   */
  const [optimisticCols, setOptimisticCols] = useOptimistic(
    state.cols,
    (_cols: string[], next: string[]) => next
  );

  const apply = (patch: Partial<ReportQueryState>) =>
    startTransition(() => router.push(queryHref({ ...state, ...patch, page: 1 }), { scroll: false }));

  const goToBase = (base: ReportSourceKey) =>
    startTransition(() => router.push(queryHref(defaultReportState(base)), { scroll: false }));

  /**
   * Joining another module. It joins the one row at the far end by default, which is the
   * shape that cannot change how many rows the report has — the safest thing to do to a
   * report someone is already reading.
   */
  const addSource = (key: ReportSourceKey) =>
    apply({ sources: [...state.sources, { key, mode: 'first' }] });

  const setSourceMode = (key: ReportSourceKey, mode: ReportJoinMode) =>
    apply({
      sources: state.sources.map((source) =>
        source.key === key ? { ...source, mode } : source
      ),
    });

  const removeSource = (key: ReportSourceKey) =>
    apply(
      pruneToSources({
        ...state,
        sources: state.sources.filter((source) => source.key !== key),
      })
    );

  const optionName = (lookup: ReportLookupKey, id: string) =>
    (lookups[lookup] ?? []).find((option) => option.id === id)?.name;

  // A summary sorts by its groups and totals; a list — plain or banded — by its columns.
  const sortOptions = summarised
    ? [...state.group, ...state.measures.map(measureKey)]
    : state.cols;

  /**
   * What a sort key is called: a measure reads `Amount (sum)`, a plain column reads
   * its own label — one select, whether or not the report is grouped.
   */
  const sortLabel = (key: string) => {
    const measure = parseMeasureKey(key);
    if (measure) return measureLabel(measure);
    return fields.find((field) => field.key === key)?.label ?? key;
  };

  /* ------------------------------------------------------------------ handlers */

  /**
   * Columns keep the registry's order, so a report reads the same way every time.
   *
   * A report is banded by one of its *own* columns, so unchecking the column a report is
   * grouped by stops the grouping. And a report with no group has nothing for a total to
   * be taken over, so the totals go with it rather than sitting in the address doing
   * nothing.
   */
  const setColumns = (keys: string[]) => {
    const cols = fields.map((field) => field.key).filter((key) => keys.includes(key));
    const group = state.group.filter((key) => cols.includes(key));
    startTransition(() => {
      setOptimisticCols(cols);
      router.push(
        queryHref({ ...state, cols, group, measures: group.length > 0 ? state.measures : [], page: 1 }),
        { scroll: false }
      );
    });
  };

  const addFilterDraft = () => {
    const first = fields[0];
    if (!first) return;
    setDrafts((current) => [
      ...current,
      { key: first.key, op: operatorsForType(first.type)[0], values: [] },
    ]);
  };

  const changeDraft = (index: number, next: ReportFilter) => {
    const fitted = fitFilter(next, fields);
    setDrafts((current) => current.map((draft, at) => (at === index ? fitted : draft)));
    // A complete draft stops being a draft and becomes part of the report.
    if (filterIsComplete(fitted, fields)) {
      apply({ filters: [...state.filters, fitted] });
      setDrafts((current) => current.filter((_, at) => at !== index));
    }
  };

  const changeFilter = (index: number, next: ReportFilter) =>
    apply({
      filters: state.filters.map((filter, at) => (at === index ? fitFilter(next, fields) : filter)),
    });

  const removeFilter = (index: number) =>
    apply({ filters: state.filters.filter((_, at) => at !== index) });

  /**
   * The group, and how it is changed.
   *
   * A report can be banded by any of its own columns, so the picker is filled from
   * `state.cols` — grouping by a column the report does not show would band it by
   * something nobody can see. The panel offers one group; a link or a saved report may
   * name up to `MAX_GROUP_FIELDS`, and those extra ones show as chips beside the picker
   * so that nothing a report carries is silently dropped. `''` is the picker's "none".
   */
  const setGroup = (key: string) => apply(key === '' ? { group: [], measures: [] } : { group: [key] });

  const removeGroup = (key: string) => {
    const group = state.group.filter((entry) => entry !== key);
    apply({ group, measures: group.length > 0 ? state.measures : [] });
  };

  const addMeasure = () =>
    apply({
      measures: [...state.measures, measureDraft]
        .filter(
          (measure, index, all) =>
            all.findIndex((entry) => entry.key === measure.key && entry.fn === measure.fn) === index
        )
        .slice(0, MAX_MEASURES),
    });

  const removeMeasure = (measure: ReportMeasure) =>
    apply({
      measures: state.measures.filter(
        (entry) => !(entry.key === measure.key && entry.fn === measure.fn)
      ),
    });

  const changeMeasureFunction = (measure: ReportMeasure, fn: AggregateFn) =>
    apply({
      measures: state.measures.map((entry) =>
        entry.key === measure.key && entry.fn === measure.fn ? { key: entry.key, fn } : entry
      ),
    });

  const measureField = fields.find((field) => field.key === measureDraft.key) ?? null;
  const measureFunctions =
    measureDraft.key === ROW_COUNT_KEY
      ? (['count'] as AggregateFn[])
      : aggregateFunctionsForType(measureField?.type ?? 'text');

  const csvHref = queryHref({ ...state, page: 1 }, '/api/reports/export');
  const printHref = queryHref({ ...state, page: 1 }, '/reports/print');


  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="space-y-3">
        {/* What the report is about */}
        <section className={cardClasses}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className={headingClasses}>Report on</h2>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{baseDef.description}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
           

              <label className="flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-300">
                Rows
                <select
                  value={state.size}
                  aria-label="Rows per page"
                  className={controlClasses}
                  onChange={(event) => apply({ size: Number(event.target.value) })}
                >
                  {PAGE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Where the columns, filters, groups and totals may come from */}
          <div className="space-y-1 border-t border-zinc-200 pt-3 dark:border-zinc-800">
            <h3 className={headingClasses}>Sources</h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Columns, filters, groups and totals can come from any of these. A source with several
              rows per row joins its first row, or every row (which adds a row per related row).
            </p>

            <div className="flex flex-wrap items-center gap-2 pt-1">

                 <select
                value={state.base}
                aria-label="Report on"
                className={controlClasses}
                onChange={(event) => goToBase(event.target.value as ReportSourceKey)}
              >
                {modules.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.label}
                  </option>
                ))}
              </select>
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                {baseDef.label}
                <span className="text-zinc-500 dark:text-zinc-400">· this report</span>
              </span>

              {joins.slice(1).map((join) => {
                const source = state.sources.find((entry) => entry.key === join.def.key);
                const repeatsLink = join.link?.repeats === true;
                return (
                  <span
                    key={join.def.key}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                  >
                    {join.def.label}
                    {repeatsLink ? (
                      <select
                        value={source?.mode ?? 'first'}
                        aria-label={`Rows to join from ${join.def.label}`}
                        className={`${controlClasses} !w-auto !py-0.5 text-xs`}
                        onChange={(event) =>
                          setSourceMode(join.def.key, event.target.value as ReportJoinMode)
                        }
                      >
                        <option value="first">first row</option>
                        <option value="rows">every row</option>
                      </select>
                    ) : (
                      <span className="text-emerald-800/80 dark:text-emerald-300/80">
                        one row each
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label={`Stop joining ${join.def.label}`}
                      className="px-0.5 text-emerald-800 hover:text-red-600 dark:text-emerald-300 dark:hover:text-red-400"
                      onClick={() => removeSource(join.def.key)}
                    >
                      ✕
                    </button>
                  </span>
                );
              })}

              {addableModules.length > 0 && state.sources.length < MAX_REPORT_SOURCES ? (
                <select
                  value=""
                  aria-label="Add a source"
                  className={controlClasses}
                  onChange={(event) => {
                    const key = event.target.value as ReportSourceKey;
                    if (key) addSource(key);
                  }}
                >
                  <option value="">Add a source…</option>
                  {addableModules.map((def) => (
                    <option key={def.key} value={def.key}>
                      {def.label}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>

          {hiddenRules.length > 0 ? (
            <div className="flex flex-wrap gap-3">
              {hiddenRules.map((rule) => (
                <label
                  key={rule.flag}
                  className="flex cursor-pointer items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300"
                >
                  <input
                    type="checkbox"
                    checked={state[rule.flag]}
                    onChange={(event) =>
                      apply({ [rule.flag]: event.target.checked } as Partial<ReportQueryState>)
                    }
                  />
                  Include {rule.label}
                </label>
              ))}
            </div>
          ) : null}

          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {pending
              ? 'Updating…'
              : `${formatNumber(total)} ${total === 1 ? baseDef.rowLabel : `${baseDef.rowLabel}s`} match${
                  fanOut ? ', one row per joined row' : ''
                }.`}
          </p>
        </section>

        {/* Filters */}
        <section className={cardClasses}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={headingClasses}>
              Filters{activeReportFilterCount(state) > 0 ? ` (${activeReportFilterCount(state)})` : ''}
            </h2>
            <div className="flex gap-2">
              {state.filters.length > 0 ? (
                <button
                  type="button"
                  className={smallButtonClasses}
                  onClick={() => apply({ filters: [] })}
                >
                  Clear filters
                </button>
              ) : null}
              <button type="button" className={smallButtonClasses} onClick={addFilterDraft}>
                Add a filter
              </button>
            </div>
          </div>

          {state.filters.length > 1 ? (
            <label className="flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-300">
              Match
              <select
                value={state.logic}
                aria-label="Match all or any of the filters"
                className={controlClasses}
                onChange={(event) => apply({ logic: event.target.value as ReportLogic })}
              >
                <option value="all">all</option>
                <option value="any">any</option>
              </select>
              of these filters
            </label>
          ) : null}

          {state.filters.length === 0 && drafts.length === 0 ? (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              No filters — the report holds every {baseDef.rowLabel} the screens would show.
            </p>
          ) : null}

          <div className="space-y-2">
            {state.filters.map((filter, index) => (
              <ReportFilterRow
                key={`${filter.key}:${filter.op}:${filter.values.join('|')}`}
                filter={filter}
                groups={fieldGroups}
                lookups={lookups}
                onChange={(next) => changeFilter(index, next)}
                onRemove={() => removeFilter(index)}
              />
            ))}

            {drafts.map((draft, index) => (
              <ReportFilterRow
                key={`draft-${index}-${draft.key}-${draft.op}`}
                filter={draft}
                groups={fieldGroups}
                lookups={lookups}
                onChange={(next) => changeDraft(index, next)}
                onRemove={() => setDrafts((current) => current.filter((_, at) => at !== index))}
              />
            ))}
          </div>

          {state.filters.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {state.filters.map((filter, index) => (
                <button
                  key={`chip-${filter.key}-${filter.op}-${index}`}
                  type="button"
                  title="Remove this filter"
                  className={chipClasses}
                  onClick={() => removeFilter(index)}
                >
                  <span className="truncate">{describeReportFilter(filter, state, optionName, state.extras)}</span>
                  <span aria-hidden>✕</span>
                </button>
              ))}
            </div>
          ) : null}
        </section>


        {/* What the report shows: its columns, the group they are banded by, and its totals */}
        <section className={cardClasses}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={headingClasses}>Columns</h2>
            <div className="flex gap-2">
              {grouped ? (
                <button
                  type="button"
                  className={smallButtonClasses}
                  onClick={() => apply({ group: [], measures: [] })}
                >
                  Stop grouping
                </button>
              ) : (
                <button
                  type="button"
                  className={smallButtonClasses}
                  onClick={() => setColumns(defaultReportColumns(state))}
                >
                  Reset columns
                </button>
              )}
            </div>
          </div>

          {summarised ? (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              One row per group, with the totals beside it.
            </p>
          ) : null}

          {/* One list per source, so a column's origin is never in doubt */}
          <div className="space-y-2">
            {fieldGroups.map((group) => (
              <div key={group.key}>
                <h3 className={headingClasses}>{group.label}</h3>
                <div className="grid gap-x-4 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3">
                  {group.fields.map((field) => {
                    const checked = optimisticCols.includes(field.key);
                    const isGroup = state.group.includes(field.key);
                    return (
                      <label
                        key={field.key}
                        className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) =>
                            setColumns(
                              event.target.checked
                                ? [...state.cols, field.key]
                                : state.cols.filter((key) => key !== field.key)
                            )
                          }
                        />
                        <span
                          className="truncate text-zinc-700 dark:text-zinc-200"
                          title={field.label}
                        >
                          {field.label}
                        </span>
                        {isGroup ? (
                          <span className="text-xs text-emerald-700 dark:text-emerald-400">
                            group
                          </span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* The group: one of the report's own columns, printed once above each band */}
          <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-300">
                Group by
                <select
                  value={state.group[0] ?? ''}
                  aria-label="Group by"
                  className={controlClasses}
                  onChange={(event) => setGroup(event.target.value)}
                >
                  <option value="">— none —</option>
                  {fieldGroups.map((group) => {
                    const chosen = group.fields.filter((field) => state.cols.includes(field.key));
                    return chosen.length === 0 ? null : (
                      <optgroup key={group.key} label={group.label}>
                        {chosen.map((field) => (
                          <option key={field.key} value={field.key}>
                            {field.label}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>
              </label>

              {/* The picker edits the first group; these are the ones a link named. */}
              {state.group.slice(1).map((key) => (
                <button
                  key={key}
                  type="button"
                  title="Remove this group"
                  className={chipClasses}
                  onClick={() => removeGroup(key)}
                >
                  <span className="truncate">
                    {fields.find((field) => field.key === key)?.label ?? key}
                  </span>
                  <span aria-hidden>✕</span>
                </button>
              ))}
            </div>

            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {state.cols.length === 0 ? (
                <>Add a column first — a report is banded by one of its own columns.</>
              ) : banded ? (
                <>
                  Every row stays: the rows of one group sit together, with the group&apos;s value
                  printed above them and the sort below applying inside each band.
                  {state.cols.length === state.group.length
                    ? ' Every column is in the group, so leave one out for the rows to show.'
                    : ''}
                </>
              ) : summarised ? (
                <>
                  One row per group. Remove every total below to see the rows again, band by band.
                </>
              ) : (
                <>
                  Bands the report by one of its columns — the rows keep their place, arranged in
                  groups. Up to {MAX_GROUP_FIELDS} groups.
                </>
              )}
            </p>
          </div>

          {grouped ? (
            <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <h3 className={headingClasses}>Totals</h3>

              {summarised && repeats && !repeatAwareOnly ? (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  A joined source is adding a row per related row, so a sum or average repeats the
                  report&apos;s own value once per related row. Count, minimum and maximum are not
                  affected — and “first row” avoids it altogether.
                </p>
              ) : null}

              {state.measures.length === 0 ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  No totals yet — the report lists every row, band by band. Add a total and each
                  group becomes one row instead.
                </p>
              ) : (
                <ul className="space-y-1">
                  {state.measures.map((measure) => (
                    <li
                      key={measureKey(measure)}
                      className="flex items-center justify-between gap-2 rounded-md border border-zinc-200 px-2 py-1 text-sm dark:border-zinc-800"
                    >
                      <span className="truncate">{measureLabel(measure)}</span>
                      <span className="flex items-center gap-1">
                        <select
                          value={measure.fn}
                          aria-label={`Function for ${measureLabel(measure)}`}
                          className={controlClasses}
                          onChange={(event) =>
                            changeMeasureFunction(measure, event.target.value as AggregateFn)
                          }
                        >
                          {(measure.key === ROW_COUNT_KEY
                            ? (['count'] as AggregateFn[])
                            : aggregateFunctionsForType(
                                fields.find((field) => field.key === measure.key)?.type ?? 'text'
                              )
                          ).map((fn) => (
                            <option key={fn} value={fn}>
                              {AGGREGATE_FUNCTIONS[fn]}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className={`${smallButtonClasses} text-red-600 dark:text-red-400`}
                          onClick={() => removeMeasure(measure)}
                          aria-label={`Remove ${measureLabel(measure)}`}
                        >
                          ✕
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={measureDraft.key}
                  aria-label="Total of"
                  className={controlClasses}
                  onChange={(event) => {
                    const key = event.target.value;
                    const fns =
                      key === ROW_COUNT_KEY
                        ? (['count'] as AggregateFn[])
                        : aggregateFunctionsForType(
                            fields.find((field) => field.key === key)?.type ?? 'text'
                          );
                    setMeasureDraft({ key, fn: fns[0] });
                  }}
                >
                  <option value={ROW_COUNT_KEY}>{ROW_COUNT_LABEL}</option>
                  {fieldGroups.map((group) => (
                    <optgroup key={group.key} label={group.label}>
                      {group.fields.map((field) => (
                        <option key={field.key} value={field.key}>
                          {field.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>

                <select
                  value={measureDraft.fn}
                  aria-label="Total function"
                  className={controlClasses}
                  onChange={(event) =>
                    setMeasureDraft({ ...measureDraft, fn: event.target.value as AggregateFn })
                  }
                >
                  {measureFunctions.map((fn) => (
                    <option key={fn} value={fn}>
                      {AGGREGATE_FUNCTIONS[fn]}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className={smallButtonClasses}
                  disabled={state.measures.length >= MAX_MEASURES}
                  onClick={addMeasure}
                >
                  Add total
                </button>
              </div>
            </div>
          ) : null}
        </section>


        {/* How it is ordered, and how it leaves the building */}
        <section className={cardClasses}>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className={headingClasses}>Sort</h2>

            <select
              value={state.sort}
              aria-label="Sort by"
              className={controlClasses}
              onChange={(event) => apply({ sort: event.target.value })}
            >
              {sortOptions.map((key) => (
                <option key={key} value={key}>
                  {sortLabel(key)}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1">
              <button
                type="button"
                className={smallButtonClasses}
                onClick={() => apply({ dir: state.dir === 'asc' ? 'desc' : 'asc' })}
              >
                {state.dir === 'asc' ? 'A → Z, low → high' : 'Z → A, high → low'}
              </button>
            </div>

            <span className="ml-auto flex flex-wrap items-center gap-2">
              <a href={csvHref} className={smallButtonClasses} download>
                Download CSV
              </a>
              <a href={printHref} target="_blank" rel="noreferrer" className={smallButtonClasses}>
                Printable / PDF
              </a>
            </span>
          </div>

          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            CSV downloads every matching row (up to {formatNumber(MAX_EXPORT_ROWS)}); the printable page is
            meant for the browser&apos;s own Print button, which also saves a PDF.
          </p>
        </section>
      </div>

      <ReportSavedReports reports={savedReports} state={state} />
    </div>
  );
}

