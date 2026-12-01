/**
 * What a person is owed an answer to today, and how they answer it.
 *
 * The whole feature is one predicate, and it needs no scheduler:
 *
 *     acknowledged_at IS NULL AND (snoozed_until IS NULL OR snoozed_until < CURDATE())
 *
 * A lead is *due* once the calendar is within `lead_days` of the event. Of the due leads,
 * only the tightest one is reported, so an event 1 day away does not produce four modal
 * lines for a laptop that has been shut for a week — it produces one, and the newest answer
 * is the one that counts.
 *
 * Three rules keep the reminder honest:
 *
 *   * The floor is the server's own `CURDATE()`, and an event whose day has passed never
 *     fires. There is no catch-up, no backlog and no stale cursor: the answer is computed
 *     from rows every time it is asked for.
 *   * Only what this person is personally involved in: their own events and the ones shared
 *     with them. An administrator may read every calendar, but being interrupted about a
 *     colleague's appointment — and writing an answer of their own against it — is not
 *     reading it, so the reminder asks the narrower question.
 *   * Whoever created an event *today* is counted, but is not interrupted by it today: the row
 *     comes back with `createdToday` set, the sidebar's badge includes it and the modal leaves
 *     it out until tomorrow. Writing an appointment is not a reason to be confronted with it,
 *     and it is not a reason for the badge to pretend the appointment is not there either.
 *
 * Answering writes rows rather than moving a marker, so it is per person (two people at two
 * keyboards answer separately), idempotent (the unique key), and permanent across restarts.
 * A snooze is "ask me tomorrow" and needs nothing to put it back: tomorrow the row's
 * `snoozed_until` is in the past, and the reminder is outstanding again by itself.
 */
import 'server-only';

import { verifySession, type AuthUser } from '@/lib/auth/dal';
import { queryRows, run } from '@/lib/db';
import { calendarPersonalSql, getCalendarEvent, serverToday } from '@/lib/data/calendar';
import type { CalendarReminder, CalendarReminderFeed } from '@/lib/data/types';

/** The two things a person may say to a reminder. */
export type ReminderAnswer = 'acknowledge' | 'snooze';

/** The row shape the query below answers with, before it is tidied into a reminder. */
type ReminderRow = {
  eventId: string;
  title: string;
  startsOn: string;
  startTime: string | null;
  daysUntil: number | string;
  leadDays: number | string;
  customerId: string | null;
  customerName: string | null;
  customerAccountNo: string | null;
  contactName: string | null;
  createdBy: string | null;
  createdToday: number | string | null;
};

/**
 * Every reminder this person owes an answer to, soonest event first.
 *
 * `leadDays` is a correlated subquery rather than a join: it has to pick the tightest lead
 * *per event*, and a grouped join would return every due lead and leave the reader to choose
 * — which is exactly the "four modals for one event" it exists to avoid. The outer
 * `WHERE due.leadDays IS NOT NULL` then drops the events with nothing due, which is every
 * event outside all of its windows and every event this person has already answered.
 *
 * This one list is also the sidebar's number, so nothing here is filtered for being awkward:
 * an appointment this person added today comes back like any other, marked `createdToday` so
 * that the modal — and only the modal — can wait until tomorrow.
 */
