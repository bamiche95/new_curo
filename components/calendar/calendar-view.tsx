'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';

import { CalendarGrid } from '@/components/calendar/calendar-grid';
import { EventDetailDialog } from '@/components/calendar/event-detail-dialog';
import { EventDialog } from '@/components/calendar/event-dialog';
import {
  addMonths,
  dayHeading,
  firstDayOf,
  monthLabel,
  monthOf,
  timeLabel,
  type DayKey,
  type MonthKey,
} from '@/lib/calendar-days';
import type { CalendarEventItem, CalendarSharee } from '@/lib/data/types';

/** Which dialog is open, and on what. */
type Open =
  | { kind: 'new' }
  | { kind: 'detail'; id: string }
  | { kind: 'edit'; id: string }
  | null;

/**
 * The calendar page's one client component: the month heading, the grid, the chosen day's
 * list, and the two dialogs that hang off them.
 *
 * Picking a day is a navigation, not local state. That costs one round trip and buys three
 * things worth more than it: the day is in the URL (`?month=…&day=…`), so it can be linked to
 * — which is exactly what a reminder does — reloading keeps the day in view, and the grid and
 * the list can never disagree about which day they are describing.
 *
 * Everything here is already the reader's to see: the query narrowed the list before it
 * arrived. The one thing this component still has to decide is *who may change an event*, and
 * that answer travels on the row (`can_edit`) rather than being worked out again here.
 */
export function CalendarView({
  month,
  day,
  today,
  events,
  colleagues,
}: {
  month: MonthKey;
  /** The day whose list is open; always inside `month`. */
  day: DayKey;
  /** The server's day. */
  today: DayKey;
  /** Every event in the six weeks the grid draws: the reader's own, and those shared with them. */
  events: CalendarEventItem[];
  /** Every colleague an event may be shared with. */
  colleagues: CalendarSharee[];
}) {
  const router = useRouter();
  const [navigating, startTransition] = useTransition();
  const [open, setOpen] = useState<Open>(null);

  const dayEvents = events.filter((event) => event.starts_on === day);
  const detail =
    open?.kind === 'detail' || open?.kind === 'edit'
      ? (events.find((event) => event.id === open.id) ?? null)
      : null;

  const select = (picked: DayKey) => {
    startTransition(() => {
      router.push(`/calendar?month=${monthOf(picked)}&day=${picked}`);
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            {monthLabel(month)}
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Your calendar. An event is visible to you and to whoever you share it with — and to
            administrators, who may read every calendar but are only reminded of their own.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/calendar?month=${addMonths(month, -1)}&day=${firstDayOf(addMonths(month, -1))}`}
            aria-label="Previous month"
            className="crm-secondary-button grid size-9 place-items-center rounded-lg border transition"
          >
            <ChevronLeft aria-hidden="true" size={16} />
          </Link>
          <Link
            href={`/calendar?month=${monthOf(today)}&day=${today}`}
            className="crm-secondary-button rounded-lg border px-3 py-2 text-sm font-medium transition"
          >
            Today
          </Link>
          <Link
            href={`/calendar?month=${addMonths(month, 1)}&day=${firstDayOf(addMonths(month, 1))}`}
            aria-label="Next month"
            className="crm-secondary-button grid size-9 place-items-center rounded-lg border transition"
          >
            <ChevronRight aria-hidden="true" size={16} />
          </Link>

          <button
            type="button"
            onClick={() => setOpen({ kind: 'new' })}
            className="crm-primary-button inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition"
          >
            <Plus aria-hidden="true" size={16} strokeWidth={2.2} />
            New event
          </button>
        </div>
      </div>

      <div
        className={`grid gap-5 xl:grid-cols-[minmax(0,1fr)_20rem] ${navigating ? 'opacity-70' : ''}`}
      >
        <CalendarGrid
          month={month}
          today={today}
          events={events}
          selectedDay={day}
          onSelectDay={select}
        />

        <section className="crm-panel h-fit rounded-xl border">
          <div className="crm-section-heading flex items-center justify-between gap-2 border-b px-4 py-3">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
              {dayHeading(day, today)}
            </h2>
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {dayEvents.length === 0
                ? 'Nothing'
                : `${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`}
            </span>
          </div>

          {dayEvents.length === 0 ? (
            <div className="px-4 py-6">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">Nothing on this day yet.</p>
              <button
                type="button"
                onClick={() => setOpen({ kind: 'new' })}
                className="crm-secondary-button mt-3 inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition"
              >
                <Plus aria-hidden="true" size={14} />
                Add an event
              </button>
            </div>
          ) : (
            <DayList events={dayEvents} onOpen={(id) => setOpen({ kind: 'detail', id })} />
          )}

          {dayEvents.length > 0 ? (
            <div className="border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
              <button
                type="button"
                onClick={() => setOpen({ kind: 'new' })}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-[#a5652c] transition hover:underline dark:text-amber-400"
              >
                <Plus aria-hidden="true" size={14} />
                Add another event
              </button>
            </div>
          ) : null}
        </section>
      </div>

      {open?.kind === 'new' ? (
        <EventDialog
          event={null}
          colleagues={colleagues}
          defaultDay={day}
          today={today}
          onClose={() => setOpen(null)}
        />
      ) : null}

      {open?.kind === 'detail' && detail ? (
        <EventDetailDialog
          key={detail.id}
          event={detail}
          today={today}
          onEdit={() => setOpen({ kind: 'edit', id: detail.id })}
          onClose={() => setOpen(null)}
        />
      ) : null}

      {open?.kind === 'edit' && detail ? (
        <EventDialog
          key={`edit-${detail.id}`}
          event={detail}
          colleagues={colleagues}
          defaultDay={day}
          today={today}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

/** The chosen day's events, in the order the query returned them (time, then title). */
function DayList({
  events,
  onOpen,
}: {
  events: CalendarEventItem[];
  onOpen: (id: string) => void;
}) {
  return (
    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
      {events.map((event) => {
        const time = timeLabel(event.start_time);
        const done = event.status === 'done';

        return (
          <li key={event.id}>
            <button
              type="button"
              onClick={() => onOpen(event.id)}
              className="flex w-full items-start gap-2 px-4 py-3 text-left transition hover:bg-zinc-50 dark:hover:bg-zinc-900/60"
            >
              <span className="w-12 shrink-0 pt-0.5 text-xs font-medium tabular-nums text-zinc-500 dark:text-zinc-400">
                {time ?? 'All day'}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className={`block truncate text-sm font-medium ${
                    done
                      ? 'text-zinc-400 line-through dark:text-zinc-500'
                      : 'text-zinc-900 dark:text-zinc-50'
                  }`}
                >
                  {event.title}
                </span>
                {event.customer_name ? (
                  <span className="mt-0.5 block truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {event.customer_name}
                    {event.contact_name ? ` · ${event.contact_name}` : ''}
                  </span>
                ) : null}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
