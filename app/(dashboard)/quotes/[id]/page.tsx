import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { Pill, QuoteNoBadge } from '@/components/badges';
import { EmailQuoteButton } from '@/components/quote-detail/email-quote-dialog';
import { QuoteOverviewTab } from '@/components/quote-detail/overview-tab';
import { QuoteTabs, quoteTabKey } from '@/components/quote-detail/tabs';
import { QuoteUpdatesTab } from '@/components/quote-detail/updates-tab';
import { verifySession } from '@/lib/auth/dal';
import type { CustomFieldDefinition, CustomFieldValues } from '@/lib/custom-fields';
import { getActiveCustomFields, readCustomFieldValues } from '@/lib/data/custom-fields';
import {
  countQuoteActivity,
  getQuoteActivity,
  getQuoteDocument,
  getQuoteMailContext,
} from '@/lib/data/quotes';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { QUOTE_STATUSES, QUOTE_TONES } from '@/lib/quote-query';
import { fromParam, returnLabel, withFrom } from '@/lib/return-to';

export const metadata: Metadata = {
  title: 'Quote',
};

/** The stored status code as the status list spells it (`DELIVERED` → `Delivered`). */
const STATUS_LABELS = new Map(QUOTE_STATUSES.map((status) => [status.key, status.label]));

type SearchParams = {
  tab?: string | string[];
  activityPage?: string | string[];
  updated?: string | string[];
  preview?: string | string[];
  /** Set by `sendQuoteMailAction` after the mail server accepted the quote. */
  emailed?: string | string[];
  /** The quotes table this quote was opened from, so Back can restore it. */
  from?: string | string[];
};

function firstValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

/** `?flag=1` — the shape the save redirect and the administrator's preview use. */
function isFlag(value: string | string[] | undefined): boolean {
  return firstValue(value) === '1';
}

