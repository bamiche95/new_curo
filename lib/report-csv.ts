/**
 * A report as CSV.
 *
 * The file is meant to be opened by Excel, which is why it starts with a byte order
 * mark: without it, Excel reads the file as the local code page and mangles any name
 * with an accent in it. The rest is plain RFC 4180 — comma separated, CRLF line
 * endings, quotes only where a value needs them.
 *
 * Dates are written in the form the app shows (`01 Oct 2026` is for reading; a CSV is
 * for importing), so a date column is `2026-10-01` and a datetime keeps its time.
 */

import type { ReportFieldType } from '@/lib/report-fields';
import type { ReportColumn } from '@/lib/report-sql';

/** Excel only guesses the encoding right when the file starts with this. */
const CSV_BOM = '\uFEFF';
const CRLF = '\r\n';

/** RFC 4180: quote a field when it holds a delimiter, a quote or a line break. */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * One value as text.
 *
 * `mysql2` hands back DATE and DATETIME columns as `Date` objects in the server's own
 * zone, so the parts are read locally rather than through `toISOString`, which would
 * shift a midnight date to the previous day.
 */
export function formatReportCsvValue(value: unknown, type: ReportFieldType): string {
  if (value === null || value === undefined) return '';

  if (value instanceof Date) {
    const date = `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    if (type === 'date') return date;
    return `${date} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
  }

  if (type === 'bool') {
    return value === 1 || value === true || value === '1' ? 'Yes' : 'No';
  }

  const text = String(value);
  // A DATE column can also arrive as a string when the driver has been told to.
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}(T|\s)/.test(text)) return text.slice(0, 10);
  return text;
}

/** The whole report: a header row of column labels, then one row per record. */
export function buildReportCsv(
  columns: ReportColumn[],
  rows: Record<string, unknown>[]
): string {
  const lines = [columns.map((column) => csvField(column.label)).join(',')];

  for (const row of rows) {
    lines.push(
      columns
        .map((column) => csvField(formatReportCsvValue(row[column.key], column.type)))
        .join(',')
    );
  }

  return `${CSV_BOM}${lines.join(CRLF)}${CRLF}`;
}

/** `customers-report-2026-10-01.csv` — the entity, so two downloads never clash. */
export function reportCsvFileName(entity: string, at: Date = new Date()): string {
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `${entity}-report-${stamp}.csv`;
}
