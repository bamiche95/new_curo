/**
 * Everything that reads or writes a calendar event.
 *
 * Three rules hold across this module:
 *
 *   * A day is a day. `starts_on` is formatted to `YYYY-MM-DD` in SQL and `start_time` to
 *     `HH:MM`, so no date passes through a `Date` on the way to the browser and nothing can
 *     shift by a timezone (see `lib/calendar-days.ts`). "Today" is always the server's
 *     `CURDATE()`, for the same reason.
 *   * An event is private to the person who wrote it. Exactly three people see it: its author,
 *     an administrator, and anybody the author shared it with (`calendar_event_shares`).
 *     Nothing else widens that — a customer's scope used to decide who saw an appointment,
 *     which put everybody's appointments on everybody's screen, and it no longer does. The
 *     *reminders* are narrower still: they are per person, so an administrator who may read
 *     every calendar is still not interrupted about anybody else's events.
 *   * Only the author, or an administrator, may change an event. A colleague it was shared
 *     with can read it and answer its reminder, and that is all.
 *   * Every write re-checks the session and the author here rather than trusting the caller,
 *     because a Server Action is reachable by direct POST.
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
import { customerAccessError } from '@/lib/customer-scope';
import { queryOne, queryRows, runOn, withTransaction } from '@/lib/db';
import type { CalendarContactOption, CalendarEventItem, CalendarSharee } from '@/lib/data/types';

/** A title is a line, not a paragraph. */
const TITLE_MAX = 160;

/** The notes are a paragraph, not an essay. */
const NOTES_MAX = 2000;

/** What a colleague is told when they try to change somebody else's event. */
const NOT_YOURS = 'Only the person who added this event, or an administrator, can change it.';

/** One event as it is read, before its leads and shares are joined on. */
type EventRow = Omit<CalendarEventItem, 'reminder_leads' | 'shared_with' | 'can_edit'>;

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
 * The clause that decides which events this reader is personally involved in, as SQL plus its
 * bound values: their own, and the ones shared with them.
 */
function ownOrSharedSql(user: AuthUser): { sql: string; params: string[] } {
  return {
    sql: `(e.created_by = ?
            OR EXISTS (SELECT 1 FROM calendar_event_shares s
                        WHERE s.event_id = e.id AND s.user_id = ?))`,
    params: [user.id, user.id],
  };
}

/**
 * Which events this reader may open.
 *
 * An administrator sees every event — that is what makes the flag useful, and it is read-only
 * power over somebody else's event unless they wrote it. Everybody else sees their own and the
 * ones shared with them, and nothing more: the calendar is no longer widened by a customer's
 * scope, so an appointment about an account is no longer on every colleague's screen.
 *
 * An administrator's clause is `1 = 1`, so their statement stays a plain date range.
 */
export function calendarVisibleSql(user: AuthUser): { sql: string; params: string[] } {
  return user.isAdmin ? { sql: '1 = 1', params: [] } : ownOrSharedSql(user);
}

/**
 * Which events this reader is owed an answer to.
 *
 * Always the narrow clause, administrators included: being able to read every calendar is not
 * a reason to be interrupted about appointments that are somebody else's, and answering one
 * would write a row of the reader's own against an event they do not own.
 *
 * Exported because the reminder feed asks this question in its own statement — the one place
 * the calendar's two questions are allowed to share a definition rather than restate it.
 */
