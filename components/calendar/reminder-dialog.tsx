'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AlarmClock, BellRing, CalendarDays, Check, Clock } from 'lucide-react';

import { Dialog } from '@/components/dialog';
import { dayHeading, leadLabel, monthOf, timeLabel, type DayKey } from '@/lib/calendar-days';
import type { CalendarReminder } from '@/lib/data/types';

/** The two answers, spelled out here so a client component never imports the server module. */
type Answer = 'acknowledge' | 'snooze';

/** One line's pending state, so two rows can be answered without blocking each other. */
type Busy = { eventId: string; answer: Answer } | null;

/** How far away an event is, in the words a reminder wants. */
function distanceLabel(daysUntil: number): string {
  if (daysUntil === 0) return 'today';
  if (daysUntil === 1) return 'tomorrow';
  return `in ${daysUntil} days`;
}

/**
 * The blocking reminder: every appointment this person owes an answer to, on one screen.
 *
 * One modal for all of them rather than one per event, because four stacked dialogs is not a
 * reminder, it is an ambush — and each row carries its own two answers, so a person can deal
 * with them in any order or all at once.
 *
 * Closing is allowed (the ✕, Escape, a click outside) and means "not now": the caller
 * remembers that for this browsing session, so the screen is not re-blocked on the next
 * navigation, while tomorrow — or the next appointment that comes due — asks again. Nothing
 * here writes on close, which is why closing is not an answer.
 */
export function ReminderDialog({
  reminders,
  today,
  onAnswer,
  onClose,
}: {
  reminders: CalendarReminder[];
  /** The server's day, which every "today" and every countdown here is measured from. */
  today: DayKey;
  /** Records one answer; resolves to an error to show, or `null` when it was saved. */
  onAnswer: (eventId: string, answer: Answer) => Promise<string | null>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = (eventId: string, choice: Answer) => {
    setBusy({ eventId, answer: choice });
    setError(null);

    void onAnswer(eventId, choice)
      .then((message) => {
        if (message) setError(message);
      })
      .finally(() => setBusy(null));
  };

  const answerAll = (choice: Answer) => {
    setBusy({ eventId: '*', answer: choice });
    setError(null);

    void Promise.all(reminders.map((reminder) => onAnswer(reminder.eventId, choice)))
      .then((messages) => {
        const failed = messages.find((message) => message !== null);
        if (failed) setError(failed);
      })
      .finally(() => setBusy(null));
  };

  const working = busy !== null;

  return (
    <Dialog
      title={
        reminders.length === 1 ? 'One appointment needs you' : `${reminders.length} appointments need you`
      }
      description="Acknowledge an appointment to stop being reminded about it, or snooze it until tomorrow."
      width="lg"
      onClose={onClose}
      closeLabel="Not now — hide this until the next visit"
      footer={<ReminderFooter working={working} onAnswerAll={answerAll} onClose={onClose} many={reminders.length > 1} />}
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

        <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
          <BellRing aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
          <span>
            These are the calendar appointments you asked to be reminded about. Nothing on this screen
            changes an appointment — it only records that you have seen it.
          </span>
        </p>

        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {reminders.map((reminder) => (
            <ReminderRow
              key={reminder.eventId}
              reminder={reminder}
              today={today}
              busy={busy}
              working={working}
              onAnswer={answer}
              onClose={onClose}
            />
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

/** The actions under the list: everything at once when there is more than one row. */
function ReminderFooter({
  working,
  onAnswerAll,
  onClose,
  many,
}: {
  working: boolean;
  onAnswerAll: (choice: Answer) => void;
  onClose: () => void;
  many: boolean;
}) {
  if (!many) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onClose}
          className="crm-secondary-button rounded-lg border px-3 py-2 text-sm font-medium transition"
        >
          Not now
        </button>
        <p className="ml-auto text-xs text-zinc-500 dark:text-zinc-400">
          Hiding is not an answer — it asks again next time you open a page.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => onAnswerAll('acknowledge')}
        disabled={working}
        className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Check aria-hidden="true" size={15} />
        Acknowledge all
      </button>
      <button
        type="button"
        onClick={() => onAnswerAll('snooze')}
        disabled={working}
        className="crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition disabled:opacity-60"
      >
        <AlarmClock aria-hidden="true" size={15} />
        Snooze all until tomorrow
      </button>
      <button
        type="button"
        onClick={onClose}
        className="crm-secondary-button ml-auto rounded-lg border px-3 py-2 text-sm font-medium transition"
      >
        Not now
      </button>
    </div>
  );
}

/** One appointment, with the two answers it accepts. */
function ReminderRow({
  reminder,
  today,
  busy,
  working,
  onAnswer,
  onClose,
}: {
  reminder: CalendarReminder;
  today: DayKey;
  busy: Busy;
  working: boolean;
  onAnswer: (eventId: string, choice: Answer) => void;
  onClose: () => void;
}) {
  const time = timeLabel(reminder.startTime);
  const rowBusy = busy?.eventId === reminder.eventId || busy?.eventId === '*';

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Link
            href={`/calendar?month=${monthOf(reminder.startsOn)}&day=${reminder.startsOn}`}
            onClick={onClose}
            className="text-sm font-semibold text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-50"
          >
            {reminder.title}
          </Link>

          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">
            <span className="inline-flex items-center gap-1">
              <CalendarDays aria-hidden="true" size={13} />
              {dayHeading(reminder.startsOn, today)}
            </span>
            {time ? (
              <span className="inline-flex items-center gap-1">
                <Clock aria-hidden="true" size={13} />
                {time}
              </span>
            ) : null}
            <span className="font-medium text-[#a5652c] dark:text-amber-400">
              {distanceLabel(reminder.daysUntil)} · {leadLabel(reminder.leadDays)} reminder
            </span>
          </p>

          {reminder.customerName ? (
            <p className="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
              {reminder.customerName}
              {reminder.customerAccountNo ? ` · #${reminder.customerAccountNo}` : ''}
              {reminder.contactName ? ` · ${reminder.contactName}` : ''}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onAnswer(reminder.eventId, 'acknowledge')}
            disabled={working}
            className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Check aria-hidden="true" size={13} />
            {rowBusy && busy?.answer === 'acknowledge' ? 'Saving…' : 'Acknowledge'}
          </button>
          <button
            type="button"
            onClick={() => onAnswer(reminder.eventId, 'snooze')}
            disabled={working}
            className="crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-60"
          >
            <AlarmClock aria-hidden="true" size={13} />
            {rowBusy && busy?.answer === 'snooze' ? 'Saving…' : 'Snooze'}
          </button>
        </div>
      </div>
    </li>
  );
}
