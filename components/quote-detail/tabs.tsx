import { RecordTabs, recordTabKey } from '@/components/record-tabs';
import { withFrom } from '@/lib/return-to';

/** The two tabs of a quote record, in display order. */
export const QUOTE_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'updates', label: 'Updates' },
] as const;

export type QuoteTabKey = (typeof QUOTE_TABS)[number]['key'];

/** Anything unrecognised falls back to Overview. */
export function quoteTabKey(value: string | string[] | undefined): QuoteTabKey {
  return recordTabKey(QUOTE_TABS, value);
}

/**
 * The quote record's tab strip: `?tab=…`, so every tab is a shareable deep link.
 *
 * `from` is the quotes table this quote was opened from, handed on to every tab link
 * so switching section never loses the way back (see `lib/return-to.ts`).
 */
export function QuoteTabs({
  quoteId,
  active,
  counts,
  from = '',
}: {
  quoteId: string;
  active: QuoteTabKey;
  counts: Partial<Record<QuoteTabKey, number>>;
  from?: string;
}) {
  return (
    <RecordTabs
      ariaLabel="Quote sections"
      tabs={QUOTE_TABS}
      active={active}
      counts={counts}
      hrefFor={(key) => withFrom(`/quotes/${quoteId}?tab=${key}`, from)}
    />
  );
}
