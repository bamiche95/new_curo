'use client';

/**
 * The app-wide reminder: one poll, one modal, one number for the sidebar.
 *
 * WHAT IT IS, AND IS NOT
 *
 * It polls `GET /api/calendar/reminders`; it holds no connection open and runs no timer on the
 * server. The data is day-grained — an appointment comes due on a day, not at an instant — so
 * five minutes is far finer than the thing being watched, and the poll also runs on every
 * navigation, on focus and on coming back to the tab, which is when a person is actually
 * looking.
 *
 * WHY ONE REQUEST FEEDS TWO PLACES
 *
 * The same answer fills the modal and the sidebar's **Calendar** badge. A second reader of the
 * endpoint would be a second chance for them to disagree, and a second request every five
 * minutes for a number already in hand.
 *
 * DISMISSING IS NOT ANSWERING
 *
 * The ✕, Escape and a backdrop click mean "not now". That is remembered per browser session
 * (`sessionStorage`), keyed by the server's day and by the ids actually shown, so the screen is
 * not re-blocked on the next navigation — while an appointment that comes due later in the same
 * day still asks, and everything asks again tomorrow. Nothing is written to the database on
 * close: only Acknowledge and Snooze are answers.
 *
 * COUNTED IS NOT ALWAYS INTERRUPTED
 *
 * The badge and the modal read one list but do not read it the same way. An appointment this
 * person added *today* is in the count — it is genuinely outstanding, and a freshly written
 * meeting is the last thing the sidebar should hide — and is left out of the modal until
 * tomorrow, because the person who just typed it in does not need to be asked about it.
 *
 * AND IT ASKS AGAIN AS SOON AS SOMETHING CHANGES
 *
 * Five minutes is fine for noticing a laptop that woke up, and nowhere near fine for the badge
 * after somebody has just ticked an appointment off. A calendar write fires `CALENDAR_CHANGED`
 * (`lib/calendar-changed`) and this poll answers it immediately, using the polling in flight if
 * there is one rather than starting a second.
 */
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ReminderDialog } from '@/components/calendar/reminder-dialog';
import { answerCalendarReminderAction } from '@/lib/calendar-actions';
import { CALENDAR_CHANGED } from '@/lib/calendar-changed';
import type { CalendarReminder, CalendarReminderFeed } from '@/lib/data/types';

/**
 * How often the floor is asked. A reminder is decided by the day, so this is deliberately
 * slow: it exists to notice a laptop that has been asleep since yesterday, not to watch a
 * clock.
 */
const POLL_MS = 5 * 60 * 1000;

/** Where "not now" is remembered for this session. */
const DISMISSED_KEY = 'curo.calendar.reminders.dismissed';

/** What was dismissed, and on which of the server's days. */
type Dismissed = { day: string; ids: string[] };

const NOTHING_DISMISSED: Dismissed = { day: '', ids: [] };

/** `sessionStorage` throws in a locked-down browser, and does not exist on the server. */
function readDismissed(): Dismissed {
  if (typeof window === 'undefined') return NOTHING_DISMISSED;

  try {
    const raw = window.sessionStorage.getItem(DISMISSED_KEY);
    if (!raw) return NOTHING_DISMISSED;

    const parsed = JSON.parse(raw) as Partial<Dismissed>;
    return {
      day: typeof parsed.day === 'string' ? parsed.day : '',
      ids: Array.isArray(parsed.ids)
        ? parsed.ids.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return NOTHING_DISMISSED;
  }
}

function writeDismissed(value: Dismissed): void {
  try {
    window.sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(value));
  } catch {
    // A browser that refuses to remember means the reminder reappears on the next navigation,
    // which is a nuisance and not a fault.
  }
}

/**
 * The poller and the modal.
 *
 * It needs no configuration: `lib/calendar-reminders` resolves the person from the session on
 * every answer, so there is nothing for a page to pass down. The one prop is a way *out* —
 * `onCountChange` hands the same number to the shell, which draws it beside **Calendar**.
 */
