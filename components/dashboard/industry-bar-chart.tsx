import Link from 'next/link';

import { ChartViewMore } from '@/components/dashboard/chart-view-more';
import { formatNumber } from '@/lib/format';

/** One bar: an industry, how many customers hold it, and where its label leads. */
export type IndustryBar = {
  id: string;
  name: string;
  count: number;
  href: string;
};

/** One bar row: the industry and its count above a track scaled to the largest. */
function BarRow({ bar, largest }: { bar: IndustryBar; largest: number }) {
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <Link
          href={bar.href}
          className="truncate text-zinc-700 underline-offset-2 hover:underline dark:text-zinc-300"
        >
          {bar.name}
        </Link>
        <span className="shrink-0 font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
          {formatNumber(bar.count)}
        </span>
      </div>
      <div className="crm-bar-track mt-2 h-2.5 w-full overflow-hidden rounded-full">
        <div
          className="crm-bar-fill h-full rounded-full"
          style={{ width: `${(bar.count / largest) * 100}%`, minWidth: bar.count > 0 ? '0.75rem' : undefined }}
        />
      </div>
    </li>
  );
}

/**
 * The top industries as a horizontal bar chart.
 *
 * Horizontal rather than a pie: industry names are long, and a bar per row can
 * carry a full label while keeping the lengths the thing you compare. It is a
 * list of links underneath, so the chart is still readable to a screen reader and
 * clickable without JavaScript. The first `limit` bars are always in view and the
 * rest fold behind **View more**, which is what keeps the card short.
 */
export function IndustryBarChart({
  bars,
  limit = 4,
}: {
  bars: IndustryBar[];
  /** How many bars stay in view before the rest fold behind "View more". */
  limit?: number;
}) {
  if (bars.length === 0) {
    return <p className="px-5 py-8 text-sm text-zinc-500 dark:text-zinc-400">No industries assigned yet.</p>;
  }

  // The longest bar fills the track; `1` keeps an all-zero list from dividing by it.
  // Measured over every bar, folded or not, so opening the list never re-scales the
  // bars already on screen.
  const largest = Math.max(...bars.map((bar) => bar.count), 1);

  const shown = bars.slice(0, limit);
  const folded = bars.slice(limit);

  return (
    <div className="p-5">
      <ul className="space-y-4">
        {shown.map((bar) => (
          <BarRow key={bar.id} bar={bar} largest={largest} />
        ))}
      </ul>

      {folded.length > 0 ? (
        <ChartViewMore count={folded.length}>
          <ul className="space-y-4">
            {folded.map((bar) => (
              <BarRow key={bar.id} bar={bar} largest={largest} />
            ))}
          </ul>
        </ChartViewMore>
      ) : null}
    </div>
  );
}
