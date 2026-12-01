import type { Metadata } from 'next';

import { CalendarView } from '@/components/calendar/calendar-view';
import { verifySession } from '@/lib/auth/dal';
import {
  firstDayOf,
  isInMonth,
  monthGrid,
  monthOf,
  parseDayKey,
  type DayKey,
  type MonthKey,
} from '@/lib/calendar-days';
import { listCalendarColleagues, listCalendarEvents, serverToday } from '@/lib/data/calendar';

export const metadata: Metadata = {
  title: 'Calendar',
};

/** `2026-03` from the URL, or `null` for anything else. */
function parseMonth(value: string | undefined): MonthKey | null {
  const match = /^(\d{4})-(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;

  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;

  return `${match[1]}-${match[2]}`;
}

/**
 * The day whose list is open.
 *
 * A `?day=` outside the month on screen is not a link anybody meant to follow — `?month=` and
 * `?day=` are always written together — so it is ignored rather than allowed to paint a day
 * list under a month it is not part of. Otherwise: today when today is in the month, and the
 * 1st when it is not, which is what a fresh month should open on.
 */
function chosenDay(value: string | undefined, month: MonthKey, today: DayKey): DayKey {
  const day = parseDayKey(value);
  if (day && isInMonth(day, month)) return day;

  return isInMonth(today, month) ? today : firstDayOf(month);
}

/**
 * The calendar: a month at a time, with the chosen day's events beside it.
 *
 * The page is a Server Component and stays one — `CalendarView` owns the dialogs and the day
 * selection, and takes a plain list of events. Everything that decides *what* is shown is here
 * or in the query: the month (`?month=`, defaulting to the server's own), the day (`?day=`),
 * and the six weeks the grid draws, which is a wider range than the month precisely so the
 * faded days either side are not empty.
 *
 * An event is private to whoever added it — this page shows the reader their own and the ones
 * shared with them, plus every event if they are an administrator — so `listCalendarEvents`
 * answers a different question for each person who opens it. The colleagues the form offers to
 * share with are loaded here rather than by an action, because they are the same list for the
 * whole screen and the form is a dialog over it.
 *
 * "Today" is `CURDATE()` on the server and is passed down, so the ring on the grid, every
 * "Today"/"Tomorrow" heading and the reminders all agree, whatever the browser's clock says.
 */
export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await verifySession();

  const params = await searchParams;
  const today = await serverToday();
  const month = parseMonth(typeof params.month === 'string' ? params.month : undefined) ?? monthOf(today);
  const day = chosenDay(typeof params.day === 'string' ? params.day : undefined, month, today);
  const grid = monthGrid(month);

  const events = await listCalendarEvents(grid.start, grid.end);
  const colleagues = await listCalendarColleagues();

  return (
    <CalendarView month={month} day={day} today={today} events={events} colleagues={colleagues} />
  );
}