function pageNumber(value: string | string[] | undefined): number {
  const parsed = Number.parseInt(firstValue(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/** One labelled entry of the header's summary line. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="text-zinc-900 dark:text-zinc-100">{children}</dd>
    </div>
  );
}

/**
 * A quote record: the quote as it was sent, and the history of how it got that way.
 *
 * The header carries the ways out of the record — edit the quote, print it, or go to the
 * account it belongs to — and the two tabs below split the quote itself (Overview) from
 * its edit history (Updates). The tab lives in the URL (`?tab=…`), so every view is a
 * shareable deep link and the back button works, exactly like the customer record.
 *
 * The record reads the same document the print route renders (`getQuoteDocument`), so the
 * two can never disagree about what a quote says. A quote marked for deletion is hidden
 * here like everywhere else, except from an administrator arriving with `?preview=1` from
 * /quotes/to-be-deleted: then it opens with a banner and no Edit button, because a quote
 * awaiting a decision cannot be changed.
 */
export default async function QuoteRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const query = await searchParams;

  const preview = isFlag(query.preview);
  await verifySession();
  const quote = await getQuoteDocument(id, { allowHidden: preview });
  if (!quote) notFound();

  const marked = quote.delete_requested_at !== null;
  const tab = quoteTabKey(query.tab);
  // The table this quote was opened from, filters and all. Validated, so the Back link
  // can only ever point back into one of this app's lists.
  const from = fromParam(query.from);

  // Only the open tab's rows are read; its total is the badge the strip shows either way.
  const activity =
    tab === 'updates' ? await getQuoteActivity(id, { page: pageNumber(query.activityPage) }) : null;
  const updateCount = activity ? activity.total : await countQuoteActivity(id);

  // What the Email window opens with. Read here rather than when the button is clicked, so the
  // window is a render and not a wait — and skipped for a quote marked for deletion, which cannot
  // be sent any more than it can be edited or printed.
  const mail = marked ? null : await getQuoteMailContext(quote.id);

  // Only the Overview shows them; the Updates tab must not pay for the read.
  let customFields: CustomFieldDefinition[] = [];
  let customValues: CustomFieldValues = {};
  if (activity === null) {
    [customFields, customValues] = await Promise.all([
      getActiveCustomFields('quote'),
      readCustomFieldValues('quote', quote.id),
    ]);
  }

  const content =
    activity === null ? (
      <QuoteOverviewTab quote={quote} customFields={customFields} customValues={customValues} />
    ) : (
      <QuoteUpdatesTab quoteId={quote.id} activity={activity} from={from} />
    );

  return (
    <div className="space-y-6">
      {isFlag(query.updated) ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
          <strong className="font-medium">Saved.</strong> The quote and its lines are stored, and
          every change is recorded on the{' '}
          <Link
            href={withFrom(`/quotes/${quote.id}?tab=updates`, from)}
            className="font-medium underline"
          >
            Updates tab
          </Link>
          .
        </p>
      ) : null}

      {isFlag(query.emailed) ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
          <strong className="font-medium">Sent.</strong> The quote went to the customer with its PDF
          attached, and a copy is filed with their{' '}
          <Link
            href={`/customers/${quote.customer.id}?tab=emails`}
            className="font-medium underline"
          >
            emails
          </Link>
          .
        </p>
      ) : null}

      {marked ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <strong className="font-medium">Marked for deletion.</strong>{' '}
          {quote.delete_requested_by_name ?? 'Someone'} asked for this quote to be deleted. While the
          request waits it is hidden from the quotes table, its customer&apos;s Quotes tab and its own
          printable document, and it cannot be edited.{' '}
          <Link href="/quotes/to-be-deleted" className="font-medium underline">
            Review the request
          </Link>
          .
        </div>
      ) : null}

      <div className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
          <div>
            <Link
              href={from || '/quotes'}
              className="text-sm text-zinc-600 underline dark:text-zinc-400"
            >
              ← {returnLabel(from) ?? 'Back to quotes'}
            </Link>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                {quote.quote_name}
              </h1>
              <QuoteNoBadge value={quote.quote_no} />
              <Pill tone={QUOTE_TONES[quote.status] ?? 'neutral'}>
                {STATUS_LABELS.get(quote.status) ?? quote.status}
              </Pill>
            </div>

            <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm">
              <Field label="Customer">
                <Link
                  href={`/customers/${quote.customer.id}`}
                  className="underline-offset-2 hover:underline"
                >
                  {quote.customer.name}
                </Link>
              </Field>
              <Field label="Quote date">{formatDate(quote.quote_date)}</Field>
              <Field label="Valid until">
                {quote.valid_until ? formatDate(quote.valid_until) : '—'}
              </Field>
              <Field label="Amount">{formatMoney(quote.amount, quote.currency)}</Field>
              <Field label="Type">{quote.quote_type?.name ?? 'No type'}</Field>
              <Field label="Raised by">{quote.owner?.name ?? '—'}</Field>
              <Field label="Created">{formatDateTime(quote.created_at)}</Field>
            </dl>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {marked ? null : (
              <Link
                href={withFrom(`/quotes/${quote.id}/edit`, from)}
                className="crm-primary-button rounded-lg px-3 py-1.5 text-sm font-semibold transition"
              >
                Edit quote
              </Link>
            )}
            {mail ? <EmailQuoteButton context={mail} /> : null}
            <Link
              href={`/quotes/${quote.id}/print${marked ? '?preview=1' : ''}`}
              className="crm-secondary-button rounded-lg border px-3 py-1.5 text-sm font-medium transition"
            >
              Print
            </Link>
            <Link
              href={`/customers/${quote.customer.id}`}
              className="crm-secondary-button rounded-lg border px-3 py-1.5 text-sm font-medium transition"
            >
              Customer
            </Link>
          </div>
        </div>

        <div className="mt-4">
          <QuoteTabs quoteId={quote.id} active={tab} counts={{ updates: updateCount }} from={from} />
        </div>
      </div>

      {content}
    </div>
  );
}
