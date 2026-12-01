'use client';

import { useActionState, useEffect, useState } from 'react';

import { CustomerPicker } from '@/components/customer-picker';
import { Dialog } from '@/components/dialog';
import { REMINDER_LEADS, dayHeading, leadLabel, type DayKey } from '@/lib/calendar-days';
import {
  calendarContactsAction,
  saveCalendarEventAction,
  type CalendarFormState,
} from '@/lib/calendar-actions';
import { announceCalendarChanged } from '@/lib/calendar-changed';
import type {
  CalendarContactOption,
  CalendarEventItem,
  CalendarSharee,
  ContactOption,
} from '@/lib/data/types';

const initialState: CalendarFormState = {};

const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const inputClasses =
  'crm-input-control mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none transition';
const errorInputClasses = 'border-red-400 dark:border-red-700';

/** The customer an existing event is attached to, in the picker's own shape. */
function initialCustomer(event: CalendarEventItem | null): ContactOption | null {
  if (!event?.customer_id) return null;

  return {
    id: event.customer_id,
    name: event.customer_name ?? 'Unknown customer',
    account_no: event.customer_account_no ?? '',
  };
}

/**
 * The create/edit form for one event, in a modal.
 *
 * One form serves both, so the fields, the reminder checkboxes, the share list and the
 * validation feedback cannot drift apart. `event` is the event being edited, or `null` for a
 * new one — which opens on the day that was clicked rather than on today, because that is the
 * day the person was pointing at.
 *
 * The contact picker is a plain `<select>` filled from the chosen customer's own contacts:
 * they are only fetched once a customer is chosen, and the data layer drops a contact that
 * does not belong to that customer anyway.
 *
 * The **Share with** checkboxes are the whole of the privacy rule as far as this screen is
 * concerned: an event is visible to its author, to administrators, and to the people ticked
 * here, and to nobody else. They are drawn from the colleague list the page loaded, which is
 * every account but the reader's own.
 */
