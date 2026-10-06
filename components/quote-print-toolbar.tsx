'use client';

import Link from 'next/link';

const linkClasses =
  'crm-secondary-button rounded-lg border px-3 py-2 text-sm font-medium transition';

/**
 * The strip above a printed document: what just happened, and the ways out.
 *
 * It is the only interactive part of the print route and hides itself when printing
 * (`print:hidden`), so the page a customer receives is the document alone. The Print
 * button uses the browser's own dialog, which is also how the document is saved as a
 * PDF without any server-side renderer.
 *
 * "Quote details" is the way back to the record — where the quote can be edited and its
 * history read — rather than only to the table it was listed on.
 */
export function QuotePrintToolbar({
  quoteId,
  quoteNo,
  customerId,
  created,
}: {
  quoteId: string;
  quoteNo: string | null;
  customerId: string;
  /** Set right after a save, so the toolbar can say so. */
  created: boolean;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 print:hidden dark:border-zinc-800 dark:bg-zinc-950">
      <div className="min-w-0">
        {created ? (
          <p className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
            Quote {quoteNo ?? ''} saved.
          </p>
        ) : null}
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Printing or saving as PDF uses the browser&apos;s own dialog: the header, the menu and this
          strip are left out of the page.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/quotes/${quoteId}`} className={linkClasses}>
          Quote details
        </Link>
        <Link href="/quotes" className={linkClasses}>
          All quotes
        </Link>
        <Link href={`/customers/${customerId}`} className={linkClasses}>
          Customer
        </Link>
        <Link href="/quotes/new" className={linkClasses}>
          New quote
        </Link>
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
