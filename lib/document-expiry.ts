/**
 * A document's expiry, in the two shapes it lives in: the wall-clock value MySQL
 * keeps in `documents.document_expiry_date`, and the string a `datetime-local`
 * input understands.
 *
 * Everything here is deliberately local time. An expiry is a moment on the office
 * clock ("this certificate runs out at 16:30 on the 14th"), so the value goes in as
 * typed, comes out as typed, and is compared with the browser's own clock. Nothing in
 * this module calls `toISOString()`: that would shift the value by the machine's UTC
 * offset twice, and a document would start expiring an hour or two early.
 *
 * Free of imports so both the form and the server can use it.
 */

const pad = (value: number): string => String(value).padStart(2, '0');

/** Days in a month, accounting for leap years. */
function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/**
 * A stored value as `YYYY-MM-DDThh:mm` — exactly what `datetime-local` wants.
 *
 * `''` covers both "no expiry" and "unreadable value": the field then opens empty,
 * which is what the reader would have to type anyway.
 */
export function toDateTimeInput(value: Date | string | null | undefined): string {
  if (!value) return '';

  if (typeof value === 'string') {
    // mysql2 hands back Date objects, but a string would arrive as
    // `YYYY-MM-DD HH:mm:ss`; keep the first sixteen characters either way.
    const text = value.trim().replace(' ', 'T');
    const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(text);
    if (!match) return '';
    return `${match[1]}T${match[2] ?? '00:00'}`;
  }

  if (Number.isNaN(value.getTime())) return '';

  return (
    `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}` +
    `T${pad(value.getHours())}:${pad(value.getMinutes())}`
  );
}

/**
 * A `datetime-local` value as the `YYYY-MM-DD HH:mm:ss` a DATETIME column stores, or
 * `null` when it is empty or not a real moment.
 *
 * The shape is checked before the date is built, so `2026-02-31T10:00` is refused
 * instead of silently rolling over into March. Browsers submit `YYYY-MM-DDTHH:mm`
 * (and `…:ss` when the field was scripted), so both are accepted.
 */
export function parseDateTimeInput(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = secondText === undefined ? 0 : Number(secondText);

  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  return `${yearText}-${monthText}-${dayText} ${hourText}:${minuteText}:${pad(second)}`;
}

/** How an expiry reads at a glance. */
export type ExpiryState = {
  /** `none` = does not expire, `danger` = past, `warning` = inside the next 30 days. */
  tone: 'none' | 'danger' | 'warning' | 'neutral';
  /** "in 2 days 4 hrs", "3 hrs ago", "never" — hours matter, so they are never rounded away. */
  remaining: string;
  expired: boolean;
};

/*
 * How many days either side of an expiry read as expiring soon.
 *
 * One constant, four readers: the pill's amber tone, the dashboard counters, the blocking
 * reminder and the Expiring documents report preset all ask the same question, so they ask it
 * with the same number. Change it here and every screen changes with it.
 */

export const EXPIRY_SOON_DAYS = 30;

/** The same window in milliseconds, which is what a clock comparison needs. */
const SOON_MS = EXPIRY_SOON_DAYS * 86_400_000;

/**
 * The remaining time in words, with the hour precision the database now keeps.
 *
 * Two units at most: "in 2 days 4 hrs" is useful, "in 2 days 4 hrs 12 min" is noise.
 */
function remainingLabel(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 1) return 'less than a minute';

  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const remainder = minutes % 60;

  const plural = (value: number, unit: string) => `${value} ${unit}${value === 1 ? '' : 's'}`;

  if (days >= 1) return hours > 0 ? `${plural(days, 'day')} ${plural(hours, 'hr')}` : plural(days, 'day');
  if (hours >= 1) return remainder > 0 ? `${plural(hours, 'hr')} ${remainder} min` : plural(hours, 'hr');
  return `${remainder} min`;
}

/**
 * Where an expiry stands right now.
 *
 * `now` is injectable so the call is deterministic in tests; every screen passes the
 * real clock. A value that is not a date at all reads as "no expiry" rather than as
 * expired, so a malformed row cannot paint the whole table red.
 */
export function expiryState(
  value: Date | string | null | undefined,
  now: Date = new Date()
): ExpiryState {
  if (!value) return { tone: 'none', remaining: 'never', expired: false };

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return { tone: 'none', remaining: 'never', expired: false };

  const difference = date.getTime() - now.getTime();

  if (difference < 0) {
    return { tone: 'danger', remaining: `${remainingLabel(-difference)} ago`, expired: true };
  }

  return {
    tone: difference <= SOON_MS ? 'warning' : 'neutral',
    remaining: `in ${remainingLabel(difference)}`,
    expired: false,
  };
}
