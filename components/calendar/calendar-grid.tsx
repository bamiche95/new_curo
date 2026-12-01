'use client';

import { Check } from 'lucide-react';

import {
  WEEKDAY_LABELS,
  isInMonth,
  monthGrid,
  relativeDayLabel,
  timeLabel,
  type DayKey,
  type MonthKey,
} from '@/lib/calendar-days';
import type { CalendarEventItem } from '@/lib/data/types';
import { formatNumber } from '@/lib/format';

/** How many events a day cell names before it counts the rest. */
const CHIP_LIMIT = 3;

/** Events grouped by the day they sit on, so the grid is one pass over the list. */
function groupByDay(events: CalendarEventItem[]): Map<DayKey, CalendarEventItem[]> {
  const byDay = new Map<DayKey, CalendarEventItem[]>();

  for (const event of events) {
    const day = byDay.get(event.starts_on);
    if (day) day.push(event);
    else byDay.set(event.starts_on, [event]);
  }

  return byDay;
}

/**
 * One month, six weeks of cells, Monday first.
 *
 * It draws and reports; it decides nothing. The month it shows, the day that is selected and
 * what happens when a cell is clicked all belong to `CalendarView`, so the grid can be
 * re-rendered on every keystroke of a dialog without a thought for the data behind it.
 *
 * Every cell is a button, because picking a day is the one thing a calendar is for. The
 * events inside it are `span`s rather than links: a nested interactive element inside a
 * button is invalid HTML and unreachable by keyboard, so a click anywhere on the cell selects
 * the day, and the day's own list underneath is where an event is opened.
 */
export function CalendarGrid({
  month,
  today,
  events,
  selectedDay,
  onSelectDay,
}: {
  month: MonthKey;
  /** The server's day, so "today" is circled in the office's time and nowhere else's. */
  today: DayKey;
  events: CalendarEventItem[];
  selectedDay: DayKey;
  onSelectDay: (day: DayKey) => void;
}) {
  const { days } = monthGrid(month);
  const byDay = groupByDay(events);

  return (
    <div className="crm-panel overflow-hidden rounded-xl border">
      <div className="grid grid-cols-7 border-b border-zinc-200 dark:border-zinc-800">
        {WEEKDAY_LABELS.map((label) => (
          <div
            key={label}
            className="px-2 py-2 text-center text-[11px] font-semibold uppercase tracking-[0.09em] text-zinc-500 dark:text-zinc-400"
          >
            {label}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7">
        {days.map((day) => {
          const dayEvents = byDay.get(day) ?? [];
          const shown = dayEvents.slice(0, CHIP_LIMIT);
          const hidden = dayEvents.length - shown.length;
          const inMonth = isInMonth(day, month);
          const isToday = day === today;
          const isSelected = day === selectedDay;
          const dayNumber = Number(day.slice(8));

          return (
            <button
              key={day}
              type="button"
              onClick={() => onSelectDay(day)}
              aria-pressed={isSelected}
              aria-label={`${relativeDayLabel(day, today)}, ${formatNumber(dayEvents.length)} event${
                dayEvents.length === 1 ? '' : 's'
              }`}
              className={`flex min-h-[6.5rem] flex-col items-stretch gap-1 border-b border-r border-zinc-200 p-1.5 text-left align-top transition-colors dark:border-zinc-800 ${
                isSelected
                  ? 'bg-emerald-50 dark:bg-emerald-950/40'
                  : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/60'
              } ${inMonth ? '' : 'bg-zinc-50/60 dark:bg-zinc-950/40'}`}
            >
              <span className="flex items-center justify-between gap-1">
                <span
                  className={`grid size-6 place-items-center rounded-full text-xs font-semibold tabular-nums ${
                    isToday
                      ? 'bg-emerald-700 text-white'
                      : inMonth
                        ? 'text-zinc-700 dark:text-zinc-200'
                        : 'text-zinc-400 dark:text-zinc-600'
                  }`}
                >
                  {dayNumber}
                </span>
                {dayEvents.length > 0 ? (
                  <span className="text-[10px] font-medium tabular-nums text-zinc-400 dark:text-zinc-500">
                    {dayEvents.length}
                  </span>
                ) : null}
              </span>

              <span className="flex min-w-0 flex-col gap-0.5">
                {shown.map((event) => {
                  const time = timeLabel(event.start_time);
                  const done = event.status === 'done';

                  return (
                    <span
                      key={event.id}
                      className={`flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-[11px] leading-4 ${
                        done
                          ? 'text-zinc-400 line-through dark:text-zinc-500'
                          : 'text-zinc-700 dark:text-zinc-200'
                      } ${event.customer_id ? 'bg-[#fdf1e3] dark:bg-zinc-800' : 'bg-zinc-100 dark:bg-zinc-800/70'}`}
                    >
                      {done ? (
                        <Check aria-hidden="true" size={10} className="shrink-0" />
                      ) : null}
                      {time ? <span className="shrink-0 tabular-nums opacity-70">{time}</span> : null}
                      <span className="truncate">{event.title}</span>
                    </span>
                  );
                })}

                {hidden > 0 ? (
                  <span className="px-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                    +{hidden} more
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
