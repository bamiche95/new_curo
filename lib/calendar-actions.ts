'use server';

import { revalidatePath } from 'next/cache';

import { answerCalendarReminder, type ReminderAnswer } from '@/lib/calendar-reminders';
import {
  createCalendarEvent,
  deleteCalendarEvent,
  listCustomerContactOptions,
  setCalendarEventStatus,
  updateCalendarEvent,
  type CalendarEventInput,
} from '@/lib/data/calendar';
import type { CalendarContactOption } from '@/lib/data/types';

/** Shape of the event form's result, consumed by `useActionState`. */
export type CalendarFormState = {
  error?: string;
  /** Which field the error belongs to, so the form can highlight it. */
  field?: string;
  success?: string;
  /** Echoed back so a rejected submit never loses what was typed. */
  values?: Record<string, string>;
};

/** How the buttons outside the form (complete, delete, answer) report back. */
export type CalendarActionResult = { ok: true } | { ok: false; error: string };

/**
 * Reads the event form. Server Actions are reachable by direct POST, so every value here is
 * untrusted and the data layer checks it again.
 *
 * The reminder leads arrive as repeated `leads` checkboxes, the share list as repeated
 * `shareWith` ones, and the customer as the hidden field `CustomerPicker` writes. A cleared
 * checkbox submits nothing at all, which is what "no reminders for this one" and "shared with
 * nobody" both look like.
 */
function readEventForm(formData: FormData): {
  values: Record<string, string>;
  input: CalendarEventInput;
} {
  const title = String(formData.get('title') ?? '');
  const notes = String(formData.get('notes') ?? '');
  const startsOn = String(formData.get('startsOn') ?? '');
  const startTime = String(formData.get('startTime') ?? '');
  const customerId = String(formData.get('customerId') ?? '');
  const contactId = String(formData.get('contactId') ?? '');
  const leads = formData
    .getAll('leads')
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value));
  const shareWith = formData
    .getAll('shareWith')
    .map((value) => String(value ?? '').trim())
    .filter((value) => value !== '');

  return {
    // The share list is echoed back comma-joined, because the form redraws its checkboxes from
    // one string and a rejected submit must not quietly un-tick everybody.
    values: { title, notes, startsOn, startTime, customerId, contactId, shareWith: shareWith.join(',') },
    input: { title, notes, startsOn, startTime, customerId, contactId, leads, shareWith },
  };
}

/**
 * Every screen that shows an event: the month on `/calendar` (which the day list and the
 * dialogs are rendered from), and the customer's trail on the record page, which the write
 * adds a line to.
 */
function revalidateCalendar(customerIds: (string | null)[] = []): void {
  revalidatePath('/calendar');
  for (const customerId of new Set(customerIds)) {
    if (customerId) revalidatePath(`/customers/${customerId}`);
  }
}

/**
 * Adds an event, or saves the one being edited — one action for both, because the form is
 * the same form and a separate action would be a second place for the fields to drift.
 */
export async function saveCalendarEventAction(
  _previous: CalendarFormState,
  formData: FormData
): Promise<CalendarFormState> {
  const eventId = String(formData.get('eventId') ?? '').trim();
  const { values, input } = readEventForm(formData);

  const result = eventId
    ? await updateCalendarEvent(eventId, input)
    : await createCalendarEvent(input);

  if (!result.ok) return { error: result.error, field: result.field, values };

  revalidateCalendar([result.customerId]);

  return { success: eventId ? 'Event saved.' : 'Added to the calendar.' };
}

/** Ticks an event off, or puts it back. */
export async function completeCalendarEventAction(input: {
  id: string;
  done: boolean;
}): Promise<CalendarActionResult> {
  const id = typeof input?.id === 'string' ? input.id : '';
  if (!id) return { ok: false, error: 'Missing event.' };

  const result = await setCalendarEventStatus(id, input?.done !== false);
  if (!result.ok) return { ok: false, error: result.error };

  revalidateCalendar([result.customerId]);
  return { ok: true };
}

/** Removes an event, after the browser has asked the person to confirm. */
export async function deleteCalendarEventAction(input: {
  id: string;
}): Promise<CalendarActionResult> {
  const id = typeof input?.id === 'string' ? input.id : '';
  if (!id) return { ok: false, error: 'Missing event.' };

  const result = await deleteCalendarEvent(id);
  if (!result.ok) return { ok: false, error: result.error };

  revalidateCalendar([result.customerId]);
  return { ok: true };
}

/**
 * Acknowledge or snooze one reminder.
 *
 * The answer is narrowed here rather than trusted: a hand-made POST may only say one of the
 * two words, and anything else is refused rather than defaulted to a permanent acknowledge.
 */
export async function answerCalendarReminderAction(input: {
  eventId: string;
  answer: string;
}): Promise<CalendarActionResult> {
  const eventId = typeof input?.eventId === 'string' ? input.eventId : '';
  if (!eventId) return { ok: false, error: 'Missing appointment.' };

  if (input?.answer !== 'acknowledge' && input?.answer !== 'snooze') {
    return { ok: false, error: 'Choose an answer.' };
  }

  const result = await answerCalendarReminder(eventId, input.answer as ReminderAnswer);
  if (!result.ok) return { ok: false, error: result.error };

  // The event itself has not changed, so the month behind the modal is left alone on
  // purpose: the reminder feed is read fresh by the poll, not from a cached page.
  return { ok: true };
}

/** The chosen customer's contacts, for the event form's `Attention:` picker. */
export async function calendarContactsAction(customerId: string): Promise<CalendarContactOption[]> {
  const value = typeof customerId === 'string' ? customerId.trim() : '';
  return value ? listCustomerContactOptions(value) : [];
}
