import { RecordTabs, recordTabKey } from '@/components/record-tabs';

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

/** The quote record's tab strip: `?tab=…`, so every tab is a shareable deep link. */
export function QuoteTabs({
  quoteId,
  active,
  counts,
}: {
  quoteId: string;
  active: QuoteTabKey;
  counts: Partial<Record<QuoteTabKey, number>>;
}) {
  return (
    <RecordTabs
      ariaLabel="Quote sections"
      tabs={QUOTE_TABS}
      active={active}
      counts={counts}
      hrefFor={(key) => `/quotes/${quoteId}?tab=${key}`}
    />
  );
}
