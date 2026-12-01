'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import {
  Bell,
  CalendarDays,
  CheckCircle2,
  Clock,
  Pencil,
  RotateCcw,
  Trash2,
  User,
  Users,
} from 'lucide-react';

import { Dialog } from '@/components/dialog';
import { dayHeading, leadLabel, timeLabel, type DayKey } from '@/lib/calendar-days';
import { completeCalendarEventAction, deleteCalendarEventAction } from '@/lib/calendar-actions';
import { announceCalendarChanged } from '@/lib/calendar-changed';
import type { CalendarEventItem } from '@/lib/data/types';

/**
 * One event, opened from the day's list: what it is, who it is with, and what can be done
 * about it.
 *
 * Editing hands back to `CalendarView`, which swaps this dialog for the form; finishing and
 * deleting are this dialog's own business, because both end with it closing or redrawing
 * rather than with a form to fill in. The confirm before a delete is the browser's own
 * dialog: an appointment is small enough that a second screen would be ceremony.
 *
 * An event that was shared with this person but written by somebody else is **read only**: no
 * Edit, no Mark as done, no Delete, because a share is a way of telling a colleague about an
 * appointment, not a way of handing it over. `event.can_edit` carries that answer from the
 * query that read the row, and every write path re-checks it — this dialog only declines to
 * offer what would be refused.
 *
 * Both of those successful writes also change the sidebar's reminder count — finishing an
 * event answers its reminders, deleting it removes them — so each one announces the change and
 * the count is right before the page has finished redrawing.
 */
export function EventDetailDialog({
  event,
  today,
  onEdit,
  onClose,
}: {
  event: CalendarEventItem;
  today: DayKey;
  onEdit: () => void;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const done = event.status === 'done';
  const time = timeLabel(event.start_time);

  const complete = () => {
    setError(null);
    startTransition(async () => {
      const result = await completeCalendarEventAction({ id: event.id, done: !done });
      // Done and un-done are both a change to what is outstanding, so both are announced.
      if (result.ok) announceCalendarChanged();
      else setError(result.error);
    });
  };

  const remove = () => {
    const confirmed = window.confirm(
      `Delete "${event.title}"?\n\nIt leaves the calendar for you and for everybody it was ` +
        'shared with, and its reminders go with it. This cannot be undone.'
    );
    if (!confirmed) return;

    setError(null);
    startTransition(async () => {
      const result = await deleteCalendarEventAction({ id: event.id });
      if (!result.ok) setError(result.error);
      else {
        announceCalendarChanged();
        onClose();
      }
    });
  };

  return (
    <Dialog
      title={event.title}
      description={dayHeading(event.starts_on, today)}
      onClose={onClose}
      footer={
        event.can_edit ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={complete}
              disabled={pending}
              className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
            >
              {done ? (
                <RotateCcw aria-hidden="true" size={15} />
              ) : (
                <CheckCircle2 aria-hidden="true" size={15} />
              )}
              {done ? 'Put back on the calendar' : 'Mark as done'}
            </button>
            <button
              type="button"
              onClick={onEdit}
              disabled={pending}
              className="crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition disabled:opacity-60"
            >
              <Pencil aria-hidden="true" size={15} />
              Edit
            </button>
            <button
              type="button"
              onClick={remove}
              disabled={pending}
              className="crm-secondary-button ml-auto inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium text-red-700 transition hover:text-red-800 disabled:opacity-60 dark:text-red-400"
            >
              <Trash2 aria-hidden="true" size={15} />
              Delete
            </button>
          </div>
        ) : (
          <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">
            Shared with you by {event.created_by_name ?? 'a colleague'}. Only they, or an
            administrator, can change it — your reminder for it is still yours to answer.
          </p>
        )
      }
    >
      <div className="space-y-4">
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
          >
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-zinc-600 dark:text-zinc-300">
          <span className="inline-flex items-center gap-1.5">
            <CalendarDays aria-hidden="true" size={15} />
            {dayHeading(event.starts_on, today)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock aria-hidden="true" size={15} />
            {time ?? 'All day'}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
              done
                ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
            }`}
          >
            {done ? 'Done' : 'Scheduled'}
          </span>
        </div>

        {event.customer_id ? (
          <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-zinc-500 dark:text-zinc-400">
              Customer
            </p>
            <Link
              href={`/customers/${event.customer_id}`}
              className="mt-1 block text-sm font-medium text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-50"
            >
              {event.customer_name ?? 'Unknown customer'}
              {event.customer_account_no ? (
                <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                  #{event.customer_account_no}
                </span>
              ) : null}
            </Link>
            {event.contact_name ? (
              <p className="mt-1 inline-flex items-center gap-1.5 text-sm text-zinc-600 dark:text-zinc-300">
                <User aria-hidden="true" size={14} />
                {event.contact_name}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Not attached to a customer.
          </p>
        )}

        {event.notes ? (
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-zinc-500 dark:text-zinc-400">
              Notes
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-zinc-700 dark:text-zinc-200">
              {event.notes}
            </p>
          </div>
        ) : null}

        <div>
          <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.09em] text-zinc-500 dark:text-zinc-400">
            <Bell aria-hidden="true" size={13} />
            Reminders
          </p>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">
            {event.reminder_leads.length === 0
              ? 'None — this event never interrupts you.'
              : event.reminder_leads.map((lead) => leadLabel(lead)).join(', ')}
          </p>
        </div>

        {event.shared_with.length > 0 ? (
          <div>
            <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.09em] text-zinc-500 dark:text-zinc-400">
              <Users aria-hidden="true" size={13} />
              Shared with
            </p>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">
              {event.shared_with.map((sharee) => sharee.name).join(', ')}
            </p>
          </div>
        ) : null}

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Added by {event.created_by_name ?? 'someone who has since left'}
          {event.shared_with.length === 0 ? ', and shared with nobody else.' : '.'}
        </p>
      </div>
    </Dialog>
  );
}
