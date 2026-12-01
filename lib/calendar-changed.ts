/**
 * The one thing a calendar write says out loud, so the sidebar's number can keep up.
 *
 * The reminder poll in `components/calendar/event-reminders.tsx` is deliberately slow — a
 * reminder is decided by the day, not by the second — but that slowness is only acceptable
 * while nothing on the screen contradicts it. Ticking an appointment off, putting it back,
 * adding one or deleting one changes what is outstanding *right now*, and a badge that went on
 * saying "3" for five minutes would be read as a bug.
 *
 * So a write announces itself and the poll asks again at once. It is a plain DOM event rather
 * than a prop or a context because the writes happen in dialogs that are nowhere near the
 * poller in the tree, and because a signal that nothing is listening to is harmless.
 */
export const CALENDAR_CHANGED = 'curo:calendar-changed';

/** Fires `CALENDAR_CHANGED`. Safe to call from anywhere: there is no window on the server. */
export function announceCalendarChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CALENDAR_CHANGED));
}
