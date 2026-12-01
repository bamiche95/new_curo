/**
 * Everything that reads or writes a calendar event.
 *
 * Three rules hold across this module:
 *
 *   * A day is a day. `starts_on` is formatted to `YYYY-MM-DD` in SQL and `start_time` to
 *     `HH:MM`, so no date passes through a `Date` on the way to the browser and nothing can
 *     shift by a timezone (see `lib/calendar-days.ts`). "Today" is always the server's
 *     `CURDATE()`, for the same reason.
 *   * The calendar is shared, and narrowed exactly as far as customers are. An event with a
 *     customer is visible to whoever may see that customer; an event with none is a note for
 *     the team and belongs to everybody. A restriction therefore hides customer appointments
 *     from an account that could not open those customers anyway, and never hides the
 *     calendar itself.
 *   * Every write re-checks the session and the customer here rather than trusting the
 *     caller, because a Server Action is reachable by direct POST.
 *
 * Reminders are the third part of the feature and live in `lib/calendar-reminders.ts`: they
 * read the same tables, but the question they answer ("what is this person owed an answer to
 * today?") is a different one from the question here ("what is on the calendar in March?").
 */
import 'server-only';

import type { PoolConnection } from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';

import { verifySession, type AuthUser } from '@/lib/auth/dal';
import { REMINDER_LEADS, dayKeyOf, dayLabel, parseDayKey } from '@/lib/calendar-days';
import { customerAccessError, customerScopeOf } from '@/lib/customer-scope';
import { queryOne, queryRows, runOn, withTransaction } from '@/lib/db';
import type { CalendarContactOption, CalendarEventItem } from '@/lib/data/types';

/** A title is a line, not a paragraph. */
const TITLE_MAX = 160;

/** The notes are a paragraph, not an essay. */
const NOTES_MAX = 2000;

/** One event as it is read, before its leads are joined on. */
type EventRow = Omit<CalendarEventItem, 'reminder_leads'>;

/**
 * The columns every read of an event shares, with its customer, contact and author.
 *
 * The two date columns are formatted here rather than converted on the way out: `DATE_FORMAT`
 * has no timezone, `TIME_FORMAT` keeps an eleven-o'clock appointment at eleven, and the
 * browser receives exactly the strings `lib/calendar-days.ts` was written for.
 */
const EVENT_COLUMNS = `e.id, e.title, e.notes,
        DATE_FORMAT(e.starts_on, '%Y-%m-%d') AS starts_on,
        TIME_FORMAT(e.start_time, '%H:%i') AS start_time,
        e.status, e.completed_at,
        e.customer_id, cu.name AS customer_name, cu.account_no AS customer_account_no,
        e.contact_id, NULLIF(TRIM(CONCAT_WS(' ', ct.first_name, ct.last_name)), '') AS contact_name,
        e.created_by, creator.name AS created_by_name, e.created_at`;

const EVENT_JOINS = `LEFT JOIN customers cu ON cu.id = e.customer_id
       LEFT JOIN contacts ct ON ct.id = e.contact_id
       LEFT JOIN users creator ON creator.id = e.created_by`;

const placeholders = (values: unknown[]) => values.map(() => '?').join(', ');

/**
 * The clause that decides which events this reader sees, as SQL plus its bound values.
 *
 * Unrestricted users get `1 = 1`, so their statements stay a plain date range.
 */
function visibilityOf(user: AuthUser): { sql: string; params: string[] } {
  const scope = customerScopeOf(user, 'cu');
  return scope
    ? { sql: `(e.customer_id IS NULL OR ${scope.sql})`, params: scope.params }
    : { sql: '1 = 1', params: [] };
}

/** The server's own day, `YYYY-MM-DD` — never the browser's. */
export async function serverToday(): Promise<string> {
  await verifySession();

  const row = await queryOne<{ today: string }>(
    `SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today`
  );

  // `CURDATE()` cannot be null, but a `string` return has to be able to say so.
  return row?.today ?? dayKeyOf(new Date()) ?? '1970-01-01';
}

