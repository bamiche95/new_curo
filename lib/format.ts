/** Small formatting helpers shared by the server-rendered views. */

const dateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const numberFormatter = new Intl.NumberFormat('en-GB');

export function formatDateTime(value: Date | string | null | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return dateTimeFormatter.format(date);
}

/**
 * For DATE-only columns (`quote_date`, `valid_until`). A document's expiry carries an
 * hour, so it is rendered through `lib/document-expiry.ts` and `formatDateTime` instead.
 */
export function formatDate(value: Date | string | null | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return dateFormatter.format(date);
}

export function formatNumber(value: number): string {
  return numberFormatter.format(value);
}

/**
 * A person's two name columns read as one — `Peter Iteka`, or just `Peter` when no surname has been
 * written.
 *
 * `users.name` is stored from this on every save (`lib/data/users.ts`), so the screens that show a
 * person in a single cell — a customer's owner, a quote's author, the assignment picklists — keep
 * reading one column and can never disagree with the two halves. The email signature prints the
 * same join (`lib/mail-signature.ts`), which is how `{{name}}` became "first last".
 */
export function fullName(
  firstName: string | null | undefined,
  lastName: string | null | undefined
): string {
  return [firstName, lastName]
    .map((part) => String(part ?? '').trim())
    .filter((part) => part !== '')
    .join(' ');
}

/** DECIMAL columns arrive from mysql2 as strings; render them as money. */
export function formatMoney(value: string | number | null | undefined, currency = 'GBP'): string {
  if (value === null || value === undefined || value === '') return '—';
  const amount = typeof value === 'number' ? value : Number(value);
  if (Number.isNaN(amount)) return '—';
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amount);
}

/** Uploaded file sizes, e.g. `12 KB`. */
export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

