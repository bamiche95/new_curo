import type { Metadata } from 'next';
import Link from 'next/link';

import { ReportBuilder } from '@/components/report-builder';
import { ReportPresets } from '@/components/report-presets';
import { ReportTable } from '@/components/report-table';
import { verifySession } from '@/lib/auth/dal';
import { getReportLookups, getReportCustomFields, getSavedReport, listSavedReports, runReport } from '@/lib/data/reports';
import { formatNumber } from '@/lib/format';
import { reportModuleDefs } from '@/lib/report-fields';
import {
  parseReportQuery,
  queryHref,
  resolveReportState,
  type ReportQueryState,
} from '@/lib/report-query';
import { describeReport } from '@/lib/report-sql';
import type { RawParams } from '@/lib/table-query';

export const metadata: Metadata = {
  title: 'Reports',
  description: 'Build a report on customers, contacts, quotes, documents or users and export it.',
};

type PageProps = {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/**
 * Paging, as links.
 *
 * A report is described entirely by its query string, so a page is just the same
 * report with `page` changed — no client state, nothing to keep in step, and the
 * browser's own back button walks the pages for free.
 */
function PageLink({
  state,
  page,
  label,
}: {
  state: ReportQueryState;
  page: number;
  label: string;
}) {
  const classes = 'crm-secondary-button rounded-lg border px-3 py-1.5 text-sm font-medium transition';
  const href = queryHref({ ...state, page });

  return (
    <Link href={href} className={classes} prefetch={false}>
      {label}
    </Link>
  );
}

/**
 * The report builder and the report it is describing.
 *
 * The page reads its state from the URL (and fills it in from a saved report when the
 * URL names one), runs the report, and renders it — so a link to a report is the whole
 * report: no server-side session of "the report you were last building".
 */
export default async function ReportsPage({ searchParams }: PageProps) {
  const user = await verifySession();
  const params: RawParams = await searchParams;

  const extras = await getReportCustomFields();
  const fromUrl = parseReportQuery(params, { isAdmin: user.isAdmin, extras });
  const saved = fromUrl.reportId ? await getSavedReport(fromUrl.reportId) : null;
  const state = resolveReportState(fromUrl, saved, params, user.isAdmin, extras);

  const [result, lookups, savedReports] = await Promise.all([
    runReport(state),
    getReportLookups(),
    listSavedReports(),
  ]);

  return (
    <div className="mx-auto w-full max-w-[110rem] space-y-4">
      <header className="space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Reports
          </h1>
          {/*
            The campaign is built from *this* report, so the link carries this page's own
            query string — the composer resolves it exactly as the report page did.
          */}
          <Link
            href={queryHref(state, '/campaigns/new')}
            prefetch={false}
            className="rounded-lg border border-zinc-200 px-3 py-1.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-900"
          >
            Compose campaign
          </Link>
        </div>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Pick what a row is and what to join to it, then the columns, filters, grouping and totals you
          want. The report lives in its address, so it can be bookmarked, shared, saved, printed or
          downloaded as it stands.
        </p>
        {/*
          The reports worth opening without building them. One of them is the report the document
          expiry dialog offers, built by the same helper — so the two links cannot diverge.
        */}
        <ReportPresets isAdmin={user.isAdmin} />
      </header>

      <ReportBuilder
        state={state}
        modules={reportModuleDefs(user.isAdmin)}
        lookups={lookups}
        savedReports={savedReports}
        total={result.total}
      />

      <section className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
              {describeReport(state)}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {formatNumber(result.total)} row{result.total === 1 ? '' : 's'} · page {result.page} of{' '}
              {result.pageCount}
            </p>
          </div>

          {result.pageCount > 1 ? (
            <div className="flex items-center gap-2">
              {result.page > 1 ? <PageLink state={state} page={result.page - 1} label="Previous" /> : null}
              {result.page < result.pageCount ? (
                <PageLink state={state} page={result.page + 1} label="Next" />
              ) : null}
            </div>
          ) : null}
        </div>

        <ReportTable columns={result.columns} rows={result.rows} bands={result.bands} />
      </section>
    </div>
  );
}
