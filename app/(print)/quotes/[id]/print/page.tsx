import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { QuoteDocument } from '@/components/quote-document';
import { QuotePrintToolbar } from '@/components/quote-print-toolbar';
import { getQuoteDocument } from '@/lib/data/quotes';

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/**
 * The document's title, which is also the filename the browser suggests when the page
 * is saved as a PDF — so it carries the quote number and the customer.
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const quote = await getQuoteDocument(id);
  if (!quote) return { title: 'Quote' };

  return {
    title: `${quote.quote_no ?? 'Quote'} ${quote.customer.name}`,
    description: `Quote ${quote.quote_no ?? ''} for ${quote.customer.name}.`,
  };
}

/**
 * One quote as it prints.
 *
 * The document is rendered from the quote's own stored words and cells, so a
 * reprinted quote always matches the one that was sent. `?created=1` — the flag the
 * create action redirects with — only adds a "saved" line to the toolbar.
 *
 * A quote marked for deletion is hidden here like everywhere else, so its document
 * 404s — except for an administrator arriving from /quotes/to-be-deleted with
 * `?preview=1`, which `getQuoteDocument` only honours for an administrator.
 */
export default async function QuotePrintPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const query = await searchParams;

  const preview = (Array.isArray(query.preview) ? query.preview[0] : query.preview) === '1';
  const quote = await getQuoteDocument(id, { allowHidden: preview });
  if (!quote) notFound();

  const created = (Array.isArray(query.created) ? query.created[0] : query.created) === '1';

  return (
    <div className="mx-auto w-full max-w-[210mm] px-4 print:max-w-none print:px-0">
      <QuotePrintToolbar
        quoteId={quote.id}
        quoteNo={quote.quote_no}
        customerId={quote.customer.id}
        created={created}
      />
      <QuoteDocument quote={quote} />
    </div>
  );
}
