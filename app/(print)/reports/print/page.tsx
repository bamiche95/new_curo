import type { Metadata } from 'next';

import { ReportPrintToolbar } from '@/components/report-print-toolbar';
import { ReportTable } from '@/components/report-table';
import { verifySession } from '@/lib/auth/dal';
import { getReportLookups, getReportCustomFields, getSavedReport, runReportExport } from '@/lib/data/reports';
import { formatDateTime, formatNumber } from '@/lib/format';
import { reportHiddenRules, type ReportLookupKey } from '@/lib/report-fields';
import {
  describeReportFilter,
  parseReportQuery,
  queryHref,
  resolveReportState,
} from '@/lib/report-query';
import { describeReport } from '@/lib/report-sql';
import type { RawParams } from '@/lib/table-query';

export const metadata: Metadata = {
  title: 'Printable report',
  description: 'A report as a page, ready for the browser to print or save as PDF.',
};

type PageProps = {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/**
 * The report, ready to print.
 *
 * It sits in the `(print)` route group, so it gets none of the dashboard's header,
 * menu or padding and what the browser prints is the report alone — the same trick the
 * printable quote uses. The report is resolved exactly as `/reports` resolves it, so a
 * printout can never show a different report from the screen it came from.
 *
 * Saving it as a PDF is the browser's own job (`window.print()` → "Save as PDF"), which
 * is why no PDF renderer is involved.
 */
export default async function ReportPrintPage({ searchParams }: PageProps) {
  const user = await verifySession();
  const params: RawParams = await searchParams;

  const extras = await getReportCustomFields();
  const fromUrl = parseReportQuery(params, { isAdmin: user.isAdmin, extras });
  const saved = fromUrl.reportId ? await getSavedReport(fromUrl.reportId) : null;
  const state = resolveReportState(fromUrl, saved, params, user.isAdmin, extras);

  const [report, lookups] = await Promise.all([runReportExport(state), getReportLookups()]);

  const title = saved ? saved.name : describeReport(state);
  const csvHref = queryHref({ ...state, page: 1 }, '/api/reports/export');
  const backHref = queryHref({ ...state, page: 1 });

  const optionName = (lookup: ReportLookupKey, id: string) =>
    (lookups[lookup] ?? []).find((option) => option.id === id)?.name;

  // The filters are written out in full: a printout has to explain itself, because the
  // person reading it cannot see the builder's panel.
  const filterLines = state.filters.map((filter) =>
    describeReportFilter(filter, state, optionName, state.extras)
  );

  for (const rule of reportHiddenRules(state)) {
    if (state[rule.flag]) filterLines.push(`Including ${rule.label}`);
  }

  return (
    <div className="mx-auto w-full max-w-[297mm] px-4 print:max-w-none print:px-0">
      <ReportPrintToolbar title={title} csvHref={csvHref} backHref={backHref} />

      <article className="report-document rounded-xl border border-zinc-200 bg-white p-6 text-zinc-900 shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <header className="mb-4 border-b border-zinc-200 pb-3">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-xs text-zinc-500">
            {formatNumber(report.total)} row{report.total === 1 ? '' : 's'}
            {report.truncated ? ` (showing the first ${formatNumber(report.rows.length)})` : ''} ·
            generated {formatDateTime(new Date())}
          </p>

          {filterLines.length > 0 ? (
            <div className="mt-2">
              {state.logic === 'any' && state.filters.length > 1 ? (
                <p className="mb-0.5 text-xs text-zinc-600">
                  Any one of these matches:
                </p>
              ) : null}
              <ul className="space-y-0.5 text-xs text-zinc-600">
                {filterLines.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="mt-2 text-xs text-zinc-500">
              Every row the app would show for this report (no filters).
            </p>
          )}
        </header>

        <ReportTable
          compact
          columns={report.columns}
          rows={report.rows}
          bands={report.bands}
          emptyLabel="No rows match this report."
        />
      </article>
    </div>
  );
}
