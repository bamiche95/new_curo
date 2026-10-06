import Image from 'next/image';

import {
  QUOTE_COMPANY,
  QUOTE_TERMS_HEADING,
  quoteCellText,
  quoteColumnHeading,
  quoteGreeting,
  quoteLayoutFromRow,
} from '@/lib/quote-layout';
import type { QuoteDocument as QuoteDocumentData } from '@/lib/data/types';

/**
 * `30-09-2026`, the date format the legacy documents print.
 *
 * mysql2 hands a DATE column back as a `Date` at UTC midnight, so the UTC accessors
 * are the ones that read the stored day (a local-time read would slip a day west of
 * Greenwich). A driver that returns text instead is handled by taking its first ten
 * characters.
 */
function dashedDate(value: Date | string | null | undefined): string {
  if (!value) return '';
  if (typeof value === 'string') {
    const [year, month, day] = value.slice(0, 10).split('-');
    return year && month && day ? `${day}-${month}-${year}` : value;
  }
  const day = String(value.getUTCDate()).padStart(2, '0');
  const month = String(value.getUTCMonth() + 1).padStart(2, '0');
  return `${day}-${month}-${value.getUTCFullYear()}`;
}

/** A text block's paragraphs: a blank line starts a new one, as in the templates. */
function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '');
}

/**
 * One quote, laid out as the legacy PDFs printed it and ready for the printer.
 *
 * Every word on the page comes off the quote row — the header text areas, the site
 * address, the lines with their cells and the Terms & Conditions — so a document can
 * always be reprinted exactly as it was sent, whatever the templates say today. Only
 * the letterhead (the logo, the strapline and the company details) is fixed.
 *
 * The printed columns come from the type's layout, which is why the same component
 * produces all three documents: `Bin size · Cost · Transport` for waste,
 * `Price PMT · Transport` for hazardous, `Bin size · Transport · Revenue PMT` for
 * metal. Every heading comes from `quoteColumnHeading`, so the two leading columns —
 * which the legacy PDFs left unlabelled — print `Item` and `Description` rather than an
 * empty cell.
 */
export function QuoteDocument({ quote }: { quote: QuoteDocumentData }) {
  const layout = quoteLayoutFromRow(quote.quote_type ?? { code: null, name: null });
  const heading = quote.document_heading?.trim() || layout.heading;

  const greeting = quote.greeting?.trim() || quoteGreeting(quote.contact?.first_name ?? null);
  const body = quote.main_body?.trim() || layout.body;
  const terms = quote.terms_conditions?.trim() || layout.terms;
  const notes = quote.notes?.trim() ?? '';
console.log('layout', layout);
  return (
    <article className="quote-document mx-auto w-full max-w-[210mm] bg-white px-10 py-8 text-[11px] leading-snug text-black shadow-sm print:max-w-none print:px-0 print:py-0 print:pb-32 print:shadow-none">
      
         <header>
        <div className="flex ">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-[20rem] flex-1">
              <Image
                src="/quote/logo.png"
                alt="Recycling Management"
                width={133}
                height={100}
                priority
                unoptimized
                className="h-16 w-auto"
              />
            </div>

            <div className="min-w-[20rem] flex-1">
              <Image
                src="/quote/letterhead.png"
                alt="Recycling Management"
                width={133}
                height={100}
                priority
                unoptimized
                className="h-16 w-auto"
              />
            </div>

          </div>
         
        </div>
          <p className="mt-1 text-[16px] uppercase text-green-800 justify-self-end font-bold  ">
            {QUOTE_COMPANY.strapline}
          </p>
      </header>
      <br className="my-4 border-t border-zinc-400" />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-[20rem] flex-1">
          

          <dl className="mt-4 space-y-0.5 text-[12px] text-bold">
            <HeaderRow label="Attention:" value={quote.contact?.name ?? ''} />
            <HeaderRow label="Customer Name:" value={quote.customer.name} />
            <HeaderRow label="Site address:" value={quote.site_address ?? ''} />
          </dl>
        </div>

        <div className="min-w-[20rem] flex-1 text-[12px]">
          <dl className="space-y-0.5">
            <HeaderRow label="From:" value={quote.owner?.name ?? ''} />
            <HeaderRow label="Email:" value={quote.owner?.email ?? ''} />
            <HeaderRow label="Quote No:" value={quote.quote_no ?? '—'} />
            <HeaderRow label="Date:" value={dashedDate(quote.quote_date)} />
          </dl>

         
        </div>
      </div>

      <p className="mt-6 text-[12px]">{greeting}</p>
      <p className="mt-2 text-[12px]">{body}</p>

      <h2 className="mt-5 text-[12px] font-bold">{heading}</h2>

      <table className="mt-2 w-full table-fixed border-collapse border border-zinc-400 text-[12px]">
        <colgroup>
          {layout.columns.map((column) => (
          
            <col key={column.key} style={{ width: column.width }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {layout.columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className="border border-emerald-800 bg-[#087f5b] px-1.5 py-1 text-left font-semibold text-white"
              >
                {quoteColumnHeading(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {quote.lines.length === 0 ? (
            <tr>
              <td
                colSpan={layout.columns.length}
                className="border border-zinc-300 px-1.5 py-2 text-zinc-500"
              >
                This quote has no lines.
              </td>
            </tr>
          ) : null}

          {quote.lines.map((line) => (
            <tr key={line.line_no} className="even:bg-[#f2faf6]">
              {layout.columns.map((column) => (
                <td
                  key={column.key}
                  className="whitespace-pre-line border border-zinc-300 px-1.5 py-1 align-top"
                >
                  {quoteCellText(line, column)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {notes === '' ? null : <p className="mt-3 text-[12px]">{notes}</p>}

      <h2 className="mt-4 text-[16px] font-bold">{QUOTE_TERMS_HEADING}</h2>
      <div className="mt-4 space-y-2 text-[12px] leading-snug ">
        {paragraphs(terms).map((paragraph) => (
          <p key={paragraph.slice(0, 40)}>{paragraph}</p>
        ))}
      </div>

      <footer className="mt-8 text-[12px] text-center border-t border-zinc-300 pt-2 text-[8px] text-zinc-700 print:fixed print:inset-x-0 print:bottom-0 print:mx-auto print:max-w-[190mm] print:bg-white">
           <p className="mt-1">
          {QUOTE_COMPANY.website} | {QUOTE_COMPANY.email} | Telephone Number: {QUOTE_COMPANY.phone}.
        </p>
        <p>Registered Address: {QUOTE_COMPANY.registeredAddress}</p>
        <p>
          Company Reg No. {QUOTE_COMPANY.companyNo} VAT No. {QUOTE_COMPANY.vatNo}
        </p>
        <Image
          src="/quote/accreditations.png"
          alt="HAS Accredited Contractor, ISO 14001, RHA, FORS, Environment Agency, Zero Waste to Landfill"
          width={1009}
          height={91}
          unoptimized
          className="h-10 w-auto justify-self-center print:h-10"
        />
     
      </footer>
    </article>
  );
}

/** One `Label:` line of the header. An empty value prints the label alone. */
function HeaderRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-1">
      <dt className="shrink-0 font-medium">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
}