export function calendarPersonalSql(user: AuthUser): { sql: string; params: string[] } {
  return ownOrSharedSql(user);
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

/**
 * Joins each event's leads and share list on, in two extra queries rather than two per event,
 * and works out whether the reader may change it.
 *
 * `can_edit` is decided here, once, and travels with the row: the dialog draws its buttons from
 * it and every write path re-checks it, so the two cannot disagree about who owns an event. A
 * `created_by` that has since been emptied belongs to nobody, and nobody may edit it but an
 * administrator.
 */
async function hydrate(rows: EventRow[], user: AuthUser): Promise<CalendarEventItem[]> {
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);

  const leadRows = await queryRows<{ event_id: string; lead_days: number }>(
    `SELECT event_id, lead_days
       FROM calendar_event_reminders
      WHERE event_id IN (${placeholders(ids)})
      ORDER BY lead_days DESC`,
    ids
  );

  const shareRows = await queryRows<{ event_id: string; id: string; name: string }>(
    `SELECT s.event_id, u.id, u.name
       FROM calendar_event_shares s
       JOIN users u ON u.id = s.user_id
      WHERE s.event_id IN (${placeholders(ids)})
      ORDER BY u.name ASC`,
    ids
  );

  const leads = new Map<string, number[]>();
  for (const lead of leadRows) {
    leads.set(lead.event_id, [...(leads.get(lead.event_id) ?? []), Number(lead.lead_days)]);
  }

  const shares = new Map<string, CalendarSharee[]>();
  for (const share of shareRows) {
    shares.set(share.event_id, [
      ...(shares.get(share.event_id) ?? []),
      { id: share.id, name: share.name },
    ]);
  }

  return rows.map((row) => ({
    ...row,
    reminder_leads: leads.get(row.id) ?? [],
    shared_with: shares.get(row.id) ?? [],
    can_edit: user.isAdmin || row.created_by === user.id,
  }));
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

  const visible = calendarVisibleSql(user);

  const rows = await queryRows<EventRow>(
    `SELECT ${EVENT_COLUMNS}
       FROM calendar_events e
       ${EVENT_JOINS}
      WHERE e.starts_on BETWEEN ? AND ?
        AND ${visible.sql}
      ORDER BY e.starts_on ASC, (e.start_time IS NULL) ASC, e.start_time ASC, e.title ASC`,
    [start, end, ...visible.params]
  );

  return hydrate(rows, user);
}

/**
 * One event this reader may see, or `null`.
 *
 * Write paths go through this first: an id can arrive from a form nobody offered, and an event
 * that was never shared with this person must read as missing rather than be silently editable.
 *
 * `personal` asks the narrower question — "is this one mine, or one shared with me?" — and is
 * what a reminder uses. An administrator may open everybody's event, but only their own
 * reminders are theirs to answer.
 */
