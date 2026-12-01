/**
 * Calendar days, as plain strings.
 *
 * A whole event is a day: "the site visit is on the 14th" does not move because the
 * browser is in another timezone, and it must not become the 13th because a `Date` was
 * pushed through `toISOString()`. So a day is handled as `YYYY-MM-DD` from end to end, and
 * the two places that touch a `Date` do it through local getters — exactly the rule
 * `lib/document-expiry.ts` follows for a document's hour.
 *
 * Free of imports, so the grid, the dialogs and the server actions all read days the same
 * way. The one value that decides "today" is the server's `CURDATE()` (see
 * `lib/data/calendar.ts`), never the browser's clock: a reminder that fires a day early
 * because somebody's laptop is set to Tokyo is worse than no reminder at all.
 */

/** `2026-03-14` — the one shape a day is written in. */
export type DayKey = string;

/** `2026-03` — the one shape a month is written in. */
export type MonthKey = string;

const pad = (value: number): string => String(value).padStart(2, '0');

/** Days in a month, accounting for leap years (`month` is 1-based). */
function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/** Matches `YYYY-MM-DD` and nothing else. */
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A day from a DATE column, a `Date`, or a value already shaped like a day.
 *
 * mysql2 hands a DATE back as a `Date` at local midnight, and a statement that formats one
 * hands back `YYYY-MM-DD` text. Both are read here, and anything else is `null` rather than
 * a guess — a malformed row should disappear from the grid, not sit on the 1st of January.
 */
export function dayKeyOf(value: Date | string | null | undefined): DayKey | null {
  if (!value) return null;

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }

  const text = value.trim();
  // `DATE_FORMAT` already gives the shape; a bare timestamp keeps its first ten characters.
  const head = text.slice(0, 10);
  return DAY_PATTERN.test(head) ? head : null;
}

/**
 * A typed or linked day, checked against the calendar before it is trusted.
 *
 * The shape is tested first and the date second, so `2026-02-31` is refused instead of
 * silently rolling into March — the same order `parseDateTimeInput` uses for a document's
 * expiry.
 */
export function parseDayKey(text: string | null | undefined): DayKey | null {
  const trimmed = String(text ?? '').trim().slice(0, 10);
  const match = DAY_PATTERN.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;

  return trimmed;
}

/** A day as the local `Date` it names, at midnight. */
function dateOf(key: DayKey): Date {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/** One day on from `key`, or `count` days on (negative moves back). */
export function addDays(key: DayKey, count: number): DayKey {
  const date = dateOf(key);
  date.setDate(date.getDate() + count);
  return dayKeyOf(date) as DayKey;
}

/**
 * Whole days from `from` to `to` — negative when `to` is in the past.
 *
 * Both days are reduced to UTC midnight before subtracting, so a month with a clock change
 * in it is 30 days long rather than 30 days and an hour rounded down to 29, which is what
 * a subtraction of two local dates would give.
 */
export function daysBetween(from: DayKey, to: DayKey): number {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const [toYear, toMonth, toDay] = to.split('-').map(Number);
  const a = Date.UTC(fromYear, fromMonth - 1, fromDay);
  const b = Date.UTC(toYear, toMonth - 1, toDay);
  return Math.round((b - a) / 86_400_000);
}

/** The month a day belongs to (`2026-03-14` → `2026-03`). */
export function monthOf(key: DayKey): MonthKey {
  return key.slice(0, 7);
}

/** The first day of a month. */
export function firstDayOf(month: MonthKey): DayKey {
  return `${month}-01`;
}

/** A month moved by `count` months, so December → January changes the year. */
export function addMonths(month: MonthKey, count: number): MonthKey {
  const [year, monthNumber] = month.split('-').map(Number);
  const shifted = new Date(year, monthNumber - 1 + count, 1);
  return `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}`;
}

/** A month as a heading: `March 2026`. */
export function monthLabel(month: MonthKey): string {
  const [year, monthNumber] = month.split('-').map(Number);
  if (!year || !monthNumber) return month;
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(
    new Date(year, monthNumber - 1, 1)
  );
}

/** A day as `Sat 14 Mar` — the label a day heading and a reminder line both use. */
export function dayLabel(key: DayKey): string {
  const date = dateOf(key);
  if (Number.isNaN(date.getTime())) return key;
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
  }).format(date);
}

/** `Today`, `Tomorrow`, `Yesterday`, or the day's own label — the short form, for a chip. */
export function relativeDayLabel(key: DayKey, today: DayKey): string {
  const difference = daysBetween(today, key);
  if (difference === 0) return 'Today';
  if (difference === 1) return 'Tomorrow';
  if (difference === -1) return 'Yesterday';
  return dayLabel(key);
}

/** The heading a day's list shows, with the distance where it helps. */
export function dayHeading(key: DayKey, today: DayKey): string {
  const difference = daysBetween(today, key);
  if (difference === 0) return `Today · ${dayLabel(key)}`;
  if (difference === 1) return `Tomorrow · ${dayLabel(key)}`;
  return dayLabel(key);
}

/** The seven weekday initials the grid is headed with, Monday first. */
export const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/**
 * The six weeks a month grid draws, Monday first.
 *
 * Six rows of seven days, always: a month can need five, but a grid that changes height as
 * months change makes the page jump. The leading and trailing days belong to the months
 * either side and are drawn faded, which is how a calendar reads.
 */
export function monthGrid(month: MonthKey): { start: DayKey; end: DayKey; days: DayKey[] } {
  const first = firstDayOf(month);
  // `getDay()` is Sunday-first; Monday-first means Sunday is the last slot, not the first.
  const offset = (dateOf(first).getDay() + 6) % 7;
  const start = addDays(first, -offset);
  const days = Array.from({ length: 42 }, (_, index) => addDays(start, index));

  return { start, end: days[days.length - 1], days };
}

/** True when `key` belongs to `month` — the test that fades a trailing day. */
export function isInMonth(key: DayKey, month: MonthKey): boolean {
  return key.startsWith(`${month}-`);
}

/** `09:30` from a TIME column (`09:30:00`), or `null` when the event has no time. */
export function timeLabel(value: string | null | undefined): string | null {
  const text = String(value ?? '').trim();
  const match = /^(\d{2}):(\d{2})/.exec(text);
  return match ? `${match[1]}:${match[2]}` : null;
}

/** How a reminder's lead reads: `30 days before`, `1 day before`. */
export function leadLabel(days: number): string {
  return `${days} day${days === 1 ? '' : 's'} before`;
}

/**
 * The leads an event may fire, furthest first — the order the form lists them in and the one
 * `calendar_event_reminders` is written in.
 *
 * It lives here, in a module with no imports, because both sides need it: the data layer
 * narrows a submitted form against it, and the form draws a checkbox per entry. A constant
 * duplicated on either side of the `'server-only'` line is a constant that will disagree.
 */
export const REMINDER_LEADS = [30, 14, 2, 1] as const;
