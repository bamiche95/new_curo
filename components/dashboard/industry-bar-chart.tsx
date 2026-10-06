import Link from 'next/link';

import { formatNumber } from '@/lib/format';

/** One bar: an industry, how many customers hold it, and where its label leads. */
export type IndustryBar = {
  id: string;
  name: string;
  count: number;
  href: string;
};

/**
 * The top industries as a horizontal bar chart.
 *
 * Horizontal rather than a pie: industry names are long, and a bar per row can
 * carry a full label while keeping the lengths the thing you compare. It is a
 * list of links underneath, so the chart is still readable to a screen reader and
 * clickable without JavaScript.
 */
export function IndustryBarChart({ bars }: { bars: IndustryBar[] }) {
  if (bars.length === 0) {
    return <p className="px-5 py-8 text-sm text-zinc-500 dark:text-zinc-400">No industries assigned yet.</p>;
  }

  // The longest bar fills the track; `1` keeps an all-zero list from dividing by it.
  const largest = Math.max(...bars.map((bar) => bar.count), 1);

  return (
    <ul className="space-y-4 p-5">
      {bars.map((bar) => (
        <li key={bar.id}>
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
      ))}
    </ul>
  );
}