export async function getCalendarEvent(
  eventId: string,
  options: { personal?: boolean } = {}
): Promise<CalendarEventItem | null> {
  const user = await verifySession();
  if (!eventId) return null;

  const visible = options.personal ? calendarPersonalSql(user) : calendarVisibleSql(user);

  const rows = await hydrate(
    await queryRows<EventRow>(
      `SELECT ${EVENT_COLUMNS}
         FROM calendar_events e
         ${EVENT_JOINS}
        WHERE e.id = ?
          AND ${visible.sql}
        LIMIT 1`,
      [eventId, ...visible.params]
    ),
    user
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

/**
 * Everyone an event may be shared with: every colleague but the reader, by name.
 *
 * All of them, not just the readers of one event, because sharing is the act of widening who
 * reads it. The reader is left out because sharing with yourself is redundant — being the
 * author already means seeing it — and the data layer would drop it anyway.
 */
export async function listCalendarColleagues(): Promise<CalendarSharee[]> {
  const user = await verifySession();

  return queryRows<CalendarSharee>(
    'SELECT id, name FROM users WHERE id <> ? ORDER BY name ASC',
    [user.id]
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
  /** The colleagues to share it with, as ticked on the form. */
  shareWith: string[];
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
      /** The colleagues to share it with: existing users, deduped, never the author. */
      shareWith: string[];
    }
  | { ok: false; error: string; field?: string };

/**
 * The share list, narrowed to colleagues who exist — with the author dropped from it.
 *
 * Naming yourself is not an error, just redundant: being the author already means seeing the
 * event, and a row saying so would have to be kept in step with `created_by` forever. An id
 * nobody answers to is dropped rather than refused, because a colleague deleted between the
 * page being drawn and the form being submitted would otherwise block the save outright.
 */
async function checkSharees(user: AuthUser, submitted: string[]): Promise<string[]> {
  const wanted = [...new Set((submitted ?? []).map((id) => String(id ?? '').trim()))].filter(
    (id) => id !== '' && id !== user.id
  );
  if (wanted.length === 0) return [];

  const known = await queryRows<{ id: string }>(
    `SELECT id FROM users WHERE id IN (${placeholders(wanted)})`,
    wanted
  );

  const exists = new Set(known.map((row) => row.id));
  return wanted.filter((id) => exists.has(id));
}

/**
 * The form, checked once for both the create and the edit path.
 *
 * Everything is re-derived from the raw strings: a title is trimmed and measured, a day has
 * to be a real day, a time has to be a real time, the customer has to be one this reader may
 * touch, the contact has to belong to that customer (a contact from another account would
 * put the appointment on the wrong record), the leads are narrowed to the four the app
 * offers — a hand-made POST cannot invent a lead of 0 days and have it fire on the day — and
 * the share list is narrowed to colleagues who exist.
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

  const shareWith = await checkSharees(user, input.shareWith);

  return { ok: true, title, notes, startsOn, startTime, customerId, contactId, leads, shareWith };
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

/**
 * Replaces an event's share list with the set the form just sent.
 *
 * Delete then insert, for the same reason `replaceLeads` is written that way: there are only a
 * handful of rows, and the statement that survives is the one that is obvious.
 *
 * A reminder answer is deliberately untouched. It belongs to the person who gave it, not to the
 * share, so un-sharing an event and sharing it again a week later does not arrive already
 * acknowledged to the colleague who had dealt with it.
 */
async function replaceShares(
  connection: PoolConnection,
  eventId: string,
  sharees: string[],
  sharedBy: string
): Promise<void> {
  await runOn(connection, `DELETE FROM calendar_event_shares WHERE event_id = ?`, [eventId]);

  if (sharees.length > 0) {
    await runOn(
      connection,
      `INSERT INTO calendar_event_shares (event_id, user_id, shared_by)
       VALUES ${sharees.map(() => '(?, ?, ?)').join(', ')}`,
      sharees.flatMap((userId) => [eventId, userId, sharedBy])
    );
  }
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

/** Creates an event, the leads that fire for it, and the people it is shared with. */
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
    await replaceShares(connection, id, checked.shareWith, user.id);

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
 *
 * Only the author or an administrator gets this far — a colleague the event was shared with can
 * read it, and this is the path that would let them rewrite it.
 */
export async function updateCalendarEvent(
  eventId: string,
  input: CalendarEventInput
): Promise<CalendarWriteResult> {
  const user = await verifySession();

  const existing = await getCalendarEvent(eventId);
  if (!existing) return { ok: false, error: 'That event is no longer available.' };
  if (!existing.can_edit) return { ok: false, error: NOT_YOURS };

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
    await replaceShares(connection, eventId, checked.shareWith, user.id);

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

/** Ticks an event off, or puts it back on the calendar. Authors and administrators only. */
export async function setCalendarEventStatus(
  eventId: string,
  done: boolean
): Promise<CalendarWriteResult> {
  const user = await verifySession();

  const existing = await getCalendarEvent(eventId);
  if (!existing) return { ok: false, error: 'That event is no longer available.' };
  if (!existing.can_edit) return { ok: false, error: NOT_YOURS };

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

/** Removes an event. Its leads, shares and everybody's answers go with it. */
export async function deleteCalendarEvent(eventId: string): Promise<CalendarWriteResult> {
  const user = await verifySession();

  const existing = await getCalendarEvent(eventId);
  if (!existing) return { ok: false, error: 'That event is no longer available.' };
  if (!existing.can_edit) return { ok: false, error: NOT_YOURS };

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