/** Attaches each event's leads, in one extra query rather than one per event. */
async function withLeads(rows: EventRow[]): Promise<CalendarEventItem[]> {
  if (rows.length === 0) return [];

  const leadRows = await queryRows<{ event_id: string; lead_days: number }>(
    `SELECT event_id, lead_days
       FROM calendar_event_reminders
      WHERE event_id IN (${placeholders(rows)})
      ORDER BY lead_days DESC`,
    rows.map((row) => row.id)
  );

  const byEvent = new Map<string, number[]>();
  for (const lead of leadRows) {
    byEvent.set(lead.event_id, [...(byEvent.get(lead.event_id) ?? []), Number(lead.lead_days)]);
  }

  return rows.map((row) => ({ ...row, reminder_leads: byEvent.get(row.id) ?? [] }));
}

/**
 * Every event between two days, inclusive, in date order — the six-week window the grid
 * draws rather than the month itself, so an event on the 1st also appears in the row of the
 * previous month's grid, the way a paper calendar works.
 */
export async function listCalendarEvents(from: string, to: string): Promise<CalendarEventItem[]> {
  const user = await verifySession();

  const start = parseDayKey(from);
  const end = parseDayKey(to);
  if (!start || !end) return [];

  const visibility = visibilityOf(user);

  const rows = await queryRows<EventRow>(
    `SELECT ${EVENT_COLUMNS}
       FROM calendar_events e
       ${EVENT_JOINS}
      WHERE e.starts_on BETWEEN ? AND ?
        AND ${visibility.sql}
      ORDER BY e.starts_on ASC, (e.start_time IS NULL) ASC, e.start_time ASC, e.title ASC`,
    [start, end, ...visibility.params]
  );

  return withLeads(rows);
}

/**
 * One event this reader may see, or `null`.
 *
 * Write paths go through this first: an id can arrive from a form nobody offered, and a
 * hidden customer's appointment must read as missing rather than be silently editable.
 */
export async function getCalendarEvent(eventId: string): Promise<CalendarEventItem | null> {
  const user = await verifySession();
  if (!eventId) return null;

  const visibility = visibilityOf(user);

  const rows = await withLeads(
    await queryRows<EventRow>(
      `SELECT ${EVENT_COLUMNS}
         FROM calendar_events e
         ${EVENT_JOINS}
        WHERE e.id = ?
          AND ${visibility.sql}
        LIMIT 1`,
      [eventId, ...visibility.params]
    )
  );

  return rows[0] ?? null;
}

/** The contacts of one customer, for the event form's `Attention:` picker. */
export async function listCustomerContactOptions(
  customerId: string
): Promise<CalendarContactOption[]> {
  const user = await verifySession();
  if (!customerId) return [];

  const denied = await customerAccessError(user, customerId);
  if (denied) return [];

  return queryRows<CalendarContactOption>(
    `SELECT c.id,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.last_name)), ''), 'Unnamed contact') AS name
       FROM contacts c
      WHERE c.customer_id = ?
      ORDER BY c.first_name ASC, c.last_name ASC
      LIMIT 200`,
    [customerId]
  );
}

/** What the event form submits, straight off its own fields. */
export type CalendarEventInput = {
  title: string;
  notes: string;
  /** `YYYY-MM-DD`, as the date input sends it. */
  startsOn: string;
  /** `HH:MM`, or `''` for an event with no time. */
  startTime: string;
  /** The chosen customer, or `''` for none. */
  customerId: string;
  /** One of that customer's contacts, or `''`. */
  contactId: string;
  /** The leads to fire, as ticked on the form. */
  leads: number[];
};

/** What a write reports back to the form. */
export type CalendarWriteResult =
  | { ok: true; id: string; customerId: string | null }
  | { ok: false; error: string; field?: string };

/** A checked `CalendarEventInput`, or the first thing wrong with it. */
type CheckedInput =
  | {
      ok: true;
      title: string;
      notes: string;
      startsOn: string;
      /** `HH:MM:SS` for the TIME column, or null. */
      startTime: string | null;
      customerId: string;
      contactId: string;
      leads: number[];
    }
  | { ok: false; error: string; field?: string };

/**
 * The form, checked once for both the create and the edit path.
 *
 * Everything is re-derived from the raw strings: a title is trimmed and measured, a day has
 * to be a real day, a time has to be a real time, the customer has to be one this reader may
 * touch, the contact has to belong to that customer (a contact from another account would
 * put the appointment on the wrong record), and the leads are narrowed to the four the app
 * offers — a hand-made POST cannot invent a lead of 0 days and have it fire on the day.
 */
