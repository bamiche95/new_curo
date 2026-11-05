import { Pill } from '@/components/badges';
import { expiryState } from '@/lib/document-expiry';
import { formatDateTime } from '@/lib/format';

/**
 * A document's expiry, in words rather than a bare date.
 *
 * Hours are the point: `document_expiry_date` is a DATETIME now, so "in 2 days 4 hrs" and
 * "3 hrs ago" are honest statements, while the same day would have read as one value.
 * Tones follow the rest of the app — red once it has passed, amber inside thirty days,
 * grey otherwise — and the full timestamp is shown beside the pill on the record page.
 *
 * Deliberately separate from the customer tab's `ExpiryPill`, which quotes still use: a
 * quote's `valid_until` is a DATE, and rounding a day is right there.
 */
export function DocumentExpiryPill({
  date,
  detailed = false,
}: {
  date: Date | null;
  /** Also print the exact moment, for the record page. */
  detailed?: boolean;
}) {
  const state = expiryState(date);

  if (state.tone === 'none') {
    return <span className="text-xs text-zinc-500 dark:text-zinc-400">Never expires</span>;
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Pill tone={state.tone}>{state.remaining}</Pill>
      {detailed ? (
        <span className="text-xs text-zinc-500 dark:text-zinc-400">{formatDateTime(date)}</span>
      ) : null}
    </span>
  );
}