export function EventDialog({
  event,
  colleagues,
  defaultDay,
  today,
  onClose,
}: {
  /** The event being edited, or `null` to add one. */
  event: CalendarEventItem | null;
  /** Every colleague this event may be shared with. */
  colleagues: CalendarSharee[];
  /** The day a new event opens on. */
  defaultDay: DayKey;
  /** The server's day, used for the dialog's own heading. */
  today: DayKey;
  onClose: () => void;
}) {
  const [state, action, pending] = useActionState<CalendarFormState, FormData>(
    saveCalendarEventAction,
    initialState
  );

  const [customer, setCustomer] = useState<ContactOption | null>(() => initialCustomer(event));
  /**
   * The contacts loaded so far, together with the account they belong to. Keeping the id beside
   * the list is what makes a stale list harmless: when the customer changes the answers no
   * longer match, and the picker reads as empty until the new list arrives.
   */
  const [loaded, setLoaded] = useState<{ customerId: string; list: CalendarContactOption[] }>({
    customerId: '',
    list: [],
  });
  const [contactId, setContactId] = useState(event?.contact_id ?? '');

  const contacts = customer && loaded.customerId === customer.id ? loaded.list : [];

  // A new event fires all four reminders; an edit keeps exactly what is ticked for it.
  const tickedLeads = new Set<number>(
    event ? event.reminder_leads : REMINDER_LEADS.map((lead) => Number(lead))
  );

  /**
   * Who the event is shared with, as the form should draw it.
   *
   * A rejected submit wins over the stored list — the rule every other field on this form
   * follows, so nothing re-ticks itself under somebody who has just cleared it — and only when
   * no submit has happened yet does the event's own share list decide. A new event starts
   * shared with nobody, because private is the default.
   */
  const tickedSharees = new Set<string>(
    state.values
      ? state.values.shareWith.split(',').filter((id) => id !== '')
      : (event?.shared_with.map((sharee) => sharee.id) ?? [])
  );

  // The chosen customer's people. Every state update happens in a promise callback, so the
  // effect only ever schedules work — the same shape the attach picker uses.
  useEffect(() => {
    if (!customer) return;

    const customerId = customer.id;
    let stopped = false;

    void calendarContactsAction(customerId)
      .then((list) => {
        if (!stopped) setLoaded({ customerId, list });
      })
      .catch(() => {
        // A contact list that will not load leaves the picker empty; the event still saves.
        if (!stopped) setLoaded({ customerId, list: [] });
      });

    return () => {
      stopped = true;
    };
  }, [customer]);

  // A successful save is the dialog's cue to close; the month behind it has already been
  // refreshed by the action's revalidation. It is also the sidebar badge's cue to recount: the
  // event it just wrote carries reminders of its own, and an edit can take some away.
  useEffect(() => {
    if (!state.success) return;

    announceCalendarChanged();
    onClose();
  }, [state.success, onClose]);

  const startsOn = state.values?.startsOn ?? event?.starts_on ?? defaultDay;
  const startTime = state.values?.startTime ?? event?.start_time ?? '';

  return (
    <Dialog
      title={event ? 'Edit event' : 'New event'}
      description={`${dayHeading(startsOn, today)} — attached to a customer when it is about one.`}
      width="lg"
      onClose={onClose}
    >
      <form action={action} className="space-y-5">
        {event ? <input type="hidden" name="eventId" value={event.id} /> : null}

        {state.error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
          >
            {state.error}
          </p>
        ) : null}

        <div>
          <label className={labelClasses} htmlFor="event-title">
            Title<span className="text-red-600 dark:text-red-400"> *</span>
          </label>
          <input
            id="event-title"
            name="title"
            type="text"
            defaultValue={state.values?.title ?? event?.title ?? ''}
            maxLength={160}
            required
            autoComplete="off"
            aria-invalid={state.field === 'title' || undefined}
            className={`${inputClasses} ${state.field === 'title' ? errorInputClasses : ''}`}
            placeholder="Site visit, certificate renewal, call back…"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClasses} htmlFor="event-day">
              Day<span className="text-red-600 dark:text-red-400"> *</span>
            </label>
            <input
              id="event-day"
              name="startsOn"
              type="date"
              defaultValue={startsOn}
              required
              aria-invalid={state.field === 'startsOn' || undefined}
              className={`${inputClasses} ${state.field === 'startsOn' ? errorInputClasses : ''}`}
            />
          </div>

          <div>
            <label className={labelClasses} htmlFor="event-time">
              Time <span className="font-normal text-zinc-400">(optional)</span>
            </label>
            <input
              id="event-time"
              name="startTime"
              type="time"
              defaultValue={startTime}
              aria-invalid={state.field === 'startTime' || undefined}
              className={`${inputClasses} ${state.field === 'startTime' ? errorInputClasses : ''}`}
            />
            <p className={hintClasses}>Leave it empty for an all-day event.</p>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClasses} htmlFor="customerId">
              Customer <span className="font-normal text-zinc-400">(optional)</span>
            </label>
            <CustomerPicker
              initial={initialCustomer(event)}
              invalid={state.field === 'customerId'}
              onChange={(next) => {
                setCustomer(next);
                // The contacts belong to the account, so a new account means a new list.
                setContactId('');
              }}
            />
          </div>

          <div>
            <label className={labelClasses} htmlFor="event-contact">
              Contact <span className="font-normal text-zinc-400">(optional)</span>
            </label>
            <select
              id="event-contact"
              name="contactId"
              value={contactId}
              onChange={(select) => setContactId(select.target.value)}
              disabled={!customer || contacts.length === 0}
              className={`${inputClasses} disabled:opacity-60`}
            >
              <option value="">
                {!customer
                  ? 'Choose a customer first'
                  : contacts.length === 0
                    ? 'No contacts on this account'
                    : 'No particular person'}
              </option>
              {contacts.map((contact) => (
                <option key={contact.id} value={contact.id}>
                  {contact.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <fieldset>
          <legend className={labelClasses}>Remind me</legend>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {REMINDER_LEADS.map((lead) => (
              <label
                key={lead}
                className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300"
              >
                <input
                  type="checkbox"
                  name="leads"
                  value={lead}
                  defaultChecked={tickedLeads.has(Number(lead))}
                  className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
                />
                {leadLabel(lead)}
              </label>
            ))}
          </div>
          <p className={hintClasses}>
            A reminder blocks the screen on the first visit each day until it is acknowledged, and stops
            for good once the day itself has passed.
          </p>
        </fieldset>

        <fieldset>
          <legend className={labelClasses}>Share with</legend>
          {colleagues.length === 0 ? (
            <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
              Nobody else to share it with yet.
            </p>
          ) : (
            <div className="mt-2 grid max-h-44 gap-1.5 overflow-y-auto rounded-lg border border-zinc-200 p-2 sm:grid-cols-2 dark:border-zinc-800">
              {colleagues.map((colleague) => (
                <label
                  key={colleague.id}
                  className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300"
                >
                  <input
                    type="checkbox"
                    name="shareWith"
                    value={colleague.id}
                    defaultChecked={tickedSharees.has(colleague.id)}
                    className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
                  />
                  {colleague.name}
                </label>
              ))}
            </div>
          )}
          <p className={hintClasses}>
            Only you, the people ticked here and an administrator can see this event. Reminders go to
            you and to everybody ticked — an administrator reads every calendar without being
            reminded of it.
          </p>
        </fieldset>

        <div>
          <label className={labelClasses} htmlFor="event-notes">
            Notes
          </label>
          <textarea
            id="event-notes"
            name="notes"
            rows={3}
            maxLength={2000}
            defaultValue={state.values?.notes ?? event?.notes ?? ''}
            aria-invalid={state.field === 'notes' || undefined}
            className={`${inputClasses} ${state.field === 'notes' ? errorInputClasses : ''}`}
            placeholder="What is this about, and what has to be ready?"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={pending}
            className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? 'Saving…' : event ? 'Save changes' : 'Add event'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="crm-secondary-button rounded-lg border px-4 py-2 text-sm font-medium transition"
          >
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}
