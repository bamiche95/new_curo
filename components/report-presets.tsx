import Link from 'next/link';
import { FileClock } from 'lucide-react';

import { reportPresets } from '@/lib/report-presets';

/**
 * The reports worth opening without building them.
 *
 * Rendered as links rather than buttons because that is what they are: a preset is a report's own
 * address, so it can be opened in a new tab, bookmarked or shared like any other report. The
 * builder below then takes over — a preset is a starting point, not a mode.
 */
export function ReportPresets({ isAdmin }: { isAdmin: boolean }) {
  const presets = reportPresets(isAdmin);
  if (presets.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-zinc-500 dark:text-zinc-400">
        Presets
      </span>
      {presets.map((preset) => (
        <Link
          key={preset.key}
          href={preset.href}
          prefetch={false}
          title={preset.description}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#e6d8c6] bg-[#fdf8f1] px-3 py-1 text-xs font-medium text-[#765531] transition hover:bg-[#f3ece2] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <FileClock aria-hidden="true" size={13} />
          {preset.title}
        </Link>
      ))}
    </div>
  );
}