async function checkEventInput(user: AuthUser, input: CalendarEventInput): Promise<CheckedInput> {
  const title = String(input.title ?? '').trim();
  if (!title) return { ok: false, error: 'Give the event a title.', field: 'title' };
  if (title.length > TITLE_MAX) {
    return { ok: false, error: `Keep the title under ${TITLE_MAX} characters.`, field: 'title' };
  }

  const notes = String(input.notes ?? '').trim();
  if (notes.length > NOTES_MAX) {
    return { ok: false, error: `Keep the notes under ${NOTES_MAX} characters.`, field: 'notes' };
  }

  const startsOn = parseDayKey(input.startsOn);
  if (!startsOn) return { ok: false, error: 'Choose the day the event is on.', field: 'startsOn' };

  const rawTime = String(input.startTime ?? '').trim();
  let startTime: string | null = null;
  if (rawTime !== '') {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime)) {
      return { ok: false, error: 'Choose a time, or leave it empty.', field: 'startTime' };
    }
    startTime = `${rawTime}:00`;
  }

  const customerId = String(input.customerId ?? '').trim();
  if (customerId) {
    const denied = await customerAccessError(user, customerId);
    if (denied) return { ok: false, error: denied, field: 'customerId' };
  }

  // A contact without its customer is not expressible: the picker only offers the chosen
  // account's people, and a contact is only meaningful on the record it belongs to.
  let contactId = String(input.contactId ?? '').trim();
  if (contactId && !customerId) contactId = '';
  if (contactId) {
    const belongs = await queryOne<{ id: string }>(
      `SELECT id FROM contacts WHERE id = ? AND customer_id = ? LIMIT 1`,
      [contactId, customerId]
    );
    if (!belongs) contactId = '';
  }

  const allowed = new Set<number>(REMINDER_LEADS);
  const leads = [...new Set(input.leads ?? [])]
    .map((lead) => Number(lead))
    .filter((lead) => allowed.has(lead))
    .sort((a, b) => b - a);

  return { ok: true, title, notes, startsOn, startTime, customerId, contactId, leads };
}

/**
 * Replaces an event's leads with the set the form just sent.
 *
 * Written as "delete then insert" rather than a diff: there are at most four rows, and the
 * statement that survives is the one that is obvious. An answer attached to a lead that is
 * no longer ticked is dropped with it, so re-ticking 30 days a month later does not arrive
 * already acknowledged.
 */
async function replaceLeads(
  connection: PoolConnection,
  eventId: string,
  leads: number[]
): Promise<void> {
  await runOn(connection, `DELETE FROM calendar_event_reminders WHERE event_id = ?`, [eventId]);

  if (leads.length > 0) {
    await runOn(
      connection,
      `INSERT INTO calendar_event_reminders (id, event_id, lead_days)
       VALUES ${leads.map(() => '(?, ?, ?)').join(', ')}`,
      leads.flatMap((lead) => [uuidv4(), eventId, lead])
    );
  }

  const keep = leads.length > 0 ? ` AND lead_days NOT IN (${placeholders(leads)})` : '';
  await runOn(
    connection,
    `DELETE FROM calendar_reminder_responses WHERE event_id = ?${keep}`,
    [eventId, ...leads]
  );
}

/** One line for the customer's trail, in the same transaction as the change itself. */
async function writeEventActivity(
  connection: PoolConnection,
  entry: {
    customerId: string | null;
    action: 'EVENT_ADDED' | 'EVENT_UPDATED' | 'EVENT_COMPLETED' | 'EVENT_REOPENED' | 'EVENT_DELETED';
    eventId: string;
    description: string;
    actorId: string;
  }
): Promise<void> {
  // An event with no customer has no trail to be written on.
  if (!entry.customerId) return;

  await runOn(
    connection,
    `INSERT INTO customer_activity
       (id, customer_id, action, entity_type, entity_id, description, actor_id)
     VALUES (?, ?, ?, 'EVENT', ?, ?, ?)`,
    [uuidv4(), entry.customerId, entry.action, entry.eventId, entry.description, entry.actorId]
  );
}