export function EventReminders({ onCountChange }: { onCountChange?: (total: number) => void }) {
  const pathname = usePathname();

  const [feed, setFeed] = useState<CalendarReminderFeed | null>(null);
  /**
   * What this browser has already waved away today. Read in the initialiser rather than in an
   * effect: nothing renders from it until the first poll answers, so the server's HTML and the
   * first client render still agree, and the modal is never drawn once for a reminder that was
   * already dismissed.
   */
  const [dismissed, setDismissed] = useState<Dismissed>(readDismissed);

  /**
   * The last `onCountChange` the shell handed over, in a ref rather than in the poll's
   * dependency list: a caller passing a fresh arrow function on every render would restart the
   * poll on somebody else's keystroke.
   */
  const report = useRef(onCountChange);

  useEffect(() => {
    report.current = onCountChange;
  }, [onCountChange]);

  /**
   * The poll's own `tick`, in a ref so that a write elsewhere on the screen can ask for a fresh
   * count without restarting the poll. The `pathname` effect below is the only thing that ever
   * assigns it, and it blanks it on the way out so a late signal cannot reach a dead poll.
   */
  const refresh = useRef<() => void>(() => {});

  /**
   * The number goes out here rather than from inside a state updater: an updater can run twice
   * in development, and a parent's setter is not something to call twice.
   */
  useEffect(() => {
    if (feed) report.current?.(feed.dueCount);
  }, [feed]);

  /**
   * The poll. `pathname` is a dependency on purpose: following a link is exactly the moment a
   * person has reason to expect the answer to be current. Its `tick` is published on `refresh`
   * so that a calendar write elsewhere can reuse this very one, guards and all.
   */
  useEffect(() => {
    let stopped = false;
    let inFlight = false;

    const tick = async () => {
      if (stopped || inFlight) return;
      inFlight = true;

      try {
        const response = await fetch('/api/calendar/reminders', {
          cache: 'no-store',
          headers: { accept: 'application/json' },
        });

        // The session ended somewhere else. Polling again would only repeat the 401, and the
        // next navigation is what shows the login screen.
        if (response.status === 401) {
          stopped = true;
          return;
        }
        if (!response.ok) return;

        const answer = (await response.json()) as CalendarReminderFeed;
        if (stopped) return;

        setFeed(answer);
      } catch {
        // A network blip is not worth a dialog of its own; the next poll is five minutes away.
      } finally {
        inFlight = false;
      }
    };

    refresh.current = tick;

    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);

    const wake = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);

    return () => {
      stopped = true;
      refresh.current = () => {};
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [pathname]);

  /**
   * A calendar write — ticked off, put back, added, edited, deleted — changes what is
   * outstanding. This is the whole of the "at once": the badge stops being a five-minute-old
   * number the moment somebody acts on the thing it is counting.
   */
  useEffect(() => {
    const recount = () => refresh.current();

    window.addEventListener(CALENDAR_CHANGED, recount);
    return () => window.removeEventListener(CALENDAR_CHANGED, recount);
  }, []);

  /** Records one answer, then takes the row out of the list without waiting for a poll. */
  const answer = useCallback(
    async (eventId: string, choice: 'acknowledge' | 'snooze'): Promise<string | null> => {
      const result = await answerCalendarReminderAction({ eventId, answer: choice });
      if (!result.ok) return result.error;

      setFeed((current) => {
        if (!current) return current;
        const reminders = current.reminders.filter((reminder) => reminder.eventId !== eventId);
        return { ...current, reminders, dueCount: reminders.length };
      });

      return null;
    },
    []
  );

  /** Closing means "not now": these ids stay hidden for the rest of the day's session. */
  const close = useCallback(() => {
    if (!feed) return;

    const next: Dismissed = {
      day: feed.today,
      // Only what was actually on the screen: an appointment this person added today was never
      // in the dialog, so it has not been waved away either.
      ids: feed.reminders
        .filter((reminder) => !reminder.createdToday)
        .map((reminder) => reminder.eventId),
    };
    writeDismissed(next);
    setDismissed(next);
  }, [feed]);

  if (!feed) return null;

  /**
   * What still has something to say today: everything outstanding, minus an appointment this
   * person added today — counted by the badge, but not raised with them until tomorrow.
   */
  const asking: CalendarReminder[] = feed.reminders.filter((reminder) => !reminder.createdToday);

  const visible: CalendarReminder[] =
    dismissed.day === feed.today
      ? asking.filter((reminder) => !dismissed.ids.includes(reminder.eventId))
      : asking;

  if (visible.length === 0) return null;

  return (
    <ReminderDialog reminders={visible} today={feed.today} onAnswer={answer} onClose={close} />
  );
}
