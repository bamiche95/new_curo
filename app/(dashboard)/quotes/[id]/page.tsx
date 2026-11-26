import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  Building2,
  CalendarClock,
  CalendarDays,
  CircleCheck,
  Clock3,
  FileText,
  Pencil,
  Printer,
  TriangleAlert,
  UserRound,
} from 'lucide-react';

import { Pill, QuoteNoBadge } from '@/components/badges';
import { EmailQuoteButton } from '@/components/quote-detail/email-quote-dialog';
import { QuoteOverviewTab } from '@/components/quote-detail/overview-tab';
import { QuoteTabs, quoteTabKey } from '@/components/quote-detail/tabs';
import { QuoteUpdatesTab } from '@/components/quote-detail/updates-tab';
import {
  RecordAvatar,
  RecordBackLink,
  RecordHeader,
  RecordMeta,
  RecordMetaItem,
} from '@/components/record-page/record-header';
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
    <div className="crm-record mx-auto w-full max-w-[1440px] space-y-5">
      {isFlag(query.updated) ? (
        <div className="flex items-start gap-3 rounded-2xl border border-[#cfe3d3] bg-[#eef6ef] px-4 py-3 text-sm text-[#2f5c37]">
          <CircleCheck
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-[#4d8a5a]"
            size={17}
            strokeWidth={2}
          />
          <p>
            <strong className="font-semibold">Saved.</strong> The quote and its lines are stored,
            and every change is recorded on the{' '}
            <Link
              href={withFrom(`/quotes/${quote.id}?tab=updates`, from)}
              className="crm-record-link font-medium"
            >
              Updates tab
            </Link>
            .
          </p>
        </div>
      ) : null}

      {isFlag(query.emailed) ? (
        <div className="flex items-start gap-3 rounded-2xl border border-[#cfe3d3] bg-[#eef6ef] px-4 py-3 text-sm text-[#2f5c37]">
          <CircleCheck
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-[#4d8a5a]"
            size={17}
            strokeWidth={2}
          />
          <p>
            <strong className="font-semibold">Sent.</strong> The quote went to the customer with
            its PDF attached, and a copy is filed with their{' '}
            <Link
              href={`/customers/${quote.customer.id}?tab=emails`}
              className="crm-record-link font-medium"
            >
              emails
            </Link>
            .
          </p>
        </div>
      ) : null}

      {marked ? (
        <div className="flex items-start gap-3 rounded-2xl border border-[#f0d9b5] bg-[#fdf6e7] px-4 py-3 text-sm text-[#7a4b12]">
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-[#b57a2a]"
            size={17}
            strokeWidth={2}
          />
          <p>
            <strong className="font-semibold">Marked for deletion.</strong>{' '}
            {quote.delete_requested_by_name ?? 'Someone'} asked for this quote to be deleted. While
            the request waits it is hidden from the quotes table, its customer&apos;s Quotes tab and
            its own printable document, and it cannot be edited.{' '}
            <Link
              href="/quotes/to-be-deleted"
              className="crm-record-link font-medium"
            >
              Review the request
            </Link>
            .
          </p>
        </div>
      ) : null}

      <RecordBackLink href={from || '/quotes'} label={returnLabel(from) ?? 'Back to quotes'} />

      <RecordHeader
        eyebrow={
          <>
            Quote · <QuoteNoBadge value={quote.quote_no} />
          </>
        }
        title={quote.quote_name}
        avatar={<RecordAvatar icon={<FileText aria-hidden="true" size={26} strokeWidth={1.7} />} />}
        actions={
          <div className="flex flex-col gap-3">
            <div className="text-left sm:text-right">
              <p className="text-[10px] font-semibold tracking-[0.14em] text-[#7d6c58] uppercase">
                Quote total
              </p>
              <p className="mt-1 text-[1.75rem] leading-none font-semibold tracking-tight text-[#2f2822] tabular-nums">
                {formatMoney(quote.amount, quote.currency)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              {marked ? null : (
                <Link
                  href={withFrom(`/quotes/${quote.id}/edit`, from)}
                  className="crm-record-primary inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-sm font-semibold transition"
                >
                  <Pencil aria-hidden="true" size={15} strokeWidth={2} />
                  Edit quote
                </Link>
              )}
              {mail ? <EmailQuoteButton context={mail} /> : null}
              <Link
                href={`/quotes/${quote.id}/print${marked ? '?preview=1' : ''}`}
                className="crm-record-secondary inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-medium transition"
              >
                <Printer aria-hidden="true" size={15} strokeWidth={1.9} />
                Print
              </Link>
              <Link
                href={`/customers/${quote.customer.id}`}
                className="crm-record-secondary inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-medium transition"
              >
                <Building2 aria-hidden="true" size={15} strokeWidth={1.9} />
                Customer
              </Link>
            </div>
          </div>
        }
        badges={
          <Pill tone={QUOTE_TONES[quote.status] ?? 'neutral'}>
            {STATUS_LABELS.get(quote.status) ?? quote.status}
          </Pill>
        }
        meta={
          <RecordMeta>
            <RecordMetaItem icon={<Building2 size={15} strokeWidth={1.8} />} label="Customer">
              <Link
                href={`/customers/${quote.customer.id}`}
                className="crm-record-link"
              >
                {quote.customer.name}
              </Link>
            </RecordMetaItem>
            <RecordMetaItem icon={<CalendarDays size={15} strokeWidth={1.8} />} label="Quote date">
              {formatDate(quote.quote_date)}
            </RecordMetaItem>
            <RecordMetaItem icon={<CalendarClock size={15} strokeWidth={1.8} />} label="Valid until">
              {quote.valid_until ? formatDate(quote.valid_until) : '—'}
            </RecordMetaItem>
            <RecordMetaItem icon={<FileText size={15} strokeWidth={1.8} />} label="Type">
              {quote.quote_type?.name ?? 'No type'}
            </RecordMetaItem>
            <RecordMetaItem icon={<UserRound size={15} strokeWidth={1.8} />} label="Raised by">
              {quote.owner?.name ?? '—'}
            </RecordMetaItem>
            <RecordMetaItem icon={<Clock3 size={15} strokeWidth={1.8} />} label="Created">
              {formatDateTime(quote.created_at)}
            </RecordMetaItem>
          </RecordMeta>
        }
        footer={
          <div className="border-t border-[#efe4d6] p-3 sm:px-4">
            <QuoteTabs quoteId={quote.id} active={tab} counts={{ updates: updateCount }} from={from} />
          </div>
        }
      />

      {content}
    </div>
  );
}