/** Creates an event and the leads that fire for it. */
export async function createCalendarEvent(
  input: CalendarEventInput
): Promise<CalendarWriteResult> {
  const user = await verifySession();

  const checked = await checkEventInput(user, input);
  if (!checked.ok) return checked;

  const id = uuidv4();
  const customerId = checked.customerId || null;

  await withTransaction(async (connection) => {
    await runOn(
      connection,
      `INSERT INTO calendar_events
         (id, customer_id, contact_id, title, notes, starts_on, start_time, status, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`,
      [
        id,
        customerId,
        checked.contactId || null,
        checked.title,
        checked.notes || null,
        checked.startsOn,
        checked.startTime,
        user.id,
        user.id,
      ]
    );

    await replaceLeads(connection, id, checked.leads);

    await writeEventActivity(connection, {
      customerId,
      action: 'EVENT_ADDED',
      eventId: id,
      description: `Appointment "${checked.title}" on ${dayLabel(checked.startsOn)}`,
      actorId: user.id,
    });
  });

  return { ok: true, id, customerId };
}

/**
 * Saves the editable fields of an event. Its status is left alone: ticking an event off is
 * its own action (`setCalendarEventStatus`), so a save can never quietly finish one.
 */
export async function updateCalendarEvent(
  eventId: string,
  input: CalendarEventInput
): Promise<CalendarWriteResult> {
  const user = await verifySession();

  const existing = await getCalendarEvent(eventId);
  if (!existing) return { ok: false, error: 'That event is no longer available.' };

  const checked = await checkEventInput(user, input);
  if (!checked.ok) return checked;

  const customerId = checked.customerId || null;

  await withTransaction(async (connection) => {
    await runOn(
      connection,
      `UPDATE calendar_events
          SET customer_id = ?, contact_id = ?, title = ?, notes = ?, starts_on = ?,
              start_time = ?, updated_by = ?
        WHERE id = ?`,
      [
        customerId,
        checked.contactId || null,
        checked.title,
        checked.notes || null,
        checked.startsOn,
        checked.startTime,
        user.id,
        eventId,
      ]
    );

    await replaceLeads(connection, eventId, checked.leads);

    // The trail follows the appointment: a moved event is recorded on both customers, so
    // neither record silently loses it.
    for (const target of new Set([existing.customer_id, customerId])) {
      await writeEventActivity(connection, {
        customerId: target,
        action: 'EVENT_UPDATED',
        eventId,
        description: `Appointment "${checked.title}" saved (${dayLabel(checked.startsOn)})`,
        actorId: user.id,
      });
    }
  });

  return { ok: true, id: eventId, customerId };
}

/** Ticks an event off, or puts it back on the calendar. */
export async function setCalendarEventStatus(
  eventId: string,
  done: boolean
): Promise<CalendarWriteResult> {
  const user = await verifySession();

  const existing = await getCalendarEvent(eventId);
  if (!existing) return { ok: false, error: 'That event is no longer available.' };

  await withTransaction(async (connection) => {
    await runOn(
      connection,
      `UPDATE calendar_events
          SET status = ?, completed_at = ${done ? 'NOW()' : 'NULL'}, updated_by = ?
        WHERE id = ?`,
      [done ? 'done' : 'scheduled', user.id, eventId]
    );

    await writeEventActivity(connection, {
      customerId: existing.customer_id,
      action: done ? 'EVENT_COMPLETED' : 'EVENT_REOPENED',
      eventId,
      description: `${done ? 'Completed' : 'Reopened'} appointment "${existing.title}"`,
      actorId: user.id,
    });
  });

  return { ok: true, id: eventId, customerId: existing.customer_id };
}

/** Removes an event. Its leads and everybody's answers go with it. */
export async function deleteCalendarEvent(eventId: string): Promise<CalendarWriteResult> {
  const user = await verifySession();

  const existing = await getCalendarEvent(eventId);
  if (!existing) return { ok: false, error: 'That event is no longer available.' };

  await withTransaction(async (connection) => {
    await runOn(connection, `DELETE FROM calendar_events WHERE id = ?`, [eventId]);

    await writeEventActivity(connection, {
      customerId: existing.customer_id,
      action: 'EVENT_DELETED',
      eventId,
      description: `Deleted appointment "${existing.title}" (${dayLabel(existing.starts_on)})`,
      actorId: user.id,
    });
  });

  return { ok: true, id: eventId, customerId: existing.customer_id };
}

