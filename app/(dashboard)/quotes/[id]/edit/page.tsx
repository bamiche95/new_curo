import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { QuoteForm, type QuoteFormValues } from '@/components/quote-form';
import { verifySession } from '@/lib/auth/dal';
import { customFieldFormValues } from '@/lib/custom-fields';
import { getActiveCustomFields, readCustomFieldValues } from '@/lib/data/custom-fields';
import { getQuoteCustomerContext, getQuoteForEdit, getQuoteTypeOptions } from '@/lib/data/quotes';
import { fromParam, withFrom } from '@/lib/return-to';

export const metadata: Metadata = {
  title: 'Edit quote',
};

/**
 * The quote builder, opened on a quote that already exists.
 *
 * It is the same form `/quotes/new` renders — the same type-driven line table, the same
 * "Reset to template" links — because a save has to be able to change anything a create
 * could have chosen: the wording, the cells, even the account the quote belongs to.
 *
 * Saving lands back on the record page, which is where the change and its trail are
 * visible. A quote marked for deletion reads as missing here: it cannot be edited while an
 * administrator is deciding its fate.
 */
export default async function EditQuotePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const { id } = await params;
  const from = fromParam((await searchParams).from);
  const user = await verifySession();

  const quote = await getQuoteForEdit(id);
  if (!quote) notFound();

  // The contacts and site address the pickers open with come from the same read the create
  // form uses, so both screens resolve an account in exactly the same way.
  const [allTypes, context] = await Promise.all([
    getQuoteTypeOptions(),
    getQuoteCustomerContext(quote.customerId),
  ]);

  const customFields = await getActiveCustomFields('quote');
  const customValues = customFieldFormValues(
    customFields,
    await readCustomFieldValues('quote', quote.id)
  );

  // A type switched off since the quote was raised is still offered here, so the form opens
  // on the columns the document actually printed rather than on the generic fallback.
  const types =
    quote.type && !allTypes.some((entry) => entry.id === quote.type?.id)
      ? [...allTypes, quote.type]
      : allTypes;

  const values: QuoteFormValues = {
    quoteTypeId: quote.type?.id ?? '',
    contactId: quote.contactId ?? '',
    quoteName: quote.quoteName,
    amount: quote.amount,
    quoteDate: quote.quoteDate,
    validUntil: quote.validUntil,
    status: quote.status,
    text: {
      documentHeading: quote.documentHeading ?? undefined,
      greeting: quote.greeting ?? undefined,
      siteAddress: quote.siteAddress ?? '',
      mainBody: quote.mainBody ?? undefined,
      notes: quote.notes ?? undefined,
      termsConditions: quote.termsConditions ?? undefined,
    },
    lines: quote.lines,
  };

  const owner = {
    name: quote.owner?.name ?? user.name,
    email: quote.owner?.email ?? user.email,
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 pb-10">
      <div>
        <Link
          href={withFrom(`/quotes/${quote.id}`, from)}
          className="text-sm text-zinc-600 underline dark:text-zinc-400"
        >
          ← Back to {quote.quote_no ?? quote.quoteName}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Edit quote
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          {quote.quote_no ? `Quote ${quote.quote_no} keeps its number. ` : ''}
          Only what is changed is recorded: one line per field on this quote&apos;s Updates tab, and a
          summary on {quote.customerName}&apos;s.
        </p>
      </div>

      <QuoteForm
        mode="edit"
        quoteId={quote.id}
        quoteNo={quote.quote_no}
        customer={{
          id: quote.customerId,
          name: quote.customerName,
          account_no: quote.customerAccountNo,
        }}
        context={context}
        types={types}
        owner={owner}
        values={values}
        customFields={customFields}
        customValues={customValues}
        from={from}
      />
    </div>
  );
}
