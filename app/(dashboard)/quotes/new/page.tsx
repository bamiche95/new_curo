import type { Metadata } from 'next';

import { QuoteForm } from '@/components/quote-form';
import { verifySession } from '@/lib/auth/dal';
import { customFieldInitialFormValues } from '@/lib/custom-fields';
import { getActiveCustomFields } from '@/lib/data/custom-fields';
import { getQuoteCustomerContext, getQuoteTypeOptions, nextQuoteNo } from '@/lib/data/quotes';

export const metadata: Metadata = {
  title: 'New quote',
};

/**
 * `yyyy-mm-dd` in the server's own timezone, which is what a `<input type="date">`
 * takes. Built by hand rather than with `toISOString`, which would shift the day.
 */
function isoDate(value: Date): string {
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
}

/** How long the quotes stay valid — the 30 days the legacy documents promise. */
const VALID_DAYS = 30;

/**
 * The quote builder.
 *
 * The type's layout is resolved on the server (see `lib/quote-layout.ts`), so the
 * form opens on the right table and the right wording, and the document is printed
 * from the same registry. Arriving with `?customer=<id>` — which the customer's
 * Quotes tab links with — resolves the account up front, so the picker, the
 * contacts and the site address are already filled in.
 */
export default async function NewQuotePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const user = await verifySession();

  const params = await searchParams;
  const requested = Array.isArray(params.customer) ? params.customer[0] : params.customer;

  const [types, nextNo, context] = await Promise.all([
    getQuoteTypeOptions(),
    nextQuoteNo(),
    requested ? getQuoteCustomerContext(requested) : Promise.resolve(null),
  ]);
  const customFields = await getActiveCustomFields('quote');

  const today = new Date();
  const validUntil = new Date(today.getTime() + VALID_DAYS * 86_400_000);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 pb-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          New quote
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Pick the customer, the contact and the quote type. The type decides which columns the table
          prints and which wording the document starts from — every block stays editable.
        </p>
        {nextNo ? (
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            This quote will be numbered {nextNo} when it is saved. Saving opens its printable document.
          </p>
        ) : null}
      </div>

      <QuoteForm
        customer={context?.customer ?? null}
        context={context}
        types={types}
        owner={{ name: user.name, email: user.email }}
        nextQuoteNo={nextNo}
        today={isoDate(today)}
        validFor={isoDate(validUntil)}
        customFields={customFields}
        customValues={customFieldInitialFormValues(customFields)}
      />
    </div>
  );
}
