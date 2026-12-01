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
 * Two rules keep the reminder honest:
 *
 *   * The floor is the server's own `CURDATE()`, and an event whose day has passed never
 *     fires. There is no catch-up, no backlog and no stale cursor: the answer is computed
 *     from rows every time it is asked for.
 *   * Whoever created an event *today* is not reminded of it today. Writing an appointment
 *     is not a reason to be interrupted by a modal about it.
 *
 * Answering writes rows rather than moving a marker, so it is per person (two people at two
 * keyboards answer separately), idempotent (the unique key), and permanent across restarts.
 * A snooze is "ask me tomorrow" and needs nothing to put it back: tomorrow the row's
 * `snoozed_until` is in the past, and the reminder is outstanding again by itself.
 */
import 'server-only';

import { verifySession, type AuthUser } from '@/lib/auth/dal';
import { customerScopeOf } from '@/lib/customer-scope';
import { queryRows, run } from '@/lib/db';
import { getCalendarEvent, serverToday } from '@/lib/data/calendar';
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
};

/**
 * Every reminder this person owes an answer to, soonest event first.
 *
 * `leadDays` is a correlated subquery rather than a join: it has to pick the tightest lead
 * *per event*, and a grouped join would return every due lead and leave the reader to choose
 * — which is exactly the "four modals for one event" it exists to avoid. The outer
 * `WHERE due.leadDays IS NOT NULL` then drops the events with nothing due, which is every
 * event outside all of its windows and every event this person has already answered.
 */
export async function calendarReminderFeed(user: AuthUser): Promise<CalendarReminderFeed> {
  const scope = customerScopeOf(user, 'cu');
  // An event with a customer the reader may not see must not interrupt them about it.
  const visibility = scope ? `(e.customer_id IS NULL OR ${scope.sql})` : '1 = 1';

  const rows = await queryRows<ReminderRow>(
    `SELECT due.eventId, due.title, due.startsOn, due.startTime, due.daysUntil, due.leadDays,
            due.customerId, due.customerName, due.customerAccountNo, due.contactName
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
                NULLIF(TRIM(CONCAT_WS(' ', ct.first_name, ct.last_name)), '') AS contactName
           FROM calendar_events e
           LEFT JOIN customers cu ON cu.id = e.customer_id
           LEFT JOIN contacts ct ON ct.id = e.contact_id
          WHERE e.status = 'scheduled'
            AND e.completed_at IS NULL
            AND e.starts_on >= CURDATE()
            AND ${visibility}
            AND (e.created_by IS NULL OR e.created_by <> ? OR DATE(e.created_at) < CURDATE())
       ) due
      WHERE due.leadDays IS NOT NULL
      ORDER BY due.startsOn ASC, (due.startTime IS NULL) ASC, due.startTime ASC, due.title ASC`,
    [user.id, ...(scope?.params ?? []), user.id]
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

  // Reading it first re-checks that this event is one this person may see at all.
  const event = await getCalendarEvent(eventId);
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