export async function calendarReminderFeed(user: AuthUser): Promise<CalendarReminderFeed> {
  // The personal clause, not the calendar's: this person is owed an answer to their own events
  // and the ones shared with them, and an administrator is not interrupted about anybody
  // else's. It is the same predicate the calendar draws with, so the number beside **Calendar**
  // can never disagree with what is on the page.
  const personal = calendarPersonalSql(user);

  const rows = await queryRows<ReminderRow>(
    `SELECT due.eventId, due.title, due.startsOn, due.startTime, due.daysUntil, due.leadDays,
            due.customerId, due.customerName, due.customerAccountNo, due.contactName,
            due.createdBy, due.createdToday
       FROM (
         SELECT e.id AS eventId, e.title,
                DATE_FORMAT(e.starts_on, '%Y-%m-%d') AS startsOn,
                TIME_FORMAT(e.start_time, '%H:%i') AS startTime,
                DATEDIFF(e.starts_on, CURDATE()) AS daysUntil,
                (SELECT MIN(r.lead_days)
                   FROM calendar_event_reminders r
                   LEFT JOIN calendar_reminder_responses x
                          ON x.event_id = r.event_id
                         AND x.user_id = ?
                         AND x.lead_days = r.lead_days
                  WHERE r.event_id = e.id
                    AND r.lead_days >= DATEDIFF(e.starts_on, CURDATE())
                    AND x.acknowledged_at IS NULL
                    AND (x.snoozed_until IS NULL OR x.snoozed_until < CURDATE())
                ) AS leadDays,
                e.customer_id AS customerId, cu.name AS customerName,
                cu.account_no AS customerAccountNo,
                NULLIF(TRIM(CONCAT_WS(' ', ct.first_name, ct.last_name)), '') AS contactName,
                -- Who wrote it and when, as plain columns rather than as a bound comparison:
                -- the deciding is the caller's, and a parameter here would have to be threaded
                -- into the SELECT list ahead of the join's own.
                e.created_by AS createdBy,
                (DATE(e.created_at) = CURDATE()) AS createdToday
           FROM calendar_events e
           LEFT JOIN customers cu ON cu.id = e.customer_id
           LEFT JOIN contacts ct ON ct.id = e.contact_id
          WHERE e.status = 'scheduled'
            AND e.completed_at IS NULL
            AND e.starts_on >= CURDATE()
            AND ${personal.sql}
       ) due
      WHERE due.leadDays IS NOT NULL
      ORDER BY due.startsOn ASC, (due.startTime IS NULL) ASC, due.startTime ASC, due.title ASC`,
    [user.id, ...personal.params]
  );

  const reminders: CalendarReminder[] = rows.map((row) => ({
    eventId: row.eventId,
    title: row.title,
    startsOn: row.startsOn,
    startTime: row.startTime,
    daysUntil: Number(row.daysUntil),
    leadDays: Number(row.leadDays),
    customerId: row.customerId,
    customerName: row.customerName,
    customerAccountNo: row.customerAccountNo,
    contactName: row.contactName,
    // A `created_by` that has since been emptied belongs to nobody, so it can never be "mine".
    createdToday: row.createdBy === user.id && Number(row.createdToday) === 1,
  }));

  return { today: await serverToday(), dueCount: reminders.length, reminders };
}

/**
 * Records one answer to one event — Acknowledge (never mention it again) or Snooze (ask
 * tomorrow).
 *
 * Written for *every* lead the event carries, not just the one on screen. Acknowledge has to
 * mean "I have dealt with this appointment", otherwise the same event would come back as the
 * 14-day reminder a fortnight later, and the same for 2 and 1; and a snooze that only moved
 * the lead on screen would come back the next day under a tighter lead. The `ON DUPLICATE
 * KEY` half is what makes pressing the button twice harmless.
 *
 * A snooze leaves `acknowledged_at` alone, so it can never resurrect an event somebody has
 * already acknowledged.
 */
export async function answerCalendarReminder(
  eventId: string,
  answer: ReminderAnswer
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await verifySession();

  // Reading it first re-checks that this event is one this person may see at all — and asks the
  // narrower question, because an administrator may read a colleague's event without being
  // owed an answer to it.
  const event = await getCalendarEvent(eventId, { personal: true });
  if (!event) return { ok: false, error: 'That appointment is no longer on the calendar.' };

  const acknowledge = answer === 'acknowledge';
  const column = acknowledge ? '`acknowledged_at`' : '`snoozed_until`';
  const value = acknowledge ? 'NOW()' : 'CURDATE() + INTERVAL 1 DAY';

  // `UUID()` in the SELECT, not a bound id: this writes one row per lead, and a single bound
  // value would collide on the primary key and leave the event only partly answered.
  await run(
    `INSERT INTO calendar_reminder_responses (id, event_id, user_id, lead_days, ${column})
     SELECT UUID(), r.event_id, ?, r.lead_days, ${value}
       FROM calendar_event_reminders r
      WHERE r.event_id = ?
     ON DUPLICATE KEY UPDATE ${column} = ${value}`,
    [user.id, event.id]
  );

  return { ok: true };
}

