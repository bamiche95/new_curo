import type { NextRequest } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { getReportCustomFields, runReportExport } from '@/lib/data/reports';
import { buildReportCsv, reportCsvFileName } from '@/lib/report-csv';
import { parseReportQuery } from '@/lib/report-query';
import type { RawParams } from '@/lib/table-query';

/**
 * A report as a download.
 *
 * The report is the query string, so a report can be linked to, and this route reads
 * it exactly the way `/reports` does — same parser, same registry, same SQL builder.
 * It is a Route Handler rather than a Server Action because only a response can carry
 * `Content-Disposition`, and a report's export is a GET: nothing here changes a row.
 *
 * Two headers do the work: the disposition names the file, and `text/csv` with an
 * explicit `charset=utf-8` is what makes Excel open it correctly (the body starts with
 * a byte order mark as well — see `lib/report-csv.ts`).
 */
export async function GET(request: NextRequest) {
  // A Route Handler is not covered by the dashboard layout, so it verifies the session
  // itself — like every other read in this app.
  const user = await getCurrentUser();
  if (!user) {
    return new Response('Sign in to download a report.', { status: 401 });
  }

  const params: RawParams = {};
  for (const [key, value] of request.nextUrl.searchParams) {
    const existing = params[key];
    if (existing === undefined) params[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else params[key] = [existing, value];
  }

  const extras = await getReportCustomFields();
  const state = parseReportQuery(params, { isAdmin: user.isAdmin, extras });
  const report = await runReportExport(state);
  const csv = buildReportCsv(report.columns, report.rows);

  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${reportCsvFileName(state.base)}"`,
      // A report is read as it is at the moment of asking; nothing here is cacheable.
      'Cache-Control': 'no-store',
      'Content-Length': String(new TextEncoder().encode(csv).length),
    },
  });
}
