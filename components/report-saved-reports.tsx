'use client';

import Link from 'next/link';
import { useActionState } from 'react';

import type { SavedReportRow } from '@/lib/data/types';
import {
  deleteReportAction,
  makeDefaultReportAction,
  saveReportAction,
  type ReportActionState,
} from '@/lib/report-actions';
import {
  defaultReportState,
  queryHref,
  toSearchParams,
  type ReportQueryState,
} from '@/lib/report-query';
import type { ReportEntity } from '@/lib/report-fields';

const inputClasses =
  'crm-input-control w-full rounded-lg border px-2.5 py-1.5 text-sm outline-none transition';
const buttonClasses =
  'crm-secondary-button w-full rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50';

function itemClasses(active: boolean) {
  return `flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-sm transition ${
    active
      ? 'bg-emerald-700 font-medium text-white dark:bg-emerald-800 dark:text-white'
      : 'text-zinc-700 hover:bg-emerald-50 dark:text-zinc-200 dark:hover:bg-emerald-950/50'
  }`;
}

/** Where a saved report is: a fresh report on its entity, pointing at the report. */
function reportHref(report: SavedReportRow): string {
  return queryHref({
    ...defaultReportState(report.entity as ReportEntity),
    reportId: report.id,
  });
}

/**
 * The reader's saved reports.
 *
 * Every form carries the *whole current report* as hidden fields (the same query
 * string the URL holds), so saving, starring or deleting acts on what is on the screen
 * — the report is applied by `savedReportToState` when a saved one is opened, and the
 * URL keeps whatever it already said, exactly like the table's saved views.
 */
export function ReportSavedReports({
  reports,
  state,
}: {
  reports: SavedReportRow[];
  state: ReportQueryState;
}) {
  const active = reports.find((report) => report.id === state.reportId) ?? null;
  const [result, saveAction, saving] = useActionState<ReportActionState, FormData>(
    saveReportAction,
    {}
  );

  const hiddenParams = Array.from(toSearchParams({ ...state, page: 1 }).entries()).map(
    ([key, value], index) => <input key={`${key}-${index}`} type="hidden" name={key} value={value} />
  );

  return (
    <aside className="crm-panel flex flex-col overflow-hidden rounded-xl border">
      <div className="shrink-0 border-b border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          Saved reports
        </h2>
      </div>

      <nav className="max-h-72 space-y-1 overflow-y-auto p-2">
        <Link
          href={queryHref(defaultReportState(state.base))}
          className={itemClasses(state.reportId === null)}
        >
          <span className="truncate">Custom (unsaved)</span>
        </Link>

        {reports.map((report) => (
          <Link key={report.id} href={reportHref(report)} className={itemClasses(report.id === state.reportId)}>
            <span className="truncate" title={report.name}>
              {report.name}
            </span>
            {report.is_default ? <span title="Default report">★</span> : null}
          </Link>
        ))}

        {reports.length === 0 ? (
          <p className="px-2 py-3 text-xs text-zinc-500 dark:text-zinc-400">
            No saved reports yet. Set the fields and filters up, then name it below.
          </p>
        ) : null}
      </nav>

      <div className="shrink-0 space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
        <form key={active?.id ?? 'new'} action={saveAction} className="space-y-2">
          {hiddenParams}
          <input type="hidden" name="reportId" value={state.reportId ?? ''} />
          <input
            name="reportName"
            defaultValue={active?.name ?? ''}
            placeholder="Name this report…"
            aria-label="Report name"
            className={inputClasses}
          />
          <button type="submit" className={buttonClasses} disabled={saving}>
            {active ? 'Save report' : 'Save as new'}
          </button>
        </form>

        {active ? (
          <div className="flex gap-2">
            <form action={makeDefaultReportAction} className="flex-1">
              {hiddenParams}
              <input type="hidden" name="reportId" value={active.id} />
              <button type="submit" className={buttonClasses} disabled={active.is_default === 1}>
                {active.is_default === 1 ? '★ Default' : 'Make default'}
              </button>
            </form>

            <form
              action={deleteReportAction}
              onSubmit={(event) => {
                if (!window.confirm(`Delete the report “${active.name}”?`)) event.preventDefault();
              }}
            >
              <input type="hidden" name="reportId" value={active.id} />
              <button
                type="submit"
                className={`${buttonClasses} w-auto px-3 text-red-600 dark:text-red-400`}
              >
                Delete
              </button>
            </form>
          </div>
        ) : null}

        {result.error ? <p className="text-xs text-red-600 dark:text-red-400">{result.error}</p> : null}

        <Link
          href={queryHref(defaultReportState(state.base))}
          className="block text-xs text-zinc-500 underline dark:text-zinc-400"
        >
          Reset this report
        </Link>
      </div>
    </aside>
  );
}
