import Link from 'next/link';
import type { ReactNode } from 'react';

import { EmptyRow, SectionCard } from '@/components/customer-detail/section';
import { CustomFieldValues } from '@/components/custom-fields/custom-field-values';
import type { CustomFieldDefinition, CustomFieldValues as CustomFieldValueMap } from '@/lib/custom-fields';
import { quoteCellText, quoteColumnHeading, quoteGreeting, quoteLayoutFromRow } from '@/lib/quote-layout';
import type { QuoteDocument } from '@/lib/data/types';

/** One labelled row of the record's read-only lists. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="w-28 shrink-0 text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="min-w-0 text-zinc-900 dark:text-zinc-100">{children}</dd>
    </div>
  );
}

/** What a field says when the document would print nothing at all for it. */
function NotPrinted() {
  return <span className="text-xs text-zinc-400 dark:text-zinc-600">Not printed</span>;
}

/** One stored text block, read the way the document reads it. */
function Wording({ label, value }: { label: string; value: string }) {
  const text = value.trim();
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="mt-1 whitespace-pre-line text-zinc-700 dark:text-zinc-200">
        {text === '' ? <NotPrinted /> : text}
      </dd>
    </div>
  );
}

/**
 * A quote record's Overview: who it is for, the lines it prints, the wording it was sent
 * with, and the way to the document itself.
 *
 * Every word comes off the quote row rather than the templates, because that is exactly
 * what the document prints: a quote keeps the words it was sent with, whatever its type's
 * template says today. A text block stored empty shows the template fallback the document
 * would print in its place.
 */
export function QuoteOverviewTab({
  quote,
  customFields = [],
  customValues = {},
}: {
  quote: QuoteDocument;
  /** The administrator-defined quote fields, and this quote's values for them. */
  customFields?: CustomFieldDefinition[];
  customValues?: CustomFieldValueMap;
}) {
  const layout = quoteLayoutFromRow(quote.quote_type ?? { code: null, name: null });
  const siteAddress = (quote.site_address ?? '').trim();
  // A quote marked for deletion only opens for an administrator previewing it, which is
  // the same `?preview=1` that got them to this record in the first place.
  const printHref = `/quotes/${quote.id}/print${quote.delete_requested_at ? '?preview=1' : ''}`;

  return (
    <div className="space-y-4">
      <SectionCard title="For">
        <dl className="space-y-2 px-5 py-4 text-sm">
          <Field label="Attention">
            {quote.contact ? (
              <>
                <Link
                  href={`/contacts/${quote.contact.id}`}
                  className="underline-offset-2 hover:underline"
                >
                  {quote.contact.name}
                </Link>
                {quote.contact.email ? (
                  <span className="text-zinc-500 dark:text-zinc-400"> · {quote.contact.email}</span>
                ) : null}
              </>
            ) : (
              <span className="text-xs text-zinc-400 dark:text-zinc-600">
                Addressed to the account
              </span>
            )}
          </Field>

          <Field label="Customer">
            <Link
              href={`/customers/${quote.customer.id}`}
              className="underline-offset-2 hover:underline"
            >
              {quote.customer.name}
            </Link>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {' '}
              · Account #{quote.customer.account_no}
            </span>
          </Field>

          <Field label="Site address">{siteAddress === '' ? <NotPrinted /> : siteAddress}</Field>
        </dl>
      </SectionCard>

      <SectionCard title="Lines" count={quote.lines.length}>
        {quote.lines.length === 0 ? (
          <EmptyRow>This quote has no lines.</EmptyRow>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-zinc-50 text-left text-xs font-medium uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                <tr>
                  {layout.columns.map((column) => (
                    <th
                      key={column.key}
                      scope="col"
                      style={{ width: column.width }}
                      className="border-b border-zinc-200 px-3 py-2 dark:border-zinc-800"
                    >
                      {quoteColumnHeading(column)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {quote.lines.map((line) => (
                  <tr key={line.line_no}>
                    {layout.columns.map((column) => (
                      <td
                        key={column.key}
                        className="whitespace-pre-line px-3 py-3 align-top text-zinc-700 dark:text-zinc-300"
                      >
                        {quoteCellText(line, column) || <NotPrinted />}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="px-5 py-3 text-xs text-zinc-500 dark:text-zinc-400">
          The columns are the ones {quote.quote_type?.name ?? 'the generic layout'} prints. The
          document prints these cells exactly as they are stored.
        </p>
      </SectionCard>

      <SectionCard title="Wording">
        <dl className="space-y-4 px-5 py-4 text-sm">
          <Wording label="Document heading" value={quote.document_heading ?? layout.heading} />
          <Wording
            label="Opening line"
            value={quote.greeting ?? quoteGreeting(quote.contact?.first_name ?? null)}
          />
          <Wording label="Introduction" value={quote.main_body ?? layout.body} />
          <Wording label="Note under the table" value={quote.notes ?? ''} />
          <Wording label="Terms & conditions" value={quote.terms_conditions ?? layout.terms} />
        </dl>
      </SectionCard>

      {customFields.length > 0 ? (
        <SectionCard title="Additional details">
          <div className="px-5 py-4">
            <CustomFieldValues fields={customFields} values={customValues} />
          </div>
        </SectionCard>
      ) : null}

      <SectionCard title="Document">
        <div className="flex flex-wrap items-center gap-3 px-5 py-4">
          <Link
            href={printHref}
            className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition"
          >
            Open the printable document
          </Link>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            The document prints the stored words and cells, so a reprint always matches the quote
            that was sent. Printing or saving as PDF uses the browser&apos;s own dialog.
          </p>
        </div>
      </SectionCard>
    </div>
  );
}
