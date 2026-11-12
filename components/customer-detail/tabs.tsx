import { RecordTabs, recordTabKey } from '@/components/record-tabs';
import { withFrom } from '@/lib/return-to';

/** The eight tabs of a customer record, in display order. */
export const CUSTOMER_TABS = [
  { key: 'details', label: 'Details' },
  { key: 'contacts', label: 'Contacts' },
  { key: 'emails', label: 'Emails' },
  { key: 'quotes', label: 'Quotes' },
  { key: 'jobs', label: 'Jobs' },
  { key: 'updates', label: 'Updates' },
  { key: 'campaigns', label: 'Campaigns' },
  { key: 'comments', label: 'Comments' },
  { key: 'documents', label: 'Documents' },
] as const;

export type CustomerTabKey = (typeof CUSTOMER_TABS)[number]['key'];

/** Anything unrecognised falls back to the first tab. */
export function tabKey(value: string | string[] | undefined): CustomerTabKey {
  return recordTabKey(CUSTOMER_TABS, value);
}

/**
 * The customer record's tab strip. The strip itself is the shared `RecordTabs`; this is
 * the customer's spelling of it, so the customer URL is written in exactly one place.
 *
 * `from` is the customers table this record was opened from, handed on to every tab
 * link so switching section never loses the way back (see `lib/return-to.ts`).
 */
export function CustomerTabs({
  customerId,
  active,
  counts,
  from = '',
}: {
  customerId: string;
  active: CustomerTabKey;
  counts: Partial<Record<CustomerTabKey, number>>;
  from?: string;
}) {
  return (
    <RecordTabs
      ariaLabel="Customer sections"
      tabs={CUSTOMER_TABS}
      active={active}
      counts={counts}
      hrefFor={(key) => withFrom(`/customers/${customerId}?tab=${key}`, from)}
    />
  );
}
