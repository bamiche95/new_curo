import Link from 'next/link';

import { formatNumber } from '@/lib/format';

/** One arc of the ring: a status, the colour its badge carries, and its customers. */
export type StatusSlice = {
  id: string;
  name: string;
  colour: string | null;
  count: number;
  /** Where the legend row leads — the customers table filtered to this status. */
  href: string | null;
};

/** The grey a status with no colour of its own falls back to. */
const NO_COLOUR = '#a1a1aa';

/**
 * A radius whose circumference is exactly 100, so an arc's length is its percentage
 * and nothing has to be recomputed per slice.
 */
const RADIUS = 15.9155;
/** The square viewBox the ring is drawn in: twice the radius plus the stroke. */
const RING = 42;
const STROKE = 6;

function percentLabel(percent: number): string {
  return percent >= 10 ? `${Math.round(percent)}%` : `${percent.toFixed(1)}%`;
}

/**
 * Customers by status as a donut, with the same numbers spelled out beside it.
 *
 * Both halves are server-rendered and neither needs JavaScript: the ring is plain
 * SVG (each arc carries a `<title>`, so a hover still names it) and the legend is a
 * list of links to the filtered table. The ring itself is marked decorative — the
 * legend is the accessible copy of the same figures.
 */
export function StatusDonutChart({ slices, total }: { slices: StatusSlice[]; total: number }) {
  const counted = slices.reduce((sum, slice) => sum + slice.count, 0);
  // A status switched off counts in neither breakdown, so the ring closes over it
  // instead of leaving a gap that reads as a bug.
  const uncounted = Math.max(0, total - counted);
  const arcs: StatusSlice[] =
    uncounted > 0
      ? [...slices, { id: '__other', name: 'Other status', colour: null, count: uncounted, href: null }]
      : slices;

  const sum = arcs.reduce((accumulator, arc) => accumulator + arc.count, 0);

  if (sum === 0) {
    return <p className="px-5 py-8 text-sm text-zinc-500 dark:text-zinc-400">No customers recorded yet.</p>;
  }

  const segments = arcs.map((arc, index) => ({
    ...arc,
    percent: (arc.count / sum) * 100,
    // Everything ahead of this arc, as a percentage — the offset that places it on the
    // ring. Rebuilt from the counts rather than accumulated, so nothing is reassigned
    // during render.
    offset: (arcs.slice(0, index).reduce((total, previous) => total + previous.count, 0) / sum) * 100,
  }));

  return (
    <div className="flex flex-col items-center gap-6 p-5 sm:flex-row">
      <div className="relative shrink-0">
        {/*
          * `rotate(-90)` moves the stroke's start from 3 o'clock to the top; a positive
          * `stroke-dashoffset` would walk it backwards, so each arc is offset negatively
          * by the length of the arcs before it.
          */}
        <svg viewBox={`0 0 ${RING} ${RING}`} className="size-40" aria-hidden="true">
          <g transform={`rotate(-90 ${RING / 2} ${RING / 2})`} fill="none" strokeWidth={STROKE}>
            <circle cx={RING / 2} cy={RING / 2} r={RADIUS} stroke="var(--line)" />
            {segments.map((segment) => (
              <circle
                key={segment.id}
                cx={RING / 2}
                cy={RING / 2}
                r={RADIUS}
                stroke={segment.colour ?? NO_COLOUR}
                strokeDasharray={`${segment.percent} ${100 - segment.percent}`}
                strokeDashoffset={-segment.offset}
              >
                <title>{`${segment.name}: ${formatNumber(segment.count)} (${percentLabel(segment.percent)})`}</title>
              </circle>
            ))}
          </g>
        </svg>

        <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
          <p className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">{formatNumber(sum)}</p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">customers</p>
        </div>
      </div>

      <ul className="w-full min-w-0 space-y-2.5">
        {segments.map((segment) => (
          <li key={segment.id} className="flex items-center gap-2.5 text-sm">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-full border border-black/10 dark:border-white/20"
              style={{ backgroundColor: segment.colour ?? NO_COLOUR }}
            />
            <span className="min-w-0 flex-1 truncate text-zinc-700 dark:text-zinc-300">
              {segment.href ? (
                <Link href={segment.href} className="underline-offset-2 hover:underline">
                  {segment.name}
                </Link>
              ) : (
                segment.name
              )}
            </span>
            <span className="shrink-0 font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
              {formatNumber(segment.count)}
            </span>
            <span className="w-11 shrink-0 text-right text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
              {percentLabel(segment.percent)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
