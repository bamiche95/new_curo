'use client';

import Link from 'next/link';

const linkClasses = 'crm-secondary-button rounded-lg border px-3 py-2 text-sm font-medium transition';

/**
 * The strip above a printed report.
 *
 * It is the only interactive part of the print route and hides itself when printing
 * (`print:hidden`), so the page a reader prints is the report alone. The Print button
 * uses the browser's own dialog, which is also how the report is saved as a PDF —
 * no server-side renderer and no new dependency.
 */
export function ReportPrintToolbar({
  title,
  csvHref,
  backHref,
}: {
  title: string;
  /** The same report, as a CSV download. */
  csvHref: string;
  /** Back to the builder, with this report still applied. */
  backHref: string;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 print:hidden dark:border-zinc-800 dark:bg-zinc-950">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">{title}</p>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Printing or saving as PDF uses the browser&apos;s own dialog: the header, the menu and this strip
          are left out of the page.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Link href={backHref} className={linkClasses}>
          Back to the builder
        </Link>
        <a href={csvHref} className={linkClasses} download>
          Download CSV
        </a>
        <button
          type="button"
          onClick={() => window.print()}
          className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition"
        >
          Print
        </button>
      </div>
    </div>
  );
}
